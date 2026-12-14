package neoread

import (
	"encoding/json"
	"testing"
)

func splitBlock(id string, page int, x, y float64, text string) PDFBlock {
	return PDFBlock{ID: id, Page: page, Label: "text", Bounds: pdfPageBounds{X: x, Y: y, Width: 0.4, Height: 0.12}, Text: text}
}

func TestShouldJoinSplitBlocks(t *testing.T) {
	left := splitBlock("p1-b1", 1, 0.08, 0.78, "We scale the dot products by a factor when the sequence")
	right := splitBlock("p1-b2", 1, 0.52, 0.08, "length is smaller than the dimensionality of the model.")
	cases := []struct {
		name       string
		prev, next PDFBlock
		between    []PDFBlock
		joined     bool
	}{
		{"next column continuation", left, right, nil, true},
		{"same column below", splitBlock("p1-b1", 1, 0.08, 0.3, "the model relies entirely on self-attention"),
			splitBlock("p1-b2", 1, 0.08, 0.5, "mechanisms to draw global dependencies"), nil, true},
		{"decoration between columns", left, right, []PDFBlock{{ID: "p1-b9", Page: 1, Label: "number", Text: "4"}}, true},
		{"next starts a sentence", left, splitBlock("p1-b2", 1, 0.52, 0.08, "Length is a different topic."), nil, false},
		{"prev ends a sentence", splitBlock("p1-b1", 1, 0.08, 0.78, "This is complete."), right, nil, false},
		{"prev ends with a colon", splitBlock("p1-b1", 1, 0.08, 0.78, "The steps are as follows:"), right, nil, false},
		{"next is a title", left, PDFBlock{ID: "p1-b2", Page: 1, Label: "paragraph_title", Text: "3.2.2 Multi-Head Attention"}, nil, false},
		{"figure between", left, right, []PDFBlock{{ID: "p1-b9", Page: 1, Label: "image"}}, false},
		{"cross page is stage two", left, splitBlock("p2-b1", 2, 0.08, 0.08, "length is smaller than the dimensionality"), nil, false},
		{"indented next is a new paragraph", splitBlock("p1-b1", 1, 0.08, 0.3, "the model relies entirely on self-attention"),
			splitBlock("p1-b2", 1, 0.11, 0.5, "mechanisms to draw global dependencies"), nil, false},
		{"ocr blocks wait", PDFBlock{ID: "p1-b1", Page: 1, Label: "text", OCR: true, Bounds: left.Bounds, Text: left.Text}, right, nil, false},
	}
	for _, tc := range cases {
		if got := shouldJoinSplitBlocks(tc.prev, tc.next, tc.between); got != tc.joined {
			t.Errorf("%s: joined=%v, want %v", tc.name, got, tc.joined)
		}
	}
}

func TestJoinTranslationParagraphsMergesSplitParagraph(t *testing.T) {
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		splitBlock("p1-b1", 1, 0.08, 0.78, "First sentence here. Second sentence begins in this block and"),
		splitBlock("p1-b2", 1, 0.52, 0.08, "continues into the next block. Third sentence follows."),
		splitBlock("p1-b3", 1, 0.52, 0.3, "A separate paragraph."),
	}}
	paragraphs := m.translationParagraphs()
	if len(paragraphs) != 2 {
		t.Fatalf("paragraphs=%d, want 2: %+v", len(paragraphs), paragraphs)
	}
	joined := paragraphs[0]
	wantSource := "First sentence here. Second sentence begins in this block and continues into the next block. Third sentence follows."
	if joined.BlockID != "p1-b1" || joined.Source != wantSource || joined.SourceHash != translationHash(wantSource) {
		t.Fatalf("joined paragraph wrong: %+v", joined)
	}
	members := joined.units()
	if len(members) != 2 || members[0].BlockID != "p1-b1" || members[1].BlockID != "p1-b2" {
		t.Fatalf("members wrong: %+v", members)
	}
	if members[1].SourceHash != translationHash("continues into the next block. Third sentence follows.") {
		t.Fatalf("member hash must stay the block's own: %+v", members[1])
	}
	if paragraphs[1].joined() || paragraphs[1].BlockID != "p1-b3" {
		t.Fatalf("separate paragraph was merged: %+v", paragraphs[1])
	}
}

func TestJoinTranslationParagraphsHyphenSplit(t *testing.T) {
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		splitBlock("p1-b1", 1, 0.08, 0.78, "The informa-"),
		splitBlock("p1-b2", 1, 0.52, 0.08, "tion flows through the encoder stack"),
	}}
	paragraphs := m.translationParagraphs()
	if len(paragraphs) != 1 || paragraphs[0].Source != "The informa-tion flows through the encoder stack" {
		t.Fatalf("hyphen split not joined without a space: %+v", paragraphs)
	}
}

// The bundled example paper (Attention Is All You Need) has real cross-page
// splits but no same-page column split, so stage 1 must leave every
// paragraph untouched: any join here would be a false positive on a real
// layout full of titles, tables and footnotes.
func TestJoinTranslationParagraphsFixtureNoFalseJoins(t *testing.T) {
	data, err := examplePaper.ReadFile("example-paper/analysis/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var m layoutManifest
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	units := 0
	for _, b := range m.Blocks {
		if translationSource(b) != "" {
			units++
		}
	}
	paragraphs := m.translationParagraphs()
	if len(paragraphs) != units {
		t.Fatalf("paragraphs=%d, want %d unjoined units", len(paragraphs), units)
	}
	byID := map[string]translationParagraph{}
	for _, p := range paragraphs {
		if p.joined() {
			t.Fatalf("false join in fixture: %+v", p)
		}
		byID[p.BlockID] = p
	}
	// The known cross-page split stays split in this stage.
	if _, ok := byID["p6-b13"]; !ok {
		t.Fatal("fixture paragraph p6-b13 missing")
	}
	if _, ok := byID["p7-b1"]; !ok {
		t.Fatal("fixture paragraph p7-b1 missing")
	}
}

func TestSplitJoinedSentences(t *testing.T) {
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		splitBlock("p1-b1", 1, 0.08, 0.78, "First sentence here. Second sentence begins in this block and"),
		splitBlock("p1-b2", 1, 0.52, 0.08, "continues into the next block. Third sentence follows."),
	}}
	joined := m.translationParagraphs()[0]
	sentences := []TranslationSentence{
		{Source: "First sentence here.", Target: "第一句。"},
		{Source: "Second sentence begins in this block and continues into the next block.", Target: "第二句。"},
		{Source: "Third sentence follows.", Target: "第三句。"},
	}
	parts := splitJoinedSentences(joined, sentences)
	if len(parts["p1-b1"]) != 2 || parts["p1-b1"][0].Target != "第一句。" || parts["p1-b1"][1].Target != "第二句。" {
		t.Fatalf("first member rows wrong: %+v", parts["p1-b1"])
	}
	// The crossing sentence belongs to the member it starts in (#408); the
	// second member's row begins with the following sentence.
	if len(parts["p1-b2"]) != 1 || parts["p1-b2"][0].Target != "第三句。" {
		t.Fatalf("second member rows wrong: %+v", parts["p1-b2"])
	}
	single := splitJoinedSentences(translationParagraph{BlockID: "p1-b9"}, sentences)
	if len(single) != 1 || len(single["p1-b9"]) != 3 {
		t.Fatalf("unjoined paragraph changed: %+v", single)
	}
}
