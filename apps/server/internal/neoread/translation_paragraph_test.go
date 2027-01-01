package neoread

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
)

// Cross-column example reported by SkylanF in NeoRead #400. The regression
// cases for physical IDs and right-hand selections follow liru55's #408/#425.
func continuationFixture() layoutManifest {
	return layoutManifest{Pages: 2, Blocks: []PDFBlock{
		{ID: "p1-b1", Page: 1, Label: "text", Text: "We study users’"},
		{ID: "p1-b2", Page: 1, Label: "footnote", Text: "A note."},
		{ID: "p2-b1", Page: 2, Label: "header", Text: "HEADER"},
		{ID: "p2-b2", Page: 2, Label: "text", Text: "epistemic activity. Next."},
	}}
}

const continuationLine = `{"blockIds":["p1-b1","p2-b2"],"sentences":[{"source":"We study users’ epistemic activity.","target":"我们研究用户的认知活动。"},{"source":"Next.","target":"下一项。"}]}`

func TestPDFMultilineMarginContinuation(t *testing.T) {
	m := continuationFixture()
	m.Blocks[0].Bounds = pdfPageBounds{X: .32, Width: .61}
	m.Blocks[2] = PDFBlock{ID: "side", Label: "text", Text: "Data availability.", Page: 2, Bounds: pdfPageBounds{X: .05, Y: .09, Width: .25, Height: .03}}
	m.Blocks[3].Bounds = pdfPageBounds{X: .32, Y: .09, Width: .61, Height: .07}
	var saved []TranslationBlock
	d := newTranslationJSONL(translationBatch{Paragraphs: m.translationParagraphs()}, func(b TranslationBlock) error { saved = append(saved, b); return nil })
	for _, piece := range []string{"{\n  \"blockIds\": [\"p1-b1\",\"p2-b2\"],\n", `  "sentences": [{"source":"We study users’ epistemic activity. Next.","target":"译文。"}]`, "\n}\n"} {
		if err := d.feed(piece); err != nil {
			t.Fatal(err)
		}
	}
	if len(saved) != 2 || d.completed["side"] || saved[0].Sentences[0].Target != "译文。" {
		t.Fatal(saved)
	}
	m.Blocks[2].Bounds.Width = .61
	if pdfOrder(m.Blocks).followedBy("p2-b2") {
		t.Fatal("skipped an intervening body column")
	}
}

func TestPDFMathJSONControls(t *testing.T) {
	p := translationParagraph{BlockID: "a", Source: "Formula."}
	var saved TranslationBlock
	d := newTranslationJSONL(translationBatch{Paragraphs: []translationParagraph{p}}, func(b TranslationBlock) error { saved = b; return nil })
	d.pdf = true
	if err := d.line(`{"blockIds":["a"],"sentences":[{"source":"Formula.","target":"正文\n下一行 $\frac{\beta}{\tau} \times \\theta$"}]}`); err != nil {
		t.Fatal(err)
	}
	if len(saved.Sentences) != 1 || saved.Sentences[0].Target != "正文\n下一行 "+`$\frac{\beta}{\tau} \times \theta$` {
		t.Fatal(saved)
	}
}

func TestPDFMathJSONSubscripts(t *testing.T) {
	input := "正文\n\tau\t$\tau_{W} + \tau_i + \\tau_{W} + \tauto$"
	want := "正文\n\tau\t" + `$\tau_{W} + \tau_i + \tau_{W} + ` + "\tauto$"
	if got := restorePDFMath(input); got != want || restorePDFMath(got) != want {
		t.Fatalf("math or prose changed incorrectly: %q", got)
	}
}

func TestPDFContinuationSkipsSidebar(t *testing.T) {
	for _, text := range []string{"", "Downloaded on Friday"} {
		m := continuationFixture()
		m.Blocks[1] = PDFBlock{ID: "p1-b2", Page: 1, Label: "aside_text", Text: text}
		batches := translationBatches(m, m.translationItems(), 3)
		if len(batches) != 1 || len(batches[0].Paragraphs) != 2 {
			t.Fatalf("sidebar split the sentence: %+v", batches)
		}
		var saved []TranslationBlock
		d := newTranslationJSONL(batches[0], func(b TranslationBlock) error { saved = append(saved, b); return nil })
		if err := d.feed(continuationLine + "\n"); err != nil || len(saved) != 2 || saved[1].Group == nil {
			t.Fatal(err, saved, d.invalid)
		}
	}
}

func TestPDFParagraphFallbackReadback(t *testing.T) {
	m := continuationFixture()
	batch := translationBatches(m, m.translationItems(), 3)[0]
	saved := map[string]TranslationBlock{}
	d := newTranslationJSONL(batch, func(b TranslationBlock) error { saved[b.BlockID+":"+b.SourceHash] = b; return nil })
	line := `{"blockIds":["p1-b1","p2-b2"],"sentences":[{"source":"irreconcilable","target":"第一段。"},{"paragraphStart":true,"target":"第二段。"}]}`
	if err := d.feed(line + "\n" + continuationLine + "\n"); err != nil {
		t.Fatal(err)
	}
	invalidatePDFGroups(m, saved)
	p := batch.Paragraphs[0]
	row := saved[p.BlockID+":"+p.SourceHash]
	if len(saved) != 2 || len(row.Sentences) != 1 {
		t.Fatal(saved)
	}
	s := row.Sentences[0]
	if s.Target != "第一段。\n\n第二段。" || s.Source != "We study users’ epistemic activity. Next." || len(s.Parts) != 2 || s.Parts[1].Start != 0 || s.Parts[1].End != 25 {
		t.Fatal(s)
	}
}

func TestPDFKeepTargetsDespiteCoverage(t *testing.T) {
	for _, source := range []string{"Algorithm 1. j", "Algorithm 1.", "unrelated formula"} {
		p := translationParagraph{BlockID: "a", Source: source}
		rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{{Source: "Algorithm 1.", Target: "算法一。"}, {Source: "More.", Target: "后续。"}})
		if len(rows) != 1 || len(rows[0].Sentences) != 1 || rows[0].Sentences[0].Source != source || rows[0].Sentences[0].Target != "算法一。 后续。" {
			t.Fatal(rows)
		}
	}
}

func TestPDFContinuationWindow(t *testing.T) {
	m := continuationFixture()
	batches := translationBatches(m, m.translationItems(), 3)
	if len(batches) != 2 || len(batches[0].Paragraphs) != 2 || batches[1].Paragraphs[0].BlockID != "p1-b2" {
		t.Fatal(batches)
	}
	batch := batches[0]
	var saved []TranslationBlock
	d := newTranslationJSONL(batch, func(b TranslationBlock) error { saved = append(saved, b); return nil })
	if err := d.feed(continuationLine + "\n"); err != nil || len(saved) != 2 || len(saved[0].Sentences) != 2 || len(saved[1].Sentences) != 0 || saved[1].Group == nil || saved[0].Sentences[1].Parts[0].Start != 20 {
		t.Fatal(err, saved, d.invalid)
	}
	md, err := translationExportMarkdown("Example", m, saved, nil, nil, false)
	if err != nil || strings.Count(md, "认知活动") != 1 || strings.Count(md, "下一项") != 1 || strings.Contains(md, "尚未翻译") || !strings.Contains(md, "2 / 2") {
		t.Fatal(err, md)
	}
	for i := range saved {
		saved[i].Status = "failed"
	}
	md, err = translationExportMarkdown("Example", m, saved, nil, nil, false)
	if err != nil || strings.Count(md, "认知活动") != 1 || !strings.Contains(md, "2 / 2") {
		t.Fatal("lost previous translation", err, md)
	}
	if !splitsPDFGroup(layoutManifest{Blocks: m.Blocks[3:]}, saved) {
		t.Fatal("partial page retranslation would split the group")
	}
	for _, raw := range []string{strings.ReplaceAll(continuationLine, "p2-b2", "p1-b2")} {
		decoder := newTranslationJSONL(batch, func(TranslationBlock) error { return nil })
		if err := decoder.feed(raw + "\n"); err != nil || len(decoder.completed) != 0 {
			t.Fatalf("accepted corrupt block order %s", raw)
		}
	}
	// Mislabeled headings (e.g. Paddle tagging a diagram label or continuation as
	// paragraph_title) within Page..Page+2 no longer block a model-proposed merge,
	// while distant cross-page merges (>2 pages apart) are still rejected.
	m.Blocks[1].Label = "paragraph_title"
	scoped := selectTranslationBlocks(m, []string{"p1-b1", "p2-b2"})
	d = newTranslationJSONL(translationBatches(scoped, scoped.translationItems(), 100)[0], func(TranslationBlock) error { return nil })
	if err := d.feed(continuationLine + "\n"); err != nil || len(d.completed) != 2 {
		t.Fatal("mislabeled heading should not block a semantic merge", err, d.completed)
	}
	m.Blocks[3].Page = 5
	far := selectTranslationBlocks(m, []string{"p1-b1", "p2-b2"})
	d = newTranslationJSONL(translationBatches(far, far.translationItems(), 100)[0], func(TranslationBlock) error { return nil })
	if err := d.feed(continuationLine + "\n"); err != nil || len(d.completed) != 0 {
		t.Fatal("distant cross-page merge (>2 pages) should be rejected")
	}
	m = continuationFixture()
	m.Blocks[3].Page = 1
	m.Blocks[3].Bounds.X = .6
	if len(translationBatches(m, m.translationItems(), 3)[0].Paragraphs) != 2 {
		t.Fatal("column boundary split")
	}
}
func TestPDFContinuationAfterBadRow(t *testing.T) {
	m := continuationFixture()
	m.Blocks = append([]PDFBlock{{ID: "bad", Label: "text", Page: 1, Text: "Original."}}, m.Blocks...)
	batch := translationBatch{Paragraphs: m.translationParagraphs()[:3]}
	var saved []TranslationBlock
	d := newTranslationJSONL(batch, func(b TranslationBlock) error { saved = append(saved, b); return nil })
	bad := `{"blockId":"bad","sentences":[{"source":"Original.","target":""}]}` + "\n"
	if err := d.feed(bad + continuationLine + "\n" + continuationLine + "\n"); err != nil || len(saved) != 2 || saved[0].Group == nil || saved[1].Group != saved[0].Group || d.completed["bad"] {
		t.Fatal(err, saved, d.invalid)
	}
}

func TestPDFPartialReplacementKeepsGroupsIntact(t *testing.T) {
	old := &pdfParagraphGroup{Generation: "old", Members: []string{"a", "b"}}
	merged := &pdfParagraphGroup{Generation: "new", Members: []string{"b", "c"}}
	batch := translationBatch{attemptID: "replacement", Paragraphs: []translationParagraph{{BlockID: "a", priorGroup: old}, {BlockID: "b", priorGroup: old}, {BlockID: "c"}, {BlockID: "d"}}}
	d := newTranslationJSONL(batch, nil)
	d.completed = map[string]bool{"b": true, "c": true, "d": true}
	ready := d.completePDFGroups([]*TranslationBlock{{BlockID: "b", Group: merged}, {BlockID: "c", Group: merged}, {BlockID: "d"}})
	if len(ready) != 1 || ready[0].BlockID != "d" || len(d.completed) != 1 || !d.completed["d"] {
		t.Fatal(ready, d.completed)
	}
}

func TestPDFBatchKeepsUnfinishedSentence(t *testing.T) {
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		{ID: "a", Page: 1, Label: "text", Text: strings.Repeat("a", 1900) + "."},
		{ID: "b", Page: 1, Label: "text", Text: strings.Repeat("b", 1300) + " continues"},
		{ID: "c", Page: 1, Label: "text", Text: "on the next line."},
	}}
	batches := translationBatches(m, m.translationItems(), pdfBatchCharacters)
	if len(batches) != 1 || len(batches[0].Paragraphs) != 3 {
		t.Fatal("did not finish the sentence after crossing the target")
	}
}

func TestPDFBatchPullsAtMostOneContinuation(t *testing.T) {
	t.Run("includes one continuation exactly at the limit", func(t *testing.T) {
		m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
			{ID: "a", Page: 1, Label: "text", Text: strings.Repeat("甲", 3000)},
			{ID: "b", Page: 2, Label: "text", Text: strings.Repeat("乙", 1500)},
			{ID: "c", Page: 2, Label: "text", Text: "third block."},
		}}
		batches := translationBatches(m, m.translationItems(), pdfBatchCharacters)
		if len(batches) != 2 || len(batches[0].Paragraphs) != 2 || len(batches[1].Paragraphs) != 1 {
			t.Fatalf("expected [2, 1] blocks (pull at most one continuation), got %d batches", len(batches))
		}
	})

	t.Run("stops at sentence end or colon", func(t *testing.T) {
		m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
			{ID: "a", Page: 1, Label: "text", Text: strings.Repeat("a", 2999) + ":"},
			{ID: "b", Page: 2, Label: "text", Text: "next sentence."},
		}}
		batches := translationBatches(m, m.translationItems(), pdfBatchCharacters)
		if len(batches) != 2 || len(batches[0].Paragraphs) != 1 {
			t.Fatalf("expected split after colon, got %d batches", len(batches))
		}
	})

	t.Run("pulls continuation across intervening figure caption", func(t *testing.T) {
		m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
			{ID: "a", Page: 1, Label: "text", Text: strings.Repeat("a", 3000) + " continues"},
			{ID: "fig", Page: 1, Label: "figure_title", Text: "Figure 1. Caption."},
			{ID: "b", Page: 2, Label: "text", Text: "on next page."},
		}}
		batches := translationBatches(m, m.translationItems(), pdfBatchCharacters)
		if len(batches) != 2 || len(batches[0].Paragraphs) != 2 || batches[0].Paragraphs[1].BlockID != "b" || len(batches[1].Paragraphs) != 1 || batches[1].Paragraphs[0].BlockID != "fig" {
			t.Fatal("caption interrupted the body continuation")
		}
	})

	t.Run("omits blockId from contextBefore and contextAfter", func(t *testing.T) {
		m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
			{ID: "p1-b1", Page: 1, Label: "text", Text: strings.Repeat("a", 3000) + "."},
			{ID: "p2-b1", Page: 2, Label: "text", Text: strings.Repeat("b", 3000) + "."},
			{ID: "p2-b2", Page: 2, Label: "text", Text: "tail."},
		}}
		batches := translationBatches(m, m.translationItems(), pdfBatchCharacters)
		if len(batches) != 3 {
			t.Fatalf("expected 3 batches, got %d", len(batches))
		}
		raw, err := json.Marshal(batches[1])
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw)
		if strings.Contains(text, `"p1-b1"`) || strings.Contains(text, `"p2-b2"`) {
			t.Fatalf("context leaked neighbour blockId into batch JSON: %s", text)
		}
		if !strings.Contains(text, `"p2-b1"`) {
			t.Fatalf("missing target blockId in batch JSON: %s", text)
		}
	})

	t.Run("allows same-page two-column caption continuation merges", func(t *testing.T) {
		m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
			{ID: "c1", Page: 1, Label: "figure_title", Text: "Fig. 1. Left column ends mid"},
			{ID: "c2", Page: 1, Label: "figure_title", Text: "sentence in right column."},
			{ID: "v1", Page: 1, Label: "vision_footnote", Text: "Electrode coverage across high γ"},
			{ID: "v2", Page: 1, Label: "text", Text: "bands in all subjects."},
		}}
		paras := m.translationParagraphs()
		if !paras[0].order.followedBy("c2") {
			t.Fatal("expected figure_title to allow same-page figure_title continuation")
		}
		m.Blocks[1].Page = 2
		if pdfOrder(m.Blocks).followedBy("c2") {
			t.Fatal("joined captions on different pages")
		}
		if paras[2].order.followedBy("v2") {
			t.Fatal("vision footnote consumed body text")
		}
	})
}

func TestPDFBatchFloatBoundary(t *testing.T) {
	for _, label := range []string{"figure_title", "table_title", "vision_footnote", "footnote", "text"} {
		t.Run(label, func(t *testing.T) {
			m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
				{ID: "a", Page: 1, Label: "text", Text: strings.Repeat("x", 2990)},
				{ID: "f", Page: 1, Label: label, Text: "Authors’ addresses: a@example.org."},
				{ID: "b", Page: 2, Label: "text", Text: "continued."},
			}}
			batches := translationBatches(m, m.translationItems(), pdfBatchCharacters)
			batch := batches[0]
			saved := map[string]TranslationBlock{}
			d := newTranslationJSONL(batch, func(b TranslationBlock) error { saved[b.BlockID+":"+b.SourceHash] = b; return nil })
			if label != "footnote" {
				if err := d.line(`{"blockIds":["a","f","b"],"sentences":[{"target":"错组"}]}`); err != nil || len(saved) != 0 {
					t.Fatal(err, saved)
				}
			}
			if err := d.line(`{"blockIds":["a","b"],"sentences":[{"target":"接续正文"}]}`); err != nil || len(saved) != 2 {
				t.Fatal(err, saved)
			}
			if len(batches) == 2 {
				d = newTranslationJSONL(batches[1], d.emit)
				d.pdf = true
			}
			if err := d.line(`{"blockIds":["f"],"sentences":[{"target":"独立说明"}]}`); err != nil {
				t.Fatal(err)
			}
			invalidatePDFGroups(m, saved)
			if len(saved) != 3 || saved["f:"+translationHash(m.Blocks[1].Text)].Sentences[0].Target != "独立说明" {
				t.Fatal(saved)
			}
			// Old groups use physical order, even when notes now batch last.
			ps := m.translationParagraphs()
			if label == "footnote" {
				ps[1], ps[2] = ps[2], ps[1]
			}
			old := map[string]TranslationBlock{}
			for _, b := range decodePDFParagraph(ps, []TranslationSentence{{Target: "旧混组"}}) {
				old[b.BlockID+":"+b.SourceHash] = b
			}
			invalidatePDFGroups(m, old)
			visible := composeRows(m.Blocks, old, nil, false, false)
			if len(visible) != 3 || len(visible[0].Sentences) != 1 || visible[0].Sentences[0].Target != "旧混组" {
				t.Fatal(visible)
			}
			for i, row := range visible {
				if row.Status != "complete" || row.BlockID != m.Blocks[i].ID || row.Group == nil || row.Group.Members[i] != row.BlockID {
					t.Fatal(row)
				}
			}
		})
	}
}

func TestPDFParagraphLegacyGroupIntegrity(t *testing.T) {
	for _, damage := range []string{"hash", "missing", "order", "generation", "foreign part", "part hash"} {
		t.Run(damage, func(t *testing.T) {
			m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
				{ID: "body", Page: 1, Label: "text", Text: "Body"},
				{ID: "fig", Page: 1, Label: "figure_title", Text: "Caption"},
				{ID: "other", Page: 1, Label: "text", Text: "Other"},
			}}
			ps := m.translationParagraphs()
			rows := decodePDFParagraph(ps[:2], []TranslationSentence{{Target: "合译"}})
			switch damage {
			case "hash":
				m.Blocks[1].Text = "Updated"
			case "missing":
				rows = rows[:1]
			case "order":
				m.Blocks[0], m.Blocks[1] = m.Blocks[1], m.Blocks[0]
			case "generation":
				rows[1].Group = &pdfParagraphGroup{Generation: "other", Members: rows[0].Group.Members}
			case "foreign part":
				part := &rows[0].Sentences[0].Parts[1]
				part.BlockID, part.SourceHash = ps[2].BlockID, ps[2].SourceHash
			case "part hash":
				rows[0].Sentences[0].Parts[1].SourceHash = "expired"
			}
			saved := map[string]TranslationBlock{}
			for _, row := range rows {
				saved[row.BlockID+":"+row.SourceHash] = row
			}
			invalidatePDFGroups(m, saved)
			for _, row := range composeRows(m.Blocks, saved, nil, false, false) {
				if row.Status == "complete" {
					t.Fatal("damaged group remained visible", row.BlockID)
				}
			}
		})
	}
}

func TestPDFBatchBoundedContinuation(t *testing.T) {
	m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
		{ID: "a", Page: 1, Label: "text", Text: strings.Repeat("x", 2200) + "."},
		{ID: "b", Page: 1, Label: "text", Text: strings.Repeat("b", 900)},
		{ID: "f", Page: 1, Label: "figure_title", Text: "Figure 1."},
		{ID: "c", Page: 2, Label: "text", Text: strings.Repeat("c", 1600) + "."},
	}}
	b := translationBatches(m, m.translationItems(), pdfBatchCharacters)
	if len(b) != 3 || len(b[0].Paragraphs) != 1 || len(b[1].Paragraphs) != 2 || b[2].Paragraphs[0].BlockID != "f" {
		t.Fatal("did not move unfinished block to next batch")
	}
	items := m.translationItems()
	g := &pdfParagraphGroup{Generation: "old", Members: []string{"a", "b", "c"}}
	for i := range items {
		if items[i].BlockID != "f" {
			items[i].Group = g
		}
	}
	if got := translationBatches(m, items, pdfBatchCharacters); len(got) != 2 || len(got[0].Paragraphs) != 3 || got[1].Paragraphs[0].BlockID != "f" {
		t.Fatal("split saved group around caption")
	}
	g.Members = []string{"a", "b", "f", "c"}
	items[2].Group = g
	if got := translationBatches(m, items, pdfBatchCharacters); len(got) != 1 || len(got[0].Paragraphs) != 4 || got[0].Paragraphs[2].BlockID != "f" {
		t.Fatal("split historical mixed group")
	}
	m.Blocks[0].Text = strings.Repeat("x", pdfBatchLimit+1)
	b = translationBatches(m, m.translationItems(), pdfBatchCharacters)
	if len(b) != 3 || len(b[0].Paragraphs) != 1 || b[1].Paragraphs[0].BlockID != "b" {
		t.Fatal("oversized first block did not advance")
	}
}

func TestPDFContinuationExtractedWords(t *testing.T) {
	p := translationParagraph{BlockID: "a", Source: "Choose ver- sion 𝑋 𝑖. Next."}
	rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{
		{Source: "Choose version $X_i$.", Target: "选择版本 $X_i$。", Parts: []pdfSentencePart{{BlockID: "a", Text: "Choose version X i."}}},
		{Source: "Next.", Target: "下一项。"},
	})
	if len(rows) != 1 || rows[0].Sentences[0].Parts[0].Text != "Choose ver- sion 𝑋 𝑖." || rows[0].Sentences[1].Parts[0].Start != utf16Length("Choose ver- sion 𝑋 𝑖. ") {
		t.Fatal(rows)
	}
}

func TestPDFTrailingSymbolSentenceNotSwallowedEarly(t *testing.T) {
	p := translationParagraph{BlockID: "p43-b12", Source: "5. Result Fragility. Do the findings depend on hyperparameters? □"}
	t.Run("keeps trailing checkbox for its own sentence", func(t *testing.T) {
		rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{
			{Source: "5. Result Fragility.", Target: "5. 结果脆弱性。", Parts: []pdfSentencePart{{BlockID: "p43-b12", Text: "5. Result Fragility."}}},
			{Source: "Do the findings depend on hyperparameters?", Target: "研究结果是否依赖超参数？", Parts: []pdfSentencePart{{BlockID: "p43-b12", Text: "Do the findings depend on hyperparameters?"}}},
			{Source: "□", Target: "□", Parts: []pdfSentencePart{{BlockID: "p43-b12", Text: "□"}}},
		})
		if len(rows) != 1 || len(rows[0].Sentences) != 3 || rows[0].Sentences[2].Parts[0].Text != "□" {
			t.Fatalf("expected 3 sentences with trailing checkbox preserved, got %+v", rows)
		}
	})
	t.Run("still swallows trailing symbol when no further sentence exists", func(t *testing.T) {
		rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{
			{Source: "5. Result Fragility.", Target: "5. 结果脆弱性。", Parts: []pdfSentencePart{{BlockID: "p43-b12", Text: "5. Result Fragility."}}},
			{Source: "Do the findings depend on hyperparameters?", Target: "研究结果是否依赖超参数？", Parts: []pdfSentencePart{{BlockID: "p43-b12", Text: "Do the findings depend on hyperparameters?"}}},
		})
		if len(rows) != 1 || len(rows[0].Sentences) != 2 {
			t.Fatalf("expected 2 sentences with trailing checkbox absorbed, got %+v", rows)
		}
	})
}

func TestPDFContinuationBatchCoverage(t *testing.T) {
	for _, tc := range []struct {
		name    string
		ending  string
		heading bool
		sizes   []int
	}{
		{"next heading", "文", true, []int{3, 4}},
		{"sentence end", "。", false, []int{3, 3, 1}},
		{"continuous prose", "文", false, []int{4, 3}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := layoutManifest{Pages: 1}
			for i := range 7 {
				m.Blocks = append(m.Blocks, PDFBlock{ID: fmt.Sprintf("b%d", i), Page: 1, Label: "text", Text: fmt.Sprintf("%d%s%s", i, strings.Repeat("文", 998), tc.ending)})
			}
			if tc.heading {
				m.Blocks[3].Label = "paragraph_title"
			}
			batches := translationBatches(m, m.translationItems(), pdfBatchCharacters)
			if len(batches) != len(tc.sizes) {
				t.Fatal(len(batches))
			}
			var saved []TranslationBlock
			for i, b := range batches {
				if len(b.Paragraphs) != tc.sizes[i] {
					t.Fatalf("batch %d has %d writable blocks or crosses boundary", i, len(b.Paragraphs))
				}
				d := newTranslationJSONL(b, func(row TranslationBlock) error { saved = append(saved, row); return nil })
				d.pdf = true
				for _, p := range b.Paragraphs {
					line := strings.Replace(translationParagraphLine(p), "译文。", "译文"+p.BlockID+"。", 1)
					if err := d.feed(line); err != nil || !d.completed[p.BlockID] {
						t.Fatal(p.BlockID, err)
					}
				}
			}
			md, err := translationExportMarkdown("Example", m, saved, nil, nil, false)
			if err != nil || len(saved) != len(m.Blocks) {
				t.Fatal(err, len(saved))
			}
			for i, b := range m.Blocks {
				if saved[i].BlockID != b.ID || saved[i].Sentences[0].Source != b.Text || strings.Count(md, "译文"+b.ID+"。") != 1 {
					t.Fatal(b.ID)
				}
			}
		})
	}
}

func TestPDFContinuationTolerantText(t *testing.T) {
	for _, tc := range []struct {
		original, model string
		want            bool
	}{
		{"record-local", "recordlocal", true}, {"ver- sion", "versio", true},
		{"ABCDE", "AbXde", true}, {"ABCDE", "AbXYe", false},
		{"塔顶•位移—监测。", "塔顶位移监测", true},
		{"Tower displacement", "unrelated result", false},
	} {
		if _, ok := new(pdfValidation).matchPDFText(tc.original, tc.model, true); ok != tc.want {
			t.Errorf("%q vs %q: %v", tc.original, tc.model, ok)
		}
	}
	for _, model := range []string{"Abcde", "abcdf", "abcd", "completely different"} {
		rows := decodePDFParagraph([]translationParagraph{{BlockID: "a", Source: "ABCDE."}}, []TranslationSentence{{Source: model, Target: "译文"}})
		if len(rows) != 1 || rows[0].Sentences[0].Parts[0].Text != "ABCDE." {
			t.Fatal(model, rows)
		}
	}
	p := translationParagraph{BlockID: "a", Source: "Moschas et al. [13] mea•sured displacement. Next."}
	rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{{Source: "Moschas et al. [13] measured displacemEnt", Target: "Moschas 等 [[cite:13]] 测量了位移。"}, {Source: "Next.", Target: "下一项。"}})
	if len(rows) != 1 || rows[0].Sentences[0].Target != "Moschas 等 [13] 测量了位移。" || rows[0].Sentences[1].Parts[0].Start != utf16Length("Moschas et al. [13] mea•sured displacement. ") {
		t.Fatal(rows)
	}
}

func TestPDFTranslationRelaxedValidation(t *testing.T) {
	// Formula, unit, number, and citation notation differences must not reject a translation.
	m := layoutManifest{Blocks: []PDFBlock{
		{ID: "a", Label: "text", Page: 1, Text: "Varying δ with r = 1,500 and 5 mg of x 2."},
		{ID: "b", Label: "text", Page: 1, Text: "See Fig. 6", MathText: "See Fig.^{6}"},
	}}
	input := m.translationParagraphs()
	good := []TranslationSentence{
		{Source: "Varying δ with r = 1,500 and 5 mg of x 2.", Target: "在 $r = 1500$ 下改变 $\\delta$，取 5 毫克的 $x^2$。", Parts: []pdfSentencePart{{BlockID: "a", Text: input[0].Source}}},
		{Source: input[1].Prompt, Target: "见图。", Parts: []pdfSentencePart{{BlockID: "b", Text: input[1].Source}}},
	}
	if got := decodePDFParagraph(input, good); len(got) != 2 {
		t.Fatalf("rejected valid translation with formula/unit/citation differences: %+v", got)
	}
	// Empty target is still rejected.
	if got := decodePDFParagraph(input[:1], []TranslationSentence{{Source: input[0].Source, Target: "   "}}); got != nil {
		t.Fatal("accepted empty target")
	}
	// Multi-sentence block with low text match still falls back cleanly without losing coverage.
	multi := translationParagraph{BlockID: "m", Source: "First formula α + β = γ. Second formula x^2 + y^2 = z^2."}
	rows := decodePDFParagraph([]translationParagraph{multi}, []TranslationSentence{
		{Source: "$\\alpha + \\beta = \\gamma$", Target: "第一式 $\\alpha + \\beta = \\gamma$。"},
		{Source: "$x^2 + y^2 = z^2$", Target: "第二式 $x^2 + y^2 = z^2$。"},
	})
	if len(rows) != 1 || len(rows[0].Sentences) != 1 || rows[0].Sentences[0].Source != multi.Source || rows[0].Sentences[0].Target != "第一式 $\\alpha + \\beta = \\gamma$。 第二式 $x^2 + y^2 = z^2$。" {
		t.Fatal(rows)
	}
}

func TestPDFCitationNumbersStayInBlock(t *testing.T) {
	p := translationParagraph{BlockID: "a", Prompt: "Study.^{12}"}
	p.protectCitations()
	if got := p.citationNumbers("[[cite:a:1]] [[cite:a:2]] [[cite:b:1]]"); got != "12 [[cite:a:2]] [[cite:b:1]]" {
		t.Fatal(got)
	}
}

func TestPDFCitationCoverage(t *testing.T) {
	m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
		{ID: "a", Page: 1, Label: "text", Text: "Study. 1 X", MathText: "Study.^{1} X"},
		{ID: "fig", Page: 1, Label: "figure_title", Text: "Figure 1. Data."},
		{ID: "b", Page: 2, Label: "text", Text: "ends."},
		{ID: "c", Page: 2, Label: "text", Text: "Independent."},
	}}
	for _, ids := range [][]string{{"a", "b"}, {"b", "a"}, {"a", "unknown"}, {"a", "a"}, {"a", "c"}} {
		var saved []TranslationBlock
		d := newTranslationJSONL(translationBatch{Paragraphs: m.translationParagraphs()}, func(b TranslationBlock) error { saved = append(saved, b); return nil })
		line := `{"blockIds":` + jsonText(ids) + `,"sentences":[{"source":"Study.[[cite:a:1]] ends.","target":"结束。[[cite:a:1]]"}]}`
		if err := d.line(line); err != nil {
			t.Fatal(err)
		}
		if ids[1] == "b" {
			if len(saved) != 2 || d.completed["fig"] || saved[0].Sentences[0].Target != `结束。$^{\text{1}}$` {
				t.Fatal(saved)
			}
		} else if len(saved) != 0 || d.checks[ids[0]].Code != "block_order" {
			t.Fatal(ids, saved)
		}
	}
}

func TestPDFContinuationSkipsFiguresAndRunningHeader(t *testing.T) {
	m := layoutManifest{Pages: 3, Blocks: []PDFBlock{
		{ID: "p1-b1", Page: 1, Label: "text", Text: "Similarly, we"},
		{ID: "p1-b2", Page: 1, Label: "figure_title", Text: "Figure 1. Full-page figure caption."},
		{ID: "p1-b3", Page: 1, Label: "vision_footnote", Text: "See also Figure S1."},
		{ID: "p2-b1", Page: 2, Label: "chart", Text: "Chart axis"},
		{ID: "p2-b2", Page: 2, Label: "text", Text: " "},
		{ID: "p3-b1", Page: 3, Label: "paragraph_title", Text: "Article", Bounds: pdfPageBounds{X: 0.7, Y: 0.06, Width: 0.15, Height: 0.03}},
		{ID: "p3-b2", Page: 3, Label: "text", Text: "extracted 43 bases."},
	}}
	batch := translationBatch{Paragraphs: m.translationParagraphs()}
	var saved []TranslationBlock
	d := newTranslationJSONL(batch, func(b TranslationBlock) error { saved = append(saved, b); return nil })
	lineMerged := `{"blockIds":["p1-b1","p3-b2"],"sentences":[{"source":"Similarly, we extracted 43 bases.","target":"类似地，我们提取了 43 个碱基。"}]}` + "\n"
	lineFig := `{"blockId":"p1-b2","sentences":[{"source":"Figure 1. Full-page figure caption.","target":"图 1。整页图题。"}]}` + "\n"
	lineArt := `{"blockId":"p3-b1","sentences":[{"source":"Article","target":"论文"}]}` + "\n"
	if err := d.feed(lineMerged + lineFig + lineArt); err != nil {
		t.Fatal(err)
	}
	if !d.completed["p1-b1"] || !d.completed["p3-b2"] || !d.completed["p1-b2"] || !d.completed["p3-b1"] {
		t.Fatalf("did not complete all blocks: completed=%+v invalid=%+v", d.completed, d.invalid)
	}
	if len(saved) != 4 || saved[0].Group == nil || len(saved[0].Group.Members) != 2 || saved[0].Group.Members[1] != "p3-b2" {
		t.Fatalf("unexpected saved rows: %+v", saved)
	}
}
func TestPDFContinuationAtomicReplacement(t *testing.T) {
	s, _, m := translationFixture(t)
	for _, b := range m.Blocks {
		saveExportTranslation(t, s, b, "旧译文")
	}
	a := scopedAnnotationFixture(t, s, m)
	if err := s.prepareChapterRetranslation("doc", m); err != nil {
		t.Fatal(err)
	}
	doc, _ := s.Store.Document("doc")
	result, err := s.queueTranslationInput(doc, m)
	if err != nil || result.Queued != 2 || result.Characters != utf8.RuneCountInString(m.Blocks[0].Text+m.Blocks[1].Text) {
		t.Fatal(err, result)
	}
	ps := m.translationParagraphs()
	rows := decodePDFParagraph(ps, []TranslationSentence{{Source: ps[0].Source + " " + ps[1].Source, Target: "共同译文", Parts: []pdfSentencePart{{BlockID: ps[0].BlockID, Text: ps[0].Source}, {BlockID: ps[1].BlockID, Text: ps[1].Source}}}})
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	staged := []*TranslationBlock{&rows[0], &rows[1]}
	for _, row := range staged {
		s.previewTranslation("doc", row)
	}
	if _, err = s.Store.DB.Exec(`CREATE TRIGGER fail_second BEFORE UPDATE ON translations WHEN NEW.block_id='p1-b2' BEGIN SELECT RAISE(ABORT,'stop'); END`); err != nil {
		t.Fatal(err)
	}
	before := storedAnnotationBody(t, s, a.ID)
	if s.savePDFParagraphs(t.Context(), "doc", m, staged, "") == nil {
		t.Fatal("injected failure committed")
	}
	if storedAnnotationBody(t, s, a.ID) != before {
		t.Fatal("annotation escaped rollback")
	}
	for _, row := range visibleTranslationItems(t, s) {
		if row.Sentences[0].Target != "旧译文" {
			t.Fatal(row)
		}
	}
	if _, err = s.Store.DB.Exec(`DROP TRIGGER fail_second`); err != nil {
		t.Fatal(err)
	}
	if err = s.savePDFParagraphs(t.Context(), "doc", m, staged, ""); err != nil {
		t.Fatal(err)
	}
	var migrated Annotation
	_ = json.Unmarshal([]byte(storedAnnotationBody(t, s, a.ID)), &migrated)
	mark := recoveredMark(t, migrated)
	if len(mark.Ranges) != 2 || mark.Ranges[1].BlockID != "p1-b1" || mark.Ranges[1].TargetText != "共同译文" {
		t.Fatal(mark)
	}
	changed := m
	changed.Blocks = append([]PDFBlock(nil), m.Blocks...)
	changed.Blocks[0].Text = "Changed."
	if current, err := s.translations("doc", changed); err != nil || current[1].Status == "complete" {
		t.Fatal("stale continuation", err, current)
	}
	if _, err = s.Store.DB.Exec(`UPDATE document_processing SET status='complete' WHERE document_id='doc'`); err != nil {
		t.Fatal(err)
	}
	p, _ := s.Store.processing("doc")
	p.TranslationScopeKind = ""
	p.TranslationBlocks = nil
	p.Translating = nil
	if err = s.Store.saveProcessing(p); err != nil {
		t.Fatal(err)
	}
	forceTranslationBlock(t, s, "p1-b2")
	p, _ = s.Store.processing("doc")
	if len(p.TranslationBlocks) != 2 {
		t.Fatal("right-hand retry did not expand", p)
	}
	for _, row := range rows {
		if err := s.saveTranslation("doc", TranslationBlock{BlockID: row.BlockID, SourceHash: row.SourceHash, Status: "running", AttemptID: "active"}); err != nil {
			t.Fatal(err)
		}
	}
	forceTranslationBlock(t, s, "p1-b1")
	live, err := s.translations("doc", m)
	if err != nil || len(live) != 2 {
		t.Fatal(err, live)
	}
	for _, row := range live {
		if row.Status != "running" || row.AttemptID != "active" {
			t.Fatal("duplicate request superseded active attempt", row)
		}
		row.Status = "failed"
		if err := s.saveTranslation("doc", row); err != nil {
			t.Fatal(err)
		}
		if row.BlockID == "p1-b1" {
			forceTranslationBlock(t, s, row.BlockID)
			partial, err := s.translations("doc", m)
			if err != nil || partial[1].Status != "running" || partial[1].AttemptID != "active" {
				t.Fatal("retry overwrote in-flight follower", err, partial)
			}
		}
	}
	p.Enabled = true
	p.Status = "failed"
	p.Translating = &ProcessingStage{Status: "failed"}
	p.TranslationBlocks = nil
	if err := s.Store.saveProcessing(p); err != nil {
		t.Fatal(err)
	}
	response := request(t, s, "POST", "/api/documents/doc/translations", strings.NewReader(`{"blockId":"p1-b1"}`))
	live, err = s.translations("doc", m)
	if response.Code != 202 || err != nil || len(live) != 2 || live[0].Status != "pending" || live[1].Status != "pending" {
		t.Fatal("retry split the failed group", response.Code, err, live)
	}
	if visible := visibleTranslationItems(t, s); visible[0].Sentences[0].Target != "共同译文" || visible[1].Group == nil {
		t.Fatal("retry discarded previous generation", visible)
	}
}
