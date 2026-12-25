package neoread

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPDFContiguousPartsAndOrdinaryCitation(t *testing.T) {
	p := translationParagraph{BlockID: "a", Source: "Sec- ond, see Yang [36] and [KS14] or [DFHPRR15a; RRST16]."}
	rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{{
		Source: "Second, see Yang [[cite:36]] and [[cite:KS14]] or [[cite:DFHPRR15a; RRST16]].",
		Target: "其次见 Yang [[cite:36]]、[[cite:KS14]] 或 [[cite:DFHPRR15a; RRST16]]。",
		Parts:  []pdfSentencePart{{BlockID: "a", Text: "Sec-"}, {BlockID: "a", Text: "ond, see Yang [36] and [KS14] or [DFHPRR15a; RRST16]."}},
	}})
	if len(rows) != 1 || rows[0].Sentences[0].Target != "其次见 Yang [36]、[KS14] 或 [DFHPRR15a; RRST16]。" || len(rows[0].Sentences[0].Parts) != 1 {
		t.Fatal(rows)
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
