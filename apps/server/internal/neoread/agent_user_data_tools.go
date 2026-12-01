package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"unicode/utf8"
)

const paperDocumentProperty = `"documentId":{"type":"string","description":"Defaults to the current document."}`
const paperDocumentSchema = `{"type":"object","properties":{` + paperDocumentProperty + `},"additionalProperties":false}`
const paperAnnotationSchema = `{"type":"object","properties":{` + paperDocumentProperty + `,"kind":{"type":"string","enum":["highlight","underline","note","question","bookmark"]},"onlyOpenQuestions":{"type":"boolean"},"limit":{"type":"integer","minimum":1,"maximum":200,"default":50}},"additionalProperties":false}`

var userDataReadTools = agentToolRegistry{
	userDataTool("get_paper_metadata", "查看论文信息", "Read bibliographic details, library metadata, related IDs and overview status.", paperDocumentSchema, getPaperMetadata),
	userDataTool("get_paper_note", "读取论文笔记", "Read the reader's paper note as Markdown.", paperDocumentSchema, getPaperNote),
	userDataTool("list_annotations", "查看论文批注", "List annotations, optionally filtering by kind or unanswered, unresolved questions.", paperAnnotationSchema, listPaperAnnotations),
	userDataTool("list_related_papers", "查看关联论文", "List papers the reader linked to this document, with bibliographic and library summaries.", paperDocumentSchema, listRelatedPapers),
}

var errUserDataArguments = errors.New("invalid user data arguments")
var errUserDataDocument = errors.New("document outside chat scope")

type userDataArguments struct {
	allowRelated      func(string) bool
	documentID        *string
	kind              string
	onlyOpenQuestions bool
	limit             int
}

func parseUserDataArguments(raw json.RawMessage, annotations bool) (userDataArguments, error) {
	q := userDataArguments{limit: 50}
	var values map[string]json.RawMessage
	if strictToolArguments(raw, &values) != nil {
		return q, errUserDataArguments
	}
	fields := map[string]any{"documentId": &q.documentID}
	if annotations {
		fields["kind"] = &q.kind
		fields["onlyOpenQuestions"] = &q.onlyOpenQuestions
		fields["limit"] = &q.limit
	}
	for key, value := range values {
		field, ok := fields[key]
		if !ok || string(value) == "null" || json.Unmarshal(value, field) != nil {
			return q, errUserDataArguments
		}
	}
	if _, specified := values["kind"]; specified {
		switch q.kind {
		case "highlight", "underline", "note", "question", "bookmark":
		default:
			return q, errUserDataArguments
		}
	}
	if q.limit < 1 || q.limit > 200 {
		return q, errUserDataArguments
	}
	return q, nil
}

func (t agentToolContext) resolveDocumentID(requested *string) (string, error) {
	if t.chat == nil {
		return "", errUserDataDocument
	}
	docID := t.chat.DocumentID
	if requested != nil {
		docID = *requested
	}
	if docID == "" {
		return "", errUserDataDocument
	}
	if t.allowDocument != nil {
		if !t.allowDocument(docID) {
			return "", errUserDataDocument
		}
	} else if docID != t.chat.DocumentID {
		return "", errUserDataDocument
	}
	return docID, nil
}

type userDataReader func(context.Context, *Server, string, userDataArguments) (map[string]any, error)

func (t agentToolContext) readUserData(ctx context.Context, name string, raw json.RawMessage, read userDataReader) (map[string]any, error) {
	args, err := parseUserDataArguments(raw, name == "list_annotations")
	if err != nil {
		return nil, err
	}
	docID, err := t.resolveDocumentID(args.documentID)
	if err != nil {
		return nil, err
	}
	s := t.chat.server
	if s == nil {
		return nil, errors.New("chat store unavailable")
	}
	var live bool
	err = s.Store.DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM documents WHERE id=? AND deleted_at='')", docID).Scan(&live)
	if err == nil && !live {
		return nil, errUserDataDocument
	}
	if err != nil {
		return nil, err
	}
	args.allowRelated = t.allowDocument
	result, err := read(ctx, s, docID, args)
	if err != nil {
		return nil, err
	}
	result["documentId"] = docID
	return result, nil
}

func userDataTool(name, title, description, schema string, read userDataReader) agentToolSpec {
	return readOnlyTool(toolGroupUserDataRead, name, title, description, schema, func(ctx context.Context, t agentToolContext, args json.RawMessage) (map[string]any, error) {
		return t.readUserData(ctx, name, args, read)
	})
}

func readOnlyTool(group agentToolGroup, name, title, description, schema string, read func(context.Context, agentToolContext, json.RawMessage) (map[string]any, error)) agentToolSpec {
	return agentToolSpec{
		Name: name, Description: description, Schema: json.RawMessage(schema),
		Group: group, SupportsDocumentID: group == toolGroupUserDataRead, SideEffectFree: true,
		execute: func(ctx context.Context, t agentToolContext, args json.RawMessage) (json.RawMessage, error) {
			v := ToolActivity{ID: id(), Kind: "tool", Tool: name, Title: title, Status: "running"}
			if err := t.chat.recordTool(v); err != nil {
				return nil, err
			}
			result, err := read(ctx, t, args)
			v.Status = "completed"
			if err != nil {
				v.Status = "failed"
				switch {
				case errors.Is(err, errUserDataArguments):
					result = map[string]any{"error": "invalid_arguments", "message": "Check the tool's argument schema."}
				case errors.Is(err, errUserDataDocument):
					result = map[string]any{"error": "invalid_document", "message": "Document unavailable within this chat."}
				default:
					if ctx.Err() == nil {
						slog.WarnContext(ctx, "document.tool.failed", "requestId", requestID(ctx), "tool", name, "errorCode", errorKind(err))
					}
					result = map[string]any{"error": "tool_failed", "message": "User data could not be read. Use other available evidence."}
				}
			}
			if ctx.Err() != nil {
				v.Status = "cancelled"
			}
			if err := t.chat.recordTool(v); err != nil {
				return nil, err
			}
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			result["untrusted"] = true
			return json.Marshal(result)
		},
	}
}

// Relations are symmetric; trashed papers keep their links until permanently deleted.
const liveRelatedPapers = ` FROM documents WHERE deleted_at='' AND id IN (
	SELECT b FROM document_relations WHERE a=?1 UNION ALL SELECT a FROM document_relations WHERE b=?1
) ORDER BY id`

func paperSummary(doc Document) map[string]any {
	year, _, _ := strings.Cut(doc.Metadata.Date, "-")
	return map[string]any{
		"documentId": doc.ID, "title": doc.Title, "translatedTitle": doc.Metadata.TranslatedTitle,
		"year": year, "venue": doc.Metadata.Venue, "tags": doc.Tags, "folders": doc.Folders,
		"readingStatus": doc.ReadingStatus, "remark": doc.Metadata.Remark,
	}
}

func getPaperMetadata(ctx context.Context, s *Server, docID string, q userDataArguments) (map[string]any, error) {
	doc, err := s.Store.documentContext(ctx, docID)
	if errors.Is(err, sql.ErrNoRows) || doc.DeletedAt != "" {
		return nil, errUserDataDocument
	}
	if err != nil {
		return nil, err
	}
	var related string
	err = s.Store.DB.QueryRowContext(ctx, `SELECT json_group_array(id) FROM (SELECT id`+liveRelatedPapers+`)`, doc.ID).Scan(&related)
	if err != nil {
		return nil, err
	}
	var ids []string
	if err = json.Unmarshal([]byte(related), &ids); err != nil {
		return nil, err
	}
	if q.allowRelated != nil {
		ids = slices.DeleteFunc(ids, func(id string) bool { return !q.allowRelated(id) })
	}
	overview, err := s.overviewForDocument(ctx, doc, false)
	if err != nil {
		return nil, err
	}
	result := paperSummary(doc)
	result["author"], result["doi"], result["arxiv"] = doc.Author, doc.Metadata.DOI, doc.Metadata.ArXiv
	result["favorite"], result["rating"] = doc.Favorite, doc.Metadata.Rating
	result["related"], result["overviewStatus"] = ids, overview.Status
	return result, nil
}

func getPaperNote(ctx context.Context, s *Server, docID string, _ userDataArguments) (map[string]any, error) {
	note, err := readDocumentNote(ctx, s.Store.DB, docID)
	if err != nil {
		return nil, err
	}
	return map[string]any{"body": note.Body, "updatedAt": note.UpdatedAt, "charCount": utf8.RuneCountInString(note.Body)}, nil
}

func listPaperAnnotations(ctx context.Context, s *Server, docID string, q userDataArguments) (map[string]any, error) {
	// Count the filtered set in the same snapshot as the limited page.
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT a.body, page.total FROM (
		SELECT rowid, count(*) OVER () AS total FROM annotations WHERE document_id=? AND (?='' OR json_extract(body,'$.kind')=?)
		AND (NOT ? OR (json_extract(body,'$.kind')='question' AND NOT coalesce(json_extract(body,'$.resolved'),0) AND coalesce(json_extract(body,'$.answerId'),'')=''))
		ORDER BY rowid LIMIT ?
	) AS page JOIN annotations a ON a.rowid=page.rowid ORDER BY page.rowid`, docID, q.kind, q.kind, q.onlyOpenQuestions, q.limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	total := 0
	items := []map[string]any{}
	for rows.Next() {
		var body []byte
		if err := rows.Scan(&body, &total); err != nil {
			return nil, err
		}
		var a struct {
			Annotation
			UpdatedAt string `json:"updatedAt"`
		}
		if err := json.Unmarshal(body, &a); err != nil {
			return nil, err
		}
		if a.Tags == nil {
			a.Tags = []string{}
		}
		items = append(items, map[string]any{
			"id": a.ID, "kind": a.Kind, "quote": a.Quote, "note": a.Note, "tags": a.Tags,
			"resolved": a.Resolved, "answerId": a.AnswerID, "location": compactDocumentLocation(a.Location),
			"createdAt": a.CreatedAt, "updatedAt": a.UpdatedAt,
		})
	}
	return map[string]any{"total": total, "truncated": total > len(items), "items": items}, rows.Err()
}

func listRelatedPapers(ctx context.Context, s *Server, docID string, q userDataArguments) (map[string]any, error) {
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT id,title,metadata,tags,folders,reading_status"+liveRelatedPapers, docID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var d Document
		var metadata, tags, folders []byte
		if err := rows.Scan(&d.ID, &d.Title, &metadata, &tags, &folders, &d.ReadingStatus); err != nil {
			return nil, err
		}
		if q.allowRelated != nil && !q.allowRelated(d.ID) {
			continue
		}
		if err := json.Unmarshal(metadata, &d.Metadata); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(tags, &d.Tags); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(folders, &d.Folders); err != nil {
			return nil, err
		}
		item := paperSummary(d)
		item["remark"] = documentExcerpt(d.Metadata.Remark, 400)
		items = append(items, item)
	}
	return map[string]any{"items": items}, rows.Err()
}
