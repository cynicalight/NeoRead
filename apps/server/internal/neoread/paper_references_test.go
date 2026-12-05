package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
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

func TestBibliographyRecoversFlattenedEntries(t *testing.T) {
	for _, test := range []struct {
		name string
		text string
		want map[string]string
	}{
		{
			name: "author year",
			text: "Smith, A. 2024. Alpha Paper. Jones, B. (2025). Beta Paper. García-López, C., and Wang, D. 2025a. Gamma Paper.",
			want: map[string]string{
				"author:Smith:2024":         "Smith, A. 2024. Alpha Paper.",
				"author:Jones:2025":         "Jones, B. (2025). Beta Paper.",
				"author:García-López:2025a": "García-López, C., and Wang, D. 2025a. Gamma Paper.",
			},
		},
		{
			name: "numbered",
			text: "1. Smith. Graphs at Scale, Vol. 2. Springer, 2024. 2. Jones. Precision 2.0 and Beyond. 3. Wang. Last Paper.",
			want: map[string]string{
				"1": "1. Smith. Graphs at Scale, Vol. 2. Springer, 2024.",
				"2": "2. Jones. Precision 2.0 and Beyond.",
				"3": "3. Wang. Last Paper.",
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			entries := bibliographyEntries([]PDFBlock{{Label: "reference", Text: test.text}})
			if len(entries) != len(test.want) {
				t.Fatalf("entries: %+v", entries)
			}
			for label, want := range test.want {
				if entry, err := findBibliographyEntry(entries, label); err != nil || entry.text != want {
					t.Errorf("%s: got %q, err=%v; want %q", label, entry.text, err, want)
				}
			}
		})
	}
}

func TestBibliographyAuthorYearAndAmbiguity(t *testing.T) {
	entries := bibliographyEntries([]PDFBlock{
		{Label: "reference_content", Text: "Team Wan, Ang Wang. 2025. Wan: Open and Advanced Models. arXiv:2503.20314."},
		{Label: "reference_content", Text: "Smith, A. 2025a. First paper."},
		{Label: "reference_content", Text: "Smith, A. 2025b. Second paper."},
		{Label: "reference_content", Text: "García-López, J. and Chen, M. Historical trends in 2024. Example Journal, 2026. https://example.org/2020/paper."},
	})
	for _, label := range []string{"author:Wan:2025", "author:Smith:2025a", "author:Smith:2025b", "author:García-López:2026"} {
		if _, err := findBibliographyEntry(entries, label); err != nil {
			t.Fatalf("%s: %+v %v", label, entries, err)
		}
	}
	entries = append(entries, entries[0])
	if _, err := findBibliographyEntry(entries, "author:Wan:2025"); err == nil {
		t.Fatal("ambiguous citation accepted")
	}
	for _, label := range []string{"author:Unknown:2025", "author:Wang:2025", "author:Chen:2026", "author:García-López:2024"} {
		if _, err := findBibliographyEntry(entries, label); err == nil {
			t.Fatalf("incorrect citation accepted: %s", label)
		}
	}
}

func TestBibliographyKeepsUnnumberedVenueContinuations(t *testing.T) {
	for _, label := range []string{"reference", "reference_content"} {
		t.Run(label, func(t *testing.T) {
			blocks := []PDFBlock{
				{Label: label, Text: "Smith, A. Learning Graphs at Scale."},
				{Label: label, Text: "International Conference on Learning Representations, 2024."},
				{Label: label, Text: "Jane Jones and Alex Brown. 2025. Other Topics in Graphs."},
			}
			entries := bibliographyEntries(blocks)
			entry, err := findBibliographyEntry(entries, "author:Smith:2024")
			if len(entries) != 2 || err != nil || entry.text != blocks[0].Text+" "+blocks[1].Text {
				t.Fatalf("entries: %+v, match: %+v, err: %v", entries, entry, err)
			}
		})
	}
}

func TestBibliographyResolvesAuthorListsAgainstKnownAuthors(t *testing.T) {
	const smithJones = "Smith, A., and Jones, B. (2025). Learning Graphs at Scale."
	const smithJonesBrown = "Alex Smith, Jane Jones, and Charlie Brown. 2025. Methods for Graph Research."
	const smithHyphenatedInitials = "Smith, A.-B., Jones, C., and Brown, D. 2025. Methods for Graph Research."
	const smithNonbreakingHyphen = "Smith, A.‑B., Jones, C., and Brown, D. 2025. Methods for Graph Research."
	for _, test := range []struct {
		label, want string
		references  []string
	}{
		{"author-list:Notably,Smith,Jones:2025", smithJones, []string{smithJones}},
		{"author-list:Smith,Jones,Brown:2025", smithJonesBrown, []string{smithJones, smithJonesBrown}},
		{"author-list:Indeed,Smith,Jones,Brown:2025", smithJonesBrown, []string{smithJonesBrown}},
		{"author-list:Smith,Jones,Brown:2025", smithHyphenatedInitials, []string{smithHyphenatedInitials}},
		{"author-list:Smith,Jones,Brown:2025", smithNonbreakingHyphen, []string{smithNonbreakingHyphen}},
		{"author-list:Indeed,Smith,Jones,Brown:2025", "", []string{smithJonesBrown, "Indeed, P., Smith, A., Jones, B., and Brown, C. 2025. Other Study Methods."}},
		{"author-list:Smith,Jones,Brown:2025", "", []string{"Brown, C. 2025. A Single Author.", "Smith, A., Brown, C., and Jones, B. 2025. Different Author Order."}},
	} {
		blocks := make([]PDFBlock, 0, len(test.references))
		for _, reference := range test.references {
			blocks = append(blocks, PDFBlock{Label: "reference", Text: reference})
		}
		entry, err := findBibliographyEntry(bibliographyEntries(blocks), test.label)
		if entry.text != test.want || (err != nil) != (test.want == "") {
			t.Errorf("%q: got %q, err=%v; want %q", test.label, entry.text, err, test.want)
		}
	}
}

func TestBibliographyAuthorYearWithNumericLabels(t *testing.T) {
	for _, prefix := range []string{"9.", "10.", "[10]"} {
		reference := prefix + " Smith, A. 2024. Alpha Research Paper."
		entries := bibliographyEntries([]PDFBlock{{Label: "reference_content", Text: reference}})
		entry, err := findBibliographyEntry(entries, "author:Smith:2024")
		if err != nil || entry.text != reference {
			t.Errorf("%q: %+v, err=%v", prefix, entry, err)
		}
	}
}

func TestPaperReferenceLookupMatchesLocalTitleBeforeContactingScholar(t *testing.T) {
	for _, test := range []struct {
		name, reference string
		localTitles     []string
		wantLocal       bool
	}{
		{"matches one title", "10. Smith, A. 2024. Alpha Research Paper.", []string{"alpha research  paper"}, true},
		{"matches quoted title", `[10] A. Smith, “Alpha Research Paper,” Journal, 2024.`, []string{"Alpha Research Paper"}, true},
		{"leaves duplicate titles ambiguous", "[10] A. Smith. Alpha Research Paper. Journal, 2024.", []string{"Alpha Research Paper", "Alpha Research Paper"}, false},
		{"leaves unidentified text unresolved", "[10] Unparsed bibliography text", []string{"Unparsed bibliography text"}, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := referenceFixture(t, test.reference)
			hits := scholarFixture(t, s)
			for index, title := range test.localTitles {
				if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,metadata)
 VALUES(?,'pdf',?,'',1,?,?,'papers',?)`, "local-"+strconv.Itoa(index), title, now(), now(), jsonText(PaperMetadata{Abstract: "Local abstract."})); err != nil {
					t.Fatal(err)
				}
			}
			w := request(t, s, "POST", "/api/documents/doc/references/lookup", strings.NewReader(`{"label":"10"}`))
			var result paperReference
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if test.wantLocal {
				if result.DocumentID != "local-0" || result.Title != test.localTitles[0] ||
					result.Metadata.Abstract != "Local abstract." || result.LookupError != "" || hits.Load() != 0 {
					t.Fatalf("local lookup: %+v, upstream requests: %d", result, hits.Load())
				}
			} else if result.DocumentID != "" || result.Title != "" || result.LookupError == "" || hits.Load() == 0 {
				t.Fatalf("unresolved lookup: %+v, upstream requests: %d", result, hits.Load())
			}
		})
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
	if _, err := s.savePaperReference(context.Background(), "doc", value); err != nil {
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

func TestReferenceDocumentMatchesIdentifiersBeforeTitle(t *testing.T) {
	reference := paperReference{Title: "Same title", Metadata: PaperMetadata{DOI: "10.1000/target", ArXiv: "solv-int/9901001v2"}}
	docs := []Document{
		{ID: "same-title", Type: "pdf", Title: reference.Title},
		{ID: "conflicting-doi", Type: "pdf", Title: reference.Title, Metadata: PaperMetadata{DOI: "10.1000/other"}},
		{ID: "legacy-arxiv", Type: "pdf", Metadata: PaperMetadata{ArXiv: "solv-int/9901001v3"}},
		{ID: "wrong-arxiv", Type: "pdf", Metadata: PaperMetadata{ArXiv: "solv-int/9901002"}},
		{ID: "exact-doi", Type: "pdf", Metadata: PaperMetadata{DOI: "https://doi.org/10.1000/TARGET"}},
	}
	if got := matchReferenceDocument(reference, docs); got.ID != "exact-doi" {
		t.Fatalf("expected DOI match, got %q", got.ID)
	}
	if got := matchReferenceDocument(reference, docs[:4]); got.ID != "legacy-arxiv" {
		t.Fatalf("expected legacy arXiv match, got %q", got.ID)
	}
	if got := matchReferenceDocument(reference, docs[1:2]); got.ID != "" {
		t.Fatalf("accepted contradictory DOI: %q", got.ID)
	}
	duplicate := Document{ID: "ambiguous-title", Type: "pdf", Title: reference.Title}
	if got := matchReferenceDocument(reference, []Document{docs[0], duplicate}); got.ID != "" {
		t.Fatalf("accepted ambiguous title: %q", got.ID)
	}
}

func TestReferenceCachePreservesFieldsAcrossStaleWrites(t *testing.T) {
	s := referenceFixture(t, "[1] Paper.")
	ctx := t.Context()
	value := paperReference{Reference: "[1] Paper.", Title: "Paper", Metadata: PaperMetadata{Abstract: "Abstract"}}
	if _, err := s.savePaperReference(ctx, "doc", value); err != nil {
		t.Fatal(err)
	}
	for _, field := range [][2]string{
		{"$.metadata.translatedTitle", "标题"},
		{"$.translatedAbstract", "摘要"},
		{"$.metadata.translatedTitle", "迟到的译文"},
	} {
		if err := s.saveReferenceTranslation(ctx, "doc", value.Reference, field[0], field[1]); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.savePaperReference(ctx, "doc", value)
	if err != nil || got.Metadata.TranslatedTitle != "标题" || got.TranslatedAbstract != "摘要" {
		t.Fatalf("lost completed translations: %+v, %v", got, err)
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
