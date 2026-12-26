package neoread

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestInkUndoSkipsTextAndStops(t *testing.T) {
	s, _ := processingFixture(t)
	const path = "/api/documents/doc/annotations/undo?kind=ink"
	pen := Annotation{Kind: "ink", Color: "#3456ab", Location: json.RawMessage(`{"type":"pdf","page":1,"ink":{"width":2,"points":[0,0,1,1]}}`)}
	a := undoMark(t, s, "one", pen)
	text := pdfUnderline("", []annotationRect{{.1, .2, .3, .02}}, "words")
	text.Kind = "highlight"
	h := undoMark(t, s, "one", text)
	b := undoMark(t, s, "one", pen)
	text.Kind, text.Note = "note", "my note"
	note := undoMark(t, s, "one", text)
	other := undoMark(t, s, "two", pen)
	for i, want := range []string{"true", "true", "false"} {
		w := undoRequest(t, s, "one", "POST", path, nil)
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"undone":`+want) {
			t.Fatal(w.Body.String())
		}
		marks, err := annotationSnapshot(s.Store.DB, "doc")
		if err != nil || marks[h.ID] == "" || marks[note.ID] == "" || marks[other.ID] == "" || marks[b.ID] != "" || (marks[a.ID] != "") != (i == 0) {
			t.Fatalf("step %d: %v %v", i, marks, err)
		}
	}
	undoLast(t, s, "one")
	marks, _ := annotationSnapshot(s.Store.DB, "doc")
	if marks[note.ID] != "" || marks[h.ID] == "" {
		t.Fatal(marks)
	}
}

func TestInkRejectsMalformedGeometry(t *testing.T) {
	s, _ := processingFixture(t)
	for _, ink := range []string{`{"width":2,"points":[0,1]}`, `{"width":0,"points":[0,0,1,1]}`, `{"width":13,"points":[0,0,1,1]}`, `{"width":2,"points":[0,0,1,1,0]}`, `{"width":2,"points":[0,null,1,1]}`, `{"width":2,"points":[0,0,1,1.2]}`, `{"width":2,"points":[` + strings.Repeat("0,1,", 4096) + `0,1]}`} {
		a := Annotation{Kind: "ink", Color: "#3456ab", Location: json.RawMessage(`{"type":"pdf","page":1,"ink":` + ink + `}`)}
		w := undoRequest(t, s, "one", "POST", "/api/documents/doc/annotations", a)
		if w.Code != 400 {
			t.Fatal(w.Code)
		}
	}
}
