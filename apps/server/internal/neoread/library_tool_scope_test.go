package neoread

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func scopedLibraryFixture(t *testing.T) *Server {
	t.Helper()
	s := textFixture(t)
	manifest, err := os.ReadFile(filepath.Join(s.analysisDir("doc"), "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range []struct{ id, title, library, translated string }{
		{"abcd-book", "Catalog Book", "books", "Hidden Translation"},
		{"abcd-paper", "Catalog Paper", "papers", "Visible Translation"},
	} {
		if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,metadata)
			VALUES(?,'pdf',?,'',1,?,?,?,?)`, d.id, d.title, now(), now(), d.library,
			jsonText(PaperMetadata{TranslatedTitle: d.translated})); err != nil {
			t.Fatal(err)
		}
		dir := s.analysisDir(d.id)
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "manifest.json"), manifest, 0600); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

func callScopedLibraryTool(t *testing.T, chat *chatInput, tool, args string) json.RawMessage {
	t.Helper()
	raw, err := chat.callLibraryTool(t.Context(), tool, json.RawMessage(args), id())
	if err != nil {
		t.Fatalf("%s: %v", tool, err)
	}
	return raw
}

func expectScopedLibraryRejection(t *testing.T, chat *chatInput, tool, args, reason string) {
	t.Helper()
	raw := callScopedLibraryTool(t, chat, tool, args)
	result := decodeBody[struct {
		Reason    string            `json:"reasonCode"`
		Resources []LibraryResource `json:"resources"`
	}](t, raw)
	if result.Reason != reason || len(result.Resources) != 0 {
		t.Fatalf("%s %s: want %s and no resources, got %s", tool, args, reason, raw)
	}
}

func TestGlobalLibraryScopeResolvesOnlySelectedDocuments(t *testing.T) {
	chat := &chatInput{
		server: scopedLibraryFixture(t), SessionID: "global-session",
		Libraries: []string{"papers"}, DocumentIDs: []string{"abcd-book", "abcd-paper"},
	}
	for _, ref := range []string{"abcd-book", "Catalog Book", "Hidden Translation", "doc", "Concurrency Control"} {
		expectScopedLibraryRejection(t, chat, "library_metadata", jsonText(map[string]string{"document": ref}), "document_not_found")
	}
	for _, tool := range []string{"library_metadata", "library_read", "library_annotations", "library_note", "library_attachments"} {
		expectScopedLibraryRejection(t, chat, tool, `{"document":" "}`, "missing_document_reference")
		expectScopedLibraryRejection(t, chat, tool, `{"document":"abcd-book"}`, "document_not_found")
	}
	expectScopedLibraryRejection(t, chat, "library_search", `{"document":"Catalog Book","query":"transactions"}`, "document_not_found")
	for _, ref := range []string{"abcd-paper", "abcd", "Catalog", "visible translation"} {
		raw := callScopedLibraryTool(t, chat, "library_metadata", jsonText(map[string]string{"document": ref}))
		result := decodeBody[struct {
			ID        string            `json:"id"`
			Resources []LibraryResource `json:"resources"`
		}](t, raw)
		if result.ID != "abcd-paper" || len(result.Resources) != 1 || result.Resources[0].DocumentID != result.ID {
			t.Fatalf("%q resolved outside scope or failed to return a link: %s", ref, raw)
		}
	}
}

func TestGlobalLibraryScopeFiltersQueriesAndCounts(t *testing.T) {
	s := scopedLibraryFixture(t)
	for _, tc := range []struct {
		name, current  string
		libraries, ids []string
		want           []string
		books          int
	}{
		{name: "unrestricted", want: []string{"abcd-book", "abcd-paper", "doc"}, books: 1},
		{name: "library", libraries: []string{"books"}, want: []string{"abcd-book"}, books: 1},
		{name: "documents", ids: []string{"abcd-book", "doc"}, want: []string{"abcd-book", "doc"}, books: 1},
		{name: "intersection", libraries: []string{"papers"}, ids: []string{"abcd-book", "abcd-paper"}, want: []string{"abcd-paper"}},
		{name: "empty intersection", libraries: []string{"papers"}, ids: []string{"abcd-book"}},
		{name: "reader with implicit current document", current: "doc", want: []string{"abcd-book", "abcd-paper", "doc"}, books: 1},
		{name: "explicit scope with current document", current: "abcd-book", libraries: []string{"books"}, ids: []string{"abcd-book"}, want: []string{"abcd-book"}, books: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			chat := &chatInput{server: s, SessionID: "session", DocumentID: tc.current, Libraries: tc.libraries, DocumentIDs: tc.ids}
			raw := callScopedLibraryTool(t, chat, "library_status", `{}`)
			counts := decodeBody[struct {
				Current   json.RawMessage `json:"currentDocumentId"`
				Documents int             `json:"documents"`
				ByLibrary map[string]int  `json:"byLibrary"`
			}](t, raw)
			if counts.Documents != len(tc.want) || counts.ByLibrary["books"] != tc.books || counts.ByLibrary["papers"] != len(tc.want)-tc.books {
				t.Fatalf("incorrect scope counts: %s", raw)
			}
			if tc.current == "" && len(counts.Current) != 0 || tc.current != "" && string(counts.Current) != jsonText(tc.current) {
				t.Fatalf("wrong current document: %s", raw)
			}

			raw = callScopedLibraryTool(t, chat, "library_list", `{"query":"catalog"}`)
			listed := decodeBody[struct {
				Items     []libraryDocumentView `json:"items"`
				Total     int                   `json:"total"`
				Resources []LibraryResource     `json:"resources"`
			}](t, raw)
			wantListed := slices.DeleteFunc(slices.Clone(tc.want), func(id string) bool { return id == "doc" })
			var got []string
			for _, item := range listed.Items {
				got = append(got, item.ID)
			}
			slices.Sort(got)
			if !slices.Equal(got, wantListed) || listed.Total != len(wantListed) {
				t.Fatalf("query matched outside scope or missed a selected item: %s", raw)
			}
			expectScopedLibraryResourceIDs(t, listed.Resources, wantListed)

			raw = callScopedLibraryTool(t, chat, "library_search", `{"query":"transactions"}`)
			searched := decodeBody[struct {
				Items     []searchHit       `json:"items"`
				Resources []LibraryResource `json:"resources"`
			}](t, raw)
			got = got[:0]
			for _, item := range searched.Items {
				got = append(got, item.DocumentID)
			}
			slices.Sort(got)
			if !slices.Equal(got, tc.want) {
				t.Fatalf("search matched outside scope or missed a selected item: %s", raw)
			}
			expectScopedLibraryResourceIDs(t, searched.Resources, tc.want)
		})
	}

	chat := &chatInput{server: s, SessionID: "global-session", Libraries: []string{"papers"}}
	expectScopedLibraryRejection(t, chat, "library_list", `{"library":"books"}`, "library_outside_scope")
	expectScopedLibraryRejection(t, chat, "library_search", `{"library":"books","query":"transactions"}`, "library_outside_scope")
}

func expectScopedLibraryResourceIDs(t *testing.T, resources []LibraryResource, want []string) {
	t.Helper()
	got := make([]string, 0, len(resources))
	for _, resource := range resources {
		got = append(got, resource.DocumentID)
	}
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("resource documents = %v, want %v", got, want)
	}
}

func TestLibrarySearchSharesPagesAcrossSelectedDocuments(t *testing.T) {
	s := scopedLibraryFixture(t)
	chat := &chatInput{server: s, SessionID: "session", DocumentIDs: []string{"abcd-paper", "doc"}}
	type page struct {
		Items      []searchHit
		Resources  []LibraryResource
		NextOffset int
	}
	search := func(args string) page {
		t.Helper()
		raw := callScopedLibraryTool(t, chat, "library_search", args)
		p := decodeBody[page](t, raw)
		if len(p.Items) != len(p.Resources) {
			t.Fatalf("expected a source for every hit: %s", raw)
		}
		for i, hit := range p.Items {
			ref := p.Resources[i]
			if ref.DocumentID != hit.DocumentID || ref.BlockID != hit.BlockID || ref.Page != hit.Unit || ref.ContentHash == "" {
				t.Fatalf("source does not match hit: %+v %+v", hit, ref)
			}
		}
		return p
	}
	// Both papers have three matches. Each should get a place on the first page.
	first := search(`{"query":"e","limit":2}`)
	if first.NextOffset != 2 || len(first.Items) != 2 || first.Items[0].DocumentID == first.Items[1].DocumentID {
		t.Fatalf("one document crowded out the other: %+v", first.Items)
	}
	// Following a source changes the library's recency order between tool calls.
	if _, err := s.Store.DB.Exec("UPDATE documents SET last_opened_at='9999' WHERE id='doc'"); err != nil {
		t.Fatal(err)
	}
	second := search(`{"query":"e","limit":3,"offset":2}`)
	last := search(`{"query":"e","limit":3,"offset":5}`)
	var got []string
	for _, hit := range slices.Concat(first.Items, second.Items, last.Items) {
		got = append(got, hit.DocumentID+"/"+hit.BlockID)
	}
	want := []string{"abcd-paper/p1-b2", "doc/p1-b2", "abcd-paper/p2-b1", "doc/p2-b1", "abcd-paper/p2-b2", "doc/p2-b2"}
	if second.NextOffset != 5 || last.NextOffset != 0 || !slices.Equal(got, want) {
		t.Fatalf("unexpected page sequence: %v", got)
	}
	single := search(`{"query":"e","document":"doc","limit":2}`)
	if len(single.Items) != 2 || single.Items[1].DocumentID != "doc" || single.Items[1].BlockID != "p2-b1" {
		t.Fatalf("explicit document filter lost reading order: %+v", single.Items)
	}
}

func TestLibrarySearchKeepsSparseAndTranslatedEvidence(t *testing.T) {
	s := scopedLibraryFixture(t)
	m, err := s.readLayout("abcd-paper")
	if err != nil {
		t.Fatal(err)
	}
	for i := range m.Blocks {
		m.Blocks[i].Text = "长事务会阻塞短事务。"
	}
	if err := os.WriteFile(filepath.Join(s.analysisDir("abcd-paper"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(s.analysisDir("abcd-book"), "manifest.json")); err != nil {
		t.Fatal(err)
	}
	chat := &chatInput{server: s, SessionID: "session", DocumentIDs: []string{"abcd-book", "abcd-paper", "doc"}}
	raw := callScopedLibraryTool(t, chat, "library_search", `{"query":"长事务 阻塞","limit":2}`)
	result := decodeBody[struct {
		Items     []searchHit
		Coverage  librarySearchCoverage
		Resources []LibraryResource
	}](t, raw)
	if result.Coverage.Scanned != 3 || result.Coverage.Unparsed != 1 || len(result.Items) != 2 || len(result.Resources) != 2 ||
		result.Items[1].DocumentID != "doc" || result.Items[1].Side != "translation" {
		t.Fatalf("missing coverage or translated hit: %s", raw)
	}
	source := result.Resources[1]
	body := jsonText(map[string]any{"blockId": source.BlockID, "page": source.Page, "contentHash": source.ContentHash})
	res := request(t, s, "POST", "/api/documents/doc/library-passage", strings.NewReader(body))
	if res.Code != 200 {
		t.Fatalf("translated hit did not resolve to its original: %d %s", res.Code, res.Body.String())
	}
	raw = callScopedLibraryTool(t, chat, "library_search", `{"query":"长事务 阻塞","offset":2}`)
	rest := decodeBody[struct{ Items []searchHit }](t, raw)
	if len(rest.Items) != 2 || rest.Items[0].BlockID != "p1-b2" || rest.Items[1].BlockID != "p2-b1" {
		t.Fatalf("remaining matches were lost or repeated: %s", raw)
	}
	raw = callScopedLibraryTool(t, chat, "library_search", `{"query":"长事务 阻塞","offset":3,"limit":1}`)
	last := decodeBody[struct{ Items []searchHit }](t, raw)
	if len(last.Items) != 1 || last.Items[0].BlockID != "p2-b1" {
		t.Fatalf("failed to skip exhausted documents: %s", raw)
	}
	raw = callScopedLibraryTool(t, chat, "library_search", `{"query":"长事务 阻塞","offset":2147483647}`)
	end := decodeBody[struct {
		Items    []searchHit
		Coverage librarySearchCoverage
	}](t, raw)
	if len(end.Items) != 0 || end.Coverage.Scanned != 3 || end.Coverage.Unparsed != 1 {
		t.Fatalf("unexpected page beyond the last hit: %s", raw)
	}
}

func TestGlobalLibraryScopeBlocksImportEscapes(t *testing.T) {
	s := textFixture(t)
	chat := &chatInput{server: s, SessionID: "global-session", Libraries: []string{"books"}}
	path := filepath.Join(t.TempDir(), "scoped.pdf")
	file := []byte("%PDF-1.7\nscoped fixture")
	if err := os.WriteFile(path, file, 0600); err != nil {
		t.Fatal(err)
	}
	args := func(library string) string {
		return jsonText(libraryImportRequest{Paths: []string{path}, Library: library})
	}
	expectScopedLibraryRejection(t, chat, "library_import", args("papers"), "library_outside_scope")
	expectScopedLibraryRejection(t, chat, "library_import_paper", `{"ref":"https://example.invalid/sample.pdf"}`, "library_outside_scope")
	chat.DocumentIDs = []string{"doc"}
	expectScopedLibraryRejection(t, chat, "library_import", args("books"), "import_outside_document_scope")
	expectScopedLibraryRejection(t, chat, "library_import_paper", `{"ref":"https://example.invalid/sample.pdf"}`, "import_outside_document_scope")
	chat.DocumentIDs = nil

	hash := sha256.Sum256(file)
	duplicateID := hex.EncodeToString(hash[:16])
	deletedAt := now()
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,deleted_at)
		VALUES(?,'pdf','Hidden Paper','',1,?,?,'papers',?)`, duplicateID, now(), now(), deletedAt); err != nil {
		t.Fatal(err)
	}
	raw := callScopedLibraryTool(t, chat, "library_import", args(""))
	result := decodeBody[libraryImportResult](t, raw)
	if result.Failed != 1 || len(result.Items) != 1 || result.Items[0].Status != "failed" ||
		result.Items[0].ErrorCode != "import_duplicate_outside_scope" || result.Items[0].Document != nil {
		t.Fatalf("scoped import exposed an outside duplicate: %s", raw)
	}
	if doc, err := s.Store.Document(duplicateID); err != nil || doc.DeletedAt != deletedAt {
		t.Fatalf("scoped import modified an outside duplicate: deletedAt=%q err=%v", doc.DeletedAt, err)
	}

	if err := os.WriteFile(path, []byte("%PDF-1.7\nnew scoped fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	raw = callScopedLibraryTool(t, chat, "library_import", args(""))
	result = decodeBody[libraryImportResult](t, raw)
	if result.Failed != 0 || len(result.Items) != 1 || result.Items[0].Status != "imported" || result.Items[0].Document == nil {
		t.Fatalf("could not import into the implicitly selected book library: %s", raw)
	}
	if doc, err := s.Store.Document(result.Items[0].Document.ID); err != nil || doc.Library != "books" {
		t.Fatalf("implicit import persisted in library %q, err=%v", doc.Library, err)
	}
}
