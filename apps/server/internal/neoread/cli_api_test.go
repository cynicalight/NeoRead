package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// textFixture is a parsed two-page paper with a page number, a figure and one
// translated paragraph.
func textFixture(t *testing.T) *Server {
	t.Helper()
	s := testServer(t)
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES('doc','pdf','Concurrency Control','',1,?,?,'papers')", now(), now()); err != nil {
		t.Fatal(err)
	}
	block := func(id string, page int, label, text string) PDFBlock {
		b := PDFBlock{ID: id, Page: page, Label: label, Text: text}
		b.Bounds.X, b.Bounds.Y, b.Bounds.Width, b.Bounds.Height = .1, .3, .6, .1
		return b
	}
	number := block("p1-b3", 1, "number", "1")
	figure := block("p2-b2", 2, "chart", "axis labels")
	figure.Image, figure.Caption = "assets/p2-b2.png", "Figure 1: Throughput under contention."
	m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
		block("p1-b1", 1, "paragraph_title", "Introduction"),
		block("p1-b2", 1, "text", "Long-running transactions block short ones."),
		number,
		block("p2-b1", 2, "text", "We evaluate Oze on TPC-C."),
		figure,
	}}
	dir := s.analysisDir("doc")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	source := "Long-running transactions block short ones."
	if err := s.saveTranslation("doc", TranslationBlock{BlockID: "p1-b2", SourceHash: translationHash(source), Status: "complete", Sentences: []TranslationSentence{{Source: source, Target: "长事务会阻塞短事务。"}}}); err != nil {
		t.Fatal(err)
	}
	return s
}

func decodeBody[T any](t *testing.T, body []byte) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(body, &v); err != nil {
		t.Fatalf("%v: %s", err, body)
	}
	return v
}

func TestDocumentTextReadsParsedPagesInOrder(t *testing.T) {
	s := textFixture(t)
	w := request(t, s, "GET", "/api/documents/doc/text", nil)
	if w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	text := decodeBody[documentText](t, w.Body.Bytes())
	if !text.Parsed || text.Units != 2 || len(text.Blocks) != 4 {
		t.Fatalf("unexpected text: %+v", text)
	}
	if text.Blocks[0].Text != "Introduction" || text.Blocks[3].Text != "Figure 1: Throughput under contention." {
		t.Fatalf("figures read their caption, page numbers are dropped: %+v", text.Blocks)
	}
	if text.Blocks[1].Translation != "" {
		t.Fatal("source side included a translation")
	}

	w = request(t, s, "GET", "/api/documents/doc/text?from=1&to=1&side=both", nil)
	text = decodeBody[documentText](t, w.Body.Bytes())
	if len(text.Blocks) != 2 || text.Blocks[1].Translation != "长事务会阻塞短事务。" || text.Blocks[1].Text == "" {
		t.Fatalf("page range or translation missing: %+v", text.Blocks)
	}
	w = request(t, s, "GET", "/api/documents/doc/text?side=translation&from=2", nil)
	text = decodeBody[documentText](t, w.Body.Bytes())
	for _, b := range text.Blocks {
		if b.Unit != 2 || b.Text != "" {
			t.Fatalf("translation side kept source text or other pages: %+v", b)
		}
	}
	for _, bad := range []string{"?side=all", "?from=0", "?from=3&to=2", "?to=x"} {
		if w := request(t, s, "GET", "/api/documents/doc/text"+bad, nil); w.Code != 400 {
			t.Fatalf("%s: %d", bad, w.Code)
		}
	}
}

func TestDocumentTextReportsUnparsedPDF(t *testing.T) {
	s := testServer(t)
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES('raw','pdf','Raw','',1,?,?,'papers')", now(), now()); err != nil {
		t.Fatal(err)
	}
	w := request(t, s, "GET", "/api/documents/raw/text", nil)
	text := decodeBody[documentText](t, w.Body.Bytes())
	if w.Code != 200 || text.Parsed || len(text.Blocks) != 0 {
		t.Fatalf("%d %+v", w.Code, text)
	}
	if w := request(t, s, "GET", "/api/documents/missing/text", nil); w.Code != 404 {
		t.Fatalf("missing document: %d", w.Code)
	}
}

func TestDocumentTextReadsEPUBChapters(t *testing.T) {
	s := testServer(t)
	w := upload(t, s, "the-art-of-reading.epub", sample(t, "the-art-of-reading.epub"))
	if w.Code != 201 {
		t.Fatalf("import: %d %s", w.Code, w.Body.String())
	}
	doc := decodeBody[Document](t, w.Body.Bytes())
	w = request(t, s, "GET", "/api/documents/"+doc.ID+"/text", nil)
	text := decodeBody[documentText](t, w.Body.Bytes())
	if !text.Parsed || text.Units < 2 || len(text.Blocks) == 0 {
		t.Fatalf("%+v", text)
	}
	w = request(t, s, "GET", "/api/documents/"+doc.ID+"/text?from=2&to=2", nil)
	chapter := decodeBody[documentText](t, w.Body.Bytes())
	if len(chapter.Blocks) == 0 {
		t.Fatal("second chapter is empty")
	}
	for _, b := range chapter.Blocks {
		if b.Unit != 2 || b.Href != chapter.Blocks[0].Href {
			t.Fatalf("chapter range crossed chapters: %+v", b)
		}
	}
}

func TestLibrarySearchMatchesSourceAndTranslation(t *testing.T) {
	s := textFixture(t)
	search := func(query string) []searchHit {
		t.Helper()
		w := request(t, s, "GET", "/api/search?"+query, nil)
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", query, w.Code, w.Body.String())
		}
		return decodeBody[[]searchHit](t, w.Body.Bytes())
	}
	hits := search("q=" + url.QueryEscape("oze TPC-C"))
	if len(hits) != 1 || hits[0].Unit != 2 || hits[0].BlockID != "p2-b1" || hits[0].Side != "source" || hits[0].Title != "Concurrency Control" {
		t.Fatalf("all terms, any case: %+v", hits)
	}
	hits = search("q=" + url.QueryEscape("阻塞"))
	if len(hits) != 1 || hits[0].Side != "translation" || hits[0].Excerpt != "长事务会阻塞短事务。" {
		t.Fatalf("translation hit: %+v", hits)
	}
	if hits = search("q=throughput"); len(hits) != 1 || hits[0].BlockID != "p2-b2" {
		t.Fatalf("figure caption hit: %+v", hits)
	}
	if hits = search("q=oze+missing"); len(hits) != 0 {
		t.Fatalf("a missing term still matched: %+v", hits)
	}
	if hits = search("q=transactions&library=books"); len(hits) != 0 {
		t.Fatalf("library filter ignored: %+v", hits)
	}
	if hits = search("q=e&document=doc&limit=2"); len(hits) != 2 {
		t.Fatalf("limit ignored: %+v", hits)
	}
	for _, bad := range []string{"q=", "q=a&limit=0", "q=a&limit=201", "q=a&library=films"} {
		if w := request(t, s, "GET", "/api/search?"+bad, nil); w.Code != 400 {
			t.Fatalf("%s: %d", bad, w.Code)
		}
	}
	if w := request(t, s, "GET", "/api/search?q=a&document=missing", nil); w.Code != 404 {
		t.Fatalf("missing document: %d", w.Code)
	}
}

func TestSearchExcerptKeepsContextAroundTheTerm(t *testing.T) {
	long := ""
	for range 40 {
		long += "padding "
	}
	excerpt := searchExcerpt(long+"Needle in\n  the haystack "+long, "needle")
	if []rune(excerpt)[0] != '…' || !strings.Contains(excerpt, "Needle in the haystack") {
		t.Fatalf("%q", excerpt)
	}
	if got := searchExcerpt("短文本", "文"); got != "短文本" {
		t.Fatalf("%q", got)
	}
}

func TestImportBumpsLibraryRevision(t *testing.T) {
	s := testServer(t)
	before := s.connectorRevision.Load()
	if w := upload(t, s, "reading-notes.pdf", sample(t, "reading-notes.pdf")); w.Code != 201 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if s.connectorRevision.Load() == before {
		t.Fatal("open windows would not see the imported document")
	}
}

func TestDiscoveryFileIsPrivateAndRemovedOnlyByItsWriter(t *testing.T) {
	root := t.TempDir()
	first := Discovery{URL: "http://127.0.0.1:1", Token: "secret", PID: 1, Version: "dev"}
	remove, err := WriteDiscovery(root, first)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, DiscoveryFile)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm()&0077 != 0 && os.PathSeparator == '/' {
		t.Fatalf("discovery file readable by others: %v", info.Mode())
	}
	data, _ := os.ReadFile(path)
	if decodeBody[Discovery](t, data) != first {
		t.Fatalf("%s", data)
	}
	// A newer server took over; the old one must not delete its file.
	if _, err = WriteDiscovery(root, Discovery{URL: "http://127.0.0.1:2", Token: "other", PID: 2}); err != nil {
		t.Fatal(err)
	}
	remove()
	if _, err = os.Stat(path); err != nil {
		t.Fatal("removed another server's discovery file")
	}
	entries, _ := os.ReadDir(root)
	if len(entries) != 1 {
		t.Fatalf("temporary files left behind: %v", entries)
	}
}

func TestLibrarySearchCancelsWhileWaitingForTranslations(t *testing.T) {
	s := textFixture(t)
	d, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	db := s.Store.DB
	db.SetMaxOpenConns(1)
	conn, err := db.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	waiting := db.Stats().WaitCount
	result := make(chan error, 1)
	coverage := &librarySearchCoverage{}
	go func() {
		_, err := s.searchLibrary(ctx, []Document{d}, searchTerms("Oze"), 0, 10, coverage)
		result <- err
	}()
	deadline := time.Now().Add(3 * time.Second)
	for db.Stats().WaitCount == waiting {
		if time.Now().After(deadline) {
			t.Fatal("translation query never waited for the connection")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) || coverage.Failed != 0 {
			t.Fatalf("canceled PDF search: %v, coverage: %+v", err, coverage)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("search did not return before releasing the connection")
	}
}

func TestLibrarySearchReusesTextAndTracksSourceChanges(t *testing.T) {
	s := textFixture(t)
	d, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	search := func(term string, want int) {
		t.Helper()
		hits, err := s.searchLibrary(t.Context(), []Document{d}, searchTerms(term), 0, 10, nil)
		if err != nil || len(hits) != want {
			t.Fatalf("%s: %v %+v", term, err, hits)
		}
	}
	search("阻塞", 1)
	var warm librarySearchCoverage
	hits, err := s.searchLibrary(t.Context(), []Document{d}, searchTerms("Oze"), 0, 10, &warm)
	if err != nil || len(hits) != 1 || warm.cacheHits != 1 {
		t.Fatalf("expected cached source: %v %+v %+v", err, hits, warm)
	}
	if _, err := s.Store.DB.Exec("DELETE FROM translations WHERE document_id=?", d.ID); err != nil {
		t.Fatal(err)
	}
	search("阻塞", 0)
	source := "Long-running transactions block short ones."
	row := TranslationBlock{BlockID: "p1-b2", SourceHash: translationHash(source), Status: "complete", Sentences: []TranslationSentence{{Source: source, Target: "新增译文"}}}
	if err := s.saveTranslation(d.ID, row); err != nil {
		t.Fatal(err)
	}
	search("新增", 1)
	row.Status = "failed"
	if err := s.saveTranslation(d.ID, row); err != nil {
		t.Fatal(err)
	}
	search("新增", 0)
	filename := filepath.Join(s.analysisDir(d.ID), "manifest.json")
	data, err := os.ReadFile(filename)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filename)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filename, []byte(strings.Replace(string(data), "Oze", "ABC", 1)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(filename, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	search("Oze", 0)
	search("ABC", 1)
	if err := os.Remove(filename); err != nil {
		t.Fatal(err)
	}
	search("ABC", 0)
	var coverage librarySearchCoverage
	if _, err := s.searchLibrary(t.Context(), []Document{d}, searchTerms("ABC"), 0, 10, &coverage); err != nil || coverage.Unparsed != 1 || coverage.Failed != 0 {
		t.Fatalf("missing manifest: %v %+v", err, coverage)
	}
}

func TestLibrarySearchTranslationReadFailure(t *testing.T) {
	s := textFixture(t)
	d, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	search := func(term string, coverage *librarySearchCoverage) []searchHit {
		t.Helper()
		hits, err := s.searchLibrary(t.Context(), []Document{d}, searchTerms(term), 0, 10, coverage)
		if err != nil {
			t.Fatal(err)
		}
		return hits
	}
	if len(search("阻塞", nil)) != 1 {
		t.Fatal("missing initial translation")
	}
	if _, err := s.Store.DB.Exec("UPDATE translations SET body='broken' WHERE document_id=?", d.ID); err != nil {
		t.Fatal(err)
	}
	var coverage librarySearchCoverage
	if hits := search("Oze", &coverage); len(hits) != 1 || hits[0].Side != "source" || coverage.Reasons["translation_read_failed"] != 1 {
		t.Fatalf("partial results: %+v %+v", hits, coverage)
	}
	if len(search("阻塞", &librarySearchCoverage{})) != 0 || len(search("Oze", nil)) != 0 {
		t.Fatal("returned stale translation or partial CLI result")
	}
	if _, err := s.Store.DB.Exec("DELETE FROM translations WHERE document_id=?", d.ID); err != nil {
		t.Fatal(err)
	}
	if len(search("Oze", nil)) != 1 {
		t.Fatal("search did not recover")
	}
	// A failed key query must not be treated as an empty translation set.
	if _, err := s.Store.DB.Exec("ALTER TABLE translations RENAME TO unavailable"); err != nil {
		t.Fatal(err)
	}
	coverage = librarySearchCoverage{}
	if hits := search("Oze", &coverage); len(hits) != 1 || coverage.Reasons["translation_read_failed"] != 1 || coverage.cacheHits != 0 {
		t.Fatalf("translation query failure: %+v %+v", hits, coverage)
	}
}

func TestLibrarySearchCacheIsPerStore(t *testing.T) {
	a, b := textFixture(t), textFixture(t)
	d, err := a.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.searchText(t.Context(), d, nil); err != nil {
		t.Fatal(err)
	}
	if len(a.Store.searchCache.entries) != 1 || len(b.Store.searchCache.entries) != 0 {
		t.Fatal("cache shared across stores")
	}
	if _, err := b.Store.DB.Exec("DELETE FROM translations"); err != nil {
		t.Fatal(err)
	}
	for _, s := range []*Server{b, a} {
		hits, err := s.searchLibrary(t.Context(), []Document{d}, searchTerms("阻塞"), 0, 10, nil)
		if err != nil || (s == a && len(hits) != 1) || (s == b && len(hits) != 0) {
			t.Fatalf("wrong library: %v %+v", err, hits)
		}
	}
}

func TestLibrarySearchCacheBudget(t *testing.T) {
	var cache librarySearchCache
	// Share a small backing string to exercise the full byte budget cheaply.
	block := textBlock{Label: strings.Repeat("x", 1<<16)}
	text := documentText{Blocks: make([]textBlock, 512)}
	for i := range text.Blocks {
		text.Blocks[i] = block
	}
	var key searchTextKey
	cache.put("a", key, text)
	size := cache.bytes
	cache.put("a", key, text)
	cache.put("b", key, text)
	if _, ok := cache.lookup("b", key); !ok || len(cache.entries) != 1 || cache.bytes != size || size <= searchCacheBudget/2 || size > searchCacheBudget {
		t.Fatalf("eviction: %d entries, %d bytes", len(cache.entries), cache.bytes)
	}
	text.Blocks = append(text.Blocks, text.Blocks...)
	cache.put("large", key, text)
	if _, ok := cache.lookup("large", key); ok || cache.bytes != size {
		t.Fatal("oversized entry displaced cached text")
	}
}

func TestLibrarySearchConcurrentReaders(t *testing.T) {
	s := textFixture(t)
	d, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	for _, term := range []string{"Oze", "阻塞", "Introduction", "Throughput"} {
		t.Run(term, func(t *testing.T) {
			t.Parallel()
			hits, err := s.searchLibrary(t.Context(), []Document{d}, searchTerms(term), 0, 10, nil)
			if err != nil || len(hits) != 1 {
				t.Fatalf("%s: %v %+v", term, err, hits)
			}
		})
	}
}
