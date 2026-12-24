package neoread

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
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

const continuationLine = `{"blockId":"p1-b1","sentences":[{"source":"We study users’ epistemic activity.","target":"我们研究用户的认知活动。","parts":[{"blockId":"p1-b1","text":"We study users’"},{"blockId":"p2-b2","text":"epistemic activity."}]},{"source":"Next.","target":"下一项。","parts":[{"blockId":"p2-b2","text":"Next."}]}]}`

func decodePDFParagraph(input []translationParagraph, sentences []TranslationSentence) []TranslationBlock {
	return (&pdfParagraphDecoder{input: input}).decode(sentences)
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

func TestPDFContinuationAcrossOutputLines(t *testing.T) {
	m := continuationFixture()
	ps := m.translationParagraphs()[:2]
	const first = `{"blockId":"p1-b1","sentences":[{"source":"We study users’ epistemic activity.","target":"我们研究用户的认知活动。","parts":[{"blockId":"p1-b1","text":"We study users’"},{"blockId":"p2-b2","text":"epistemic activity."}]}]}`
	for _, tc := range []struct {
		name, tail string
		ok         bool
	}{
		{"exact remainder", "Next.", true},
		{"missing prefix", "ext.", false},
		{"overlap", "activity. Next.", false},
		{"repeated", "Next. Next.", false},
		{"omitted punctuation", "Next", true},
		{"missing word", "N", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var saved []TranslationBlock
			d := newTranslationJSONL(translationBatch{Paragraphs: ps}, func(b TranslationBlock) error { saved = append(saved, b); return nil })
			if err := d.feed(first + "\n"); err != nil || len(saved) != 0 {
				t.Fatal("premature save", err, saved)
			}
			if err := d.feed(translationParagraphLine(translationParagraph{BlockID: "p2-b2", Source: tc.tail})); err != nil {
				t.Fatal(err)
			}
			if !tc.ok {
				if len(saved) != 0 {
					t.Fatal("accepted incomplete or overlapping coverage", saved)
				}
				return
			}
			if len(saved) != 2 || saved[0].Group == nil || saved[1].Group != saved[0].Group || len(saved[0].Sentences) != 2 {
				t.Fatal(saved, d.invalid)
			}
			s := saved[0].Sentences[1]
			if !s.ParagraphStart || s.Parts[0].Start != 20 || s.Parts[0].End != 25 || s.Parts[0].Page != 2 {
				t.Fatal(s)
			}
		})
	}
}

func TestPDFSingleBlockSplitAcrossLines(t *testing.T) {
	for _, order := range [][]string{{"A.", "B.", "C."}, {"A.", "C.", "B."}, {"A.", "B."}, {"A.", "B.", "B.", "C."}} {
		var saved []TranslationBlock
		d := newTranslationJSONL(translationBatch{Paragraphs: []translationParagraph{{BlockID: "a", Source: "A. B. C."}, {BlockID: "b", Source: "Independent."}}}, func(b TranslationBlock) error { saved = append(saved, b); return nil })
		d.pdf = true
		for _, text := range order {
			if err := d.feed(translationParagraphLine(translationParagraph{BlockID: "a", Source: text})); err != nil {
				t.Fatal(err)
			}
		}
		if err := d.feed(translationParagraphLine(translationParagraph{BlockID: "b", Source: "Independent."})); err != nil {
			t.Fatal(err)
		}
		if !d.completed["b"] || d.completed["a"] != (strings.Join(order, " ") == "A. B. C.") {
			t.Fatal(order, saved)
		}
	}
}

func TestPDFBatchKeepsUnfinishedSentence(t *testing.T) {
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		{ID: "a", Page: 1, Label: "text", Text: strings.Repeat("a", 2900) + "."},
		{ID: "b", Page: 1, Label: "text", Text: strings.Repeat("b", 2300) + " continues"},
		{ID: "c", Page: 1, Label: "text", Text: "on the next line."},
	}}
	batches := translationBatches(m, m.translationItems(), pdfBatchCharacters)
	if len(batches) != 1 || len(batches[0].Paragraphs) != 3 {
		t.Fatal("did not finish the sentence after crossing the target")
	}
}

func TestPDFBatchLimit(t *testing.T) {
	for _, tc := range []struct {
		name          string
		first, second int
		group         bool
		want          int
	}{
		{"exact limit", 5000, 2000, false, 2},
		{"over limit", 5000, 2001, false, 1},
		{"before target", 4999, 2002, false, 1},
		{"oversized block", 7001, 1, false, 1},
		{"saved group", 5000, 2001, true, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := layoutManifest{Pages: 2, Blocks: []PDFBlock{
				{ID: "a", Page: 1, Label: "text", Text: strings.Repeat("甲", tc.first)},
				{ID: "b", Page: 2, Label: "text", Text: strings.Repeat("乙", tc.second)},
			}}
			items := m.translationItems()
			if tc.group {
				items[0].Group = &pdfParagraphGroup{Generation: "old", Members: []string{"a", "b"}}
				items[1].Group = items[0].Group
			}
			batches := translationBatches(m, items, pdfBatchCharacters)
			if len(batches) != 3-tc.want || len(batches[0].Paragraphs) != tc.want || batches[len(batches)-1].Paragraphs[tc.want-1].BlockID != "b" {
				t.Fatal("unexpected split or lost block")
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
		{"measured 30 m", "measured 31 m", false},
		{"Tower displacement", "unrelated result", false},
	} {
		if _, ok := new(pdfValidation).matchPDFText(tc.original, tc.model, true); ok != tc.want {
			t.Errorf("%q vs %q: %v", tc.original, tc.model, ok)
		}
	}
	for _, model := range []string{"Abcde", "abcdf", "abcd"} {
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

func TestPDFContinuationFormulaRepairs(t *testing.T) {
	for _, tc := range []struct {
		raw, math string
		valid     bool
	}{
		{"log 𝑥", `\log x`, true}, {"ℓ", `\ell`, true},
		{"1 / √d k", `\frac{1}{\sqrt{d_k}}`, true},
		{"log x ℓ", `\frac{\log{x}}{\ell}`, true},
		{"a/b c", `\frac{\frac{a}{b}}{c}`, true},
		{"log x", `\ln x`, false}, {"log y", `\log x`, false},
		{"l", `\ell`, false}, {"1/3", `\frac{1}{2}`, false},
		{"12", `\frac{1}{2}`, false}, {"1+2", `\frac{1}{2}`, false},
		{"1/2", `\frac{2}{1}`, false}, {"x", `\unknown{x}`, false},
		{"1/2", `\frac{1}{}2`, false}, {"1⁄2", `\tfrac{1}{2}`, true},
		{"ϵ and ε", `\epsilon \mathrm{and} \varepsilon`, true},
		{"𝜖", `\varepsilon`, false}, {"𝜖", `\epsilon`, true},
	} {
		t.Run(tc.raw+" to "+tc.math, func(t *testing.T) {
			first := "Evaluate " + tc.raw + "."
			p := translationParagraph{BlockID: "a", Page: 3, Source: first + " Next."}
			s := TranslationSentence{Source: `Evaluate $` + tc.math + `$.`, Target: `计算 $` + tc.math + `$。`}
			rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{s, {Source: "Next.", Target: "下一句。"}})
			if !tc.valid {
				if rows != nil {
					t.Fatal("accepted changed formula", rows)
				}
				return
			}
			if len(rows) != 1 {
				t.Fatal("rejected formula")
			}
			parts := rows[0].Sentences
			if parts[0].Parts[0].Text != first || parts[0].Parts[0].End != utf16Length(first) || parts[1].Parts[0].Start != utf16Length(first)+1 {
				t.Fatal(parts)
			}
		})
	}
}

func TestPDFContinuationEscapedDollars(t *testing.T) {
	for _, tc := range []struct{ raw, source, target string }{
		{`Cost $5 or $10.`, `Cost \$5 or \$10.`, `费用为 \$5 或 \$10。`},
		{`Cost $5 for log 𝑥 or $10.`, `Cost \$5 for $\log x$ or \$10.`, `计算 $\log x$ 需 \$5 或 \$10。`},
	} {
		for _, explicit := range []bool{false, true} {
			p := translationParagraph{BlockID: "a", Source: tc.raw + " Next."}
			for _, source := range []string{tc.source, strings.Replace(tc.source, `\$5`, "5", 1), strings.Replace(tc.source, "10", "11", 1)} {
				s := TranslationSentence{Source: source, Target: tc.target}
				if explicit {
					s.Parts = []pdfSentencePart{{BlockID: "a", Text: tc.raw}}
				}
				rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{s, {Source: "Next.", Target: "下一句。"}})
				if source != tc.source {
					if rows != nil {
						t.Fatalf("accepted changed amount %q", source)
					}
					continue
				}
				if len(rows) != 1 || rows[0].Sentences[0].Anchor != tc.raw || rows[0].Sentences[1].Parts[0].Start != utf16Length(tc.raw)+1 {
					t.Fatal(source, explicit, rows)
				}
			}
		}
	}
}

func TestPDFContinuationFormulaWindow(t *testing.T) {
	left, right := "We evaluate log", "𝑥 and ℓ/2."
	m := layoutManifest{Blocks: []PDFBlock{{ID: "a", Label: "text", Page: 1, Text: left}, {ID: "b", Label: "text", Page: 2, Text: right + " See Fig.7"}}}
	batch := translationBatch{Paragraphs: m.translationParagraphs()}
	batch.Paragraphs[1].Prompt = right + " See Fig.^{7}"
	batch.Paragraphs[1].protectCitations()
	mark := batch.Paragraphs[1].citations[0].marker
	for _, change := range []string{"", "operator", "denominator", "target", "part", "citation"} {
		s := TranslationSentence{Source: `We evaluate $\log x$ and $\frac{\ell}{2}$.`, Target: `计算 $\log x$ 和 $\frac{\ell}{2}$。`, Parts: []pdfSentencePart{{BlockID: "a", Text: left}, {BlockID: "b", Text: right}}}
		next := TranslationSentence{Source: "See Fig." + mark, Target: "见图。" + mark, Parts: []pdfSentencePart{{BlockID: "b", Text: "See Fig.7"}}}
		switch change {
		case "operator", "denominator":
			from, to := "log", "sin"
			if change == "denominator" {
				from, to = "2", "3"
			}
			s.Source = strings.ReplaceAll(s.Source, from, to)
			s.Target = strings.ReplaceAll(s.Target, from, to)
		case "target":
			s.Target = strings.ReplaceAll(s.Target, "2", "3")
		case "part":
			s.Parts[1].Text = "𝑥 and ℓ/3."
		case "citation":
			next.Target = "见图。"
		}
		var rows []TranslationBlock
		d := newTranslationJSONL(batch, func(row TranslationBlock) error { rows = append(rows, row); return nil })
		line := jsonText(map[string]any{"blockId": "a", "sentences": []TranslationSentence{s, next}})
		if err := d.feed(line + "\n"); err != nil {
			t.Fatal(err)
		}
		if change != "" {
			if !d.broken || len(rows) != 0 {
				t.Fatal(change, rows)
			}
			continue
		}
		if len(rows) != 2 || len(rows[1].Sentences) != 0 {
			t.Fatal(rows, d.invalid)
		}
		got := rows[0].Sentences
		if got[0].Anchor != left+" "+right || got[0].Parts[1].Page != 2 || got[0].Parts[1].End != 11 || got[1].Parts[0].Start != 12 || got[1].Target != `见图。$^{\text{7}}$` {
			t.Fatal(got)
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
	md, err := translationExportMarkdown("Example", m, saved, nil, nil)
	if err != nil || strings.Count(md, "认知活动") != 1 || strings.Count(md, "下一项") != 1 || strings.Contains(md, "尚未翻译") || !strings.Contains(md, "2 / 2") {
		t.Fatal(err, md)
	}
	for i := range saved {
		saved[i].Status = "failed"
	}
	md, err = translationExportMarkdown("Example", m, saved, nil, nil)
	if err != nil || strings.Count(md, "认知活动") != 1 || !strings.Contains(md, "2 / 2") {
		t.Fatal("lost previous translation", err, md)
	}
	if !splitsPDFGroup(layoutManifest{Blocks: m.Blocks[3:]}, saved) {
		t.Fatal("partial page retranslation would split the group")
	}
	for _, raw := range []string{strings.Replace(continuationLine, "epistemic activity.", "activity.", 1), strings.ReplaceAll(continuationLine, "p2-b2", "p1-b2"), continuationLine + "\n" + continuationLine, translationParagraphLine(batch.Paragraphs[1])} {
		decoder := newTranslationJSONL(batch, func(TranslationBlock) error { return nil })
		if err := decoder.feed(raw + "\n"); err != nil || !decoder.broken {
			t.Fatalf("accepted corrupt coverage %s", raw)
		}
	}
	m.Blocks[1].Label = "paragraph_title"
	scoped := selectTranslationBlocks(m, []string{"p1-b1", "p2-b2"})
	d = newTranslationJSONL(translationBatches(scoped, scoped.translationItems(), 100)[0], func(TranslationBlock) error { return nil })
	if err := d.feed(continuationLine + "\n"); err != nil || len(d.completed) != 0 {
		t.Fatal("filtered heading permitted a merge")
	}
	m = continuationFixture()
	m.Blocks[3].Page = 1
	m.Blocks[3].Bounds.X = .6
	if len(translationBatches(m, m.translationItems(), 3)[0].Paragraphs) != 2 {
		t.Fatal("column boundary split")
	}
}
func TestPDFContinuationSoftHyphen(t *testing.T) {
	for _, split := range []bool{false, true} {
		left, right := "Read 𝑋 sum\u00ad", "mary."
		input := []translationParagraph{{BlockID: "a", Source: left + right + " Next."}}
		s := TranslationSentence{Source: "Read $X$ summary.", Target: "阅读 $X$ 摘要。"}
		next := TranslationSentence{Source: "Next.", Target: "下一句。"}
		if split {
			m := layoutManifest{Blocks: []PDFBlock{{ID: "a", Label: "text", Text: left}, {ID: "b", Label: "text", Text: right + " Next."}}}
			input = m.translationParagraphs()
			s.Parts = []pdfSentencePart{{BlockID: "a", Text: left}, {BlockID: "b", Text: right}}
			next.Parts = []pdfSentencePart{{BlockID: "b", Text: "Next."}}
		}
		rows := decodePDFParagraph(input, []TranslationSentence{s, next})
		if len(rows) != len(input) {
			t.Fatal(split, rows)
		}
		got := rows[0].Sentences
		first, last := left+right, left+right
		if split {
			first, last = left, right
		}
		if got[0].Parts[0].Text != first || got[0].Parts[0].End != utf16Length(first) || got[1].Parts[0].Start != utf16Length(last)+1 {
			t.Fatal(got)
		}
	}
	rows := decodePDFParagraph([]translationParagraph{{BlockID: "a", Source: "sum-mary"}}, []TranslationSentence{{Source: "summary", Target: "摘要"}})
	if len(rows) != 1 || rows[0].Sentences[0].Anchor != "sum-mary" {
		t.Fatal(rows)
	}
	for _, raw := range []string{"sum−mary", "sum\u00ad1mary"} {
		if rows := decodePDFParagraph([]translationParagraph{{BlockID: "a", Source: raw}}, []TranslationSentence{{Source: "summary", Target: "摘要"}}); rows != nil {
			t.Fatal(raw, rows)
		}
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
	for _, bad := range [][2]string{{"5- 10", "510"}, {"𝑋 𝑖", "X j"}} {
		if new(pdfValidation).pdfSentenceValid(TranslationSentence{Source: bad[1], Target: "译文"}, bad[0]) {
			t.Fatal(bad)
		}
	}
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
				m.Blocks = append(m.Blocks, PDFBlock{ID: fmt.Sprintf("b%d", i), Page: 1, Label: "text", Text: fmt.Sprintf("%d%s%s", i, strings.Repeat("文", 1698), tc.ending)})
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
					if err := d.feed(line); err != nil || d.broken || !d.completed[p.BlockID] {
						t.Fatal(p.BlockID, err)
					}
				}
			}
			md, err := translationExportMarkdown("Example", m, saved, nil, nil)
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

func TestPDFContinuationLayoutParts(t *testing.T) {
	for _, cross := range []bool{false, true} {
		p := translationParagraph{BlockID: "a", Source: "Start. Project d model to d v", Prompt: "Start. Project d_{model} to d_{v}"}
		p.order = pdfOrder{{ID: "a", Label: "text"}, {ID: "b", Label: "text"}}
		q := translationParagraph{BlockID: "b", Source: "dimensions."}
		parts := []pdfSentencePart{{BlockID: "a", Text: "Project d_{model} to d_{v}"}}
		if cross {
			parts = append(parts, pdfSentencePart{BlockID: "b", Text: q.Source})
		} else {
			p.Source += " dimensions."
			p.Prompt += " dimensions."
			parts[0].Text += " dimensions."
		}
		for _, change := range []string{"", "wrong variable", "invented script", "omission", "wrong target"} {
			s := TranslationSentence{Source: `Project $d_{model}$ to $d_{v}$ dimensions.`, Target: `投影 $d_{model}$ 至 $d_{v}$ 维。`, Parts: append([]pdfSentencePart(nil), parts...)}
			switch change {
			case "wrong variable":
				s.Parts[0].Text = strings.Replace(s.Parts[0].Text, "_{v}", "_{k}", 1)
			case "invented script":
				s.Parts[0].Text = strings.Replace(s.Parts[0].Text, "_{v}", "^{v}", 1)
			case "omission":
				s.Parts[0].Text = strings.Replace(s.Parts[0].Text, " to ", " ", 1)
			case "wrong target":
				s.Target = strings.Replace(s.Target, "_{v}", "_{k}", 1)
			}
			rows := decodePDFParagraph([]translationParagraph{p, q}, []TranslationSentence{{Source: "Start.", Target: "开始。"}, s})
			if change != "" {
				if rows != nil {
					t.Fatal(cross, change, rows)
				}
				continue
			}
			if len(rows) != len(parts) {
				t.Fatal(cross, rows)
			}
			got := rows[0].Sentences[1].Parts[0]
			if got.Start != 7 || got.End != utf16Length(p.Source) || got.Text != p.Source[7:] {
				t.Fatal(got)
			}
		}
	}
}
func TestPDFCannotJoinAcrossFigureOnRetry(t *testing.T) {
	m := continuationFixture()
	m.Blocks[2].Label = "figure_title"
	input := selectTranslationBlocks(m, []string{"p1-b1", "p2-b2"})
	batch := translationBatches(input, input.translationItems(), 1000)[0]
	if len(batch.Paragraphs) != 2 {
		t.Fatal(batch)
	}
	for _, joined := range []bool{false, true} {
		var rows []TranslationBlock
		d := newTranslationJSONL(batch, func(row TranslationBlock) error { rows = append(rows, row); return nil })
		d.pdf = true
		text := continuationLine + "\n"
		if !joined {
			text = translationParagraphLine(batch.Paragraphs[0]) + translationParagraphLine(batch.Paragraphs[1])
		}
		if err := d.feed(text); err != nil {
			t.Fatal(err)
		}
		if joined && len(rows) != 0 || !joined && (len(rows) != 2 || rows[0].Group != nil || rows[1].Group != nil) {
			t.Fatal(joined, rows)
		}
	}
}

func TestPDFLigatureSourceOffsets(t *testing.T) {
	for _, tc := range []struct{ raw, repaired string }{
		{"The ﬁnal result.", "The final result."},
		{"A ﬀ ﬂ ﬃ ﬄ ﬅ ﬆ.", "A ff fl ffi ffl st st."},
		{"The final result.", "The ﬁnal result."},
	} {
		for _, part := range []string{tc.raw, tc.repaired} {
			block := translationParagraph{BlockID: "a", Source: tc.raw + " Next."}
			rows := decodePDFParagraph([]translationParagraph{block}, []TranslationSentence{
				{Source: tc.repaired, Target: "结果。", Parts: []pdfSentencePart{{BlockID: "a", Text: part}}},
				{Source: "Next.", Target: "下一句。"},
			})
			if len(rows) != 1 || rows[0].Sentences[0].Anchor != tc.raw || rows[0].Sentences[0].Parts[0].End != utf16Length(tc.raw) || rows[0].Sentences[1].Parts[0].Start != utf16Length(tc.raw)+1 {
				t.Fatal(tc, part, rows)
			}
		}
	}
	if rows := decodePDFParagraph([]translationParagraph{{BlockID: "a", Source: "ﬁnal"}}, []TranslationSentence{{Source: "f", Target: "一"}, {Source: "inal", Target: "二"}}); rows != nil {
		t.Fatal(rows)
	}
	for _, bad := range []string{"f", "if", "fl", "ffi"} {
		if rows := decodePDFParagraph([]translationParagraph{{BlockID: "a", Source: "ﬁ"}}, []TranslationSentence{{Source: bad, Target: "译"}}); rows != nil {
			t.Fatal(bad, rows)
		}
	}
}

func TestPDFQuantityOrderAndCitationCoverage(t *testing.T) {
	const raw = "Latency is 10 ms at 5 Hz [1] [2]."
	for _, tc := range []struct {
		target string
		valid  bool
	}{
		{"在 5 Hz 下，延迟为 10 ms [1] [2]。", true},
		{"在 5 ms 下，延迟为 10 Hz [1] [2]。", false},
		{"在 5 Hz 下，延迟为 10 ms 和 10 ms [1] [2]。", false},
		{"延迟为 10 ms [1] [2]。", false},
		{"在 5 Hz 下，延迟为 10 ms [2] [1]。", false},
	} {
		rows := decodePDFParagraph([]translationParagraph{{BlockID: "a", Source: raw}}, []TranslationSentence{{Source: raw, Target: tc.target}})
		if (len(rows) == 1) != tc.valid {
			t.Fatal(tc, rows)
		}
	}
}

func TestPDFKaTeXMinusRetainsOriginalRange(t *testing.T) {
	for _, tc := range []struct {
		raw, repaired string
		valid         bool
	}{
		{"x- y", "$xy$", false},
		{"x- y", "$x-y$", true},
		{"x-1 and y−1", "$x-1$ and $y-1$", true},
		{"x-1 and y−1", "$x+1$ and $y-1$", false},
	} {
		rows := decodePDFParagraph([]translationParagraph{{BlockID: "a", Source: tc.raw}}, []TranslationSentence{{Source: tc.repaired, Target: tc.repaired, Parts: []pdfSentencePart{{BlockID: "a", Text: tc.raw}}}})
		if (len(rows) == 1) != tc.valid || tc.valid && rows[0].Sentences[0].Anchor != tc.raw {
			t.Fatal(tc, rows)
		}
	}
	const raw = "Hidden state h t − 1."
	p := translationParagraph{BlockID: "a", Source: raw + " Next."}
	for _, formula := range []string{"$h_{t-1}$", "$h_{t+1}$", "$h_{t1}$", "h t - 1"} {
		rows := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{
			{Source: "Hidden state " + formula + ".", Target: "隐藏状态" + formula + "。", Parts: []pdfSentencePart{{BlockID: p.BlockID, Text: raw}}},
			{Source: "Next.", Target: "下一句。"},
		})
		if formula != "$h_{t-1}$" {
			if rows != nil {
				t.Fatal(formula, rows)
			}
			continue
		}
		if len(rows) != 1 || rows[0].Sentences[0].Anchor != raw || rows[0].Sentences[1].Parts[0].Start != utf16Length(raw)+1 {
			t.Fatal(rows)
		}
	}
}

func TestPDFMovedScriptsRequireLayoutEvidence(t *testing.T) {
	const a = "Keys have dimension d , and values have dimension √ d ."
	const b = "We then apply the softmax k v function."
	const layout = "Keys have dimension d_{k}, and values have dimension √ d_{v}. We then apply the softmax function."
	for _, change := range []string{"", "no layout", "reordered", "dropped", "target", "wrong script", "direction"} {
		p := translationParagraph{BlockID: "a", Source: a + " " + b, Prompt: layout}
		s := []TranslationSentence{
			{Source: `Keys have dimension $d_k$, and values have dimension $\sqrt{d_v}$.`, Target: `键的维度为 $d_k$，值的维度为 $\sqrt{d_v}$。`, Parts: []pdfSentencePart{{BlockID: "a", Text: a}}},
			{Source: "We then apply the softmax function.", Target: "然后应用 softmax 函数。", Parts: []pdfSentencePart{{BlockID: "a", Text: b}}},
		}
		switch change {
		case "no layout":
			p.Prompt = ""
		case "reordered":
			p.Source = strings.Replace(p.Source, "k v", "v k", 1)
			s[1].Parts[0].Text = strings.Replace(b, "k v", "v k", 1)
		case "dropped":
			s[1].Parts[0].Text = s[1].Source
		case "target":
			s[0].Target = "键和值。"
		case "wrong script":
			p.Prompt = strings.Replace(layout, "_{k}", "_{j}", 1)
		case "direction":
			p.Prompt = strings.Replace(layout, "_{k}", "^{k}", 1)
		}
		rows := decodePDFParagraph([]translationParagraph{p}, s)
		if change != "" {
			if rows != nil {
				t.Fatal(change, rows)
			}
			continue
		}
		if len(rows) != 1 || rows[0].Sentences[1].Parts[0].Start != utf16Length(a)+1 || rows[0].Sentences[1].Anchor != b {
			t.Fatal(rows)
		}
	}
}
func TestPDFContinuationStrictEvidence(t *testing.T) {
	variants := TranslationSentence{Source: `$\epsilon + \varepsilon$`, Target: `$\epsilon + \varepsilon$`}
	if !new(pdfValidation).pdfSentenceValid(variants, "ϵ + ε") || new(pdfValidation).pdfSentenceValid(variants, "ε + ε") || !new(pdfValidation).pdfSentenceValid(variants, "𝜖 + 𝜀") || new(pdfValidation).pdfSentenceValid(variants, "𝜀 + 𝜀") {
		t.Fatal("distinct Greek variable forms must not collapse")
	}
	for _, alphabet := range []string{"𝛜𝛝𝛞𝛟𝛠𝛡", "𝜖𝜗𝜘𝜙𝜚𝜛", "𝝐𝝑𝝒𝝓𝝔𝝕", "𝞊𝞋𝞌𝞍𝞎𝞏", "𝟄𝟅𝟆𝟇𝟈𝟉"} {
		if strings.Map(pdfLetter, alphabet) != "ϵϑϰϕϱϖ" {
			t.Fatal(alphabet)
		}
	}
	greek := TranslationSentence{Source: `Let $\alpha$ be fixed.`, Target: `令 $\alpha$ 固定。`}
	if !new(pdfValidation).pdfSentenceValid(greek, "Let α be fixed.") || new(pdfValidation).pdfSentenceValid(greek, "Let β be fixed.") {
		t.Fatal("Greek formula must preserve the extracted variable")
	}
	if !new(pdfValidation).pdfSentenceValid(TranslationSentence{Source: "Repeat $h$ times with $d_k$.", Target: "使用 $d_k$ 重复 $h$ 次。"}, "Repeat h times with d k.") || new(pdfValidation).pdfSentenceValid(TranslationSentence{Source: "Repeat $h$ times with $d_k$.", Target: "使用 $d_k$ 重复 $d_k$ 次。"}, "Repeat h times with d k.") {
		t.Fatal("formula multiplicity or Chinese word order")
	}
	p := translationParagraph{BlockID: "a", Source: "A long unmodified introduction. Take 5 mg."}
	if got := decodePDFParagraph([]translationParagraph{p}, []TranslationSentence{{Source: "A long unmodified introduction.", Target: "很长的引言。"}}); got != nil {
		t.Fatal("single block lost a dose")
	}
	m := layoutManifest{Blocks: []PDFBlock{{ID: "a", Label: "text", Page: 1, Text: "Take 5 mg of x 2."}, {ID: "b", Label: "text", Page: 1, Text: "See Fig. 6", MathText: "See Fig.^{6}"}}}
	input := m.translationParagraphs()
	good := []TranslationSentence{{Source: "Take 5 mg of $x^2$.", Target: "取 5 mg 的 $x^2$。", Parts: []pdfSentencePart{{BlockID: "a", Text: input[0].Source}}}, {Source: input[1].Prompt, Target: "见图。[[cite:b:1]]", Parts: []pdfSentencePart{{BlockID: "b", Text: input[1].Source}}}}
	for _, change := range []string{"", "unit", "formula", "cite"} {
		var rows []TranslationSentence
		_ = json.Unmarshal([]byte(jsonText(good)), &rows)
		switch change {
		case "unit":
			rows[0].Target = "取 5 g 的 $x^2$。"
		case "formula":
			rows[0].Target = "取 5 mg 的 $x^3$。"
		case "cite":
			rows[1].Target = "见图。"
		}
		if (decodePDFParagraph(input, rows) != nil) != (change == "") {
			t.Fatal(change, rows)
		}
	}
}
func TestPDFContinuationRangeSkipsCompleteGroup(t *testing.T) {
	s, _, m := bookFixture(t)
	m.Blocks = m.Blocks[:3]
	m.Blocks[0].Text, m.Blocks[1].Text = "Across", "pages."
	m.Blocks[2].ID, m.Blocks[2].Page, m.Blocks[2].Text = "p2-b2", 2, "Later."
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	rows := decodePDFParagraph(m.translationParagraphs(), []TranslationSentence{{Source: "Across pages.", Target: "跨页。", Parts: []pdfSentencePart{{BlockID: "p1-b1", Text: "Across"}, {BlockID: "p2-b1", Text: "pages."}}}})
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	for _, row := range rows {
		if err := s.saveTranslation("doc", row, m); err != nil {
			t.Fatal(err)
		}
	}
	w := request(t, s, "POST", "/api/documents/doc/translations/range", strings.NewReader(`{"fromPage":2,"toPage":2,"retranslate":true}`))
	if w.Code != 409 || !strings.Contains(w.Body.String(), "跨页段落") {
		t.Fatal(w.Code, w.Body.String())
	}
	if code, result := requestRange(t, s, 2, 2); code != 202 || result.Queued != 1 || result.Characters != len("Later.") {
		t.Fatal(code, result)
	}
	if statuses := translationStatuses(t, s, "doc", m); statuses["p1-b1"] != "complete" || statuses["p2-b1"] != "complete" || statuses["p2-b2"] != "pending" {
		t.Fatal(statuses)
	}
}

func TestPDFContinuationPartialMark(t *testing.T) {
	s, _, m := translationFixture(t)
	ps := m.translationParagraphs()
	rows := decodePDFParagraph(ps, []TranslationSentence{{Source: ps[0].Source + " " + ps[1].Source, Target: "译文及译文", Parts: []pdfSentencePart{{BlockID: ps[0].BlockID, Text: ps[0].Source}, {BlockID: ps[1].BlockID, Text: ps[1].Source}}}})
	old := rows[0]
	part := translationMarkRange{BlockID: old.BlockID, SourceHash: old.SourceHash, Start: 3, End: 5, SentenceIndexes: []int{0}, SourceText: old.Sentences[0].Source, TargetText: old.Sentences[0].Target}
	a := Annotation{ID: "partial", DocumentID: "doc", Kind: "highlight", Quote: "译文", Location: json.RawMessage(jsonText(map[string]any{"type": "pdf", "page": 1, "translation": part}))}
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES(?,?,?)", a.ID, a.DocumentID, jsonText(a)); err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{"译文及译文", "新的译文"} {
		current := old
		current.Sentences = append([]TranslationSentence(nil), old.Sentences...)
		current.Sentences[0].Target = target
		tx, err := s.Store.DB.Begin()
		if err != nil {
			t.Fatal(err)
		}
		if _, err = reconcilePDFWindow(t.Context(), tx, "doc", m, []TranslationBlock{current}, map[string]TranslationBlock{old.BlockID: old}); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
		if err = json.Unmarshal([]byte(storedAnnotationBody(t, s, a.ID)), &a); err != nil {
			t.Fatal(err)
		}
		r := recoveredMark(t, a).Ranges[0]
		if r.WholeSentence || target == part.TargetText && (r.Recovered || r.Start != 3 || r.End != 5) || target != part.TargetText && r.MatchedQuote != "译文" {
			t.Fatal(r)
		}
	}
}

func TestPDFContinuationSplitPartialMark(t *testing.T) {
	s, _, m := translationFixture(t)
	m.Blocks[1].Page = 2
	ps := m.translationParagraphs()
	old := decodePDFParagraph(ps, []TranslationSentence{{Source: ps[0].Source + " " + ps[1].Source, Target: "前半和后半", Parts: []pdfSentencePart{{BlockID: ps[0].BlockID, Text: ps[0].Source}, {BlockID: ps[1].BlockID, Text: ps[1].Source}}}})[0]
	part := translationMarkRange{BlockID: old.BlockID, SourceHash: old.SourceHash, Start: 3, End: 5, SentenceIndexes: []int{0}, SourceText: old.Sentences[0].Source, TargetText: old.Sentences[0].Target}
	a := Annotation{ID: "partial", DocumentID: "doc", Kind: "highlight", Quote: "后半", Location: json.RawMessage(jsonText(map[string]any{"type": "pdf", "page": 1, "translation": part}))}
	if _, err := s.Store.DB.Exec("INSERT INTO annotations VALUES(?,?,?)", a.ID, a.DocumentID, jsonText(a)); err != nil {
		t.Fatal(err)
	}
	var rows []TranslationBlock
	for i, target := range []string{"前半。", "新的后半。"} {
		rows = append(rows, decodePDFParagraph(ps[i:], []TranslationSentence{{Source: ps[i].Source, Target: target}})...)
	}
	tx, err := s.Store.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = reconcilePDFWindow(t.Context(), tx, "doc", m, rows, map[string]TranslationBlock{old.BlockID: old}); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal([]byte(storedAnnotationBody(t, s, a.ID)), &a); err != nil {
		t.Fatal(err)
	}
	var loc struct {
		Page int `json:"page"`
	}
	if err = json.Unmarshal(a.Location, &loc); err != nil {
		t.Fatal(err)
	}
	ranges := recoveredMark(t, a).Ranges
	if loc.Page != 2 || len(ranges) != 1 || ranges[0].BlockID != ps[1].BlockID || ranges[0].WholeSentence || ranges[0].MatchedQuote != "后半" {
		t.Fatal(loc.Page, ranges)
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
