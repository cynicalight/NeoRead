package neoread

import (
	"encoding/base64"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const bilingualRoute = "/api/documents/doc/translations/export?format=bilingual"

func TestBilingualExportRequiresSavedTranslation(t *testing.T) {
	s, _, m := translationFixture(t)
	checkEmpty := func() {
		t.Helper()
		w := request(t, s, "GET", bilingualRoute, nil)
		if w.Code != 409 || w.Header().Get("Content-Disposition") != "" {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	checkEmpty()
	saveExportTranslation(t, s, m.Blocks[0], "旧译文")
	m.Blocks[0].Text = "Changed."
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	checkEmpty()
	formula := m.Blocks[0]
	formula.Label, formula.Image = "display_formula", "assets/"+formula.ID+".png"
	m.Blocks[0] = formula
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	converted, _ := conversionItem(formula)
	converted.Status, converted.FormulaMarkdown = "complete", "$$x$$"
	if err := s.saveTranslation("doc", converted); err != nil {
		t.Fatal(err)
	}
	checkEmpty()
	if w := request(t, s, "GET", bilingualRoute+"&annotations=1", nil); w.Code != 400 {
		t.Fatal(w.Code)
	}
	if w := request(t, s, "POST", bilingualRoute, strings.NewReader("{}")); w.Code != 400 {
		t.Fatal(w.Code)
	}
}

func TestBilingualExportSample(t *testing.T) {
	s, _, layout := translationFixture(t)
	m := continuationFixture()
	m.ParsedPages = []int{1, 2}
	m.Blocks = append(m.Blocks,
		PDFBlock{ID: "p2-b3", Page: 2, Label: "paragraph_title", Text: "Results"},
		PDFBlock{ID: "p2-b4", Page: 2, Label: "display_formula", Image: "assets/p2-b4.png"},
		PDFBlock{ID: "p2-b5", Page: 2, Label: "table", Image: "assets/p2-b5.png", Caption: "Table 1"},
		PDFBlock{ID: "p2-b6", Page: 2, Label: "chart", Image: "assets/p2-b6.png", Caption: "Figure [1]"},
		PDFBlock{ID: "p2-b7", Page: 2, Label: "reference_content", Text: "[1] Original reference."},
	)
	for i := range m.Blocks {
		m.Blocks[i].Bounds = layout.Blocks[0].Bounds
	}
	m.Blocks = append(m.Blocks, PDFBlock{ID: "p2-b8", Page: 2, Label: "text", Text: "2024",
		Bounds: pdfPageBounds{X: .5, Y: .95, Width: .04, Height: .02}})
	dir := s.analysisDir("doc")
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, m.Blocks[7].Image), png, 0600); err != nil {
		t.Fatal(err)
	}
	save := func(row TranslationBlock) {
		t.Helper()
		if err := s.saveTranslation("doc", row); err != nil {
			t.Fatal(err)
		}
	}
	for _, row := range decodePDFParagraph(m.translationParagraphs()[:2], []TranslationSentence{{Target: "我们研究用户的认知活动。下一项。"}}) {
		save(row)
	}
	pending := newTranslation(m.Blocks[1])
	pending.Status, pending.Sentences = "running", []TranslationSentence{{Target: "草稿"}}
	save(pending)
	saveExportTranslation(t, s, m.Blocks[4], "结果")
	formula, _ := conversionItem(m.Blocks[5])
	formula.Status, formula.FormulaMarkdown = "complete", "$$\nx^2\n$$"
	save(formula)
	table, _ := conversionItem(m.Blocks[6])
	table.Status, table.TableMarkdown = "complete", "| 项目 | 值 |\n| --- | --- |\n| 甲 | $x$ |"
	save(table)
	saveExportTranslation(t, s, m.Blocks[6], "表 1")
	saveExportTranslation(t, s, m.Blocks[7], "图 1，见 [1]。")
	before, err := s.Store.processing("doc")
	if err != nil {
		t.Fatal(err)
	}
	w := request(t, s, "GET", bilingualRoute, nil)
	_, params, err := mime.ParseMediaType(w.Header().Get("Content-Disposition"))
	if w.Code != 200 || err != nil || params["filename"] != "test-双语对照.md" || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/markdown") {
		t.Fatal(w.Code, w.Header(), w.Body.String())
	}
	want, err := os.ReadFile("testdata/bilingual.md")
	if err != nil || strings.TrimSpace(w.Body.String()) != strings.TrimSpace(string(want)) {
		t.Fatalf("sample mismatch: %v\n%s", err, w.Body.String())
	}
	after, err := s.Store.processing("doc")
	if err != nil || jsonText(before) != jsonText(after) {
		t.Fatal("export changed processing state")
	}
}

func TestBilingualExportEPUBNumericText(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	root := filepath.Join(s.Store.Root, "cache", "doc")
	for name, body := range map[string]string{
		"a.xhtml": "<h1>Results</h1><p>2024</p><p>IV</p><table><tr><td>42</td></tr></table>",
		"b.xhtml": "<p>2025</p><p>VI</p>",
	} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("<html><body>"+body+"</body></html>"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	blocks, err := s.readEPUBBlocks("doc")
	if err != nil || len(blocks) != 6 {
		t.Fatal(err, blocks)
	}
	items := blocks.translationItems()
	for i, target := range []string{"结果", "二〇二四", "第四"} {
		item := items[i]
		item.Status = "complete"
		item.Sentences = []TranslationSentence{{Source: "repaired", Target: target}}
		if err := s.saveTranslation("doc", item); err != nil {
			t.Fatal(err)
		}
	}
	w := request(t, s, "GET", bilingualRoute, nil)
	want := "### Results\n\n### 结果\n\n2024\n\n二〇二四\n\nIV\n\n第四\n\n42\n\n2025\n\nVI"
	if w.Code != 200 || !strings.HasSuffix(strings.TrimSpace(w.Body.String()), want) {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestBilingualExportFailedRetranslation(t *testing.T) {
	s, _, m := completedTranslationFixture(t)
	assistanceRequest(t, s, "retranslate")
	// The second paragraph has changed since the snapshot. Its old row must
	// not qualify a failed draft with the same block ID but a different hash.
	writeLayout := func() {
		t.Helper()
		if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m.Blocks[1].Text = "New paragraph."
	writeLayout()
	for _, b := range m.Blocks {
		item := newTranslation(b)
		item.Status, item.Error = "failed", "对齐失败"
		item.Sentences = []TranslationSentence{{Source: b.Text, Target: "失败草稿"}}
		if err := s.saveTranslation("doc", item); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want string) {
		t.Helper()
		w := request(t, s, "GET", bilingualRoute, nil)
		if w.Code != 200 || !strings.Contains(w.Body.String(), want) || strings.Count(w.Body.String(), "旧译文") != 1 || strings.Contains(w.Body.String(), "草稿") {
			t.Errorf("want %q, got %d %s", want, w.Code, w.Body.String())
		}
	}
	pair := m.Blocks[0].Text + "\n\n旧译文\n\n" + m.Blocks[1].Text
	check(pair)
	saveExportTranslation(t, s, m.Blocks[1], "新译文")
	check(pair + "\n\n新译文")
	visible, err := s.visibleTranslations("doc", m)
	if err != nil || len(visible) != 2 || visible[0].Status != "failed" || len(visible[0].Sentences) != 1 || visible[0].Sentences[0].Target != "旧译文" {
		t.Fatal("export changed the failed retry or its snapshot", visible, err)
	}
	for _, format := range []string{"markdown", "zip"} {
		w := request(t, s, "GET", "/api/documents/doc/translations/export?format="+format, nil)
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		body := w.Body.String()
		if format == "zip" {
			body = unzipExport(t, w.Body.Bytes())["translation.md"]
		}
		if strings.Contains(body, "旧译文") || !strings.Contains(body, "此段翻译失败") || !strings.Contains(body, "新译文") {
			t.Fatal(format, body)
		}
	}
	m.Blocks[0].Text = "Changed source."
	writeLayout()
	w := request(t, s, "GET", bilingualRoute, nil)
	if w.Code != 200 || strings.Contains(w.Body.String(), "旧译文") || !strings.Contains(w.Body.String(), "Changed source.\n\nNew paragraph.\n\n新译文") {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestBilingualExportRejectsDraftsWithoutHistory(t *testing.T) {
	s, _, m := translationFixture(t)
	checkDrafts := func(items []TranslationBlock) {
		t.Helper()
		for _, item := range items {
			if err := s.saveTranslation("doc", item); err != nil {
				t.Fatal(err)
			}
		}
		w := request(t, s, "GET", bilingualRoute, nil)
		if w.Code != 409 || strings.Contains(w.Body.String(), "草稿") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	items := m.translationItems()
	for i, status := range []string{"failed", "running"} {
		items[i].Status = status
		items[i].Sentences = []TranslationSentence{{Target: "草稿"}}
	}
	checkDrafts(items)
	group := decodePDFParagraph(m.translationParagraphs(), []TranslationSentence{{Target: "合段草稿"}})
	for i := range group {
		group[i].Status = "failed"
	}
	checkDrafts(group)
}
