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
