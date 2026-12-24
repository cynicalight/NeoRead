package neoread

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPDFMeasurementSpelling(t *testing.T) {
	p := translationParagraph{Source: "We sampled 4-mm grids at 3,052 Hz."}
	for _, target := range []string{"以同样的 4 mm 网格按 3052 Hz 采样。", "以 4 m 网格按 3052 Hz 采样。", "以 4 mm 网格按 352 Hz 采样。"} {
		ok := new(pdfValidation).pdfSentenceValid(TranslationSentence{Source: p.Source, Target: target}, p.Source)
		if ok != strings.Contains(target, "4 mm 网格按 3052 Hz") {
			t.Fatal(target, ok)
		}
	}
	if got := pdfRetrySegments(p)[0].Text; got != "We sampled ⟦1⟧ grids at ⟦2⟧." {
		t.Fatal(got)
	}
}

func TestPDFRetryExtractedSymbols(t *testing.T) {
	p := translationParagraph{BlockID: "a", Source: "The speed is set to be5 m s . Next 30 cm 10 cm . ×"}
	p.segments = pdfRetrySegments(p)
	rows := decodePDFParagraph([]translationParagraph{p}, p.retrySentences(map[int]string{1: "速度为⟦1⟧ s。", 2: "接下来是⟦1⟧⟦2⟧。×"}))
	if len(rows) != 1 || len(rows[0].Sentences) != 2 || rows[0].Sentences[1].Parts[0].Text != "Next 30 cm 10 cm . ×" {
		t.Fatal(rows, p.segments)
	}
	p = translationParagraph{Source: "implying lim t Ñ8", Prompt: "implying lim_{tÑ8}"}
	if got := pdfRetrySegments(p)[0].Text; got != "implying ⟦1⟧" {
		t.Fatal(got)
	}
}

func TestPDFIndexedRetry(t *testing.T) {
	p := translationParagraph{BlockID: "b", Source: "Measure Y j at 5 Hz. Results agree. 12", Prompt: "Measure Y_{j} at 5 Hz. Results agree.^{12}"}
	p.protectCitations()
	p.segments = pdfRetrySegments(p)
	if len(p.segments) != 2 {
		t.Fatal(p.segments)
	}
	for _, tc := range []struct {
		line string
		ok   bool
	}{
		{`{"blockId":"b","targets":{"1":"以 ⟦2⟧ 测量 ⟦1⟧。","2":"结果一致。⟦1⟧"}}`, true},
		{`{"blockId":"b","targets":{"1":"测量 ⟦1⟧。","2":"结果一致。⟦1⟧"}}`, false},
		{`{"blockId":"b","targets":{"1":"以 ⟦2⟧ 测量 ⟦1⟧。"}}`, false},
		{`{"blockId":"b","targets":{"1":"以 ⟦2⟧ 测量 ⟦1⟧。","2":"结果一致。⟦1⟧⟦1⟧"}}`, false},
	} {
		var saved TranslationBlock
		d := newTranslationJSONL(translationBatch{Paragraphs: []translationParagraph{p}}, func(b TranslationBlock) error { saved = b; return nil })
		d.pdf = true
		if err := d.line(tc.line); err != nil || d.completed["b"] != tc.ok {
			t.Fatal(err, d.invalid, p.segments)
		}
		if tc.ok && (saved.Sentences[0].Target != "以 5 Hz 测量 $Y_{j}$。" || saved.Sentences[1].Parts[0].Text != "Results agree. 12" || !strings.Contains(saved.Sentences[1].Target, `\text{12}`)) {
			t.Fatal(saved)
		}
	}
}

func TestPDFContiguousPartsAndOrdinaryCitation(t *testing.T) {
	p := translationParagraph{BlockID: "a", Source: "Sec- ond, see Yang [36]."}
	for _, tail := range []string{"ond, see Yang [36].", "Sec- ond, see Yang [36].", "ond, see Yang [37]."} {
		rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{{Source: "Second, see Yang [[cite:36]].", Target: "其次见 Yang [[cite:36]]。", Parts: []pdfSentencePart{{BlockID: "a", Text: "Sec-"}, {BlockID: "a", Text: tail}}}})
		if (len(rows) > 0) != (tail == "ond, see Yang [36].") {
			t.Fatal(tail, rows)
		}
		if len(rows) > 0 && (rows[0].Sentences[0].Target != "其次见 Yang [36]。" || len(rows[0].Sentences[0].Parts) != 1) {
			t.Fatal(rows)
		}
	}
}

func TestTranslationDebugOptIn(t *testing.T) {
	s, _, m := translationFixture(t)
	batch := translationBatch{Paragraphs: m.translationParagraphs()}
	a := &translationAttempt{decoder: newTranslationJSONL(batch, nil)}
	c := &translationCapture{}
	c.append("private output")
	dir := filepath.Join(s.Store.Root, "cache", "doc", "translation-debug")
	save := func() { s.saveTranslationDebug(t.Context(), "doc", batch, a, c) }
	save()
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec(`insert or replace into settings(key,value) values('neoread','{"translationFailureDetails":true}')`); err != nil {
		t.Fatal(err)
	}
	for range translationFailureLogs + 1 {
		save()
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != translationFailureLogs {
		t.Fatal(entries, err)
	}
	body, err := os.ReadFile(filepath.Join(dir, entries[0].Name()))
	if err != nil || !strings.Contains(string(body), "private output") {
		t.Fatal(err)
	}
}
