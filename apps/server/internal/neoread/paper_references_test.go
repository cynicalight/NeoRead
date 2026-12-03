package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func referenceFixture(t *testing.T, text string) *Server {
	t.Helper()
	s, _, m := translationFixture(t)
	b := m.Blocks[0]
	b.Label, b.Text = "reference_content", text
	m.Blocks = append(m.Blocks, b)
	m.Blocks[len(m.Blocks)-1].ID = "p1-b3"
	data, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestBibliographyEntriesPreserveNumericBoundariesAndContinuations(t *testing.T) {
	blocks := []PDFBlock{
		{Label: "text", Text: "[1] not a reference"},
		{Label: "reference", Text: "References"},
		{Label: "reference_content", Text: "[1] Alice. First paper, 2025. [2] Bob. Second paper."},
		{Label: "reference_content", Text: "In Proceedings, 2024. doi:10.1000/second."},
		{Label: "reference_content", Text: "[3] Carol. Third paper.\n[4] Dave. Fourth paper."},
	}
	entries := bibliographyEntries(blocks)
	if len(entries) != 4 {
		t.Fatalf("entries: %+v", entries)
	}
	entry, err := findBibliographyEntry(entries, "2")
	if err != nil || !strings.Contains(entry.text, "doi:10.1000/second") || strings.Contains(entry.text, "Third") {
		t.Fatalf("entry: %+v %v", entry, err)
	}
}

func TestBibliographyAuthorYearAndAmbiguity(t *testing.T) {
	entries := bibliographyEntries([]PDFBlock{
		{Label: "reference_content", Text: "Team Wan, Ang Wang. 2025. Wan: Open and Advanced Models. arXiv:2503.20314."},
		{Label: "reference_content", Text: "Smith, A. 2025a. First paper."},
		{Label: "reference_content", Text: "Smith, A. 2025b. Second paper."},
	})
	for _, label := range []string{"author:Wan:2025", "author:Smith:2025a", "author:Smith:2025b"} {
		if _, err := findBibliographyEntry(entries, label); err != nil {
			t.Fatalf("%s: %+v %v", label, entries, err)
		}
	}
	entries = append(entries, entries[0])
	if _, err := findBibliographyEntry(entries, "author:Wan:2025"); err == nil {
		t.Fatal("ambiguous citation accepted")
	}
	if _, err := findBibliographyEntry(entries, "author:Unknown:2025"); err == nil {
		t.Fatal("unknown citation accepted")
	}
}

func TestPaperReferenceLookupCachesWithoutImportAndTracksLibraryMembership(t *testing.T) {
	s := referenceFixture(t, "[81] Vaswani et al. Attention Is All You Need. arXiv:1706.03762.")
	hits := scholarFixture(t, s)
	lookup := func() paperReference {
		t.Helper()
		w := request(t, s, "POST", "/api/documents/doc/references/lookup", strings.NewReader(`{"label":"81"}`))
		if w.Code != 200 {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		var value paperReference
		if err := json.Unmarshal(w.Body.Bytes(), &value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	value := lookup()
	if value.Title != "Attention Is All You Need" || value.Metadata.Abstract != "Abstract text." || value.DocumentID != "" {
		t.Fatalf("%+v", value)
	}
	docs, _ := s.Store.Documents()
	if len(docs) != 1 {
		t.Fatal("lookup imported a paper")
	}
	count := hits.Load()
	if value = lookup(); hits.Load() != count || value.Title == "" {
		t.Fatal("cache was not reused")
	}
	w := request(t, s, "POST", "/api/documents/resolve", strings.NewReader(`{"ref":"1706.03762"}`))
	var imported Document
	_ = json.Unmarshal(w.Body.Bytes(), &imported)
	if value = lookup(); value.DocumentID != imported.ID || imported.ID == "" {
		t.Fatalf("membership: %+v %s", value, w.Body.String())
	}
	if _, err := s.Store.DB.Exec("UPDATE documents SET deleted_at='today' WHERE id=?", imported.ID); err != nil {
		t.Fatal(err)
	}
	if value = lookup(); value.DocumentID != "" {
		t.Fatal("trashed paper remained readable")
	}
}

func TestPaperReferenceLookupFailureKeepsOriginalAndAllowsRetry(t *testing.T) {
	s := referenceFixture(t, "[1] Vaswani. Attention Is All You Need. arXiv:1706.03762.")
	scholarFixture(t, s)
	original := s.scholar.ArXivAPI
	s.scholar.ArXivAPI = s.scholar.Crossref
	w := request(t, s, "POST", "/api/documents/doc/references/lookup", strings.NewReader(`{"label":"1"}`))
	var value paperReference
	_ = json.Unmarshal(w.Body.Bytes(), &value)
	if w.Code != 200 || value.Reference == "" || value.LookupError == "" || value.Title != "" {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	s.scholar.ArXivAPI = original
	w = request(t, s, "POST", "/api/documents/doc/references/lookup", strings.NewReader(`{"label":"1"}`))
	_ = json.Unmarshal(w.Body.Bytes(), &value)
	if w.Code != 200 || value.Title == "" {
		t.Fatalf("retry: %s", w.Body.String())
	}
}

func TestPaperReferenceCacheFollowsSourceAndDocumentLifetime(t *testing.T) {
	s := referenceFixture(t, "[1] Vaswani. Attention Is All You Need. arXiv:1706.03762.")
	hits := scholarFixture(t, s)
	lookup := func() paperReference {
		t.Helper()
		w := request(t, s, "POST", "/api/documents/doc/references/lookup", strings.NewReader(`{"label":"1"}`))
		var result paperReference
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		return result
	}
	original := lookup()
	count := hits.Load()
	layout, _ := s.readLayout("doc")
	layout.Blocks[len(layout.Blocks)-1].Text += " Updated bibliography."
	data, _ := json.Marshal(layout)
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	updated := lookup()
	if updated.Reference == original.Reference || hits.Load() <= count {
		t.Fatal("changed bibliography reused stale cache")
	}
	if _, err := s.Store.DB.Exec("DELETE FROM documents WHERE id='doc'"); err != nil {
		t.Fatal(err)
	}
	var remaining int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM reference_papers").Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("orphaned cache: %d %v", remaining, err)
	}
}

func TestPaperReferenceTranslationCachesCompletedFieldsAndRetriesFailure(t *testing.T) {
	s := referenceFixture(t, "[1] Paper.")
	value := paperReference{Reference: "[1] Paper.", Title: "Title", Metadata: PaperMetadata{Abstract: "Abstract"}}
	if err := s.savePaperReference(context.Background(), "doc", value); err != nil {
		t.Fatal(err)
	}
	upstream, calls := fakeAPI(t, func(n int, _ apiCall) string {
		if n == 1 {
			return "中文标题"
		}
		if n == 2 {
			return " "
		}
		return "中文摘要"
	})
	config := AIConfig{Primary: "api", API: APIConnection{URL: upstream.URL + "/v1", Key: "sk-test"}, TranslationModels: map[string]string{"api": "deepseek-flash"}}
	passModels(&config, map[string]bool{"deepseek-flash": false})
	if err := s.writeAIConfig(config); err != nil {
		t.Fatal(err)
	}
	w := request(t, s, "POST", "/api/documents/doc/references/translate", strings.NewReader(`{"reference":"[1] Paper."}`))
	if w.Code != 502 {
		t.Fatalf("accepted empty abstract: %d %s", w.Code, w.Body.String())
	}
	cached, ok := s.cachedPaperReference(context.Background(), "doc", value.Reference)
	if !ok || cached.Metadata.TranslatedTitle != "中文标题" || cached.TranslatedAbstract != "" {
		t.Fatalf("partial save: %+v", cached)
	}
	w = request(t, s, "POST", "/api/documents/doc/references/translate", strings.NewReader(`{"reference":"[1] Paper."}`))
	if w.Code != 200 {
		t.Fatalf("retry: %d %s", w.Code, w.Body.String())
	}
	cached, _ = s.cachedPaperReference(context.Background(), "doc", value.Reference)
	if cached.TranslatedAbstract != "中文摘要" || len(calls()) != 3 {
		t.Fatalf("%+v calls=%d", cached, len(calls()))
	}
}

func TestPaperReferenceLookupCancellationAndInputBoundaries(t *testing.T) {
	s := referenceFixture(t, "[1] Author. Paper. arXiv:1706.03762.")
	scholarFixture(t, s)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
	defer upstream.Close()
	s.scholar.ArXivAPI = upstream.URL
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := httptest.NewRequest("POST", "/api/documents/doc/references/lookup", strings.NewReader(`{"label":"1"}`)).WithContext(ctx)
	r.Header.Set("Authorization", "Bearer test-secret")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	if _, ok := s.cachedPaperReference(context.Background(), "doc", "[1] Author. Paper. arXiv:1706.03762."); ok {
		t.Fatal("cancelled result cached")
	}
	for _, body := range []string{`{"label":""}`, `{"label":"1","extra":true}`, `{"label":"` + strings.Repeat("a", 201) + `"}`} {
		if got := request(t, s, "POST", "/api/documents/doc/references/lookup", strings.NewReader(body)); got.Code != 400 {
			t.Fatalf("%d %s", got.Code, got.Body.String())
		}
	}
}
