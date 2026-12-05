package neoread

import (
	"encoding/json"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func libraryFixture(t *testing.T) (*Server, *documentCorpus, *documentCorpus) {
	t.Helper()
	s, a := originalDocumentFixture(t)
	userDataExec(t, s, `UPDATE documents SET library='papers',tags='["Science","English"]',folders='["Research/Books"]' WHERE id='doc'`)
	userDataExec(t, s, `INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags,folders,metadata)
 VALUES ('pdf-one','pdf','Example PDF','Author',12,?,?,'papers','["Science"]','["Research/Methods"]','{"date":"2024-01","venue":"Venue","remark":"note","translatedTitle":"示例"}')`, now(), now())
	d, _ := s.Store.Document("pdf-one")
	if err := os.WriteFile(s.Store.File(d), []byte("fixture PDF"), 0600); err != nil {
		t.Fatal(err)
	}
	block := PDFBlock{ID: "p1-b1", Page: 1, Label: "text", Bounds: pdfPageBounds{X: 0.1, Y: 0.2, Width: 0.3, Height: 0.1}, Text: "The cobalt sample demonstrated spectral adaptation."}
	if err := os.MkdirAll(s.analysisDir(d.ID), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(s.analysisDir(d.ID), "manifest.json"), []byte(jsonText(layoutManifest{Pages: 1, Blocks: []PDFBlock{block}})), 0600); err != nil {
		t.Fatal(err)
	}
	fp, err := s.corpusFingerprint(d)
	if err != nil {
		t.Fatal(err)
	}
	rev := sourceKey("pdf-one-revision")
	b := documentPassage{ID: rev[:12] + "-1", Section: "p1", Label: "Page 1", Text: block.Text, Location: json.RawMessage(`{"type":"pdf","page":1,"rects":[{"x":0.1,"y":0.2,"width":0.3,"height":0.1}]}`), Precision: "block"}
	c := &documentCorpus{DocumentID: d.ID, Revision: rev, Fingerprint: fp, Coverage: corpusCoverage{Status: "ready", TotalUnits: 1, SearchableUnits: 1}, Passages: []documentPassage{b}}
	userDataExec(t, s, "INSERT INTO document_corpora VALUES(?,?,?,?)", d.ID, fp, rev, jsonText(c))
	userDataExec(t, s, "INSERT INTO document_passages_fts VALUES(?,?,?,?)", d.ID, rev, b.ID, b.Text)
	return s, a.corpus, c
}
func libraryToolTest(t *testing.T, l *libraryCorpus, name string, args any) string {
	t.Helper()
	raw, err := l.call(t.Context(), name, json.RawMessage(jsonText(args)))
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}
func TestLibraryCorpusLazyBilingualAndNativeReferences(t *testing.T) {
	s, ep, pdf := libraryFixture(t)
	content := overviewContent{Summary: "compiled summary", Findings: []overviewPoint{{Text: "example finding"}}, Limitations: []overviewPoint{{Text: "small sample"}}, Terms: []string{"spectral"}}
	userDataExec(t, s, "INSERT INTO document_overviews VALUES(?,?)", pdf.DocumentID, jsonText(documentOverview{DocumentID: pdf.DocumentID, Revision: pdf.Revision, Version: overviewVersion, Status: "complete", Content: &content}))
	blocks, err := s.readEPUBBlocks(ep.DocumentID)
	if err != nil {
		t.Fatal(err)
	}
	var native EPUBReadingBlock
	for _, b := range blocks {
		if strings.Contains(b.Text, "COBALT-19") {
			native = b
			break
		}
	}
	tr := TranslationBlock{BlockID: native.ID, SourceHash: translationHash(native.Text), Status: "done", Sentences: []TranslationSentence{{Source: native.Text, Target: "钴协议的随机数"}}}
	userDataExec(t, s, "INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES(?,?,?,?,?)", ep.DocumentID, tr.BlockID, tr.SourceHash, tr.Status, jsonText(tr))
	l, err := s.newLibraryCorpus(t.Context(), LibraryChatScope{Mode: "all"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	result := libraryToolTest(t, l, "get_outline", map[string]any{})
	for _, value := range []string{"pdf-one", "doc", "2024", "示例", "Venue", "note", `"overviewAvailable":true`} {
		if !strings.Contains(result, value) {
			t.Fatal(value, result)
		}
	}
	result = libraryToolTest(t, l, "search_document", map[string]string{"query": "随机数"})
	var search struct{ Items []libraryHit }
	if err = json.Unmarshal([]byte(result), &search); err != nil || len(search.Items) != 1 || search.Items[0].Excerpt != native.Text {
		t.Fatal(result, err)
	}
	epubKey := search.Items[0].SourceID
	pdfKey := pdf.DocumentID + "-" + pdf.Passages[0].ID
	result = libraryToolTest(t, l, "search_document", map[string]string{"query": "spectral"})
	if !strings.Contains(result, pdfKey) || len(l.cache) != 0 {
		t.Fatal("search or catalog hydrated passages", result, len(l.cache))
	}
	for _, status := range []string{"pending", "failed"} {
		userDataExec(t, s, "UPDATE translations SET status=?", status)
		r := libraryToolTest(t, l, "search_document", map[string]string{"query": "随机数"})
		if strings.Contains(r, epubKey) {
			t.Fatal(status, r)
		}
	}
	result = libraryToolTest(t, l, "get_outline", map[string]string{"documentId": pdf.DocumentID})
	if !strings.Contains(result, "compiled summary") || !strings.Contains(result, "small sample") || len(l.cache) != 1 || l.cache[ep.DocumentID] != nil {
		t.Fatal(result, len(l.cache))
	}
	result = libraryToolTest(t, l, "read_passage", map[string]string{"blockId": pdfKey})
	if !strings.Contains(result, pdf.Passages[0].Text) {
		t.Fatal(result)
	}
	result = libraryToolTest(t, l, "read_passage", map[string]string{"documentId": pdf.DocumentID, "blockId": pdf.Passages[0].ID})
	if !strings.Contains(result, "alreadyRead") || strings.Contains(result, pdf.Passages[0].Text) {
		t.Fatal(result)
	}
	result = libraryToolTest(t, l, "read_passage", map[string]any{"full": true, "cursor": epubKey})
	if !strings.Contains(result, native.Text) {
		t.Fatal("composite cursor lost its paper", result)
	}
	refs, err := l.verifiedReferences(t.Context(), "["+epubKey+"] ["+pdfKey+"]")
	if err != nil || len(refs) != 2 || refs[0].DocumentID != ep.DocumentID || refs[0].Fingerprint != ep.Fingerprint || !strings.Contains(string(refs[0].Location), native.Location.Href) || refs[1].DocumentID != pdf.DocumentID || !strings.Contains(string(refs[1].Location), `"page":1`) {
		t.Fatal(jsonText(refs), err)
	}
}
func TestLibraryCorpusDynamicMentionsAndIsolation(t *testing.T) {
	for _, event := range []string{"trash", "delete", "reparse", "file"} {
		t.Run(event, func(t *testing.T) {
			s, ep, pdf := libraryFixture(t)
			userDataExec(t, s, `INSERT OR REPLACE INTO settings VALUES('preferences:library','{"papers":{"smartCategories":[{"id":"smart","tags":["Science","English"]}]}}')`)
			for _, m := range []ChatMention{{Kind: "document", ID: "doc"}, {Kind: "tag", Value: "ENGLISH"}, {Kind: "folder", Value: "research/books"}, {Kind: "smart_category", ID: "smart"}} {
				l, err := s.newLibraryCorpus(t.Context(), LibraryChatScope{Mode: "custom", DocumentIDs: []string{"pdf-one"}}, []ChatMention{m})
				if err != nil || len(l.papers) != 2 {
					t.Fatal(m, err)
				}
			}
			l, err := s.newLibraryCorpus(t.Context(), LibraryChatScope{Mode: "filtered", Folder: "Research", Tags: []string{"science"}}, nil)
			if err != nil || len(l.papers) != 2 {
				t.Fatal(err)
			}
			read := func(c *documentCorpus) string {
				key := c.DocumentID + "-" + c.Passages[0].ID
				result := libraryToolTest(t, l, "read_passage", map[string]string{"blockId": key})
				if !strings.Contains(result, key) {
					t.Fatal(result)
				}
				return key
			}
			good, bad := read(ep), read(pdf)
			code := "paper_changed"
			switch event {
			case "trash":
				userDataExec(t, s, "UPDATE documents SET deleted_at=? WHERE id=?", now(), pdf.DocumentID)
				code = "paper_unavailable"
			case "delete":
				userDataExec(t, s, "DELETE FROM documents WHERE id=?", pdf.DocumentID)
				code = "paper_unavailable"
			case "reparse":
				userDataExec(t, s, "UPDATE document_corpora SET revision='new' WHERE document_id=?", pdf.DocumentID)
			case "file":
				if err = os.WriteFile(filepath.Join(s.Store.Root, "papers", "pdf-one.pdf"), []byte("changed"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			result := libraryToolTest(t, l, "read_passage", map[string]string{"blockId": bad})
			if !strings.Contains(result, code) {
				t.Fatal(result)
			}
			refs, err := l.verifiedReferences(t.Context(), "["+bad+"] ["+good+"]")
			if err != nil || len(refs) != 1 || refs[0].SourceID != good {
				t.Fatal(refs, err)
			}
		})
	}
}
func TestLibraryToollessRoundRobin(t *testing.T) {
	s, _, _ := libraryFixture(t)
	l, err := s.newLibraryCorpus(t.Context(), LibraryChatScope{Mode: "all"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	hits, err := l.searchRanked(t.Context(), "cobalt", "", 2, true)
	if err != nil || len(hits) != 2 || hits[0].DocumentID == hits[1].DocumentID || len(l.cache) != 0 {
		t.Fatal(hits, err)
	}
	// The same passage can match both the original and a translated search
	// term. Keep the other paper in a bounded comparison in that case.
	first := hits[0]
	tr := TranslationBlock{BlockID: strings.TrimPrefix(first.SourceID, first.DocumentID+"-"), SourceHash: translationHash(first.Excerpt), Status: "done", Sentences: []TranslationSentence{{Target: "波段"}}}
	userDataExec(t, s, "INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES(?,?,?,?,?)", first.DocumentID, tr.BlockID, tr.SourceHash, tr.Status, jsonText(tr))
	hits, err = l.searchRanked(t.Context(), "cobalt 波段", "", 2, true)
	if err != nil || len(hits) != 2 || hits[0].DocumentID == hits[1].DocumentID {
		t.Fatal(hits, err)
	}
}

func TestLibraryPDFTranslationAndPageImage(t *testing.T) {
	s, _, pdf := libraryFixture(t)
	l, err := s.newLibraryCorpus(t.Context(), LibraryChatScope{Mode: "all"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Native PDF translation IDs are layout block IDs, not revision-scoped passage IDs.
	tr := TranslationBlock{BlockID: "p1-b1", SourceHash: translationHash(pdf.Passages[0].Text), Status: "done", Sentences: []TranslationSentence{{Target: "光谱适应"}}}
	userDataExec(t, s, "INSERT INTO translations(document_id,block_id,source_hash,status,body) VALUES(?,?,?,?,?)", pdf.DocumentID, tr.BlockID, tr.SourceHash, tr.Status, jsonText(tr))
	raw := libraryToolTest(t, l, "search_document", map[string]string{"query": "光谱"})
	if !strings.Contains(raw, pdf.DocumentID+"-"+pdf.Passages[0].ID) || len(l.cache) != 0 {
		t.Fatal(raw)
	}
	userDataExec(t, s, "UPDATE translations SET source_hash='old'")
	raw = libraryToolTest(t, l, "search_document", map[string]string{"query": "光谱"})
	if strings.Contains(raw, pdf.Passages[0].Text) {
		t.Fatal("accepted stale translation", raw)
	}
	name, err := pageImageName(pdf.Revision, 1)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(s.Store.Root, "cache", pdf.DocumentID, "page-images", name)
	if err = os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(file)
	if err != nil {
		t.Fatal(err)
	}
	err = png.Encode(f, image.NewRGBA(image.Rect(0, 0, 4, 4)))
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		t.Fatal(err, closeErr)
	}
	raw = libraryToolTest(t, l, "read_pdf_pages", map[string]any{"documentId": pdf.DocumentID, "pages": []int{1}})
	images := resultPageImages(json.RawMessage(raw))
	if len(images) != 1 || images[0].SourceID != "pdf-one-page-image-1" || len(l.cache) != 1 {
		t.Fatal(raw)
	}
	if data, err := l.pageData(t.Context(), images[0]); err != nil || len(data) == 0 {
		t.Fatal(err)
	}
	refs, err := l.verifiedReferences(t.Context(), "["+images[0].SourceID+"]")
	if err != nil || len(refs) != 1 || refs[0].PageImage == nil || refs[0].DocumentID != pdf.DocumentID {
		t.Fatal(refs, err)
	}
}

func TestLibraryChatExcludesBooksInEveryScope(t *testing.T) {
	s, _, _ := libraryFixture(t)
	userDataExec(t, s, `INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,tags) VALUES
	('private-pdf','pdf','Private PDF','',1,'','','books','["Private","Science"]'),
	('private-epub','epub','Private EPUB','',1,'','','books','["Private","Science"]')`)
	for _, scope := range []LibraryChatScope{{Mode: "all"}, {Mode: "filtered", Tags: []string{"Science"}}, {Mode: "custom", DocumentIDs: []string{"doc", "pdf-one", "private-pdf"}}} {
		resources := discoveryContext(t, s, scope, ChatMention{Kind: "document", ID: "private-epub"})
		l := resources.chat.Library
		if len(l.papers) != 2 || l.containsDocument("private-pdf") || l.containsDocument("private-epub") {
			t.Errorf("%s: unexpected catalog: %v", scope.Mode, l.byID)
		}
		for _, tool := range []string{"list_library_taxonomy", "filter_papers"} {
			out := userDataResult(t, resources, tool, "{}")
			if strings.Contains(strings.ToLower(jsonText(out)), "private") {
				t.Errorf("%s: book metadata leaked in %s", scope.Mode, tool)
			}
		}
	}
}
