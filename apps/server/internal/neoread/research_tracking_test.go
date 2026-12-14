package neoread

import (
	"encoding/json"
	"fmt"
	"testing"
)

func TestResearchTrackScopeAndResumption(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	if _, err := s.Store.DB.Exec(`UPDATE documents SET library='papers',folders='["vision/Video"]' WHERE id='doc'`); err != nil {
		t.Fatal(err)
	}
	p := researchProject{Name: "Video", Folder: "Vision", Questions: []researchQuestion{{ID: "q", Text: "研究问题", Terms: "First paragraph"}}, DocumentIDs: []string{}, Memories: []researchMemory{}}
	researchRequest(t, s, "POST", "", p, 201, &p)
	var cursor researchCursor
	check := func(n int) string {
		t.Helper()
		if err := s.scanResearch(t.Context(), &cursor); err != nil {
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
	for _, f := range []string{"VisionX", "VISION", "Vision"} {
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
	p.Folder = "Études"
	change()
	if _, err := s.Store.DB.Exec(`UPDATE documents SET folders='["études/Video"]' WHERE id='doc'`); err != nil {
		t.Fatal(err)
	}
	p.Questions[0].Terms = "First paragraph"
	change()
	check(1)
	if _, err := s.Store.DB.Exec("UPDATE documents SET deleted_at='today'"); err != nil {
		t.Fatal(err)
	}
	check(0)
}

func TestResearchScanPassesStaleBatchAndRetries(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	db := s.Store.DB
	if _, err := db.Exec(`UPDATE documents SET library='papers',folders='["Vision"]',created_at='2026' WHERE id='doc'`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.documentCorpus(t.Context(), "doc", nil); err != nil {
		t.Fatal(err)
	}
	p := researchProject{Name: "Video", Folder: "Vision", Questions: []researchQuestion{{ID: "q", Text: "First paragraph"}}, DocumentIDs: []string{}, Memories: []researchMemory{}}
	researchRequest(t, s, "POST", "", p, 201, &p)
	for i := range 12 {
		key := fmt.Sprintf("stale-%02d", i)
		if _, err := db.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,folders) VALUES(?,'pdf','Stale','',1,'2027','2027','papers','["Vision"]')`, key); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO document_corpora SELECT ?,'stale',revision,body FROM document_corpora WHERE document_id='doc'`, key); err != nil {
			t.Fatal(err)
		}
	}
	var cursor researchCursor
	check := func(n int) {
		if err := s.scanResearch(t.Context(), &cursor); err != nil {
			t.Fatal(err)
		}
		var items []researchDiscovery
		researchRequest(t, s, "GET", "/discoveries", nil, 200, &items)
		if len(items) != n {
			t.Fatalf("got %d discoveries, want %d", len(items), n)
		}
	}
	check(0)
	check(1)
	doc, err := s.Store.Document("stale-00")
	if err != nil {
		t.Fatal(err)
	}
	fingerprint, err := s.corpusFingerprint(doc)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("UPDATE document_corpora SET fingerprint=? WHERE document_id=?", fingerprint, doc.ID); err != nil {
		t.Fatal(err)
	}
	check(2)
}

func TestResearchDiscoveriesFilterBeforeLimit(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	if _, err := s.Store.DB.Exec(`UPDATE documents SET library='papers',folders='["Vision"]' WHERE id='doc'`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.documentCorpus(t.Context(), "doc", nil); err != nil {
		t.Fatal(err)
	}
	project := func(n int) string {
		p := researchProject{Name: "Vision", Folder: "Vision", DocumentIDs: []string{}, Memories: []researchMemory{}}
		for i := range n {
			p.Questions = append(p.Questions, researchQuestion{ID: fmt.Sprint(i), Text: "First paragraph"})
		}
		researchRequest(t, s, "POST", "", p, 201, &p)
		for _, q := range p.Questions {
			if _, err := s.Store.DB.Exec(`INSERT INTO research_reviews SELECT ?,?,?,?,document_id,revision,'{}',? FROM document_corpora WHERE document_id='doc'`, id(), p.ID, q.ID, questionHash(q), fmt.Sprint(n)); err != nil {
				t.Fatal(err)
			}
		}
		return p.ID
	}
	small := project(1)
	project(50)
	var items []researchDiscovery
	researchRequest(t, s, "GET", "/discoveries?project="+small, nil, 200, &items)
	if len(items) != 1 || items[0].ProjectID != small {
		t.Fatalf("expected one project-specific entry, got %d", len(items))
	}
	// The 50 newer reviews still point at the published revision, but the
	// source changed on disk. They must not displace the older valid review.
	db := s.Store.DB
	if _, err := db.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,folders) VALUES('old','pdf','Old','',1,'2025','2025','papers','["Vision"]')`); err != nil {
		t.Fatal(err)
	}
	doc, err := s.Store.Document("old")
	if err != nil {
		t.Fatal(err)
	}
	current, err := s.corpusFingerprint(doc)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO document_corpora SELECT 'old',?,revision,body FROM document_corpora WHERE document_id='doc'`, current); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE research_reviews SET document_id='old' WHERE project_id=?", small); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE document_corpora SET fingerprint='stale' WHERE document_id='doc'"); err != nil {
		t.Fatal(err)
	}
	researchRequest(t, s, "GET", "/discoveries", nil, 200, &items)
	if len(items) != 1 || items[0].ProjectID != small {
		t.Fatalf("stale reviews consumed the limit, got %d items", len(items))
	}
	original, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	restored, err := s.corpusFingerprint(original)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE document_corpora SET fingerprint=? WHERE document_id='doc'", restored); err != nil {
		t.Fatal(err)
	}
	researchRequest(t, s, "GET", "/discoveries", nil, 200, &items)
	if len(items) != 50 {
		t.Fatalf("lost reviews after index recovery: %d", len(items))
	}
}
