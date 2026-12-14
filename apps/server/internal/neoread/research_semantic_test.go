package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"neoread.local/server/internal/diagnostics"
)

func TestResearchDownloadDiagnostics(t *testing.T) {
	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })
	http.DefaultTransport = webRoundTrip(func(r *http.Request) (*http.Response, error) {
		return nil, errors.New("offline")
	})
	for _, tc := range []struct {
		reason, level, outcome string
		status                 int
	}{
		{"canceled", "info", "cancelled", 499},
		{"timeout", "error", "failed", http.StatusGatewayTimeout},
		{"network", "error", "failed", http.StatusBadGateway},
	} {
		t.Run(tc.reason, func(t *testing.T) {
			s := testServer(t)
			logs, err := diagnostics.New(filepath.Join(s.Store.Root, "logs"), "download")
			if err != nil {
				t.Fatal(err)
			}
			s.SetDiagnostics(logs)
			ctx := t.Context()
			switch tc.reason {
			case "canceled":
				c, cancel := context.WithCancel(ctx)
				cancel()
				ctx = c
			case "timeout":
				c, cancel := context.WithTimeout(ctx, 0)
				defer cancel()
				ctx = c
			}
			w := httptest.NewRecorder()
			s.installResearchModel(w, httptest.NewRequestWithContext(ctx, "POST", "/api/workbench/research/model", nil))
			events := exportedDiagnosticEvents(t, logs, s.Store.Root)["research.model.download"]
			if w.Code != tc.status || len(events) != 1 || events[0]["errorCode"] != tc.reason ||
				events[0]["level"] != tc.level || events[0]["outcome"] != tc.outcome {
				t.Fatalf("status %d, download events %v", w.Code, events)
			}
		})
	}
}

func TestResearchFusion(t *testing.T) {
	a, b, c := researchKey{"a", "1", "1"}, researchKey{"b", "2", "1"}, researchKey{"c", "1", "1"}
	if keys := researchFusion([]researchKey{a, b}, []researchKey{c, b}); !slices.Equal(keys, []researchKey{b, a, c}) {
		t.Fatal(keys)
	}
}

func TestResearchWithoutModelKeepsKeywordResults(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	if _, err := s.documentCorpus(t.Context(), "doc", nil); err != nil {
		t.Fatal(err)
	}
	result, err := s.researchSearch(t.Context(), []string{"doc"}, "First", true)
	if err != nil || len(result.Hits) == 0 || result.Semantic != "unavailable" {
		t.Fatal(err, result)
	}
}

// Optional real-model smoke test. All text below is synthetic.
func TestResearchMultilingual(t *testing.T) {
	dir := os.Getenv("NEOREAD_TEST_E5")
	if dir == "" {
		t.Skip("set NEOREAD_TEST_E5 to a local multilingual-e5-small model directory")
	}
	s, _ := epubRangeFixture(t, nil)
	if _, err := s.documentCorpus(t.Context(), "doc", nil); err != nil {
		t.Fatal(err)
	}
	path := s.researchModelDir()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dir, path); err != nil {
		t.Fatal(err)
	}
	docs := []string{"Models recognize brief events in long videos with dense frame sampling.", "Patients with type 2 diabetes received insulin to manage blood glucose.", "The battery degrades rapidly under repeated high temperature charging.", "Ocean warming caused widespread coral bleaching.", "The telescope observed the collision of two black holes.", "The price of housing rose after interest rates fell.", "The crop yield depends on seasonal rainfall.", "Aspirin reduces inflammation.", "Graph neural networks predict molecular properties.", "A low latency speech recognizer converts audio to transcripts."}
	queries := []string{"长视频中如何识别短暂的事件", "如何降低糖尿病患者的血糖", "高温对电池寿命的影响", "海水变暖与珊瑚白化", "黑洞合并的天文观测", "房贷利率与房价"}
	var rev string
	if err := s.Store.DB.QueryRow("SELECT revision FROM document_corpora WHERE document_id='doc'").Scan(&rev); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec("DELETE FROM document_passages_fts"); err != nil {
		t.Fatal(err)
	}
	var corpus documentCorpus
	for i, txt := range docs {
		corpus.Passages = append(corpus.Passages, documentPassage{ID: string(rune('0' + i)), Text: txt})
		if _, err := s.Store.DB.Exec("INSERT INTO document_passages_fts VALUES(?,?,?,?)", "doc", rev, i, txt); err != nil {
			t.Fatal(err)
		}
	}
	raw, _ := json.Marshal(corpus)
	if _, err := s.Store.DB.Exec("UPDATE document_corpora SET body=? WHERE document_id='doc'", string(raw)); err != nil {
		t.Fatal(err)
	}
	scope := map[string]string{"doc": rev}
	first, top5, lex := 0, 0, 0
	for i, q := range queries {
		started := time.Now()
		kw, err := s.researchKeywords(t.Context(), scope, q)
		if err != nil {
			t.Fatal(err)
		}
		if len(kw) > 0 {
			lex++
		}
		keys, pending, err := s.semanticKeys(t.Context(), scope, q)
		if err != nil || pending {
			t.Fatal(err, pending)
		}
		pos := slices.IndexFunc(keys, func(k researchKey) bool { return k.block == string(rune('0'+i)) })
		if pos == 0 {
			first++
		}
		if pos >= 0 && pos < 5 {
			top5++
		}
		t.Logf("query %d rank %d elapsed %v", i, pos+1, time.Since(started))
	}
	var count, size int
	if err := s.Store.DB.QueryRow("SELECT count(*),sum(length(vector)) FROM research_vectors").Scan(&count, &size); err != nil {
		t.Fatal(err)
	}
	t.Logf("lexical %d, top1 %d, top5 %d of %d; vectors %d bytes", lex, first, top5, len(queries), size)
	if _, err := s.Store.DB.Exec("UPDATE document_corpora SET revision='new' WHERE document_id='doc'"); err != nil {
		t.Fatal(err)
	}
	var old int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM research_vectors").Scan(&old); err != nil || old != 0 {
		t.Fatal("outdated embeddings survived", err)
	}
	if top5 < len(queries) || count != len(docs) {
		t.Fatal("semantic search or caching failed")
	}
}

func TestResearchWorkerDiagnostics(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node unavailable")
	}
	s := testServer(t)
	dir := t.TempDir()
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_CORPUS_PROCESSOR", filepath.Join(dir, "corpus.mjs"))
	for _, tc := range []struct {
		code string
		want ErrorKind
	}{
		{"process.stderr.write('private input'); process.exit(1)", "embedding_process"},
		{"process.stdout.write('short')", "embedding_output"},
		{"", ErrorTimeout},
	} {
		if err := os.WriteFile(filepath.Join(dir, "research-embed.mjs"), []byte(tc.code), 0600); err != nil {
			t.Fatal(err)
		}
		ctx := t.Context()
		if tc.want == ErrorTimeout {
			expired, cancel := context.WithTimeout(ctx, 0)
			defer cancel()
			ctx = expired
		}
		_, err := s.embedResearch(ctx, []string{"query: example"})
		if got := errorKind(err); got != tc.want {
			t.Errorf("got %s, want %s", got, tc.want)
		}
	}
}
