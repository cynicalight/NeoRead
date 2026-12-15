package neoread

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

const projectsPath = "/api/workbench/research"

func researchRequest(t *testing.T, s *Server, method, path string, input any, status int, output any) {
	t.Helper()
	body, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	w := request(t, s, method, projectsPath+path, bytes.NewReader(body))
	if w.Code != status {
		t.Fatalf("%s %s: want %d, got %d %s", method, path, status, w.Code, w.Body.String())
	}
	if output != nil {
		if err := json.Unmarshal(w.Body.Bytes(), output); err != nil {
			t.Fatal(err)
		}
	}
}

func TestResearchSourceValidationDiagnostics(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	corpus, err := s.documentCorpus(t.Context(), "doc", nil)
	if err != nil {
		t.Fatal(err)
	}
	logs, err := diagnostics.New(filepath.Join(s.Store.Root, "logs"), "source")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	src := &researchHit{DocumentID: "doc", Revision: corpus.Revision, BlockID: "missing", Text: "PRIVATE_EXCERPT"}
	p := researchProject{Name: "Reading", DocumentIDs: []string{"doc"}, Questions: []researchQuestion{},
		Memories: []researchMemory{{ID: "m", Kind: "finding", Text: "note", Source: src}}}
	check := func(status int, code string) {
		t.Helper()
		w := request(t, s, "POST", projectsPath, bytes.NewBufferString(jsonText(p)))
		if w.Code != status {
			t.Fatalf("wanted %d, got %d: %s", status, w.Code, w.Body)
		}
		events := exportedDiagnosticEvents(t, logs, s.Store.Root)["research.source.validation"]
		for _, event := range events {
			if event["requestId"] == w.Header().Get("X-NeoRead-Request-ID") && event["errorCode"] == code {
				if bytes.Contains([]byte(jsonText(event)), []byte(src.Text)) {
					t.Fatal("private excerpt in diagnostic")
				}
				return
			}
		}
		t.Errorf("missing %q diagnostic: %v", code, events)
	}
	check(409, "source_stale")
	src.BlockID = corpus.Passages[0].ID
	if _, err := s.Store.DB.Exec("UPDATE document_corpora SET body='invalid'"); err != nil {
		t.Fatal(err)
	}
	check(500, "passage_decode")
	if _, err := s.Store.DB.Exec("ALTER TABLE document_corpora RENAME TO unavailable_corpora"); err != nil {
		t.Fatal(err)
	}
	check(500, "revision_read")
}

func TestResearchChineseSubstringAlongsideExactMatch(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	path := filepath.Join(s.Store.Root, "cache", "doc", "a.xhtml")
	if err := os.WriteFile(path, []byte("<html><body><h1>视频</h1><p>视频理解需要密集采样</p><p>分层采样策略</p></body></html>"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.documentCorpus(t.Context(), "doc", nil); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		query string
		want  []string
	}{
		{"视频", []string{"视频", "视频理解需要密集采样"}},
		{"视频 采样", []string{"视频", "视频理解需要密集采样", "分层采样策略"}},
		{"理解 采样", []string{"视频理解需要密集采样", "分层采样策略"}},
	} {
		result, err := s.researchSearch(t.Context(), []string{"doc"}, tc.query, false)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, hit := range result.Hits {
			got = append(got, hit.Text)
		}
		if !slices.Equal(got, tc.want) {
			t.Errorf("%q: got %q, want %q", tc.query, got, tc.want)
		}
	}
}

func TestResearchProjectLifecycle(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	corpus, err := s.documentCorpus(t.Context(), "doc", nil)
	if err != nil {
		t.Fatal(err)
	}
	data := map[string]any{"name": "Reading", "documentIds": []string{"doc"}, "questions": []any{map[string]any{"id": "q", "text": "First paragraph"}}, "memories": []any{}}
	var project map[string]any
	researchRequest(t, s, "POST", "", data, 201, &project)
	path := "/" + project["id"].(string)
	var result struct{ Hits []map[string]any }
	researchRequest(t, s, "POST", path+"/search", map[string]any{"query": "First paragraph", "version": 1}, 200, &result)
	if len(result.Hits) == 0 || result.Hits[0]["revision"] != corpus.Revision || result.Hits[0]["location"] == nil {
		t.Fatal(result)
	}
	project["memories"] = []any{map[string]any{"id": "m", "kind": "finding", "text": "first", "source": result.Hits[0]}}
	researchRequest(t, s, "PUT", path, project, 200, nil)
	researchRequest(t, s, "PUT", path, project, 409, nil)
	researchRequest(t, s, "DELETE", path+"?version=1", nil, 409, nil)
	s2 := NewServer(s.Store, "test-secret", "")
	defer s2.Close()
	var all struct {
		Projects []struct {
			Version  int
			Memories []struct{ Text string }
		}
	}
	researchRequest(t, s2, "GET", "", nil, 200, &all)
	if len(all.Projects) != 1 || all.Projects[0].Version != 2 || all.Projects[0].Memories[0].Text != "first" {
		t.Fatal(all)
	}
	researchRequest(t, s, "DELETE", path+"?version=2", nil, 204, nil)
	researchRequest(t, s, "POST", path+"/search", map[string]any{"query": "First", "version": 2}, 404, nil)
	if _, err := s.Store.Document("doc"); err != nil {
		t.Fatal("project deletion removed document")
	}
}

func TestResearchScopeNeverExpands(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	if _, err := s.documentCorpus(t.Context(), "doc", nil); err != nil {
		t.Fatal(err)
	}
	var p map[string]any
	researchRequest(t, s, "POST", "", map[string]any{"name": "Empty", "questions": []any{}, "memories": []any{}, "documentIds": []string{}}, 201, &p)
	path := "/" + p["id"].(string)
	var result struct{ Hits []any }
	researchRequest(t, s, "POST", path+"/search", map[string]any{"query": "First", "version": 1}, 200, &result)
	if len(result.Hits) != 0 {
		t.Fatal("searched entire library")
	}
	p["documentIds"] = []string{"doc", "doc"}
	researchRequest(t, s, "PUT", path, p, 400, nil)
	p["documentIds"] = []string{"doc"}
	researchRequest(t, s, "PUT", path, p, 200, nil)
	if _, err := s.Store.DB.Exec("UPDATE documents SET deleted_at='today' WHERE id='doc'"); err != nil {
		t.Fatal(err)
	}
	researchRequest(t, s, "POST", path+"/search", map[string]any{"query": "First", "version": 2}, 200, &result)
	if len(result.Hits) != 0 {
		t.Fatal("trashed source returned")
	}
}
