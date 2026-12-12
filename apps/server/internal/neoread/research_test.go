package neoread

import (
	"bytes"
	"encoding/json"
	"testing"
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
