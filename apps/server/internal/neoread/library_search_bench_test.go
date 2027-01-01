package neoread

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// The first scan starts with a new Store. Timed scans alternate queries and
// visit every PDF, including the half with a saved translation.
func BenchmarkLibrarySearch(b *testing.B) {
	store, err := OpenStore(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer store.DB.Close()
	s := NewServer(store, "test-secret", "")
	defer s.Close()
	m := layoutManifest{Pages: 10}
	for n := 0; n < 160; n++ {
		page := n/16 + 1
		block := PDFBlock{ID: fmt.Sprintf("p%d-b%d", page, n%16+1), Page: page, Label: "text", Text: strings.Repeat("Long-running transactions block short ones. ", 4)}
		block.Bounds.Width, block.Bounds.Height = .7, .05
		m.Blocks = append(m.Blocks, block)
	}
	m.Blocks[0].Text = "Throughput under contention."
	data, err := json.Marshal(m)
	if err != nil {
		b.Fatal(err)
	}
	docs := make([]Document, 40)
	for i := range docs {
		id := fmt.Sprintf("pdf-%02d", i)
		docs[i] = Document{ID: id, Type: "pdf", Title: id, Library: "papers"}
		if _, err := store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES(?,'pdf',?,'',1,?,?,'papers')", id, id, now(), now()); err != nil {
			b.Fatal(err)
		}
		if err := os.MkdirAll(s.analysisDir(id), 0700); err != nil {
			b.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(s.analysisDir(id), "manifest.json"), data, 0600); err != nil {
			b.Fatal(err)
		}
		if i%2 == 0 {
			if err := s.saveTranslation(id, TranslationBlock{BlockID: m.Blocks[0].ID, SourceHash: translationHash(m.Blocks[0].Text), Status: "complete", Sentences: []TranslationSentence{{Source: m.Blocks[0].Text, Target: "吞吐量"}}}); err != nil {
				b.Fatal(err)
			}
		}
	}
	scan := func(term string) []searchHit {
		var coverage librarySearchCoverage
		hits, err := s.searchLibrary(b.Context(), docs, searchTerms(term), 0, 100, &coverage)
		if err != nil || coverage.Scanned != len(docs) || coverage.Failed != 0 {
			b.Fatalf("%v %+v", err, coverage)
		}
		return hits
	}
	start := time.Now()
	source := scan("throughput")
	cold := time.Since(start)
	translated := scan("吞吐量")
	if len(source) != 40 || len(translated) != 20 {
		b.Fatalf("source %d translation %d", len(source), len(translated))
	}
	results, _ := json.Marshal([][]searchHit{source, translated})
	b.Logf("ordered hits sha256 %x", sha256.Sum256(results))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		term, want := "throughput", source
		if i%2 != 0 {
			term, want = "吞吐量", translated
		}
		if !reflect.DeepEqual(scan(term), want) {
			b.Fatal("search results changed")
		}
	}
	b.ReportMetric(float64(cold.Microseconds())/1000, "ms/first")
}
