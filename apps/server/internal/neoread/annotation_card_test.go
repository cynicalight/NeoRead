package neoread

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestParseAnnotationCard(t *testing.T) {
	valid := map[string]string{
		`{}`:                           `{}`,
		`{"w":120.123456,"h":80}`:      `{"w":120.1235,"h":80}`,
		`{"page":{"x":-12.5,"y":300}}`: `{"page":{"x":-12.5,"y":300}}`,
		// Positions are not clamped: a card may hang outside its paragraph.
		`{"text":{"blockId":"p2-b4","side":"translation","u":-0.5,"v":2.25,"order":{"page":2,"block":4}}}`: `{"text":{"blockId":"p2-b4","side":"translation","u":-0.5,"v":2.25,"order":{"page":2,"block":4}}}`,
		`{"text":{"blockId":"b","side":"source","u":1,"v":0,"order":{"chapter":0,"block":3}},"extra":1}`:   `{"text":{"blockId":"b","side":"source","u":1,"v":0,"order":{"chapter":0,"block":3}}}`,
	}
	for input, want := range valid {
		got, ok := parseAnnotationCard(json.RawMessage(input))
		if !ok || string(got) != want {
			t.Errorf("%s: got %s %v, want %s", input, got, ok, want)
		}
	}
	for _, input := range []string{
		``, `null`, `[]`, `"x"`, `{"w":0,"h":10}`, `{"w":10}`, `{"w":-1,"h":4}`,
		`{"page":{"x":1}}`, `{"text":{"side":"source","u":0,"v":0}}`,
		`{"text":{"blockId":"b","side":"left","u":0,"v":0}}`,
		`{"text":{"blockId":"b","side":"source","u":0}}`,
		`{"text":{"blockId":"b","side":"source","u":1001,"v":0}}`,
		`{"text":{"blockId":"b","side":"source","u":0,"v":0,"order":{"block":1}}}`,
		`{"text":{"blockId":"b","side":"source","u":0,"v":0,"order":{"page":1,"chapter":1,"block":1}}}`,
		`{"w":"1","h":1}`,
	} {
		if _, ok := parseAnnotationCard(json.RawMessage(input)); ok {
			t.Errorf("accepted %q", input)
		}
	}
}

func TestPatchAnnotationCard(t *testing.T) {
	s := testServer(t)
	var doc Document
	json.Unmarshal(upload(t, s, "reading-notes.pdf", sample(t, "reading-notes.pdf")).Body.Bytes(), &doc)
	a := pdfUnderline("carded", []annotationRect{{0.1, 0.2, 0.2, 0.02}}, "Passage")
	a.DocumentID = doc.ID
	a.Note = "note"
	a.Tags = []string{"tag"}
	if _, err := s.Store.saveAnnotation(a); err != nil {
		t.Fatal(err)
	}
	path := "/api/documents/" + doc.ID + "/annotations/" + a.ID
	patch := func(body string, code int) map[string]json.RawMessage {
		t.Helper()
		w := request(t, s, "PATCH", path, strings.NewReader(body))
		if w.Code != code {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
		var fields map[string]json.RawMessage
		json.Unmarshal(w.Body.Bytes(), &fields)
		return fields
	}
	card := `{"w":200,"h":90,"text":{"blockId":"p1-b2","side":"source","u":1.2,"v":-0.4}}`
	got := patch(`{"card":`+card+`}`, 200)
	if string(got["card"]) != card || string(got["note"]) != `"note"` || string(got["tags"]) != `["tag"]` {
		t.Fatalf("card-only patch: %v", got)
	}
	// Other edits keep the card.
	if got := patch(`{"note":"edited","color":"#5b9fe8"}`, 200); string(got["card"]) != card || string(got["note"]) != `"edited"` {
		t.Fatalf("note patch lost card: %v", got)
	}
	for _, bad := range []string{`{"card":{"w":0,"h":1}}`, `{"card":[]}`, `{"card":{"text":{"blockId":"","side":"source","u":0,"v":0}}}`} {
		patch(bad, 400)
	}
	if got := patch(`{"card":null}`, 200); got["card"] != nil || string(got["note"]) != `"edited"` {
		t.Fatalf("clear card: %v", got)
	}
	// A new annotation never takes a card from its request.
	body, _ := json.Marshal(map[string]any{"kind": "highlight", "quote": "q", "color": "#e6b94c", "card": map[string]any{"w": 10, "h": 10}, "location": map[string]any{"type": "pdf", "page": 1, "rects": []map[string]float64{{"x": 0.5, "y": 0.6, "width": 0.1, "height": 0.02}}}})
	w := request(t, s, "POST", "/api/documents/"+doc.ID+"/annotations", bytes.NewReader(body))
	if w.Code != 201 || strings.Contains(w.Body.String(), `"card"`) {
		t.Fatalf("create kept card: %d %s", w.Code, w.Body.String())
	}
}

func TestAnnotationUndoIgnoresAndKeepsCard(t *testing.T) {
	s, _ := processingFixture(t)
	a := pdfUnderline("", []annotationRect{{.1, .2, .3, .02}}, "原文")
	a.Kind = "note"
	a.Note = "原始笔记"
	saved := undoMark(t, s, "client", a)
	path := "/api/documents/doc/annotations/" + saved.ID
	if w := undoRequest(t, s, "client", "PATCH", path, map[string]any{"note": "新笔记"}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	// Card moves carry no undo session and do not invalidate the note edit.
	card := `{"text":{"blockId":"p1-b1","side":"source","u":0.5,"v":1.5}}`
	if w := undoRequest(t, s, "", "PATCH", path, map[string]json.RawMessage{"card": json.RawMessage(card)}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	undoLast(t, s, "client")
	var note, kept string
	s.Store.DB.QueryRow("SELECT json_extract(body,'$.note'),json(json_extract(body,'$.card')) FROM annotations WHERE id=?", saved.ID).Scan(&note, &kept)
	if note != "原始笔记" || kept != card {
		t.Fatalf("undo: note %q card %s", note, kept)
	}
}

func TestUnderlineMergeKeepsCard(t *testing.T) {
	s := testServer(t)
	var doc Document
	json.Unmarshal(upload(t, s, "reading-notes.pdf", sample(t, "reading-notes.pdf")).Body.Bytes(), &doc)
	path := "/api/documents/" + doc.ID + "/annotations"
	save := func(x, width float64, quote string) Annotation {
		body, _ := json.Marshal(map[string]any{"kind": "underline", "quote": quote, "color": "#e6b94c", "location": map[string]any{"type": "pdf", "page": 1, "rects": []map[string]float64{{"x": x, "y": 0.2, "width": width, "height": 0.02}}}})
		w := request(t, s, "POST", path, bytes.NewReader(body))
		if w.Code != 201 {
			t.Fatalf("save: %d %s", w.Code, w.Body.String())
		}
		var a Annotation
		json.Unmarshal(w.Body.Bytes(), &a)
		return a
	}
	left := save(0.1, 0.1, "reading")
	right := save(0.5, 0.1, "question")
	card := `{"page":{"x":4,"y":-8}}`
	if w := request(t, s, "PATCH", path+"/"+right.ID, strings.NewReader(`{"card":`+card+`}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	// A bridging mark absorbs both; the kept mark has no card, so it takes the
	// absorbed one's.
	merged := save(0.15, 0.4, "reading, describe the question")
	if merged.ID != left.ID || string(merged.Card) != card {
		t.Fatalf("merged: %s %s", merged.ID, merged.Card)
	}
}
