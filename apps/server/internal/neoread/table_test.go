package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestTableMathPipes(t *testing.T) {
	for _, row := range []string{`| $5 | $10 |`, `|$5|$10|`, `| $x$ | $y$ |`, `| $\|x\|$ | a \| b |`, "| `$x$` | y |", `| \$5 | \$10 |`, `| $$x$$ | z |`} {
		if got := tableMathPipes(row); got != row {
			t.Errorf("changed %q to %q", row, got)
		}
	}
	header := "| A | B |\n|---|---|\n"
	row := `| $\frac{|\omega|}{|v_x|}$ | $||x||$ |`
	got, err := tableMarkdown(header + row)
	if err != nil || got != header+`| $\frac{\vert \omega\vert }{\vert v_x\vert }$ | $\Vert x\Vert $ |`+"\n" {
		t.Fatalf("%q: %v", got, err)
	}
	for _, invalid := range []string{`| $|x|$ |`, `| $|x|$ | y | z |`, `| $5 | x | $10 |`} {
		if _, err := tableMarkdown(header + invalid); err == nil {
			t.Errorf("accepted %q", invalid)
		}
	}
}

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

// A captioned table owns two rows: its caption text and its conversion. Each
// is written by its own queue, so neither can overwrite the other.
func TestTableCaptionAndConversionAreSeparateRows(t *testing.T) {
	s, _, m := formulaFixture(t)
	table := m.Blocks[1]
	caption := newTranslation(table)
	caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "表 5. 结果。"}}
	if err := s.saveTranslation("doc", caption); err != nil {
		t.Fatal(err)
	}
	conv, _ := conversionItem(table)
	conv.Status, conv.TableMarkdown = "complete", "| A |\n| --- |\n"
	if err := s.saveConversionRow("doc", conv); err != nil {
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
	// The caption row keeps nothing of the conversion, so re-saving it cannot
	// drop the result.
	if items, _ = s.translations("doc", m); items[1].Conversion != "" {
		t.Fatalf("caption composed as a conversion: %+v", items[1])
	}
	// A reparsed table image is a different row: the old conversion no longer
	// applies and the caption translation stays.
	table.Text = "NEW CELLS"
	m.Blocks[1] = table
	items, _ = s.translations("doc", m)
	if got = items[1]; got.Status != "complete" || got.Table == nil || got.Table.Markdown != "" || got.Table.Status != "idle" {
		t.Fatalf("stale conversion kept: %+v %+v", got, got.Table)
	}
}

// A captionless table is only a conversion; it stays idle, outside progress,
// until a run queues it.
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
	if err := s.queueConversions("doc", m.Blocks, true, 0); err != nil {
		t.Fatal(err)
	}
	if items, _ = s.translations("doc", m); items[0].Status != "pending" {
		t.Fatalf("run did not queue the table: %+v", items[0])
	}
	drainConversions(t, s, 1)
	items, _ = s.translations("doc", m)
	if done, total := conversionCounts(items); done != 1 || total != 1 || items[0].Table.Markdown != "| A |\n| --- |\n| 1 |\n" {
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

// Requesting a conversion queues only that image: the finished caption is
// untouched and no translation run is involved.
func TestConversionRequestKeepsCaptionTranslation(t *testing.T) {
	s, _, m := formulaFixture(t)
	table := m.Blocks[1]
	caption := newTranslation(table)
	caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "表 5. 结果。"}}
	if err := s.saveTranslation("doc", caption); err != nil {
		t.Fatal(err)
	}
	images := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		sendTranslationDelta(w, "| A |\n| --- |\n| 1 |")
		finishTranslationStream(w)
	}))
	defer images.Close()
	configureFormulaTest(t, s, images.URL, images.URL)
	if err := s.requestConversion("doc", table, manualConversionPriority); err != nil {
		t.Fatal(err)
	}
	if row := conversionStatus(t, s, table); row.Status != "pending" || row.Priority != manualConversionPriority {
		t.Fatalf("%+v", row)
	}
	drainConversions(t, s, 1)
	items, _ := s.translations("doc", m)
	got := items[1]
	if got.Status != "complete" || len(got.Sentences) != 1 || got.Table == nil || got.Table.Markdown != "| A |\n| --- |\n| 1 |\n" {
		t.Fatalf("%+v %+v", got, got.Table)
	}
}

// An explicit request runs for a paused document: the queue only holds
// automatic work back.
func TestConversionRequestRunsWhilePaused(t *testing.T) {
	s, p, m := formulaFixture(t)
	p.Enabled = false
	if err := s.Store.saveProcessing(p); err != nil {
		t.Fatal(err)
	}
	table := m.Blocks[1]
	if err := s.requestConversion("doc", table, manualConversionPriority); err != nil {
		t.Fatal(err)
	}
	if row := conversionStatus(t, s, table); row.Status != "pending" || row.Priority != manualConversionPriority {
		t.Fatalf("%+v", row)
	}
}
