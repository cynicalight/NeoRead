package neoread

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPDFCitationTranslation(t *testing.T) {
	text := "Smith et al. 6 measured 42 samples. 7 Results agree. 8,9 We used acceleration 10 or strain. 11–13"
	marked := "Smith et al.^{6} measured 42 samples.^{7} Results agree.^{8,9} We used acceleration^{10} or strain.^{11–13}"
	m := layoutManifest{Blocks: []PDFBlock{{ID: "p2-b3", Page: 2, Label: "text", Text: text, MathText: marked}}}
	p := m.translationParagraphs()[0]
	if p.Source != text || p.SourceHash != translationHash(text) || strings.Contains(p.Prompt, "^{") {
		t.Fatal(p)
	}
	parts := strings.Split(p.Prompt, " ")
	var refs []string
	for _, part := range parts {
		if i := strings.Index(part, "[[cite:"); i >= 0 {
			refs = append(refs, part[i:])
		}
	}
	if len(refs) != 5 {
		t.Fatal(p.Prompt)
	}
	rows := []TranslationSentence{
		{Source: strings.Join(parts[:6], " "), Target: "Smith 等" + refs[0] + "测量了 42 个样本。" + refs[1]},
		{Source: strings.Join(parts[6:8], " "), Target: "结果一致。" + refs[2]},
		{Source: strings.Join(parts[8:], " "), Target: "使用加速度" + refs[3] + "或应变。" + refs[4]},
	}
	data, _ := json.Marshal(TranslationBlock{BlockID: p.BlockID, Sentences: rows})
	var saved TranslationBlock
	d := newTranslationJSONL(translationBatch{Paragraphs: []translationParagraph{p}}, func(b TranslationBlock) error { saved = b; return nil })
	if err := d.line(string(data)); err != nil || len(saved.Sentences) != 3 {
		t.Fatal(err, d.invalid)
	}
	want := []string{"Smith 等$^{\\text{6}}$测量了 42 个样本。$^{\\text{7}}$", "结果一致。$^{\\text{8,9}}$", "使用加速度$^{\\text{10}}$或应变。$^{\\text{11–13}}$"}
	for i, sentence := range saved.Sentences {
		if sentence.Target != want[i] || strings.Contains(sentence.Source, "[[") || !strings.Contains(sentence.Source, "$^{") || !strings.Contains(text, sentence.Anchor) || sentence.Anchor == "" {
			t.Fatal(sentence)
		}
	}
}

func TestPDFCitationBeforePeriod(t *testing.T) {
	p := translationParagraph{BlockID: "a", Prompt: "the observed syndrome)^{13} . Recent studies of the cortex^{14–22} . More evidence for x^{12} . Next."}
	p.protectCitations()
	if p.Prompt != "the observed syndrome)[[cite:a:1]] . Recent studies of the cortex[[cite:a:2]] . More evidence for x^{12} . Next." {
		t.Fatal(p.Prompt)
	}
}

func TestPDFCitationCountsOnlyOriginalWords(t *testing.T) {
	for _, join := range []string{" and compare ", " today. We compare "} {
		p := translationParagraph{BlockID: "p1-b1", Prompt: "We read text^{10}" + join + "text^{11} today."}
		p.protectCitations()
		var pairs []TranslationSentence
		for _, source := range strings.SplitAfter(p.Prompt, "today. ") {
			pairs = append(pairs, TranslationSentence{Source: source, Target: strings.ReplaceAll(source, "text", "文本")})
		}
		if !p.restoreCitations(pairs) || !strings.Contains(pairs[0].Source, `text$^{\text{10}}$`) || !strings.Contains(pairs[len(pairs)-1].Target, `文本$^{\text{11}}$`) {
			t.Error(pairs)
		}
	}
}

func TestPDFCitationAfterInlineMath(t *testing.T) {
	p := translationParagraph{BlockID: "p1-b1", Prompt: "The text covers mm^{2}. We read text^{10} today. We read text tomorrow."}
	p.protectCitations()
	mark := p.citations[0].marker
	pairs := []TranslationSentence{
		{Source: `The text covers $\text{mm}^{2}$.`, Target: `正文包含 $\text{mm}^{2}$。`},
		{Source: "We read text" + mark + " today.", Target: "今天阅读文本" + mark + "。"},
		{Source: "We read text tomorrow.", Target: "明天阅读文本。"},
	}
	if !p.restoreCitations(pairs) || pairs[0].Source != `The text covers $\text{mm}^{2}$.` || pairs[1].Target != `今天阅读文本$^{\text{10}}$。` {
		t.Fatal(pairs)
	}
	pairs[1] = TranslationSentence{Source: "We read text today.", Target: "今天阅读文本。"}
	pairs[2] = TranslationSentence{Source: "We read text" + mark + " tomorrow.", Target: "明天阅读文本" + mark + "。"}
	if p.restoreCitations(pairs) {
		t.Fatal("accepted citation moved past a repeated word")
	}
}

func TestPDFCitationAfterOperatorRepair(t *testing.T) {
	p := translationParagraph{BlockID: "p1-b1", Prompt: "We evaluate log x. This is the natural log.^{7} Another log."}
	p.protectCitations()
	mark := p.citations[0].marker
	pairs := []TranslationSentence{
		{Source: `We evaluate $\log x$.`, Target: `计算 $\log x$。`},
		{Source: "This is the natural log." + mark, Target: "这是自然对数。" + mark},
		{Source: "Another log.", Target: "另一个对数。"},
	}
	if !p.restoreCitations(pairs) || pairs[1].Target != `这是自然对数。$^{\text{7}}$` {
		t.Fatal(pairs)
	}
	pairs[1] = TranslationSentence{Source: "This is the natural log.", Target: "这是自然对数。"}
	pairs[2] = TranslationSentence{Source: "Another log." + mark, Target: "另一个对数。" + mark}
	if p.restoreCitations(pairs) {
		t.Fatal("accepted citation moved after an operator repair")
	}
	// Long paragraphs must not depend on proportional anchor estimates.
	long := strings.Repeat("More prose follows. ", 160)
	p.Prompt += long
	pairs[1] = TranslationSentence{Source: "This is the natural log." + mark, Target: "这是自然对数。" + mark}
	pairs[2] = TranslationSentence{Source: "Another log." + long, Target: "另一个对数。后续内容。"}
	if !p.restoreCitations(pairs) {
		t.Fatal("rejected original citation in a long paragraph")
	}
}

func TestPDFCitationAfterWordRepair(t *testing.T) {
	for _, tc := range []struct{ input, output string }{
		{"sum- mary", "sum- mary"}, {"sum- mary", "summary"},
		{"sum mary", "summary"}, {"sum\u00admary", "summary"},
	} {
		p := translationParagraph{BlockID: "p1-b1", Prompt: "We wrote a " + tc.input + ". The summary^{10} is revised. The summary is final."}
		p.protectCitations()
		mark := p.citations[0].marker
		pairs := []TranslationSentence{
			{Source: "We wrote a " + tc.output + ".", Target: "我们撰写了摘要。"},
			{Source: "The summary" + mark + " is revised.", Target: "摘要" + mark + "已修订。"},
			{Source: "The summary is final.", Target: "摘要已定稿。"},
		}
		if !p.restoreCitations(pairs) || pairs[1].Source != `The summary$^{\text{10}}$ is revised.` {
			t.Errorf("original position rejected: %+v", pairs)
		}
		pairs[1] = TranslationSentence{Source: "The summary is revised.", Target: "摘要已修订。"}
		pairs[2] = TranslationSentence{Source: "The summary" + mark + " is final.", Target: "摘要" + mark + "已定稿。"}
		if p.restoreCitations(pairs) {
			t.Errorf("moved citation accepted: %+v", pairs)
		}
	}
}

func TestPDFCitationBoundaries(t *testing.T) {
	plain := "42 samples, 42 mm^{2} /s^{3}, x^{2}, velocity^{2} and value = distance^{10} + 1."
	m := layoutManifest{Blocks: []PDFBlock{{ID: "p2-b4", Page: 2, Label: "text", Text: "First ends. 7 Second ends.", MathText: "First ends.^{7} Second ends."}, {ID: "p9-b1", Page: 9, Label: "text", Text: plain, MathText: plain}}}
	ps := m.translationParagraphs()
	if ps[1].Prompt != plain {
		t.Fatal(ps[1])
	}
	p := ps[0]
	mark := strings.TrimSuffix(strings.TrimPrefix(p.Prompt, "First ends."), " Second ends.")
	valid := []TranslationSentence{{Source: "First ends." + mark, Target: `$x$` + mark + `$y$`}, {Source: "Second ends.", Target: "第二句。"}}
	if !p.restoreCitations(valid) || valid[0].Target != `$x$ $^{\text{7}}$ $y$` {
		t.Fatal(valid)
	}
	for _, tc := range []struct{ name, src, dst, next, translated string }{
		{"missing", "First ends.", "第一句。", "Second ends.", "第二句。"},
		{"duplicate", "First ends.@", "第一句。@@", "Second ends.", "第二句。"},
		{"wrong target sentence", "First ends.@", "第一句。", "Second ends.", "第二句。@"},
		{"both moved", "First ends.", "第一句。", "Second ends.@", "第二句。@"},
		{"leading", "First ends.@", "@第一句。", "Second ends.", "第二句。"},
		{"math", "First ends.@", "第一句。$@$", "Second ends.", "第二句。"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var saved TranslationBlock
			data, _ := json.Marshal(TranslationBlock{BlockID: p.BlockID, Sentences: []TranslationSentence{{Source: tc.src, Target: tc.dst}, {Source: tc.next, Target: tc.translated}}})
			d := newTranslationJSONL(translationBatch{Paragraphs: ps}, func(b TranslationBlock) error { saved = b; return nil })
			if err := d.line(strings.ReplaceAll(string(data), "@", mark)); err != nil || !d.completed[p.BlockID] {
				t.Fatalf("rejected citation variation %s: err=%v invalid=%v", tc.name, err, d.invalid)
			}
			for _, s := range saved.Sentences {
				if strings.Contains(s.Source, mark) || strings.Contains(s.Target, mark) {
					t.Fatalf("unrestored marker in %+v", s)
				}
			}
		})
	}
}
