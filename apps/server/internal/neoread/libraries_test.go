package neoread

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// testPDF builds a minimal valid PDF with blank pages and a correct xref table.
// lowerLargePaperBytes lets small test PDFs count as large by size, so page
// counts decide.
func lowerLargePaperBytes(t *testing.T) {
	saved := largePaperBytes
	largePaperBytes = 1
	t.Cleanup(func() { largePaperBytes = saved })
}

func TestLargePaperNeedsPagesAndSize(t *testing.T) {
	for _, tc := range []struct {
		pages int
		size  int64
		want  bool
	}{
		{largePaperPages + 1, largePaperBytes + 1, true},
		{largePaperPages + 1, largePaperBytes, false},
		{largePaperPages, largePaperBytes + 1, false},
		{0, largePaperBytes + 1, true},
		{0, largePaperBytes, false},
	} {
		if got := largePaper(tc.pages, tc.size); got != tc.want {
			t.Errorf("largePaper(%d, %d) = %t", tc.pages, tc.size, got)
		}
	}
}

func testPDF(pages int) []byte {
	var b bytes.Buffer
	offsets := []int{}
	object := func(body string) {
		offsets = append(offsets, b.Len())
		fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", len(offsets), body)
	}
	b.WriteString("%PDF-1.4\n")
	object("<< /Type /Catalog /Pages 2 0 R >>")
	kids := []string{}
	for i := range pages {
		kids = append(kids, fmt.Sprintf("%d 0 R", i+3))
	}
	object(fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", strings.Join(kids, " "), pages))
	for range pages {
		object("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")
	}
	xref := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(offsets)+1)
	for _, offset := range offsets {
		fmt.Fprintf(&b, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&b, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets)+1, xref)
	return b.Bytes()
}
func uploadTo(t *testing.T, s *Server, library, name string, data []byte) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	m := multipart.NewWriter(&body)
	if library != "" {
		_ = m.WriteField("library", library)
	}
	f, _ := m.CreateFormFile("file", name)
	f.Write(data)
	m.Close()
	r := httptest.NewRequest("POST", "http://127.0.0.1:17840/api/documents", &body)
	r.Header.Set("Authorization", "Bearer test-secret")
	r.Header.Set("Content-Type", m.FormDataContentType())
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	return w
}
func TestPDFPageCount(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []int{1, 7} {
		path := filepath.Join(dir, fmt.Sprintf("%d.pdf", n))
		if err := os.WriteFile(path, testPDF(n), 0600); err != nil {
			t.Fatal(err)
		}
		if got, err := pdfPageCount(path); err != nil || got != n {
			t.Fatalf("pages %d: %d %v", n, got, err)
		}
	}
	path := filepath.Join(dir, "sample.pdf")
	if err := os.WriteFile(path, sample(t, "reading-notes.pdf"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := pdfPageCount(path); err != nil || got < 1 {
		t.Fatalf("sample: %d %v", got, err)
	}
	broken := filepath.Join(dir, "broken.pdf")
	if err := os.WriteFile(broken, []byte("%PDF-1.4\nnot a pdf"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := pdfPageCount(broken); err == nil {
		t.Fatal("broken PDF counted")
	}
}
func TestPaperLibraryImportLimits(t *testing.T) {
	s := testServer(t)
	w := uploadTo(t, s, "papers", "paper.pdf", testPDF(3))
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	var d Document
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	if d.Library != "papers" || d.Category != "paper" || d.CategorySource != "manual" || d.ClassificationStatus != "done" {
		t.Fatalf("paper import: %+v", d)
	}
	if w = uploadTo(t, s, "papers", "book.epub", sample(t, "the-art-of-reading.epub")); w.Code != 400 || !strings.Contains(w.Body.String(), "只支持 PDF") {
		t.Fatalf("epub accepted into papers: %d %s", w.Code, w.Body.String())
	}
	if w = uploadTo(t, s, "papers", "long-small.pdf", testPDF(largePaperPages+3)); w.Code != 201 {
		t.Fatalf("long but small PDF asked: %d %s", w.Code, w.Body.String())
	}
	lowerLargePaperBytes(t)
	if w = uploadTo(t, s, "papers", "longer.pdf", testPDF(largePaperPages+2)); w.Code != 409 || !strings.Contains(w.Body.String(), "large-paper") {
		t.Fatalf("long PDF accepted: %d %s", w.Code, w.Body.String())
	}
	if w = uploadTo(t, s, "shelf", "x.pdf", testPDF(1)); w.Code != 400 {
		t.Fatalf("unknown library accepted: %d", w.Code)
	}
	// The same file in the book library is accepted there without limits.
	if w = uploadTo(t, s, "", "long.pdf", testPDF(largePaperPages+1)); w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil || d.Library != "books" {
		t.Fatalf("default library: %+v %v", d, err)
	}
	if reason := paperLimit("pdf", largePaperBytes+1, ""); reason != "" {
		t.Fatalf("size limit: %q", reason)
	}
}
func TestMoveDocumentBetweenLibraries(t *testing.T) {
	s := testServer(t)
	long := uploadTo(t, s, "books", "long.pdf", testPDF(largePaperPages+1))
	short := uploadTo(t, s, "books", "short.pdf", testPDF(2))
	var longDoc, shortDoc Document
	_ = json.Unmarshal(long.Body.Bytes(), &longDoc)
	_ = json.Unmarshal(short.Body.Bytes(), &shortDoc)
	if w := request(t, s, "PATCH", "/api/documents/"+longDoc.ID, strings.NewReader(`{"library":"papers"}`)); w.Code != 200 {
		t.Fatalf("long PDF moved: %d", w.Code)
	}
	if w := request(t, s, "PATCH", "/api/documents/"+shortDoc.ID, strings.NewReader(`{"library":"nowhere"}`)); w.Code != 400 {
		t.Fatalf("unknown library: %d", w.Code)
	}
	if w := request(t, s, "PATCH", "/api/documents/"+shortDoc.ID, strings.NewReader(`{"library":"papers"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	got, _ := s.Store.Document(shortDoc.ID)
	if got.Library != "papers" || got.Category != "paper" || got.CategorySource != "manual" || got.LastOpenedAt != shortDoc.LastOpenedAt {
		t.Fatalf("moved: %+v", got)
	}
	if w := request(t, s, "PATCH", "/api/documents/"+shortDoc.ID, strings.NewReader(`{"library":"books"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if got, _ = s.Store.Document(shortDoc.ID); got.Library != "books" || got.Category != "paper" {
		t.Fatalf("moved back: %+v", got)
	}
}
func TestLibraryMigrationKeepsPapersTogether(t *testing.T) {
	root := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(root, "neoread.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE documents(id TEXT PRIMARY KEY,type TEXT NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,size INTEGER NOT NULL,created_at TEXT NOT NULL,last_opened_at TEXT NOT NULL,favorite INTEGER NOT NULL DEFAULT 0,progress TEXT,percentage REAL NOT NULL DEFAULT 0,category TEXT NOT NULL DEFAULT 'article',category_source TEXT NOT NULL DEFAULT 'default',classification_status TEXT NOT NULL DEFAULT 'pending',classification_error TEXT NOT NULL DEFAULT '',tags TEXT NOT NULL DEFAULT '[]');
 INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,category) VALUES('paper','pdf','Paper','',100,'t','t','paper'),('huge','pdf','Huge','',99999999,'t','t','paper'),('article','pdf','Article','',100,'t','t','article'),('book','epub','Book','',100,'t','t','book');`)
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	store, err := OpenStore(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	want := map[string]string{"paper": "papers", "huge": "books", "article": "books", "book": "books"}
	for id, library := range want {
		if d, err := store.Document(id); err != nil || d.Library != library {
			t.Fatalf("%s: %+v %v", id, d, err)
		}
	}
}
func TestFootnoteTemplates(t *testing.T) {
	s := testServer(t)
	path := "/api/preferences/footnote-templates"
	body := `{"templates":[{"name":"学报","pattern":"第 {引文所在页码} 页"}]}`
	if w := request(t, s, "PUT", path, strings.NewReader(body)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := request(t, s, "GET", path, nil); strings.TrimSpace(w.Body.String()) != body {
		t.Fatal(w.Body.String())
	}
}

func TestLibraryPreferences(t *testing.T) {
	s := testServer(t)
	if w := request(t, s, "GET", "/api/preferences/library", nil); w.Code != 200 || strings.TrimSpace(w.Body.String()) != "{}" {
		t.Fatalf("empty: %d %s", w.Code, w.Body.String())
	}
	if w := request(t, s, "PUT", "/api/preferences/library", strings.NewReader(`{"mode":"papers","pinned":["tag:ML"]}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	w := request(t, s, "GET", "/api/preferences/library", nil)
	if !strings.Contains(w.Body.String(), `"mode":"papers"`) {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "PUT", "/api/preferences/guide", strings.NewReader(`{"onboarded":true,"seenVersion":"0.3.0"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "GET", "/api/preferences/guide", nil); !strings.Contains(w.Body.String(), `"seenVersion":"0.3.0"`) {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "GET", "/api/preferences/library", nil); strings.Contains(w.Body.String(), "seenVersion") {
		t.Fatalf("keys share a value: %s", w.Body.String())
	}
	if w = request(t, s, "PUT", "/api/preferences/other", strings.NewReader(`{}`)); w.Code != 404 {
		t.Fatalf("unknown key: %d", w.Code)
	}
	if w = request(t, s, "PUT", "/api/preferences/library", strings.NewReader(`[1]`)); w.Code != 400 {
		t.Fatalf("non-object: %d", w.Code)
	}
}
func TestRenameAndRemoveLibraryTag(t *testing.T) {
	s := testServer(t)
	ids := []string{}
	for i, library := range []string{"papers", "papers", "books"} {
		w := uploadTo(t, s, library, fmt.Sprintf("p%d.pdf", i), testPDF(i+1))
		var d Document
		_ = json.Unmarshal(w.Body.Bytes(), &d)
		ids = append(ids, d.ID)
	}
	request(t, s, "PATCH", "/api/documents/"+ids[0], strings.NewReader(`{"tags":["ML","Vision"]}`))
	request(t, s, "PATCH", "/api/documents/"+ids[1], strings.NewReader(`{"tags":["ml","NLP"]}`))
	request(t, s, "PATCH", "/api/documents/"+ids[2], strings.NewReader(`{"tags":["ML"]}`))
	request(t, s, "POST", "/api/documents/"+ids[1]+"/trash", nil)
	w := request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(`{"from":"ML","to":"NLP"}`))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"changed":2`) {
		t.Fatal(w.Body.String())
	}
	a, _ := s.Store.Document(ids[0])
	b, _ := s.Store.Document(ids[1])
	c, _ := s.Store.Document(ids[2])
	if strings.Join(a.Tags, ",") != "NLP,Vision" || strings.Join(b.Tags, ",") != "NLP" || strings.Join(c.Tags, ",") != "ML" {
		t.Fatalf("rename: %v %v %v", a.Tags, b.Tags, c.Tags)
	}
	if w = request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(`{"from":"NLP"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	a, _ = s.Store.Document(ids[0])
	if strings.Join(a.Tags, ",") != "Vision" {
		t.Fatalf("remove: %v", a.Tags)
	}
	if w = request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(`{"from":"Vision","to":" "}`)); w.Code != 400 {
		t.Fatalf("blank rename: %d", w.Code)
	}
	if w = request(t, s, "POST", "/api/libraries/shelf/tags", strings.NewReader(`{"from":"x"}`)); w.Code != 404 {
		t.Fatalf("unknown library: %d", w.Code)
	}
}

func TestRemoveConfirmedPaperTag(t *testing.T) {
	s := testServer(t)
	const metadata = `{"venue":"Conference"}`
	const note = `{"tags":["Draft"]}`
	const prefs = `{"papers":{"smartCategories":[{"id":"s","name":"待审","tags":["Draft","Keep"]}]}}`
	for i := 0; i <= 30; i++ {
		library, tags, deleted := "papers", `["Keep"]`, ""
		if i < 12 || i == 30 {
			tags = `["Keep","dRaFt","Draft/child","Keep"]`
		}
		if i == 11 {
			deleted = now()
		}
		if i == 30 {
			library = "books"
		}
		if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags,metadata,deleted_at)
			VALUES(?,'pdf','Title','Author',1,'t','t',?,?,?,?)`, fmt.Sprint(i), library, tags, metadata, deleted); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES('note','0',?)", note); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec("INSERT INTO settings VALUES('preferences:library',?)", prefs); err != nil {
		t.Fatal(err)
	}
	expected := []string{"0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"}
	remove := func(ids []string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]any{"from": "Draft", "expectedDocumentIds": ids})
		return request(t, s, "POST", "/api/libraries/papers/tags", bytes.NewReader(body))
	}
	if w := remove(append([]string{"12"}, expected[1:]...)); w.Code != 409 {
		t.Fatalf("stale confirmation: got %d %s", w.Code, w.Body.String())
	}
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER fail_tag BEFORE UPDATE OF tags ON documents WHEN OLD.id='11' BEGIN SELECT RAISE(ABORT, 'blocked'); END`); err != nil {
		t.Fatal(err)
	}
	if w := remove(expected); w.Code != 500 {
		t.Fatalf("write failure: got %d %s", w.Code, w.Body.String())
	}
	if _, err := s.Store.DB.Exec("DROP TRIGGER fail_tag"); err != nil {
		t.Fatal(err)
	}
	if w := remove(expected); w.Code != 200 || !strings.Contains(w.Body.String(), `"changed":12`) {
		t.Fatalf("confirmed removal: got %d %s", w.Code, w.Body.String())
	}
	for i := 0; i <= 30; i++ {
		var tags, savedMetadata string
		want := `["Keep"]`
		if i < 12 {
			want = `["Keep","Draft/child","Keep"]`
		} else if i == 30 {
			want = `["Keep","dRaFt","Draft/child","Keep"]`
		}
		if err := s.Store.DB.QueryRow("SELECT tags,metadata FROM documents WHERE id=?", fmt.Sprint(i)).Scan(&tags, &savedMetadata); err != nil || tags != want || savedMetadata != metadata {
			t.Fatalf("document %d: tags=%s metadata=%s err=%v", i, tags, savedMetadata, err)
		}
	}
	var savedPrefs string
	if err := s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='preferences:library'").Scan(&savedPrefs); err != nil || savedPrefs != prefs {
		t.Fatalf("smart category: %s err=%v", savedPrefs, err)
	}
	var savedNote string
	if err := s.Store.DB.QueryRow("SELECT body FROM annotations WHERE id='note'").Scan(&savedNote); err != nil || savedNote != note {
		t.Fatalf("annotation: %s err=%v", savedNote, err)
	}
}

func TestPaperTagRemovalUsesTheStoredTagKey(t *testing.T) {
	s := testServer(t)
	// normalizeTags keeps "ΟΣ" and "ος" apart, so removal must too.
	w := uploadTo(t, s, "papers", "p.pdf", testPDF(1))
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	if w = request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"tags":["ΟΣ","ος","οσ"]}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	body, _ := json.Marshal(map[string]any{"from": "οσ", "expectedDocumentIds": []string{d.ID}})
	w = request(t, s, "POST", "/api/libraries/papers/tags", bytes.NewReader(body))
	d, err := s.Store.Document(d.ID)
	if w.Code != 200 || err != nil || strings.Join(d.Tags, ",") != "ος" {
		t.Fatalf("remaining tags=%v, status=%d, err=%v", d.Tags, w.Code, err)
	}
}

func TestUnconfirmedPaperTagRenameKeepsDistinctTags(t *testing.T) {
	s := testServer(t)
	w := uploadTo(t, s, "papers", "p.pdf", testPDF(1))
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	if w = request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"tags":["ΟΣ","ος","Other"]}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(`{"from":"Other","to":"Keep"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	d, err := s.Store.Document(d.ID)
	if err != nil || strings.Join(d.Tags, ",") != "ΟΣ,ος,Keep" {
		t.Fatalf("tags=%q err=%v", d.Tags, err)
	}
}

func TestRenameConfirmedPaperTag(t *testing.T) {
	s := testServer(t)
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags,deleted_at) VALUES
		('active','pdf','Paper','',1,'t','t','papers','["Draft","Draft/child","Final/child","Keep","Keep"]',''),
		('trash','pdf','Trashed','',1,'t','t','papers','["draft"]','t'),
		('other','pdf','Other','',1,'t','t','papers','["Existing"]',''),
		('book','pdf','Book','',1,'t','t','books','["Draft","Final"]','')`); err != nil {
		t.Fatal(err)
	}
	const prefs = `{"papers":{"layout":"table","smartCategories":[{"id":"s","name":"待审","tags":["draft","Keep"],"color":"blue"},{"id":"u","name":"其他","tags":["Existing"]}]},"books":{"sort":"title"}}`
	if _, err := s.Store.DB.Exec("INSERT INTO settings VALUES('preferences:library',?)", prefs); err != nil {
		t.Fatal(err)
	}
	rename := func(name string, ids ...string) *httptest.ResponseRecorder {
		// The client renames the smart categories and saves them with the tags.
		papers := map[string]any{"layout": "table", "smartCategories": []map[string]any{
			{"id": "s", "name": "待审", "tags": []string{name, "Keep"}, "color": "blue"},
			{"id": "u", "name": "其他", "tags": []string{"Existing"}},
		}}
		body, _ := json.Marshal(map[string]any{"from": "Draft", "to": name, "expectedDocumentIds": ids, "preferences": papers})
		return request(t, s, "POST", "/api/libraries/papers/tags", bytes.NewReader(body))
	}
	if w := request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(`{"from":"Draft","to":"Final","preferences":{}}`)); w.Code != 400 {
		t.Fatalf("unconfirmed rename with preferences: status=%d body=%s", w.Code, w.Body.String())
	}
	for _, test := range []struct {
		name string
		ids  []string
	}{
		{"Final", []string{"active", "other"}},
		{"EXISTING", []string{"active", "trash"}},
	} {
		if w := rename(test.name, test.ids...); w.Code != 409 {
			t.Fatalf("rename conflict %q: status=%d body=%s", test.name, w.Code, w.Body.String())
		}
	}
	if w := rename("DRAFT", "active", "trash"); w.Code != 200 {
		t.Fatalf("case-only rename: status=%d body=%s", w.Code, w.Body.String())
	}
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER fail_smart_rename BEFORE UPDATE OF value ON settings
		WHEN OLD.key='preferences:library' BEGIN SELECT RAISE(ABORT, 'blocked'); END`); err != nil {
		t.Fatal(err)
	}
	if w := rename("Final", "active", "trash"); w.Code != 500 {
		t.Fatalf("failed rule update: status=%d body=%s", w.Code, w.Body.String())
	}
	if _, err := s.Store.DB.Exec("DROP TRIGGER fail_smart_rename"); err != nil {
		t.Fatal(err)
	}
	var afterRollback string
	if err := s.Store.DB.QueryRow("SELECT tags FROM documents WHERE id='trash'").Scan(&afterRollback); err != nil || afterRollback != `["DRAFT"]` {
		t.Fatalf("case-only rename after rollback: tags=%s err=%v", afterRollback, err)
	}
	if w := rename("Final", "active", "trash"); w.Code != 200 || !strings.Contains(w.Body.String(), `"changed":2`) {
		t.Fatalf("rename: status=%d body=%s", w.Code, w.Body.String())
	}
	for id, want := range map[string]string{
		"active": `["Final","Draft/child","Final/child","Keep","Keep"]`,
		"trash":  `["Final"]`,
		"other":  `["Existing"]`,
		"book":   `["Draft","Final"]`,
	} {
		var tags string
		if err := s.Store.DB.QueryRow("SELECT tags FROM documents WHERE id=?", id).Scan(&tags); err != nil || tags != want {
			t.Fatalf("%s: tags=%s err=%v", id, tags, err)
		}
	}
	var saved string
	if err := s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='preferences:library'").Scan(&saved); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"tags":["Final","Keep"]`, `"tags":["Existing"]`, `"layout":"table"`, `"color":"blue"`, `"books":{"sort":"title"}`} {
		if !strings.Contains(saved, want) {
			t.Fatalf("missing %s in %s", want, saved)
		}
	}
}

func TestFoldersNestButTagsStayFlat(t *testing.T) {
	s := testServer(t)
	w := uploadTo(t, s, "papers", "p.pdf", testPDF(1))
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"folders":["ML/Vision","ml/NLP/Parsing","MLOps"],"tags":["ML","ML/x"]}`))
	if w = request(t, s, "POST", "/api/libraries/papers/folders", strings.NewReader(`{"from":"ML","to":"AI"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	d, _ = s.Store.Document(d.ID)
	if strings.Join(d.Folders, ",") != "AI/Vision,AI/NLP/Parsing,MLOps" || strings.Join(d.Tags, ",") != "ML,ML/x" {
		t.Fatalf("folder rename: folders=%v tags=%v", d.Folders, d.Tags)
	}
	if w = request(t, s, "POST", "/api/libraries/papers/folders", strings.NewReader(`{"from":"AI/NLP"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(`{"from":"ML","to":"Learning"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	d, _ = s.Store.Document(d.ID)
	if strings.Join(d.Folders, ",") != "AI/Vision,MLOps" || strings.Join(d.Tags, ",") != "Learning,ML/x" {
		t.Fatalf("folders=%v tags=%v", d.Folders, d.Tags)
	}
	long := strings.Repeat("x", 39)
	if w = request(t, s, "POST", "/api/libraries/papers/folders", strings.NewReader(`{"from":"AI","to":"`+long+`"}`)); w.Code != 400 {
		t.Fatalf("too long after rename: %d", w.Code)
	}
	if w = request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"folders":"x"}`)); w.Code != 400 {
		t.Fatalf("bad folders: %d", w.Code)
	}
}

func TestMovePaperSubtreeWithPreferences(t *testing.T) {
	s := testServer(t)
	w := uploadTo(t, s, "papers", "p.pdf", testPDF(1))
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"folders":["ML/Vision","Other"]}`))
	request(t, s, "PUT", "/api/preferences/library", strings.NewReader(`{"mode":"books","papers":{"categories":["ML","ML/Vision","AI"]}}`))
	move := func(prefs string) int {
		return request(t, s, "POST", "/api/libraries/papers/folders", strings.NewReader(`{"from":"ML","to":"AI/ML","preferences":`+prefs+`}`)).Code
	}
	if got := move(`{"oversize":"` + strings.Repeat("x", 64<<10) + `"}`); got != 400 {
		t.Fatal(got)
	}
	check := func(folder string) {
		t.Helper()
		doc, err := s.Store.Document(d.ID)
		if err != nil || strings.Join(doc.Folders, ",") != folder+"/Vision,Other" {
			t.Fatal(doc.Folders, err)
		}
		prefs := request(t, s, "GET", "/api/preferences/library", nil).Body.String()
		if !strings.Contains(prefs, `"mode":"books"`) || !strings.Contains(prefs, `"`+folder+`/Vision"`) {
			t.Fatal(prefs)
		}
	}
	check("ML")
	if got := move(`{"categories":["AI","AI/ML","AI/ML/Vision"]}`); got != 200 {
		t.Fatal(got)
	}
	check("AI/ML")
	patchMembership := func(before, after string) int {
		return request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"expectedFolders":`+before+`,"folders":`+after+`}`)).Code
	}
	if got := patchMembership(`["ML/Vision","Other"]`, `["ML/Vision","Other","New"]`); got != 409 {
		t.Fatalf("stale membership write returned %d", got)
	}
	check("AI/ML")
	if got := patchMembership(`["AI/ML/Vision","Other"]`, `["AI/ML/Vision","Other","New"]`); got != 200 {
		t.Fatal(got)
	}
	folder := func(body string) int {
		return request(t, s, "POST", "/api/libraries/papers/folders", strings.NewReader(body)).Code
	}
	if got := folder(`{"from":"AI/ML","to":"AI/ml","preferences":{"categories":["AI","AI/ml","AI/ml/Vision"]}}`); got != 200 {
		t.Fatalf("case-only rename returned %d", got)
	}
	if doc, err := s.Store.Document(d.ID); err != nil || strings.Join(doc.Folders, ",") != "AI/ml/Vision,Other,New" {
		t.Fatal(doc.Folders, err)
	}
	if got := folder(`{"from":"AI/ml","preferences":{"categories":["AI"]}}`); got != 200 {
		t.Fatalf("delete returned %d", got)
	}
	doc, err := s.Store.Document(d.ID)
	prefs := request(t, s, "GET", "/api/preferences/library", nil).Body.String()
	if err != nil || strings.Join(doc.Folders, ",") != "Other,New" || strings.Contains(prefs, "AI/ml") {
		t.Fatal(doc.Folders, prefs, err)
	}
}

func TestMoveBookFolderKeepsPaperPreferences(t *testing.T) {
	s := testServer(t)
	w := uploadTo(t, s, "books", "b.pdf", testPDF(1))
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"folders":["Fiction"]}`))
	request(t, s, "PUT", "/api/preferences/library", strings.NewReader(`{"papers":{"categories":["Fiction"]},"books":{"categories":["Fiction"],"cardScale":1.2}}`))
	if got := request(t, s, "POST", "/api/libraries/books/folders", strings.NewReader(`{"from":"Fiction","to":"Novels","preferences":{"categories":["Novels"],"cardScale":1.2}}`)).Code; got != 200 {
		t.Fatal(got)
	}
	doc, err := s.Store.Document(d.ID)
	if err != nil || strings.Join(doc.Folders, ",") != "Novels" {
		t.Fatal(doc.Folders, err)
	}
	var prefs struct {
		Papers struct{ Categories []string } `json:"papers"`
		Books  struct {
			Categories []string
			CardScale  float64 `json:"cardScale"`
		} `json:"books"`
	}
	_ = json.Unmarshal(request(t, s, "GET", "/api/preferences/library", nil).Body.Bytes(), &prefs)
	if strings.Join(prefs.Books.Categories, ",") != "Novels" || prefs.Books.CardScale != 1.2 || strings.Join(prefs.Papers.Categories, ",") != "Fiction" {
		t.Fatalf("%+v", prefs)
	}
}

func TestShortcutPreferences(t *testing.T) {
	s := testServer(t)
	if w := request(t, s, "PUT", "/api/preferences/shortcuts", strings.NewReader(`{"readerLeft":{"key":"b","shift":true}}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := request(t, s, "GET", "/api/preferences/shortcuts", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"key":"b"`) {
		t.Fatal(w.Body.String())
	}
	if w := request(t, s, "GET", "/api/preferences/guide", nil); strings.Contains(w.Body.String(), "readerLeft") {
		t.Fatal("shortcut preferences overwrite guide")
	}
}

func TestFontPreferences(t *testing.T) {
	s := testServer(t)
	if w := request(t, s, "PUT", "/api/preferences/fonts", strings.NewReader(`{"families":["PingFang SC","Songti SC"]}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := request(t, s, "GET", "/api/preferences/fonts", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"Songti SC"`) {
		t.Fatal(w.Body.String())
	}
	for _, body := range []string{`{"families":"PingFang SC"}`, `{"families":[1]}`, `{"families":[""]}`} {
		if w := request(t, s, "PUT", "/api/preferences/fonts", strings.NewReader(body)); w.Code != 400 {
			t.Fatalf("%s: %d", body, w.Code)
		}
	}
	// A large installed-font list fits, unlike other preferences.
	names := make([]string, 3000)
	for i := range names {
		names[i] = fmt.Sprintf("%q", fmt.Sprintf("Font Family Name %04d", i))
	}
	if w := request(t, s, "PUT", "/api/preferences/fonts", strings.NewReader(`{"families":[`+strings.Join(names, ",")+`]}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
}

func TestPaperTagRenameUsesPersistedRules(t *testing.T) {
	for _, tc := range []struct{ name, extra string }{
		{"stale client", `,"preferences":{"smartCategories":[{"id":"s","tags":["Final"]}]}`},
		{"missing client preferences", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags) VALUES('a','pdf','Paper','',1,'t','t','papers','["Draft"]')`); err != nil {
				t.Fatal(err)
			}
			const latest = `{"papers":{"categories":["NewFolder"],"future":true,"smartCategories":[{"id":"s","tags":["draft","Keep"],"color":"blue"},{"id":"new","tags":["FINAL","Draft","Keep"]},{"id":"other","tags":["Other"]}]},"books":{"sort":"title"}}`
			if _, err := s.Store.DB.Exec("INSERT INTO settings VALUES('preferences:library',?)", latest); err != nil {
				t.Fatal(err)
			}
			body := `{"from":"Draft","to":"Final","expectedDocumentIds":["a"]` + tc.extra + `}`
			if w := request(t, s, "POST", "/api/libraries/papers/tags", strings.NewReader(body)); w.Code != 200 {
				t.Fatal(w.Code, w.Body.String())
			}
			got := request(t, s, "GET", "/api/preferences/library", nil).Body.String()
			want := strings.ReplaceAll(latest, `"draft","Keep"`, `"Final","Keep"`)
			want = strings.ReplaceAll(want, `"FINAL","Draft"`, `"Final"`)
			var a, b any
			if json.Unmarshal([]byte(got), &a) != nil || json.Unmarshal([]byte(want), &b) != nil || !reflect.DeepEqual(a, b) {
				t.Fatalf("saved preferences = %s, want %s", got, want)
			}
		})
	}
}

func TestTagPatchRejectsConcurrentChanges(t *testing.T) {
	for _, tc := range []struct{ name, library, tags string }{
		{"extra tag", "papers", `["Final","Keep"]`},
		{"moved to books", "books", `["Final"]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags) VALUES('a','pdf','Paper','',1,'t','t','papers','["Final"]')`); err != nil {
				t.Fatal(err)
			}
			snapshot, err := s.Store.Document("a")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := s.Store.DB.Exec("UPDATE documents SET library=?,tags=? WHERE id='a'", tc.library, tc.tags); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(map[string]any{"tags": []string{"Final", "Next"}, "expectedTags": snapshot.Tags, "expectedLibrary": snapshot.Library})
			if w := request(t, s, "PATCH", "/api/documents/a", bytes.NewReader(body)); w.Code != 409 {
				t.Fatalf("stale PATCH status=%d, want 409", w.Code)
			}
			got, err := s.Store.Document("a")
			tags, _ := json.Marshal(got.Tags)
			if err != nil || got.Library != tc.library || string(tags) != tc.tags {
				t.Fatalf("library=%s tags=%s err=%v", got.Library, tags, err)
			}
		})
	}
}

func TestTagPatchAcceptsCurrentAndLegacyClients(t *testing.T) {
	s := testServer(t)
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags) VALUES('a','pdf','Paper','',1,'t','t','papers','[]')`); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		body string
		code int
	}{
		{`{"expectedTags":[],"expectedLibrary":"papers","tags":["Final","Keep"]}`, 200},
		{`{"expectedTags":[],"expectedLibrary":"papers","tags":["Next"]}`, 409},
		{`{"expectedTags":["Final","Keep"],"expectedLibrary":"papers","tags":["Final","Keep","Next"]}`, 200},
		{`{"expectedTags":[]}`, 400},
		{`{"tags":[],"expectedLibrary":"invalid"}`, 400},
		{`{"tags":["Legacy"]}`, 200},
	} {
		if w := request(t, s, "PATCH", "/api/documents/a", strings.NewReader(tc.body)); w.Code != tc.code {
			t.Fatalf("PATCH %s: got %d, want %d", tc.body, w.Code, tc.code)
		}
	}
}

func TestTagPatchRejectsReimportAfterRead(t *testing.T) {
	s := testServer(t)
	pdf := testPDF(2)
	importPaper := func() Document {
		var doc Document
		w := uploadTo(t, s, "papers", "paper.pdf", pdf)
		if json.Unmarshal(w.Body.Bytes(), &doc) != nil || doc.ID == "" {
			t.Fatal(w.Body.String())
		}
		return doc
	}
	old := importPaper()
	path := "/api/documents/" + old.ID
	if w := request(t, s, "POST", path+"/trash", nil); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := request(t, s, "DELETE", "/api/trash/"+old.ID, nil); w.Code != 204 {
		t.Fatal(w.Body.String())
	}
	current := importPaper()
	if old.ID != current.ID || old.CreatedAt == current.CreatedAt {
		t.Fatal("expected same ID and different creation times")
	}
	patch := func(created string, want int) {
		t.Helper()
		body := fmt.Sprintf(`{"expectedLibrary":"papers","expectedTags":[],"expectedCreatedAt":%q,"tags":["Next"]}`, created)
		if w := request(t, s, "PATCH", path, strings.NewReader(body)); w.Code != want {
			t.Fatalf("PATCH status=%d, want %d: %s", w.Code, want, w.Body.String())
		}
	}
	patch(old.CreatedAt, 409)
	patch(current.CreatedAt, 200)
}
