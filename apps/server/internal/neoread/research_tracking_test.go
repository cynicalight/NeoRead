package neoread

import (
	"encoding/json"
	"testing"
)

func TestResearchTrackScopeAndResumption(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	if _, err := s.Store.DB.Exec(`UPDATE documents SET library='papers',folders='["Vision/Video"]' WHERE id='doc'`); err != nil {
		t.Fatal(err)
	}
	p := researchProject{Name: "Video", Folder: "Vision", Questions: []researchQuestion{{ID: "q", Text: "研究问题", Terms: "First paragraph"}}, DocumentIDs: []string{}, Memories: []researchMemory{}}
	researchRequest(t, s, "POST", "", p, 201, &p)
	check := func(n int) string {
		t.Helper()
		if err := s.scanResearch(t.Context()); err != nil {
			t.Fatal(err)
		}
		var items []researchDiscovery
		researchRequest(t, s, "GET", "/discoveries", nil, 200, &items)
		if len(items) != n {
			t.Fatalf("wanted %d, got %+v", n, items)
		}
		if n > 0 {
			return items[0].ID
		}
		return ""
	}
	check(0)
	if _, err := s.documentCorpus(t.Context(), "doc", nil); err != nil {
		t.Fatal(err)
	}
	key := check(1)
	if check(1) != key {
		t.Fatal("duplicated scan")
	}
	change := func() { researchRequest(t, s, "PUT", "/"+p.ID, p, 200, &p) }
	p.Questions[0].Paused = true
	change()
	check(0)
	p.Questions[0].Paused = false
	change()
	if check(1) != key {
		t.Fatal("lost review on pause")
	}
	researchRequest(t, s, "DELETE", "/discoveries/"+key, nil, 204, nil)
	check(0)
	p.Questions[0].Terms = "Third"
	change()
	check(1)
	for _, f := range []string{"VisionX", "Vision"} {
		folders, _ := json.Marshal([]string{f})
		if _, err := s.Store.DB.Exec("UPDATE documents SET folders=?", string(folders)); err != nil {
			t.Fatal(err)
		}
		if f == "VisionX" {
			check(0)
		} else {
			check(1)
		}
	}
	p.DocumentIDs = []string{"doc"}
	change()
	check(0)
	p.DocumentIDs = []string{}
	change()
	check(0)
	if _, err := s.Store.DB.Exec("UPDATE documents SET deleted_at='today'"); err != nil {
		t.Fatal(err)
	}
	check(0)
}
