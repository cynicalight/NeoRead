package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

var colorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func (s *Server) updateAnnotationNote(w http.ResponseWriter, r *http.Request) {
	var patch struct {
		Note     *string         `json:"note"`
		AnswerID *string         `json:"answerId"`
		Resolved *bool           `json:"resolved"`
		Color    *string         `json:"color"`
		Tags     json.RawMessage `json:"tags"`
		// Card replaces the whole note card; null clears it.
		Card json.RawMessage `json:"card"`
		// AppendAnswer adds a chat question and its answer to the end of the
		// note, once per answer.
		AppendAnswer *appendedAnswer `json:"appendAnswer"`
	}
	if !decode(w, r, &patch) {
		return
	}
	if patch.AppendAnswer != nil && (patch.Note != nil || patch.AnswerID != nil) {
		fail(w, 400, "追加回答时不能同时修改笔记")
		return
	}
	var card *string
	clearCard := string(patch.Card) == "null"
	if len(patch.Card) > 0 && !clearCard {
		normalized, ok := parseAnnotationCard(patch.Card)
		if !ok {
			fail(w, 400, "批注卡片位置无效")
			return
		}
		text := string(normalized)
		card = &text
	}
	if patch.Color != nil && !colorPattern.MatchString(*patch.Color) {
		fail(w, 400, "颜色须为 #rrggbb")
		return
	}
	var tags *string
	if len(patch.Tags) > 0 && string(patch.Tags) != "null" {
		normalized, err := normalizeTags(patch.Tags)
		if err != nil || len(normalized) > 10 {
			fail(w, 400, "批注标签最多 10 个，每个 1–40 个字符")
			return
		}
		b, _ := json.Marshal(normalized)
		text := string(b)
		tags = &text
	}
	fields := patch.Note != nil || patch.AnswerID != nil || patch.AppendAnswer != nil || patch.Resolved != nil || patch.Color != nil || tags != nil
	if !fields && card == nil && !clearCard {
		fail(w, 400, "缺少笔记内容")
		return
	}
	documentID := r.PathValue("id")
	if patch.AnswerID != nil && *patch.AnswerID != "" {
		var exists int
		if s.Store.DB.QueryRow("SELECT count(*) FROM messages WHERE id=? AND document_id=?", *patch.AnswerID, documentID).Scan(&exists); exists == 0 {
			fail(w, 400, "回答不存在")
			return
		}
	}
	// recordAnnotation holds annotationMu, so reading the note here and the
	// update below cannot interleave with another window's append.
	var answerIDs *string
	if patch.AppendAnswer != nil {
		note, ids, current, status, message := s.appendAnswerNote(documentID, r.PathValue("annotation"), *patch.AppendAnswer)
		switch {
		case status != 0:
			fail(w, status, message)
			return
		case current != "" && card == nil && !clearCard:
			// Already appended: a repeated click or another window.
			respond(w, 200, json.RawMessage(current))
			return
		case current == "":
			patch.Note, answerIDs = &note, &ids
		}
	}
	fields = patch.Note != nil || patch.AnswerID != nil || patch.Resolved != nil || patch.Color != nil || tags != nil
	// Update only the given fields in one statement. Concurrent underline merges
	// cannot be overwritten by a stale copy of the original location or quote.
	var body string
	tx, err := s.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		fail(w, 500, "笔记保存失败")
		return
	}
	defer tx.Rollback()
	if fields {
		err = tx.QueryRow(`UPDATE annotations SET body=json_set(body,
  '$.note',COALESCE(?,json_extract(body,'$.note')),
  '$.color',COALESCE(?,json_extract(body,'$.color')),
  '$.answerId',COALESCE(?,json_extract(body,'$.answerId'),''),
  '$.answerIds',json(COALESCE(?,json_extract(body,'$.answerIds'),'[]')),
  '$.resolved',json(CASE WHEN ? IS NULL THEN (CASE WHEN json_extract(body,'$.resolved') THEN 'true' ELSE 'false' END) WHEN ? THEN 'true' ELSE 'false' END),
  '$.tags',json(COALESCE(?,json_extract(body,'$.tags'),'[]')))
  WHERE id=? AND document_id=? RETURNING body`, patch.Note, patch.Color, patch.AnswerID, answerIDs, patch.Resolved, patch.Resolved, tags, r.PathValue("annotation"), documentID).Scan(&body)
	}
	if err == nil && (card != nil || clearCard) {
		err = tx.QueryRow(`UPDATE annotations SET body=CASE WHEN ? IS NULL THEN json_remove(body,'$.card') ELSE json_set(body,'$.card',json(?)) END
  WHERE id=? AND document_id=? RETURNING body`, card, card, r.PathValue("annotation"), documentID).Scan(&body)
	}
	if err == nil {
		err = tx.Commit()
	}
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "标注不存在，请重新选择原文")
		return
	}
	if err != nil {
		fail(w, 500, "笔记保存失败")
		return
	}
	respond(w, 200, json.RawMessage(body))
}

type appendedAnswer struct {
	// ID is the assistant message; Text is the question and answer to append.
	ID   string `json:"id"`
	Text string `json:"text"`
}

// appendAnswerNote returns the note with the answer appended and the updated
// answer list, or the current body when this answer was already appended.
// A non-zero status is the HTTP error to return with message.
func (s *Server) appendAnswerNote(documentID, annotationID string, answer appendedAnswer) (note, ids, current string, status int, message string) {
	text := strings.TrimSpace(answer.Text)
	if answer.ID == "" || text == "" {
		return "", "", "", 400, "缺少回答内容"
	}
	var exists int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM messages WHERE id=? AND document_id=? AND json_extract(body,'$.role')='assistant'", answer.ID, documentID).Scan(&exists); err != nil {
		return "", "", "", 500, "无法读取回答"
	} else if exists == 0 {
		return "", "", "", 400, "回答不存在"
	}
	var body string
	if err := s.Store.DB.QueryRow("SELECT body FROM annotations WHERE id=? AND document_id=?", annotationID, documentID).Scan(&body); errors.Is(err, sql.ErrNoRows) {
		return "", "", "", 404, "标注不存在，请重新选择原文"
	} else if err != nil {
		return "", "", "", 500, "无法读取批注"
	}
	var a Annotation
	if err := json.Unmarshal([]byte(body), &a); err != nil {
		return "", "", "", 500, "无法读取批注"
	}
	// Questions keep their own text; bookmarks have no note.
	if a.Kind == "question" || a.Kind == "bookmark" {
		return "", "", "", 400, "这条标注不能追加回答"
	}
	// The record counts only while the note still holds the text: an edit
	// saved over it, or a sync conflict resolved to the other side, may have
	// dropped it, and then it can be appended again.
	recorded := slices.Contains(a.AnswerIDs, answer.ID)
	if recorded && strings.Contains(a.Note, text) {
		return "", "", body, 0, ""
	}
	note = text
	if previous := strings.TrimRight(a.Note, " \t\r\n"); strings.TrimSpace(previous) != "" {
		note = previous + "\n\n" + text
	}
	answers := slices.Clone(a.AnswerIDs)
	if !recorded {
		answers = append(answers, answer.ID)
	}
	encoded, _ := json.Marshal(answers)
	return note, string(encoded), "", 0, ""
}

type documentNote struct {
	Body      string `json:"body"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

// The paper note is one free-form note per document, beside its annotations.
func (s *Store) readDocumentNote(ctx context.Context, documentID string) (documentNote, error) {
	var note documentNote
	err := s.DB.QueryRowContext(ctx, "SELECT body,updated_at FROM document_notes WHERE document_id=?", documentID).Scan(&note.Body, &note.UpdatedAt)
	if err == sql.ErrNoRows {
		err = nil
	}
	return note, err
}

func (s *Server) documentNote(w http.ResponseWriter, r *http.Request) {
	note, err := s.Store.readDocumentNote(r.Context(), r.PathValue("id"))
	if err != nil {
		fail(w, 500, "无法读取笔记")
		return
	}
	respond(w, 200, note)
}
func (s *Server) saveDocumentNote(w http.ResponseWriter, r *http.Request) {
	var input struct {
		documentNote
		ExpectedUpdatedAt *string `json:"expectedUpdatedAt"`
	}
	if !decode(w, r, &input) {
		return
	}
	note := input.documentNote
	if utf8.RuneCountInString(note.Body) > 100000 {
		fail(w, 400, "笔记最多 100000 个字符")
		return
	}
	if _, err := s.Store.Document(r.PathValue("id")); err != nil {
		fail(w, 404, "文档不存在")
		return
	}
	note.UpdatedAt = now()
	// Check and write in a single statement. Even a cleared note has a row.
	id := r.PathValue("id")
	var result sql.Result
	var err error
	switch expected := input.ExpectedUpdatedAt; {
	case expected == nil:
		result, err = s.Store.DB.Exec("INSERT INTO document_notes VALUES(?,?,?) ON CONFLICT(document_id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at", id, note.Body, note.UpdatedAt)
	case *expected == "":
		result, err = s.Store.DB.Exec("INSERT INTO document_notes VALUES(?,?,?) ON CONFLICT(document_id) DO NOTHING", id, note.Body, note.UpdatedAt)
	default:
		result, err = s.Store.DB.Exec("UPDATE document_notes SET body=?,updated_at=? WHERE document_id=? AND updated_at=?", note.Body, note.UpdatedAt, id, *expected)
	}
	if err != nil {
		fail(w, 500, "笔记保存失败")
		return
	}
	if rows, err := result.RowsAffected(); err != nil {
		fail(w, 500, "笔记保存失败")
		return
	} else if rows == 0 {
		fail(w, 409, "论文笔记已更新，请重新读取")
		return
	}
	respond(w, 200, note)
}
