package neoread

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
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
		expectScopedLibraryRejection(t, chat, "library_show", jsonText(map[string]string{"document": ref}), "document_not_found")
	}
	for _, tool := range []string{"library_show", "library_read", "library_annotations", "library_note", "library_attachments"} {
		expectScopedLibraryRejection(t, chat, tool, `{"document":" "}`, "missing_document_reference")
		expectScopedLibraryRejection(t, chat, tool, `{"document":"abcd-book"}`, "document_not_found")
	}
	expectScopedLibraryRejection(t, chat, "library_search", `{"document":"Catalog Book","query":"transactions"}`, "document_not_found")
	for _, ref := range []string{"abcd-paper", "abcd", "Catalog", "visible translation"} {
		raw := callScopedLibraryTool(t, chat, "library_show", jsonText(map[string]string{"document": ref}))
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
		{name: "document work", current: "doc", libraries: []string{"books"}, ids: []string{"abcd-book"}, want: []string{"abcd-book", "abcd-paper", "doc"}, books: 1},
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
