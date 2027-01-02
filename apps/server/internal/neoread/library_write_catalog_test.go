package neoread

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestLibraryWriteTagsBatch(t *testing.T) {
	s := testServer(t)
	folderPlanDocument(t, s, "one", "First", "papers", `["Folder"]`, "")
	folderPlanDocument(t, s, "two", "Second", "books", `[]`, "")
	folderPlanExec(t, s, `UPDATE documents SET tags='["ML","Old","Old/Child"]' WHERE id='one'`)
	folderPlanExec(t, s, `UPDATE documents SET tags='["Other","OLD"]' WHERE id='two'`)
	c := &chatInput{server: s}
	raw := json.RawMessage(`{"action":"update","documentIds":["one","two"],"add":["ml"," New ","NEW"],"remove":["old"]}`)
	for range 2 {
		if _, err := c.libraryUpdateTags(t.Context(), raw, &libraryToolReport{}); err != nil {
			t.Fatal(err)
		}
		folderPlanSavedValue(t, s, `["ML","Old/Child","New"]`, `SELECT tags FROM documents WHERE id='one'`)
		folderPlanSavedValue(t, s, `["Other","ml","New"]`, `SELECT tags FROM documents WHERE id='two'`)
		folderPlanSavedValue(t, s, `["Folder"]`, `SELECT folders FROM documents WHERE id='one'`)
	}
	_, tags, err := s.paperLabels()
	if err != nil || !slices.Contains(tags, "New") || slices.Contains(tags, "Old") || slices.Contains(tags, "Other") {
		t.Fatalf("paper catalog: %v, %v", tags, err)
	}
}

func TestLibraryWriteTagsAtomicFailure(t *testing.T) {
	s := testServer(t)
	folderPlanDocument(t, s, "one", "First", "papers", `[]`, "")
	folderPlanDocument(t, s, "two", "Second", "papers", `[]`, "")
	folderPlanDocument(t, s, "trash", "Deleted", "papers", `[]`, "now")
	full := make([]string, 30)
	for i := range full {
		full[i] = fmt.Sprintf("tag%d", i)
	}
	folderPlanExec(t, s, `UPDATE documents SET tags=? WHERE id='two'`, jsonText(full))
	c := &chatInput{server: s}
	for _, args := range []string{
		`{"action":"update","documentIds":["one","two"],"add":["new"]}`,
		`{"action":"update","documentIds":["one","trash"],"add":["new"]}`,
		`{"action":"update","documentIds":["one"],"add":["New"],"remove":[" new "]}`,
		`{"action":"update","documentIds":["one"],"add":["a\nb"]}`,
		`{"action":"read","documentIds":["one"],"add":["new"]}`,
		`{"action":"update","document":"two","documentIds":["one"],"add":["new"]}`,
		`{"action":"update","document":"First","add":["new"]}`,
	} {
		if _, err := c.libraryUpdateTags(t.Context(), json.RawMessage(args), &libraryToolReport{}); err == nil {
			t.Fatalf("accepted %s", args)
		}
	}
	c.DocumentIDs = []string{"one"}
	if _, err := c.libraryUpdateTags(t.Context(), json.RawMessage(`{"action":"update","documentIds":["one","two"],"remove":["tag0"]}`), &libraryToolReport{}); err == nil {
		t.Fatal("updated out-of-scope document")
	}
	folderPlanSavedValue(t, s, `[]`, `SELECT tags FROM documents WHERE id='one'`)
	folderPlanSavedValue(t, s, jsonText(full), `SELECT tags FROM documents WHERE id='two'`)
}

func TestLibraryWriteMetadataPatch(t *testing.T) {
	s := testServer(t)
	folderPlanDocument(t, s, "doc", "Before", "papers", `[]`, "")
	folderPlanExec(t, s, `UPDATE documents SET metadata='{"suggestedTitle":"After","venue":"Old venue","venueShort":"OV","sources":{"venueShort":"lookup","date":"file"},"date":"2022","lookup":"done","dismissedRelated":["other"],"extra":{"value":1}}'`)
	c := &chatInput{server: s}
	abstract := strings.Repeat("正文", 1000)
	args := mustJSON(map[string]any{"action": "update", "document": "doc", "patch": map[string]any{
		"title": " After ", "authors": []string{"Ada Lovelace", " 李明 "}, "abstract": abstract, "doi": "https://doi.org/10.1234/test",
	}})
	if _, err := c.libraryUpdateMetadata(t.Context(), args, &libraryToolReport{}); err != nil {
		t.Fatal(err)
	}
	d, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	m := d.Metadata
	if d.Title != "After" || m.SuggestedTitle != "" || d.Author != "Ada Lovelace, 李明" || len(m.Creators) != 2 || m.Abstract != abstract || m.DOI != "10.1234/test" {
		t.Fatalf("incorrect metadata: %s %s %v %s", d.Title, d.Author, m.Creators, m.DOI)
	}
	if m.Sources["creators"] != "manual" || m.Sources["title"] != "manual" || m.Sources["abstract"] != "manual" || m.Sources["date"] != "file" || m.Date != "2022" || m.VenueShort != "OV" || m.Lookup != "done" || !slices.Equal(m.DismissedRelated, []string{"other"}) {
		t.Fatalf("incorrect provenance or lost metadata: %v", m.Sources)
	}
	args = json.RawMessage(`{"action":"update","document":"doc","patch":{"venue":"Changed","abstract":""}}`)
	if _, err := c.libraryUpdateMetadata(t.Context(), args, &libraryToolReport{}); err != nil {
		t.Fatal(err)
	}
	d, err = s.Store.Document("doc")
	if err != nil || d.Title != "After" || d.Author != "Ada Lovelace, 李明" || d.Metadata.Venue != "Changed" || d.Metadata.VenueShort != "" || d.Metadata.Sources["venueShort"] != "" || d.Metadata.Abstract != "" {
		t.Fatalf("incorrect partial update: %+v %v", d.Metadata, err)
	}
	folderPlanSavedValue(t, s, "1", `SELECT json_extract(metadata,'$.extra.value') FROM documents WHERE id='doc'`)
}

func TestLibraryWriteMetadataRejectedPatch(t *testing.T) {
	s := testServer(t)
	folderPlanDocument(t, s, "doc", "Before", "papers", `[]`, "")
	c := &chatInput{server: s}
	for _, ref := range []string{"", "Before", "do"} {
		raw := mustJSON(map[string]any{"action": "update", "document": ref, "patch": map[string]string{"title": "Wrong target"}})
		if _, err := c.libraryUpdateMetadata(t.Context(), raw, &libraryToolReport{}); err == nil {
			t.Fatalf("accepted non-ID metadata target %q", ref)
		}
	}
	for _, patch := range []string{
		`{}`, `{"title":" "}`, `{"title":"After","doi":"bad"}`, `{"authors":[" "]}`, `{"authors":null}`, `{"abstract":null}`,
		`{"creators":[]}`, `{"lookup":"done"}`, `{"dismissedRelated":[]}`, `{"rating":6}`, `{"venueShort":"ACM"}`,
	} {
		raw := json.RawMessage(`{"action":"update","document":"doc","patch":` + patch + `}`)
		if _, err := c.libraryUpdateMetadata(t.Context(), raw, &libraryToolReport{}); err == nil {
			t.Fatalf("accepted %s", patch)
		}
	}
	folderPlanSavedValue(t, s, "Before|Author|{}", `SELECT title||'|'||author||'|'||metadata FROM documents WHERE id='doc'`)
}
