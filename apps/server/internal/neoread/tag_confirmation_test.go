package neoread

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestPaperTagConfirmationRejectsReimport(t *testing.T) {
	for _, op := range []string{"rename", "remove"} {
		t.Run(op, func(t *testing.T) {
			s := testServer(t)
			const tagsPath = "/api/libraries/papers/tags"
			const prefsPath = "/api/preferences/library"
			const prefs = `{"papers":{"smartCategories":[{"id":"s","tags":["Draft","Keep"]}]}}`
			if w := request(t, s, "PUT", prefsPath, strings.NewReader(prefs)); w.Code != 200 {
				t.Fatal(w.Body.String())
			}
			importTagged := func(pages int) Document {
				t.Helper()
				var d Document
				w := uploadTo(t, s, "papers", "paper.pdf", testPDF(pages))
				if json.Unmarshal(w.Body.Bytes(), &d) != nil || d.ID == "" {
					t.Fatal(w.Body.String())
				}
				w = request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"tags":["Draft","Keep"]}`))
				if w.Code != 200 {
					t.Fatal(w.Body.String())
				}
				return d
			}
			trash := func(d Document) {
				t.Helper()
				if w := request(t, s, "POST", "/api/documents/"+d.ID+"/trash", nil); w.Code != 200 {
					t.Fatal(w.Body.String())
				}
			}
			original, other, deleted := importTagged(2), importTagged(3), importTagged(4)
			trash(deleted)
			confirm := func(d Document) []byte {
				body := map[string]any{"from": "Draft"}
				if op == "rename" {
					body["to"] = "Final"
				}
				body["expectedDocuments"] = []map[string]string{
					{"id": other.ID, "createdAt": other.CreatedAt},
					{"id": d.ID, "createdAt": d.CreatedAt},
					{"id": deleted.ID, "createdAt": deleted.CreatedAt},
				}
				data, err := json.Marshal(body)
				if err != nil {
					t.Fatal(err)
				}
				return data
			}
			queued := confirm(original)
			trash(original)
			if w := request(t, s, "DELETE", "/api/trash/"+original.ID, nil); w.Code != 204 {
				t.Fatal(w.Body.String())
			}
			current := importTagged(2)
			if current.ID != original.ID || current.CreatedAt == original.CreatedAt {
				t.Fatal("expected same ID and new creation time")
			}
			check := func(body []byte, status int, wantTags, wantRules string) {
				t.Helper()
				w := request(t, s, "POST", tagsPath, bytes.NewReader(body))
				t.Logf("%s status=%d", op, w.Code)
				if w.Code != status || status == 200 && !strings.Contains(w.Body.String(), `"changed":3`) {
					t.Errorf("POST %s status=%d, want %d: %s", op, w.Code, status, w.Body.String())
				}
				for _, doc := range []Document{current, other, deleted} {
					got, err := s.Store.Document(doc.ID)
					if err != nil || got.CreatedAt != doc.CreatedAt || strings.Join(got.Tags, ",") != wantTags || (got.DeletedAt != "") != (doc.ID == deleted.ID) {
						t.Errorf("document %s: tags=%v, want %s; err=%v", doc.ID, got.Tags, wantTags, err)
					}
				}
				got := request(t, s, "GET", prefsPath, nil).Body.String()
				if strings.TrimSpace(got) != wantRules {
					t.Errorf("rules = %s, want %s", got, wantRules)
				}
			}
			check(queued, 409, "Draft,Keep", prefs)
			if op == "rename" {
				check(confirm(current), 200, "Final,Keep", strings.Replace(prefs, "Draft", "Final", 1))
			} else {
				check(confirm(current), 200, "Keep", prefs)
			}
		})
	}
}

func TestPaperTagConfirmationRequiresCompleteIdentities(t *testing.T) {
	s := testServer(t)
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags) VALUES
 ('a','pdf','Paper A','',1,'first','t','papers','["Draft"]'),
 ('b','pdf','Paper B','',1,'second','t','papers','["Draft"]')`); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		snapshot string
		status   int
	}{
		{`null`, 400},
		{`[{"id":"a","createdAt":"first"},{"id":"b"}]`, 400},
		{`[{"id":"a","createdAt":"first"},{"createdAt":"second"}]`, 400},
		{`[{"id":"a","createdAt":"first"},{"id":"b","createdAt":""}]`, 400},
		{`[{"id":"a","createdAt":"first"},{"id":"a","createdAt":"first"}]`, 400},
		{`[{"id":"a","createdAt":"first"}],"expectedDocumentIds":["a","b"]`, 400},
		{`[{"id":"a","createdAt":"first"}]`, 409},
		{`[{"id":"a","createdAt":"second"},{"id":"b","createdAt":"first"}]`, 409},
		{`[{"id":"a","createdAt":"first"},{"id":"other","createdAt":"second"}]`, 409},
	} {
		body := `{"from":"Draft","expectedDocuments":` + tc.snapshot + `}`
		if w := request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(body)); w.Code != tc.status {
			t.Errorf("%s: status=%d, want %d", body, w.Code, tc.status)
		}
	}
	if w := request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(`{"from":"Draft","expectedDocumentIds":["b","a"]}`)); w.Code != 200 || !strings.Contains(w.Body.String(), `"changed":2`) {
		t.Fatalf("legacy confirmation: %d %s", w.Code, w.Body.String())
	}
}
