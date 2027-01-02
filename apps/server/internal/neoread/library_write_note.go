package neoread

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

// A JSON-escaped non-BMP character can occupy two \uXXXX sequences.
const libraryWriteNoteArgumentMaxBytes = 100000*12 + defaultToolArgumentMaxBytes

var libraryWriteNoteTool = libraryWriteSpec{
	description: "append: require document and body (only the new Markdown paragraph); creates the paper note if absent. replace: require document, body (complete Markdown) and expectedRevision (revision from the final read page). Read all pages first. Preserve unrelated text and images. Only replace on explicit request. Result must be nonblank and at most 100000 characters.",
	properties:  json.RawMessage(`{"body":{"type":"string","minLength":1,"maxLength":100000},"expectedRevision":{"type":"string","description":"Required for replace. Copy revision from the final read page."}}`),
}

// Include the document ID and exact Markdown, including significant trailing spaces.
func libraryNoteRevision(documentID, body string) string {
	h := sha256.New()
	h.Write([]byte(documentID))
	h.Write([]byte{0})
	h.Write([]byte(body))
	return hex.EncodeToString(h.Sum(nil))
}

func (c *chatInput) libraryWriteNote(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (any, error) {
	var in struct {
		DocumentID       string `json:"document"`
		Action           string `json:"action"`
		Body             string `json:"body"`
		ExpectedRevision string `json:"expectedRevision"`
	}
	if strictToolArgumentsWithin(raw, &in, toolArgumentMaxBytes("library_note")) != nil || strings.TrimSpace(in.DocumentID) == "" ||
		(in.Action != "append" && in.Action != "replace") || strings.TrimSpace(in.Body) == "" {
		return nil, invalidLibraryArgs("invalid_write_note_arguments", "请提供完整文档 ID、写入方式和非空笔记正文。")
	}
	if in.Action == "replace" && in.ExpectedRevision == "" {
		return nil, invalidLibraryArgs("missing_note_revision", "替换前请用 library_note 读完笔记，并提供最后一页的 revision 作为 expectedRevision。")
	}
	d, err := c.libraryWriteDocument(in.DocumentID)
	if err != nil {
		return nil, err
	}
	report.document(d)
	report.add("action", in.Action)

	// Check scope and revision against the same snapshot we modify.
	failed := libraryFailure("write_note", "paper_note_write_failed", "无法保存论文笔记。")
	tx, err := c.server.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, failed
	}
	defer tx.Rollback()
	var previous, updatedAt string
	err = tx.QueryRowContext(ctx, `SELECT coalesce(n.body,''),coalesce(n.updated_at,'')
		FROM documents d LEFT JOIN document_notes n ON n.document_id=d.id
		WHERE d.id=? AND d.library=? AND d.deleted_at=''`, d.ID, d.Library).Scan(&previous, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, libraryDocumentNotFound()
	}
	if err != nil {
		return nil, failed
	}
	if in.ExpectedRevision != "" && in.ExpectedRevision != libraryNoteRevision(d.ID, previous) {
		return nil, libraryFailure("write_note", "note_revision_conflict", "笔记版本已变化，未写入。请用 library_note 重新读取后再编辑。")
	}
	body := in.Body
	if in.Action == "append" && previous != "" {
		body = previous + "\n\n" + body
	}
	characters := utf8.RuneCountInString(body)
	if characters > 100000 {
		return nil, invalidLibraryArgs("note_too_long", "写入后的笔记最多 100000 个字符。")
	}
	changed := body != previous
	if changed {
		updatedAt = now()
		_, err = tx.ExecContext(ctx, `INSERT INTO document_notes(document_id,body,updated_at) VALUES(?,?,?)
			ON CONFLICT(document_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at`, d.ID, body, updatedAt)
		if err != nil || tx.Commit() != nil {
			return nil, failed
		}
		report.detail = "已保存论文笔记。"
	} else {
		report.detail = "论文笔记内容未变。"
	}
	return map[string]any{"documentId": d.ID, "action": in.Action, "changed": changed, "characters": characters, "updatedAt": updatedAt}, nil
}
