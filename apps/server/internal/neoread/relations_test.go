package neoread

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestRelatedDocumentsAtLimit(t *testing.T) {
	s := testServer(t)
	ids := uploadPapers(t, s, maxRelations+2)
	for _, other := range ids[1 : maxRelations+1] {
		a, b := relationPair(ids[0], other)
		if _, err := s.Store.DB.Exec("INSERT INTO document_relations VALUES(?,?,?)", a, b, now()); err != nil {
			t.Fatal(err)
		}
	}
	request(t, s, "POST", "/api/documents/"+ids[2]+"/trash", nil)
	put := func(a, b string, want int) {
		t.Helper()
		if w := request(t, s, "PUT", "/api/documents/"+a+"/related/"+b, nil); w.Code != want {
			t.Fatalf("got %d, want %d: %s", w.Code, want, w.Body.String())
		}
	}
	put(ids[1], ids[0], 200)
	put(ids[2], ids[0], 404)
	put(ids[0], ids[maxRelations+1], 400)
	put(ids[maxRelations+1], ids[0], 400)
	put(ids[1], ids[maxRelations+1], 200)
	for _, master := range []string{ids[0], ids[maxRelations+1]} {
		w := request(t, s, "POST", "/api/documents/"+master+"/merge", strings.NewReader(`{"from":["`+ids[1]+`"]}`))
		if w.Code != 400 || !strings.Contains(w.Body.String(), errRelationLimit.Error()) {
			t.Fatal(w.Body.String())
		}
		if duplicate, _ := s.Store.Document(ids[1]); duplicate.DeletedAt != "" {
			t.Fatal("failed merge trashed the duplicate")
		}
	}
	request(t, s, "DELETE", "/api/documents/"+ids[1]+"/related/"+ids[0], nil)
	put(ids[maxRelations+1], ids[0], 200)
}

func TestDismissedRelatedIsDirectionalAndDoesNotChangeLinks(t *testing.T) {
	s := testServer(t)
	ids := uploadPapers(t, s, 3)
	path := "/api/documents/" + ids[0]
	request(t, s, "PUT", path+"/related/"+ids[1], nil)
	w := request(t, s, "PATCH", path, strings.NewReader(`{"metadata":{"dismissedRelated":["`+ids[2]+`"]}}`))
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "PATCH", path, strings.NewReader(`{"metadata":{"dismissedRelated":["bad id"]}}`)); w.Code != 400 {
		t.Fatal(w.Code)
	}
	d, _ := s.Store.Document(ids[0])
	other, _ := s.Store.Document(ids[2])
	if strings.Join(d.Metadata.DismissedRelated, ",") != ids[2] || strings.Join(d.Related, ",") != ids[1] || len(other.Metadata.DismissedRelated) != 0 || len(other.Related) != 0 {
		t.Fatal("dismissal changed existing links or affected the reverse direction")
	}
	w = request(t, s, "PATCH", path, strings.NewReader(`{"metadata":{"dismissedRelated":["`+ids[1]+`"],"remark":"keep both"}}`))
	d, _ = s.Store.Document(ids[0])
	if w.Code != 200 || len(d.Metadata.DismissedRelated) != 2 || d.Metadata.Remark != "keep both" {
		t.Fatal(w.Body.String())
	}
}

func TestRelatedDocumentsLinkBothWays(t *testing.T) {
	s := testServer(t)
	ids := uploadPapers(t, s, 3)
	w := request(t, s, "PUT", "/api/documents/"+ids[1]+"/related/"+ids[0], nil)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	if strings.Join(d.Related, ",") != ids[0] {
		t.Fatalf("related: %v", d.Related)
	}
	// Repeating the link is harmless and it shows on the other side too.
	request(t, s, "PUT", "/api/documents/"+ids[0]+"/related/"+ids[1], nil)
	other, _ := s.Store.Document(ids[0])
	if strings.Join(other.Related, ",") != ids[1] {
		t.Fatalf("reverse: %v", other.Related)
	}
	if w = request(t, s, "PUT", "/api/documents/"+ids[0]+"/related/"+ids[0], nil); w.Code != 400 {
		t.Fatalf("self: %d", w.Code)
	}
	if w = request(t, s, "PUT", "/api/documents/"+ids[0]+"/related/missing", nil); w.Code != 404 {
		t.Fatalf("missing: %d", w.Code)
	}
	// Merging moves the duplicate's links to the version kept.
	request(t, s, "PUT", "/api/documents/"+ids[2]+"/related/"+ids[1], nil)
	if w = request(t, s, "POST", "/api/documents/"+ids[0]+"/merge", strings.NewReader(`{"from":["`+ids[2]+`"]}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if kept, _ := s.Store.Document(ids[0]); strings.Join(kept.Related, ",") != ids[1] {
		t.Fatalf("after merge: %v", kept.Related)
	}
	if w = request(t, s, "DELETE", "/api/documents/"+ids[1]+"/related/"+ids[0], nil); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if d, _ = s.Store.Document(ids[0]); len(d.Related) != 0 {
		t.Fatalf("unlink: %v", d.Related)
	}
	// Purging removes the links with the document.
	request(t, s, "PUT", "/api/documents/"+ids[0]+"/related/"+ids[1], nil)
	request(t, s, "POST", "/api/documents/"+ids[1]+"/trash", nil)
	if w = request(t, s, "DELETE", "/api/documents/"+ids[1], nil); w.Code != 200 && w.Code != 204 {
		t.Fatalf("purge: %d %s", w.Code, w.Body.String())
	}
	var count int
	s.Store.DB.QueryRow("SELECT count(*) FROM document_relations").Scan(&count)
	if count != 0 {
		t.Fatalf("relations left after purge: %d", count)
	}
}
