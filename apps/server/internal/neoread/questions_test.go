package neoread

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestQuestionAnnotationsTrackAnswers(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	w := request(t, s, "POST", "/api/documents/"+d.ID+"/annotations", strings.NewReader(`{"kind":"question","location":{"type":"pdf","page":1},"quote":"why?","note":"Why does this hold?","color":"#e6b94c"}`))
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	var q Annotation
	_ = json.Unmarshal(w.Body.Bytes(), &q)
	if got, _ := s.Store.Document(d.ID); got.OpenQuestionCount != 1 {
		t.Fatalf("open questions: %d", got.OpenQuestionCount)
	}
	path := "/api/documents/" + d.ID + "/annotations/" + q.ID
	if w = request(t, s, "PATCH", path, strings.NewReader(`{"answerId":"missing"}`)); w.Code != 400 {
		t.Fatalf("unknown answer accepted: %d", w.Code)
	}
	if err := s.Store.saveMessage(Message{DocumentID: d.ID, Role: "assistant", Content: "Because."}); err != nil {
		t.Fatal(err)
	}
	var message string
	s.Store.DB.QueryRow("SELECT id FROM messages WHERE document_id=?", d.ID).Scan(&message)
	if w = request(t, s, "PATCH", path, strings.NewReader(`{"answerId":"`+message+`"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	_ = json.Unmarshal(w.Body.Bytes(), &q)
	if q.AnswerID != message || q.Note != "Why does this hold?" || q.Resolved {
		t.Fatalf("answered: %+v", q)
	}
	if got, _ := s.Store.Document(d.ID); got.OpenQuestionCount != 0 {
		t.Fatalf("answered question still open: %d", got.OpenQuestionCount)
	}
	// Clearing the answer reopens it; resolving closes it without an answer.
	request(t, s, "PATCH", path, strings.NewReader(`{"answerId":""}`))
	if got, _ := s.Store.Document(d.ID); got.OpenQuestionCount != 1 {
		t.Fatal("cleared answer did not reopen the question")
	}
	w = request(t, s, "PATCH", path, strings.NewReader(`{"resolved":true}`))
	_ = json.Unmarshal(w.Body.Bytes(), &q)
	if !q.Resolved {
		t.Fatal(w.Body.String())
	}
	// A note edit keeps the resolved flag as a JSON boolean.
	w = request(t, s, "PATCH", path, strings.NewReader(`{"note":"Edited"}`))
	if err := json.Unmarshal(w.Body.Bytes(), &q); err != nil || !q.Resolved || q.Note != "Edited" {
		t.Fatalf("note edit: %+v %v %s", q, err, w.Body.String())
	}
	if got, _ := s.Store.Document(d.ID); got.OpenQuestionCount != 0 {
		t.Fatal("resolved question counted as open")
	}
	// Underline compaction re-encodes every annotation of the document.
	for _, x := range []string{"0.1", "0.15"} {
		request(t, s, "POST", "/api/documents/"+d.ID+"/annotations", strings.NewReader(`{"kind":"underline","location":{"type":"pdf","page":1,"rects":[{"x":`+x+`,"y":0.1,"width":0.2,"height":0.02}]},"quote":"a","note":"","color":"#e6b94c"}`))
	}
	w = request(t, s, "GET", "/api/documents/"+d.ID+"/annotations", nil)
	if !strings.Contains(w.Body.String(), `"resolved":true`) {
		t.Fatalf("question state lost: %s", w.Body.String())
	}
}
func TestPaperNote(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	w := request(t, s, "GET", "/api/documents/"+d.ID+"/note", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"body":""`) {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "PUT", "/api/documents/"+d.ID+"/note", strings.NewReader(`{"body":"Main idea\nsecond line"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	w = request(t, s, "GET", "/api/documents/"+d.ID+"/note", nil)
	if !strings.Contains(w.Body.String(), `Main idea\nsecond line`) {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "PUT", "/api/documents/missing/note", strings.NewReader(`{"body":"x"}`)); w.Code != 404 {
		t.Fatalf("missing document: %d", w.Code)
	}
	if w = request(t, s, "PUT", "/api/documents/"+d.ID+"/note", strings.NewReader(`{"body":"`+strings.Repeat("长", 100001)+`"}`)); w.Code != 400 {
		t.Fatalf("oversized note: %d", w.Code)
	}
	// Permanent deletion removes the note with the document.
	request(t, s, "DELETE", "/api/documents/"+d.ID, nil)
	var count int
	s.Store.DB.QueryRow("SELECT count(*) FROM document_notes").Scan(&count)
	if count != 0 {
		t.Fatal("note left behind")
	}
}
func TestAnnotationColorChange(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	w := request(t, s, "POST", "/api/documents/"+d.ID+"/annotations", strings.NewReader(`{"kind":"highlight","location":{"type":"pdf","page":1},"quote":"q","note":"keep","color":"#e6b94c"}`))
	var a Annotation
	_ = json.Unmarshal(w.Body.Bytes(), &a)
	path := "/api/documents/" + d.ID + "/annotations/" + a.ID
	if w = request(t, s, "PATCH", path, strings.NewReader(`{"color":"red"}`)); w.Code != 400 {
		t.Fatalf("bad color accepted: %d", w.Code)
	}
	w = request(t, s, "PATCH", path, strings.NewReader(`{"color":"#e8746b"}`))
	_ = json.Unmarshal(w.Body.Bytes(), &a)
	if w.Code != 200 || a.Color != "#e8746b" || a.Note != "keep" {
		t.Fatalf("color: %d %+v", w.Code, a)
	}
}

func TestNoteCreatedWithChatAnswerLinksItInOneWrite(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	note := func(answer string) *httptest.ResponseRecorder {
		return request(t, s, "POST", "/api/documents/"+d.ID+"/annotations", strings.NewReader(`{"kind":"note","location":{"type":"pdf","page":1},"quote":"q","note":"**Q**: Why?","color":"#e6b94c","answerId":"`+answer+`"}`))
	}
	if w := note("missing"); w.Code != 400 {
		t.Fatalf("unknown answer accepted: %d", w.Code)
	}
	if err := s.Store.saveMessage(Message{DocumentID: d.ID, Role: "user", Content: "Why?"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.saveMessage(Message{DocumentID: d.ID, Role: "assistant", Content: "Because."}); err != nil {
		t.Fatal(err)
	}
	var question, answer string
	s.Store.DB.QueryRow("SELECT id FROM messages WHERE document_id=? AND json_extract(body,'$.role')='user'", d.ID).Scan(&question)
	s.Store.DB.QueryRow("SELECT id FROM messages WHERE document_id=? AND json_extract(body,'$.role')='assistant'", d.ID).Scan(&answer)
	if w := note(question); w.Code != 400 {
		t.Fatalf("question accepted as answer: %d", w.Code)
	}
	w := undoRequest(t, s, "session", "POST", "/api/documents/"+d.ID+"/annotations", map[string]any{"kind": "note", "location": map[string]any{"type": "pdf", "page": 1}, "quote": "q", "note": "**Q**: Why?", "color": "#e6b94c", "answerId": answer})
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	var a Annotation
	_ = json.Unmarshal(w.Body.Bytes(), &a)
	if a.AnswerID != answer || a.Kind != "note" {
		t.Fatalf("note: %+v", a)
	}
	// Saving the same answer again, as from another window, returns that note.
	again := undoRequest(t, s, "other", "POST", "/api/documents/"+d.ID+"/annotations", map[string]any{"kind": "note", "location": map[string]any{"type": "pdf", "page": 1}, "quote": "q", "note": "**Q**: Why?", "color": "#e6b94c", "answerId": answer})
	var same Annotation
	_ = json.Unmarshal(again.Body.Bytes(), &same)
	if again.Code != 200 || same.ID != a.ID {
		t.Fatalf("duplicate note: %d %s", again.Code, again.Body.String())
	}
	if w := request(t, s, "GET", "/api/documents/"+d.ID+"/annotations", nil); strings.Count(w.Body.String(), answer) != 1 {
		t.Fatalf("notes for one answer: %s", w.Body.String())
	}
	// Only notes link an answer on creation.
	if w := request(t, s, "POST", "/api/documents/"+d.ID+"/annotations", strings.NewReader(`{"kind":"highlight","location":{"type":"pdf","page":1},"quote":"q","color":"#e6b94c","answerId":"`+answer+`"}`)); w.Code != 400 {
		t.Fatalf("highlight linked an answer: %d", w.Code)
	}
	// One undo removes the note together with its answer link.
	if w = undoRequest(t, s, "session", "POST", "/api/documents/"+d.ID+"/annotations/undo", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"undone":true`) {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "GET", "/api/documents/"+d.ID+"/annotations", nil); strings.Contains(w.Body.String(), answer) {
		t.Fatalf("undo kept the note: %s", w.Body.String())
	}
}

func TestLibraryAnnotationsAttachAnswersOnlyToQuestions(t *testing.T) {
	s := textFixture(t)
	if err := s.Store.saveMessage(Message{ID: "answer", DocumentID: "doc", Role: "assistant", Content: "ANSWER-TEXT"}); err != nil {
		t.Fatal(err)
	}
	for _, a := range []Annotation{
		{ID: "question", DocumentID: "doc", Kind: "question", Note: "Why?", AnswerID: "answer"},
		{ID: "note", DocumentID: "doc", Kind: "note", Note: "**Q**: Why?\n\n**A**: ANSWER-TEXT", AnswerID: "answer"},
	} {
		if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES(?,?,?)", a.ID, a.DocumentID, jsonText(a)); err != nil {
			t.Fatal(err)
		}
	}
	chat := &chatInput{server: s, DocumentID: "doc"}
	result, err := chat.callLibraryTool(t.Context(), "library_annotations", json.RawMessage(`{}`), id())
	if err != nil {
		t.Fatal(err)
	}
	// The saved note already holds the answer; only the question gets it attached.
	items := decodeBody[struct {
		Items []struct {
			ID     string
			Answer string
		}
	}](t, result).Items
	answers := map[string]string{}
	for _, item := range items {
		answers[item.ID] = item.Answer
	}
	if len(items) != 2 || answers["question"] != "ANSWER-TEXT" || answers["note"] != "" {
		t.Fatalf("%s", result)
	}
}
