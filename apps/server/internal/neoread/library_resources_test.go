package neoread

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLibraryResourceLinksResolvePDFEPUBAndStaleBlocks(t *testing.T) {
	s := textFixture(t)
	chat := &chatInput{server: s, DocumentID: "doc"}
	call := func(name, arguments string) []LibraryResource {
		t.Helper()
		result, err := chat.callLibraryTool(t.Context(), name, json.RawMessage(arguments), id(), nil)
		if err != nil {
			t.Fatal(err)
		}
		resources := decodeBody[struct{ Resources []LibraryResource }](t, result).Resources
		if len(resources) != 1 {
			t.Fatalf("%s: expected one reference, got %s", name, result)
		}
		return resources
	}
	doc := call("library_list", `{"limit":1}`)[0]
	if doc.ID != "R1" || doc.Kind != "document" || doc.DocumentID != "doc" || call("library_show", `{}`)[0].ID != doc.ID {
		t.Fatal(doc)
	}
	pdf := call("library_search", `{"query":"长事务"}`)[0]
	read := call("library_read", `{"side":"translation"}`)[0]
	if pdf.ID != "R2" || read.ID != pdf.ID || pdf.Page != 1 || pdf.BlockID != "p1-b2" || pdf.Href != "" {
		t.Fatal(pdf, read)
	}
	resolve := func(r LibraryResource) *strings.Reader {
		return strings.NewReader(jsonText(map[string]any{"blockId": r.BlockID, "page": r.Page, "href": r.Href, "contentHash": r.ContentHash}))
	}
	res := request(t, s, "POST", "/api/documents/doc/library-passage", resolve(pdf))
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"y":0.3`) {
		t.Fatal(res.Code, res.Body.String())
	}
	m, err := s.readLayout("doc")
	if err != nil {
		t.Fatal(err)
	}
	m.Blocks[1].Text = "Changed after the search."
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	if stale := request(t, s, "POST", "/api/documents/doc/library-passage", resolve(pdf)); stale.Code != http.StatusConflict {
		t.Fatal(stale.Code, stale.Body.String())
	}

	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES('book','epub','Example','',1,?,?,'books')`, now(), now()); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(s.Store.Root, "cache", "book")
	if err := os.MkdirAll(filepath.Join(root, "EPUB"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "manifest.json"), []byte(`{"readingOrder":[{"href":"EPUB/chapter.xhtml","type":"application/xhtml+xml"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	chapter := filepath.Join(root, "EPUB", "chapter.xhtml")
	if err := os.WriteFile(chapter, []byte(`<html><body><p>Unique chapter passage.</p></body></html>`), 0600); err != nil {
		t.Fatal(err)
	}
	epub := call("library_search", `{"query":"Unique passage","document":"book"}`)[0]
	res = request(t, s, "POST", "/api/documents/book/library-passage", resolve(epub))
	if res.Code != http.StatusOK {
		t.Fatal(res.Code, res.Body.String())
	}
	position := decodeBody[EPUBReadingLocation](t, res.Body.Bytes())
	if epub.Href != "EPUB/chapter.xhtml" || epub.Page != 0 || position.Href != epub.Href || position.BlockID != epub.BlockID || position.End <= position.Start {
		t.Fatal(epub, position)
	}
	if missing := request(t, s, "POST", "/api/documents/missing/library-passage", resolve(epub)); missing.Code != http.StatusNotFound {
		t.Fatal(missing.Code, missing.Body.String())
	}
}

// Pi keeps earlier tool results in the model context, so a later turn must not
// reissue R1 for a different resource.
func TestLibraryResourceIDsContinueAcrossSessionTurns(t *testing.T) {
	s := textFixture(t)
	first := &chatInput{server: s, DocumentID: "doc"}
	call := func(chat *chatInput, name, arguments string) LibraryResource {
		t.Helper()
		result, err := chat.callLibraryTool(t.Context(), name, json.RawMessage(arguments), id(), nil)
		if err != nil {
			t.Fatal(err)
		}
		resources := decodeBody[struct{ Resources []LibraryResource }](t, result).Resources
		if len(resources) != 1 {
			t.Fatalf("%s: expected one reference, got %s", name, result)
		}
		return resources[0]
	}
	doc := call(first, "library_list", `{"limit":1}`)
	earlier := LibraryResource{ID: "R5", Kind: "annotation", DocumentID: "other", AnnotationID: "note"}
	second := &chatInput{server: s, DocumentID: "doc", History: []Message{
		{Role: "user", Content: "first question"},
		{Role: "assistant", Tools: []ToolActivity{{ID: "run:1", Title: "library_list", Resources: []LibraryResource{doc, earlier}}}},
	}}
	if again := call(second, "library_list", `{"limit":1}`); again.ID != doc.ID {
		t.Fatalf("the same document got %s, want %s", again.ID, doc.ID)
	}
	if passage := call(second, "library_search", `{"query":"长事务"}`); passage.ID != "R6" {
		t.Fatalf("a new resource got %s, want R6 after the session's R5", passage.ID)
	}
}
