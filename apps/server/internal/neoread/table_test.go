package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestTableMarkdownRequiresHeaderDelimiter(t *testing.T) {
	for response, want := range map[string]string{
		"| A | B |\n|---|:--:|\n| 1 | 2 |":                     "| A | B |\n|---|:--:|\n| 1 | 2 |\n",
		"```markdown\n| A |\n| --- |\n| x \\| y |\n```":        "| A |\n| --- |\n| x \\| y |\n",
		"| A |\n| --- |\n\n| B | C |\n| - | - |\n\n* p < 0.05": "| A |\n| --- |\n\n| B | C |\n| - | - |\n\n* p < 0.05\n",
		"| A | B | C |\n| - | - | - |\n| 1 || 3 |":             "| A | B | C |\n| - | - | - |\n| 1 || 3 |\n",
	} {
		if got, err := tableMarkdown(response); err != nil || got != want {
			t.Errorf("tableMarkdown(%q) = %q, %v; want %q", response, got, err, want)
		}
	}
	for _, invalid := range []string{
		"Table 1 shows results.",
		"| A | B |\n| 1 | 2 |",
		"| A | B |\n| --- |\n| 1 | 2 |",
		"| A |\n| --- |\n\n| B |\n| C |",
		"| A |",
		// Body rows wider or narrower than the header lose or pad values.
		"| A | B |\n| --- | --- |\n| 1 | 2 | 3 |",
		"| A | B |\n| --- | --- |\n| 1 |",
		"| A |\n| --- |\n\n| B | C |\n| - | - |\n| 1 |",
		"| A |\n| --- |\n```\ncode\n```",
	} {
		if _, err := tableMarkdown(invalid); err == nil {
			t.Errorf("accepted %q", invalid)
		}
	}
}

// Text batches save fresh caption records while the table converts; neither
// save may drop the other's result.
func TestTableConversionAndCaptionKeepEachOther(t *testing.T) {
	s, _, m := formulaFixture(t)
	table := m.Blocks[1]
	caption := newTranslation(table)
	caption.Table = nil
	caption.Status, caption.Sentences = "running", []TranslationSentence{}
	if err := s.saveTranslation("doc", caption); err != nil {
		t.Fatal(err)
	}
	if err := s.saveTableConversion("doc", table, "complete", "| A |\n| --- |\n", ""); err != nil {
		t.Fatal(err)
	}
	caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "表 5. 结果。"}}
	if err := s.saveTranslation("doc", caption); err != nil {
		t.Fatal(err)
	}
	items, err := s.translations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	got := items[1]
	if got.Status != "complete" || len(got.Sentences) != 1 || got.Table == nil || got.Table.Status != "complete" || got.Table.Markdown != "| A |\n| --- |\n" {
		t.Fatalf("%+v %+v", got, got.Table)
	}
	// A reparsed table image invalidates the conversion but not the caption.
	table.Text = "NEW CELLS"
	m.Blocks[1] = table
	items, _ = s.translations("doc", m)
	if got = items[1]; got.Status != "complete" || got.Table == nil || got.Table.Markdown != "" || !needsTableConversion(table, got) {
		t.Fatalf("stale conversion kept: %+v %+v", got, got.Table)
	}
}

// A captionless table has no text to translate: its record status is the
// conversion's. It stays idle, outside progress, until a run queues it.
func TestCaptionlessTableConvertsAsOwnRecord(t *testing.T) {
	s, _, m := formulaFixture(t)
	table := m.Blocks[1]
	table.Caption = ""
	m.Blocks = []PDFBlock{table}
	images := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		sendTranslationDelta(w, "| A |\n| --- |\n| 1 |")
		finishTranslationStream(w)
	}))
	defer images.Close()
	configureFormulaTest(t, s, images.URL, images.URL)
	items, _ := s.translations("doc", m)
	if done, total := translationCounts(items); len(items) != 1 || items[0].Status != "idle" || total != 0 || done != 0 {
		t.Fatalf("unrequested captionless table counted: %+v", items)
	}
	if err := s.queueTables("doc", m, items); err != nil {
		t.Fatal(err)
	}
	if items, _ = s.translations("doc", m); items[0].Status != "pending" {
		t.Fatalf("run did not queue the table: %+v", items[0])
	}
	if err := s.convertImageBlocks(t.Context(), "doc", m, 1); err != nil {
		t.Fatal(err)
	}
	items, _ = s.translations("doc", m)
	if done, total := translationCounts(items); done != 1 || total != 1 || items[0].Table.Markdown != "| A |\n| --- |\n| 1 |\n" {
		t.Fatalf("%+v %+v", items[0], items[0].Table)
	}
	// The command line's translation side includes it despite no source text.
	data, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	d, _ := s.Store.Document("doc")
	text, err := s.readDocumentText(d, true)
	if err != nil || len(text.Blocks) != 1 || text.Blocks[0].Translation != "| A |\n| --- |\n| 1 |" {
		t.Fatalf("%+v %v", text.Blocks, err)
	}
	if text, _ = s.readDocumentText(d, false); len(text.Blocks) != 0 {
		t.Fatalf("empty source block listed: %+v", text.Blocks)
	}
}

// Converting a captioned table again redoes only the conversion: the finished
// caption translation stays, so no text request is needed.
func TestTableOnlyRequestKeepsCaptionTranslation(t *testing.T) {
	s, p, m := formulaFixture(t)
	table := m.Blocks[1]
	caption := newTranslation(table)
	caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "表 5. 结果。"}}
	if err := s.saveTranslation("doc", caption); err != nil {
		t.Fatal(err)
	}
	if err := s.saveTableConversion("doc", table, "failed", "", "识别失败"); err != nil {
		t.Fatal(err)
	}
	items, _ := s.translations("doc", m)
	if err := s.queueTranslationBlock(p, items[1], true); err != nil {
		t.Fatal(err)
	}
	items, _ = s.translations("doc", m)
	got := items[1]
	if got.Status != "complete" || len(got.Sentences) != 1 || got.Table == nil || got.Table.Status != "pending" || got.Table.Error != "" {
		t.Fatalf("%+v %+v", got, got.Table)
	}
}
