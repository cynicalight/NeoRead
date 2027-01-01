package neoread

import (
	"encoding/json"
	"testing"
)

func writeLibraryMark(t *testing.T, c *chatInput, args map[string]string) map[string]any {
	t.Helper()
	result, err := c.libraryWriteAnnotation(t.Context(), json.RawMessage(jsonText(args)), &libraryToolReport{})
	if err != nil {
		t.Fatal(err)
	}
	return result.(map[string]any)
}

func savedLibraryMark(t *testing.T, s *Server, result map[string]any) Annotation {
	t.Helper()
	var body string
	if err := s.Store.DB.QueryRow("SELECT body FROM annotations WHERE id=? AND document_id=?", result["annotationId"], result["documentId"]).Scan(&body); err != nil {
		t.Fatal(err)
	}
	a := decodeBody[Annotation](t, []byte(body))
	if result["revision"] != libraryAnnotationRevision(a) {
		t.Fatal("returned revision does not match the stored mark")
	}
	return a
}

func TestLibraryWriteAnnotationPDFMerge(t *testing.T) {
	s := textFixture(t)
	c := &chatInput{server: s}
	create := func(quote, note string) map[string]any {
		return writeLibraryMark(t, c, map[string]string{"action": "create", "document": "doc", "blockId": "p1-b2", "quote": quote, "note": note, "color": "#12ab34"})
	}
	first := create("transactions", "first")
	second := create("short", "second")
	if first["annotationId"] == second["annotationId"] {
		t.Fatal("disjoint highlights in one paragraph merged")
	}
	merged := create("transactions block short", "")
	a := savedLibraryMark(t, s, merged)
	if a.ID != first["annotationId"] || merged["merged"] != true || jsonText(merged["replacedIds"]) != jsonText([]any{second["annotationId"]}) {
		t.Fatalf("missing canonical or absorbed IDs: %+v", merged)
	}
	if a.Quote != "transactions block short" || a.Color != "#12ab34" || a.Note != "first\n\nsecond" {
		t.Fatalf("lost highlight content: %+v", a)
	}
	var loc struct {
		Page          int
		SourceAnchors []struct {
			BlockID, Source, Text string
			Page, Start, End      int
			Bounds                pdfPageBounds
		}
	}
	if json.Unmarshal(a.Location, &loc) != nil || loc.Page != 1 || len(loc.SourceAnchors) != 1 {
		t.Fatalf("bad PDF location: %s", a.Location)
	}
	p := loc.SourceAnchors[0]
	if p.BlockID != "p1-b2" || p.Page != 1 || p.Bounds.Width != .6 || p.Start != 13 || p.End != 37 || p.Text != "Long-running transactions block short ones." || p.Source != a.Quote {
		t.Fatalf("bad source anchor: %+v", p)
	}
}

func TestLibraryWriteAnnotationEPUBNote(t *testing.T) {
	s, blocks := epubAnnotationSaveFixture(t)
	c := &chatInput{server: s}
	before := s.annotationRevision("doc")
	created := writeLibraryMark(t, c, map[string]string{"action": "create", "document": "doc", "blockId": blocks[0].ID, "kind": "note", "quote": "\U0001f600", "note": "original"})
	a := savedLibraryMark(t, s, created)
	loc := decodeBody[EPUBReadingLocation](t, a.Location)
	if loc.BlockID != blocks[0].ID || loc.Href != "z.xhtml" || loc.Order == nil || *loc.Order != (EPUBReadingOrder{}) || loc.Start != 6 || loc.End != 8 || loc.Quote != a.Quote {
		t.Fatalf("expected UTF-16 chapter anchor: %+v", loc)
	}
	if s.annotationRevision("doc") == before {
		t.Fatal("reader was not notified")
	}
	args := map[string]string{"action": "update", "document": "doc", "annotationId": a.ID, "revision": created["revision"].(string), "note": "updated", "color": "#123456"}
	updated := writeLibraryMark(t, c, args)
	b := savedLibraryMark(t, s, updated)
	if b.Note != "updated" || b.Color != "#123456" || b.Kind != "note" || b.CreatedAt != a.CreatedAt || string(b.Location) != string(a.Location) {
		t.Fatalf("unexpected patch: %+v", b)
	}
	remove := map[string]string{"action": "delete", "document": "doc", "annotationId": a.ID, "revision": args["revision"]}
	if _, err := c.libraryWriteAnnotation(t.Context(), json.RawMessage(jsonText(remove)), &libraryToolReport{}); err == nil {
		t.Fatal("stale delete discarded a newer note")
	}
	remove["revision"] = updated["revision"].(string)
	writeLibraryMark(t, c, remove)
	if items, err := s.Store.documentAnnotations(t.Context(), "doc"); err != nil || len(items) != 0 {
		t.Fatalf("note not removed: %s, %v", items, err)
	}
	whole := savedLibraryMark(t, s, writeLibraryMark(t, c, map[string]string{"action": "create", "document": "doc", "blockId": blocks[2].ID}))
	last := decodeBody[EPUBReadingLocation](t, whole.Location)
	if whole.Quote != "ending" || last.Start != 0 || last.End != 6 || last.Href != "a.xhtml" || last.Order == nil || last.Order.Chapter != 1 {
		t.Fatalf("wrong whole-block anchor: %+v", last)
	}
}

func TestLibraryWriteAnnotationRejectsInvalidTargets(t *testing.T) {
	s, blocks := epubAnnotationSaveFixture(t)
	c := &chatInput{server: s}
	for _, args := range []map[string]string{
		{"quote": "aba"}, // overlapping occurrences
		{"quote": "translated"},
		{"kind": "note", "note": " "},
		{"kind": "bookmark"},
		{"color": "red"},
		{"location": "untrusted"},
	} {
		args["action"], args["document"], args["blockId"] = "create", "doc", blocks[0].ID
		if _, err := c.libraryWriteAnnotation(t.Context(), json.RawMessage(jsonText(args)), &libraryToolReport{}); err == nil {
			t.Fatalf("accepted invalid arguments: %+v", args)
		}
	}
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,percentage) VALUES('other','epub','Other','',0,'now','now',0)`); err != nil {
		t.Fatal(err)
	}
	created := writeLibraryMark(t, c, map[string]string{"action": "create", "document": "doc", "blockId": blocks[1].ID})
	remove := map[string]string{"action": "delete", "document": "other", "annotationId": created["annotationId"].(string), "revision": created["revision"].(string)}
	if _, err := c.libraryWriteAnnotation(t.Context(), json.RawMessage(jsonText(remove)), &libraryToolReport{}); err == nil {
		t.Fatal("cross-document delete accepted")
	}
	c.DocumentIDs = []string{"other"}
	remove["document"] = "doc"
	if _, err := c.libraryWriteAnnotation(t.Context(), json.RawMessage(jsonText(remove)), &libraryToolReport{}); err == nil {
		t.Fatal("out-of-scope delete accepted")
	}
	savedLibraryMark(t, s, created)
}
