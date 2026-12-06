package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"unicode/utf8"
)

// Index inside the message INSERT transaction on every assistant save path,
// including document-agent answers and checkpoint continuations.
func (s *Store) installChatProposalIndex() error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var installed, upgraded bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='chat_proposals'), EXISTS(SELECT 1 FROM pragma_table_info('chat_proposals') WHERE name='library_message_id')").Scan(&installed, &upgraded); err != nil || upgraded {
		return err
	}
	if installed {
		if _, err = tx.Exec(`DROP TRIGGER index_assistant_proposals; ALTER TABLE chat_proposals RENAME TO old_chat_proposals; DROP INDEX chat_proposals_message;`); err != nil {
			return err
		}
	}
	_, err = tx.Exec(`CREATE TABLE chat_proposals(id TEXT PRIMARY KEY,message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,library_message_id TEXT REFERENCES library_chat_messages(id) ON DELETE CASCADE,document_id TEXT,created_at TEXT NOT NULL,CHECK((message_id IS NULL) <> (library_message_id IS NULL)));
 CREATE INDEX chat_proposals_message ON chat_proposals(message_id);
 CREATE INDEX chat_proposals_library_message ON chat_proposals(library_message_id);`)
	if err != nil {
		return err
	}
	if installed {
		_, err = tx.Exec(`INSERT INTO chat_proposals(id,message_id,document_id,created_at) SELECT id,message_id,document_id,created_at FROM old_chat_proposals; DROP TABLE old_chat_proposals`)
	} else {
		_, err = tx.Exec(`INSERT INTO chat_proposals(id,message_id,document_id,created_at) SELECT p.value->>'$.id',m.id,m.document_id,p.value->>'$.createdAt' FROM messages m,json_each(m.body,'$.proposals') p WHERE m.body->>'$.role'='assistant' AND p.type='object' AND (p.value->>'$.id')<>'' AND (p.value->>'$.createdAt')<>'' GROUP BY p.value->>'$.id' HAVING count(*)=1`)
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(`CREATE TRIGGER index_assistant_proposals AFTER INSERT ON messages WHEN NEW.body->>'$.role'='assistant' AND json_type(NEW.body,'$.proposals')='array'
 BEGIN INSERT INTO chat_proposals(id,message_id,document_id,created_at) SELECT value->>'$.id',NEW.id,NEW.document_id,value->>'$.createdAt' FROM json_each(NEW.body,'$.proposals'); END;
 CREATE TRIGGER IF NOT EXISTS index_library_proposals AFTER INSERT ON library_chat_messages WHEN NEW.body->>'$.role'='assistant' AND json_type(NEW.body,'$.proposals')='array'
 BEGIN INSERT INTO chat_proposals(id,library_message_id,created_at) SELECT value->>'$.id',NEW.id,value->>'$.createdAt' FROM json_each(NEW.body,'$.proposals'); END;`)
	if err != nil {
		return err
	}
	return tx.Commit()
}

type savedProposal struct {
	ActionProposal
	library   bool
	messageID string
	index     int
}

func loadChatProposal(ctx context.Context, tx *sql.Tx, proposalID string) (savedProposal, error) {
	var p savedProposal
	var raw []byte
	err := tx.QueryRowContext(ctx, `SELECT cp.library_message_id IS NOT NULL,coalesce(m.id,l.id),j.key,j.value FROM chat_proposals cp
 LEFT JOIN messages m ON m.id=cp.message_id LEFT JOIN library_chat_messages l ON l.id=cp.library_message_id,
 json_each(coalesce(m.body,l.body),'$.proposals') j WHERE cp.id=? AND coalesce(m.body,l.body)->>'$.role'='assistant' AND j.value->>'$.id'=cp.id`, proposalID).Scan(&p.library, &p.messageID, &p.index, &raw)
	if err == nil {
		err = json.Unmarshal(raw, &p.ActionProposal)
	}
	if err == nil && (!p.valid() || len(p.Items) == 0) {
		return p, errors.New("invalid saved proposal")
	}
	return p, err
}

func (p *savedProposal) save(ctx context.Context, tx *sql.Tx) error {
	table := "messages"
	if p.library {
		table = "library_chat_messages"
	}
	_, err := tx.ExecContext(ctx, "UPDATE "+table+" SET body=json_set(body,?,json(?)) WHERE id=?", fmt.Sprintf("$.proposals[%d]", p.index), jsonText(p.ActionProposal), p.messageID)
	return err
}

type proposalSelection struct {
	SelectedItemIDs    []string `json:"selectedItemIds"`
	ForceNoteOverwrite bool     `json:"forceNoteOverwrite"`
}

type updatedProposalNote struct {
	DocumentID string `json:"documentId"`
	documentNote
}
type proposalChanges struct {
	UpdatedDocuments   []Document            `json:"updatedDocuments"`
	UpdatedNotes       []updatedProposalNote `json:"updatedNotes"`
	UpdatedAnnotations []Annotation          `json:"updatedAnnotations"`
}
type applyProposalResult struct {
	Proposal ActionProposal `json:"proposal"`
	proposalChanges
}

func (s *Server) dismissChatProposal(w http.ResponseWriter, r *http.Request) {
	s.confirmProposal(w, r, true)
}
func (s *Server) applyChatProposal(w http.ResponseWriter, r *http.Request) {
	s.confirmProposal(w, r, false)
}

func (s *Server) confirmProposal(w http.ResponseWriter, r *http.Request, dismiss bool) {
	ctx := r.Context()
	event := "chat.proposal.apply"
	if dismiss {
		event = "chat.proposal.dismiss"
	}
	outcome := "storage_error"
	kind := ActionProposalKind("")
	var applied, failed, skipped int
	defer func() {
		level := slog.LevelInfo
		if outcome == "storage_error" {
			level = slog.LevelError
		}
		s.diagnosticEvent(level, event, "requestId", requestID(ctx), "kind", kind, "outcome", outcome, "applied", applied, "failed", failed, "skipped", skipped)
	}()
	var selection proposalSelection
	if !dismiss {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if err != nil || len(raw) > 0 && decodeProposalArgs(raw, &selection) != nil {
			outcome = "invalid_request"
			fail(w, 400, "提案确认参数无效")
			return
		}
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		fail(w, 500, "无法打开提案")
		return
	}
	defer tx.Rollback()
	p, err := loadChatProposal(ctx, tx, r.PathValue("proposalId"))
	if errors.Is(err, sql.ErrNoRows) {
		outcome = "not_found"
		fail(w, 404, "提案不存在")
		return
	}
	if err != nil {
		fail(w, 500, "无法读取提案")
		return
	}
	kind = p.Kind
	hasRemaining := slices.ContainsFunc(p.Items, func(item ActionProposalItem) bool {
		return item.Status == "" || item.Status == proposalItemPending || item.Status == proposalItemFailed
	})
	if p.Status == proposalApplied || p.Status == proposalDismissed || dismiss && p.Status == proposalPartial && !hasRemaining {
		outcome = "status_conflict"
		fail(w, 409, "提案已处理")
		return
	}
	result := applyProposalResult{proposalChanges: proposalChanges{[]Document{}, []updatedProposalNote{}, []Annotation{}}}
	if dismiss {
		p.Status = proposalDismissed
	} else {
		err = s.applySelectedItems(ctx, tx, &p, selection, &result.proposalChanges)
		if errors.Is(err, invalidProposalArgs) {
			outcome = "invalid_selection"
			fail(w, 400, "勾选的提案项目无效")
			return
		}
		if err != nil {
			fail(w, 500, "无法执行提案")
			return
		}
	}
	if err = p.save(ctx, tx); err != nil || tx.Commit() != nil {
		fail(w, 500, "无法保存提案")
		return
	}
	outcome = string(p.Status)
	for _, item := range p.Items {
		switch item.Status {
		case proposalItemApplied:
			applied++
		case proposalItemFailed:
			failed++
		case proposalItemSkipped:
			skipped++
		}
	}
	if dismiss {
		respond(w, 200, map[string]ActionProposal{"proposal": p.ActionProposal})
		return
	}
	result.Proposal = p.ActionProposal
	if len(result.UpdatedAnnotations) > 0 {
		s.annotationMu.Lock()
		for _, doc := range result.UpdatedDocuments {
			s.publishAnnotationChange(doc.ID)
		}
		s.annotationMu.Unlock()
	}
	respond(w, 200, result)
}

func (s *Server) applySelectedItems(ctx context.Context, tx *sql.Tx, p *savedProposal, req proposalSelection, changes *proposalChanges) error {
	selected := map[string]bool{}
	for _, id := range req.SelectedItemIDs {
		if selected[id] || !slices.ContainsFunc(p.Items, func(i ActionProposalItem) bool { return i.ID == id }) {
			return invalidProposalArgs
		}
		selected[id] = true
	}
	var order []string
	groups := map[string][]int{}
	for i := range p.Items {
		item := &p.Items[i]
		if item.Status == proposalItemApplied {
			continue
		}
		if req.SelectedItemIDs != nil {
			if !selected[item.ID] {
				if item.Status == "" || item.Status == proposalItemPending {
					item.Status = proposalItemSkipped
				}
				continue
			}
		} else if item.Status != "" && item.Status != proposalItemPending && !(req.ForceNoteOverwrite && item.Kind == proposalNoteUpdate && item.Error == "note_conflict") {
			continue
		}
		item.Current = nil
		if groups[item.DocumentID] == nil {
			order = append(order, item.DocumentID)
		}
		groups[item.DocumentID] = append(groups[item.DocumentID], i)
	}
	changedDocs := map[string]bool{}
	appliedNow := false
	for _, docID := range order {
		// The savepoint rolls back every item for this document together. The
		// outer transaction couples successful changes to the transcript state.
		if _, err := tx.ExecContext(ctx, "SAVEPOINT proposal_document"); err != nil {
			return err
		}
		doc, err := liveProposalDocument(ctx, tx, docID)
		var batch proposalChanges
		var touched []string
		if err == nil {
			for _, i := range groups[docID] {
				item := &p.Items[i]
				if item.Kind != p.Kind {
					err = invalidProposalArgs
					break
				}
				var ids []string
				ids, err = s.applyProposalItem(ctx, tx, doc, p.messageID, item, req.ForceNoteOverwrite, &batch)
				if err != nil {
					break
				}
				touched = append(touched, ids...)
			}
		}
		if err != nil {
			var problem proposalProblem
			code := ""
			switch {
			case errors.As(err, &problem):
				code = string(problem)
			case errors.Is(err, errNoteConflict):
				code = "note_conflict"
			case errors.Is(err, errUserDataDocument):
				code = "invalid_document"
			default:
				code = "apply_failed"
			}
			if _, err = tx.ExecContext(ctx, "ROLLBACK TO proposal_document"); err != nil {
				return err
			}
			for _, i := range groups[docID] {
				p.Items[i].Status, p.Items[i].Error = proposalItemFailed, code
			}
		} else {
			for _, i := range groups[docID] {
				p.Items[i].Status, p.Items[i].Error = proposalItemApplied, ""
			}
			for _, id := range touched {
				changedDocs[id] = true
			}
			changes.UpdatedNotes = append(changes.UpdatedNotes, batch.UpdatedNotes...)
			changes.UpdatedAnnotations = append(changes.UpdatedAnnotations, batch.UpdatedAnnotations...)
			appliedNow = true
		}
		if _, err = tx.ExecContext(ctx, "RELEASE proposal_document"); err != nil {
			return err
		}
	}
	for _, id := range slices.Sorted(maps.Keys(changedDocs)) {
		doc, err := liveProposalDocument(ctx, tx, id)
		if err != nil {
			return err
		}
		changes.UpdatedDocuments = append(changes.UpdatedDocuments, doc)
	}
	if appliedNow {
		p.AppliedAt = now()
	}
	total := 0
	for _, item := range p.Items {
		if item.Status == proposalItemApplied {
			total++
		}
	}
	switch {
	case total == len(p.Items):
		p.Status = proposalApplied
	case total > 0:
		p.Status = proposalPartial
	default:
		p.Status = proposalPending
	}
	return nil
}

func (s *Server) applyProposalItem(ctx context.Context, tx *sql.Tx, base Document, messageID string, item *ActionProposalItem, force bool, changes *proposalChanges) ([]string, error) {
	switch item.Kind {
	case proposalPaperEdits:
		var edit paperEditPayload
		if json.Unmarshal(item.Payload, &edit) != nil || edit.ExpectedFolders == nil {
			return nil, invalidProposalArgs
		}
		// All items for one document saw the same state when previewed. Compare
		// against the group's initial document, then project on its latest state.
		item.Current = edit.scalarConflicts(item.Before, base)
		if (len(edit.AddFolders) > 0 || len(edit.RemoveFolders) > 0) && !slices.Equal(base.Folders, edit.ExpectedFolders) {
			item.Current["folders"] = base.Folders
			if len(item.Current) == 1 {
				return nil, proposalProblem("folders_conflict")
			}
		}
		if len(item.Current) > 0 {
			return nil, proposalProblem("paper_conflict")
		}
		doc, err := liveProposalDocument(ctx, tx, base.ID)
		if err != nil {
			return nil, err
		}
		if err = edit.normalize(); err != nil {
			return nil, err
		}
		updated, err := edit.project(ctx, tx, doc)
		if err != nil {
			return nil, err
		}
		var metadata any
		if edit.SetRemark != nil || edit.SetRating != nil {
			metadata = jsonText(updated.Metadata)
		}
		_, err = tx.ExecContext(ctx, "UPDATE documents SET tags=?,folders=?,reading_status=?,favorite=?,metadata=coalesce(?,metadata) WHERE id=?", jsonText(updated.Tags), jsonText(updated.Folders), updated.ReadingStatus, updated.Favorite, metadata, doc.ID)
		if err != nil {
			return nil, err
		}
		for _, other := range edit.RemoveRelatedIDs {
			a, b := relationPair(doc.ID, other)
			if _, err = tx.ExecContext(ctx, "DELETE FROM document_relations WHERE a=? AND b=?", a, b); err != nil {
				return nil, err
			}
		}
		for _, other := range edit.AddRelatedIDs {
			a, b := relationPair(doc.ID, other)
			if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO document_relations VALUES(?,?,?)", a, b, now()); err != nil {
				return nil, err
			}
		}
		return slices.Concat([]string{doc.ID}, edit.AddRelatedIDs, edit.RemoveRelatedIDs), nil
	case proposalNoteUpdate:
		// Missing legacy payload fields must never become an empty overwrite.
		var payload struct {
			AfterBody     *string `json:"afterBody"`
			BaseUpdatedAt *string `json:"baseUpdatedAt"`
		}
		if json.Unmarshal(item.Payload, &payload) != nil || payload.AfterBody == nil || payload.BaseUpdatedAt == nil || utf8.RuneCountInString(*payload.AfterBody) > maxPaperNoteRunes {
			return nil, invalidProposalArgs
		}
		expected := payload.BaseUpdatedAt
		if force {
			expected = nil
		}
		note, err := writeDocumentNote(ctx, tx, base.ID, *payload.AfterBody, expected)
		if err != nil {
			return nil, err
		}
		changes.UpdatedNotes = append(changes.UpdatedNotes, updatedProposalNote{base.ID, note})
		return nil, nil
	case proposalAnnotation:
		var payload annotationProposalPayload
		if json.Unmarshal(item.Payload, &payload) != nil {
			return nil, invalidProposalArgs
		}
		a, err := s.applyProposalAnnotation(ctx, tx, base, payload, item, messageID)
		if err != nil {
			return nil, err
		}
		changes.UpdatedAnnotations = append(changes.UpdatedAnnotations, a)
		return []string{base.ID}, nil
	}
	return nil, invalidProposalArgs
}

func (s *Server) applyProposalAnnotation(ctx context.Context, tx *sql.Tx, doc Document, p annotationProposalPayload, item *ActionProposalItem, messageID string) (Annotation, error) {
	switch p.Action {
	case "create":
		a := p.Annotation
		if a == nil || a.ID == "" || a.DocumentID != doc.ID || !validLocation(a.Location, doc.Type) || a.Quote == "" || p.BlockID == "" {
			return Annotation{}, invalidProposalArgs
		}
		// A saved anchor is valid only while the indexed revision and original
		// file fingerprint still match the evidence the user previewed.
		fingerprint, err := s.corpusFingerprint(doc)
		if err != nil {
			return Annotation{}, unverifiedAnchor
		}
		var current bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM document_corpora WHERE document_id=? AND revision=? AND fingerprint=?)", doc.ID, p.Revision, fingerprint).Scan(&current); err != nil {
			return Annotation{}, err
		}
		if !current {
			return Annotation{}, unverifiedAnchor
		}
		a.CreatedAt = now()
		_, err = tx.ExecContext(ctx, "INSERT INTO annotations(id,document_id,body) VALUES(?,?,?)", a.ID, doc.ID, jsonText(a))
		return *a, err
	case "answer_question":
		a, err := readQuestion(ctx, tx, doc.ID, p.AnnotationID)
		if err != nil {
			return a, err
		}
		var before Annotation
		if json.Unmarshal(item.Before, &before) != nil || before.Kind != "question" || before.ID != p.AnnotationID {
			return a, proposalProblem("question_conflict")
		}
		// A saved preview can explicitly include an unchanged note or resolution.
		// Leave those fields alone when applying the actual previewed changes.
		changeNote := p.Note != nil && *p.Note != before.Note
		changeResolved := p.Resolved != nil && *p.Resolved != before.Resolved
		current := map[string]any{}
		if changeNote && a.Note != before.Note {
			current["note"] = a.Note
		}
		if changeResolved && a.Resolved != before.Resolved {
			current["resolved"] = a.Resolved
		}
		if p.BindAnswer && a.AnswerID != before.AnswerID {
			current["answerId"] = a.AnswerID
		}
		if len(current) > 0 {
			item.Current = current
			return a, proposalProblem("question_conflict")
		}
		if changeNote {
			a.Note = *p.Note
		}
		if changeResolved {
			a.Resolved = *p.Resolved
		}
		if p.BindAnswer {
			a.AnswerID = messageID
		}
		_, err = tx.ExecContext(ctx, "UPDATE annotations SET body=json_set(body,'$.note',?,'$.resolved',json(?),'$.answerId',?) WHERE id=? AND document_id=?", a.Note, jsonText(a.Resolved), a.AnswerID, p.AnnotationID, doc.ID)
		return a, err
	default:
		return Annotation{}, invalidProposalArgs
	}
}
