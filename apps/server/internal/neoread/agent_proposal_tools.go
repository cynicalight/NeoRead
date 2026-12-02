package neoread

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strings"
)

const proposalReason = `"reason":{"type":"string"}`
const stringListSchema = `{"type":"array","items":{"type":"string"}}`
const editSchema = `{"type":"object","additionalProperties":false,"properties":{` + paperDocumentProperty + `,` + proposalReason +
	`,"addTags":` + stringListSchema + `,"removeTags":` + stringListSchema + `,"addFolders":` + stringListSchema + `,"removeFolders":` + stringListSchema +
	`,"setRemark":{"type":"string"},"setReadingStatus":{"type":"string","enum":["unread","reading","done"]},"setFavorite":{"type":"boolean"},"setRating":{"type":"integer","minimum":0,"maximum":5},"addRelatedIds":` + stringListSchema + `,"removeRelatedIds":` + stringListSchema + `}}`
const paperEditsSchema = `{"type":"object","required":["edits"],"additionalProperties":false,"properties":{"edits":{"type":"array","minItems":1,"maxItems":20,"items":` + editSchema + `}}}`
const noteUpdateSchema = `{"type":"object","additionalProperties":false,"required":["content"],"properties":{` + paperDocumentProperty + `,` + proposalReason + `,"mode":{"type":"string","enum":["append","replace_section","replace_all"],"default":"append"},"content":{"type":"string","maxLength":100000},"heading":{"type":"string","description":"Existing section heading, required for replace_section."}}}`
const annotationProposalSchema = `{"type":"object","additionalProperties":false,"properties":{` + paperDocumentProperty + `,` + proposalReason + `,"action":{"type":"string","enum":["create","answer_question"],"default":"create"},"kind":{"type":"string","enum":["note","question","highlight","underline"]},"sourceId":{"type":"string"},"blockId":{"type":"string"},"note":{"type":"string"},"color":{"type":"string","pattern":"^#[0-9a-fA-F]{6}$"},"tags":` + stringListSchema + `,"annotationId":{"type":"string"},"resolved":{"type":"boolean"},"bindAnswer":{"type":"boolean","default":true}}}`

var proposalTools = agentToolRegistry{
	proposalTool("propose_paper_edits", "生成论文修改提案", "Preview library edits for user confirmation. Nothing is applied.", paperEditsSchema, proposalPaperEdits, proposePaperEdits),
	proposalTool("propose_note_update", "生成笔记更新提案", "Preview a Markdown paper note edit for user confirmation. Prefer append or a named section.", noteUpdateSchema, proposalNoteUpdate, proposeNoteUpdate),
	proposalTool("propose_annotation", "生成批注提案", "Preview a new annotation at a verified sourceId or blockId, or answer an existing question. Requires user confirmation.", annotationProposalSchema, proposalAnnotation, proposeAnnotation),
}

type proposalProblem string

func (e proposalProblem) Error() string { return string(e) }

const invalidProposalArgs proposalProblem = "invalid_arguments"
const noProposalChange proposalProblem = "no_changes"

type proposalBuilder func(context.Context, agentToolContext, json.RawMessage) ([]ActionProposalItem, error)

func proposalTool(name, title, description, schema string, kind ActionProposalKind, build proposalBuilder) agentToolSpec {
	return agentToolSpec{
		Name: name, Description: description, Schema: json.RawMessage(schema), Group: toolGroupProposal, SupportsDocumentID: true, SideEffectFree: true,
		execute: func(ctx context.Context, t agentToolContext, args json.RawMessage) (json.RawMessage, error) {
			activity := ToolActivity{ID: id(), Kind: "tool", Tool: name, Title: title, Status: "running"}
			if err := t.chat.recordTool(activity); err != nil {
				return nil, err
			}
			items, err := build(ctx, t, args)
			result := map[string]any{"untrusted": true}
			activity.Status = "completed"
			switch {
			case ctx.Err() != nil:
				activity.Status = "cancelled"
			case err != nil:
				activity.Status = "failed"
				var problem proposalProblem
				switch {
				case errors.As(err, &problem):
					result["error"] = problem
				case errors.Is(err, errUserDataDocument):
					result["error"] = "invalid_document"
				default:
					result["error"] = "tool_failed"
					slog.WarnContext(ctx, "document.tool.failed", "requestId", requestID(ctx), "tool", name, "errorCode", errorKind(err))
				}
			default:
				p := ActionProposal{ID: id(), Kind: kind, Title: title, Status: proposalPending, Items: items, CreatedAt: now()}
				if err := t.chat.recordProposal(p); err != nil {
					return nil, err
				}
				// The user receives the complete preview. Echoing entire note bodies and
				// annotation quotes back to the provider can exhaust the next turn.
				confirmation := make([]map[string]any, 0, len(items))
				for _, item := range items {
					entry := map[string]any{"id": item.ID, "documentId": item.DocumentID, "summary": item.Summary}
					if kind == proposalPaperEdits {
						entry["before"], entry["after"] = item.Before, item.After
					}
					confirmation = append(confirmation, entry)
				}
				result["proposal"] = map[string]any{"id": p.ID, "kind": p.Kind, "status": p.Status, "items": confirmation}
			}
			if err := t.chat.recordTool(activity); err != nil {
				return nil, err
			}
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			return json.Marshal(result)
		},
	}
}

func proposalItem(kind ActionProposalKind, docID, summary, reason string, payload, before, after any) ActionProposalItem {
	return ActionProposalItem{ID: id(), DocumentID: docID, Kind: kind, Status: proposalItemPending, Summary: summary, Reason: reason,
		Payload: json.RawMessage(jsonText(payload)), Before: json.RawMessage(jsonText(before)), After: json.RawMessage(jsonText(after))}
}

// The three proposal tools can carry a full note or a batch of metadata edits.
func toolArgumentLimit(name string) int {
	switch name {
	case "propose_paper_edits", "propose_note_update", "propose_annotation":
		return 1 << 20
	default:
		return 4096
	}
}

func decodeProposalArgs(raw json.RawMessage, v any) error {
	if len(raw) > 1<<20 || !json.Valid(raw) {
		return invalidProposalArgs
	}
	// JSON null is not an omitted field, especially for documentId and selection.
	d := json.NewDecoder(bytes.NewReader(raw))
	for {
		token, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil || token == nil {
			return invalidProposalArgs
		}
	}
	d = json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	return d.Decode(v)
}

func liveProposalDocument(ctx context.Context, db proposalQuery, docID string) (Document, error) {
	doc, err := scanDocument(db.QueryRowContext(ctx, "SELECT "+documentColumns+" FROM documents WHERE id=? AND deleted_at=''", docID))
	if errors.Is(err, sql.ErrNoRows) {
		err = errUserDataDocument
	}
	return doc, err
}

type paperChanges struct {
	AddTags          []string `json:"addTags,omitempty"`
	RemoveTags       []string `json:"removeTags,omitempty"`
	AddFolders       []string `json:"addFolders,omitempty"`
	RemoveFolders    []string `json:"removeFolders,omitempty"`
	AddRelatedIDs    []string `json:"addRelatedIds,omitempty"`
	RemoveRelatedIDs []string `json:"removeRelatedIds,omitempty"`
	SetRemark        *string  `json:"setRemark,omitempty"`
	SetReadingStatus *string  `json:"setReadingStatus,omitempty"`
	SetFavorite      *bool    `json:"setFavorite,omitempty"`
	SetRating        *int     `json:"setRating,omitempty"`
}

type paperEditPayload struct {
	paperChanges
	ExpectedFolders []string `json:"expectedFolders"`
}

func recordScalarConflict[T comparable](conflicts map[string]any, key string, change, before *T, current T) {
	if change != nil && (before == nil || *before != current) {
		conflicts[key] = current
	}
}

func (c paperChanges) scalarConflicts(snapshot json.RawMessage, doc Document) map[string]any {
	conflicts := map[string]any{}
	if c.SetRemark == nil && c.SetRating == nil && c.SetFavorite == nil && c.SetReadingStatus == nil {
		return conflicts
	}
	type scalarSnapshot struct {
		Remark        *string `json:"remark"`
		Rating        *int    `json:"rating"`
		Favorite      *bool   `json:"favorite"`
		ReadingStatus *string `json:"readingStatus"`
	}
	var before scalarSnapshot
	if json.Unmarshal(snapshot, &before) != nil {
		before = scalarSnapshot{}
	}
	recordScalarConflict(conflicts, "remark", c.SetRemark, before.Remark, doc.Metadata.Remark)
	recordScalarConflict(conflicts, "rating", c.SetRating, before.Rating, doc.Metadata.Rating)
	recordScalarConflict(conflicts, "favorite", c.SetFavorite, before.Favorite, doc.Favorite)
	recordScalarConflict(conflicts, "readingStatus", c.SetReadingStatus, before.ReadingStatus, doc.ReadingStatus)
	return conflicts
}

// Preserve display order and spelling while comparing tags and folder names case-insensitively.
func editMembership(current, add, remove []string, labels bool) ([]string, error) {
	key := func(s string) string {
		if labels {
			return strings.ToLower(s)
		}
		return s
	}
	removed := map[string]bool{}
	for _, v := range remove {
		removed[key(v)] = true
	}
	result := []string{}
	present := map[string]bool{}
	for _, v := range current {
		if !removed[key(v)] {
			result = append(result, v)
			present[key(v)] = true
		}
	}
	for _, v := range add {
		if removed[key(v)] {
			return nil, invalidProposalArgs
		}
		if !present[key(v)] {
			result = append(result, v)
			present[key(v)] = true
		}
	}
	return result, nil
}

func (c *paperChanges) normalize() error {
	for _, labels := range []*[]string{&c.AddTags, &c.RemoveTags, &c.AddFolders, &c.RemoveFolders} {
		if *labels == nil {
			continue
		}
		values, err := normalizeTags(json.RawMessage(jsonText(*labels)))
		if err != nil {
			return invalidProposalArgs
		}
		*labels = values
	}
	for _, folder := range slices.Concat(c.AddFolders, c.RemoveFolders) {
		if !validImportFolder(folder) {
			return invalidProposalArgs
		}
	}
	if c.SetReadingStatus != nil && !validReadingStatus(*c.SetReadingStatus) {
		return invalidProposalArgs
	}
	if len(c.AddRelatedIDs) > maxRelations || len(c.RemoveRelatedIDs) > maxRelations {
		return invalidProposalArgs
	}
	return nil
}

// Project the same validated operations against the preview snapshot and the latest confirmed document.
func (c paperChanges) project(ctx context.Context, db proposalQuery, d Document) (Document, error) {
	var err error
	if d.Tags, err = editMembership(d.Tags, c.AddTags, c.RemoveTags, true); err != nil {
		return d, err
	}
	if d.Folders, err = editMembership(d.Folders, c.AddFolders, c.RemoveFolders, true); err != nil {
		return d, err
	}
	if len(d.Tags) > 30 || len(d.Folders) > 30 {
		return d, invalidProposalArgs
	}
	for _, other := range slices.Concat(c.RemoveRelatedIDs, c.AddRelatedIDs) {
		if other == d.ID || other == "" {
			return d, invalidProposalArgs
		}
		var links int
		err := db.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM document_relations WHERE a=?1 OR b=?1) FROM documents WHERE id=?1 AND deleted_at=''`, other).Scan(&links)
		if errors.Is(err, sql.ErrNoRows) {
			return d, proposalProblem("invalid_relation")
		}
		if err != nil {
			return d, err
		}
		if slices.Contains(c.AddRelatedIDs, other) && !slices.Contains(d.Related, other) && links >= maxRelations {
			return d, proposalProblem("relation_limit")
		}
	}
	d.Related, err = editMembership(d.Related, c.AddRelatedIDs, c.RemoveRelatedIDs, false)
	if err != nil {
		return d, err
	}
	slices.Sort(d.Related)
	if len(d.Related) > maxRelations {
		return d, proposalProblem("relation_limit")
	}
	patch := map[string]json.RawMessage{}
	if c.SetRating != nil {
		patch["rating"] = json.RawMessage(jsonText(*c.SetRating))
	}
	if c.SetRemark != nil {
		patch["remark"] = json.RawMessage(jsonText(*c.SetRemark))
	}
	if len(patch) > 0 && d.Metadata.ApplyManual(patch) != nil {
		return d, invalidProposalArgs
	}
	if c.SetReadingStatus != nil {
		d.ReadingStatus = *c.SetReadingStatus
	}
	if c.SetFavorite != nil {
		d.Favorite = *c.SetFavorite
	}
	return d, nil
}

func proposePaperEdits(ctx context.Context, t agentToolContext, raw json.RawMessage) ([]ActionProposalItem, error) {
	var req struct {
		Edits []struct {
			DocumentID *string `json:"documentId"`
			Reason     string  `json:"reason"`
			paperChanges
		} `json:"edits"`
	}
	if decodeProposalArgs(raw, &req) != nil || len(req.Edits) == 0 || len(req.Edits) > 20 {
		return nil, invalidProposalArgs
	}
	docIDs := make([]string, len(req.Edits))
	for i, edit := range req.Edits {
		docID, err := t.resolveDocumentID(edit.DocumentID)
		if err != nil {
			return nil, err
		}
		docIDs[i] = docID
	}
	tx, err := t.chat.server.Store.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	items := make([]ActionProposalItem, 0, len(req.Edits))
	for i, edit := range req.Edits {
		docID := docIDs[i]
		doc, err := liveProposalDocument(ctx, tx, docID)
		if err != nil {
			return nil, err
		}
		slices.Sort(doc.Related)
		if err = edit.normalize(); err != nil {
			return nil, err
		}
		if t.allowDocument != nil {
			for _, related := range slices.Concat(edit.AddRelatedIDs, edit.RemoveRelatedIDs) {
				if !t.allowDocument(related) {
					return nil, errUserDataDocument
				}
			}
		}
		next, err := edit.project(ctx, tx, doc)
		if t.allowDocument != nil && errors.Is(err, proposalProblem("invalid_relation")) {
			return nil, errUserDataDocument
		}
		if err != nil {
			return nil, err
		}
		before, after := map[string]any{}, map[string]any{}
		var fields []string
		change := func(key, label string, old, new any) {
			before[key], after[key] = old, new
			fields = append(fields, label)
		}
		if !slices.Equal(doc.Tags, next.Tags) {
			change("tags", "标签", doc.Tags, next.Tags)
		}
		if !slices.Equal(doc.Folders, next.Folders) {
			change("folders", "分类", doc.Folders, next.Folders)
		}
		if doc.Metadata.Remark != next.Metadata.Remark {
			change("remark", "备注", doc.Metadata.Remark, next.Metadata.Remark)
		} else {
			edit.SetRemark = nil
		}
		if doc.Metadata.Rating != next.Metadata.Rating {
			change("rating", "评分", doc.Metadata.Rating, next.Metadata.Rating)
		} else {
			edit.SetRating = nil
		}
		if doc.ReadingStatus != next.ReadingStatus {
			change("readingStatus", "阅读状态", doc.ReadingStatus, next.ReadingStatus)
		} else {
			edit.SetReadingStatus = nil
		}
		if doc.Favorite != next.Favorite {
			change("favorite", "收藏", doc.Favorite, next.Favorite)
		} else {
			edit.SetFavorite = nil
		}
		if !slices.Equal(doc.Related, next.Related) {
			beforeIDs, afterIDs := doc.Related, next.Related
			if t.allowDocument != nil {
				outside := func(id string) bool { return !t.allowDocument(id) }
				beforeIDs = slices.DeleteFunc(slices.Clone(beforeIDs), outside)
				afterIDs = slices.DeleteFunc(slices.Clone(afterIDs), outside)
			}
			change("related", "关联论文", beforeIDs, afterIDs)
		}
		if len(fields) == 0 {
			return nil, noProposalChange
		}
		// Persist only effective membership changes. A later confirmation cannot
		// replay an operation the user never saw in the preview.
		edit.AddTags, edit.RemoveTags = membershipDelta(doc.Tags, next.Tags)
		edit.AddFolders, edit.RemoveFolders = membershipDelta(doc.Folders, next.Folders)
		edit.AddRelatedIDs, edit.RemoveRelatedIDs = membershipDelta(doc.Related, next.Related)
		payload := paperEditPayload{edit.paperChanges, doc.Folders}
		items = append(items, proposalItem(proposalPaperEdits, docID, "修改《"+documentActivityLabel(doc.Title)+"》的"+strings.Join(fields, "、"), edit.Reason, payload, before, after))
	}
	return items, nil
}

func membershipDelta(before, after []string) (add, remove []string) {
	for _, v := range after {
		if !slices.Contains(before, v) {
			add = append(add, v)
		}
	}
	for _, v := range before {
		if !slices.Contains(after, v) {
			remove = append(remove, v)
		}
	}
	return
}
