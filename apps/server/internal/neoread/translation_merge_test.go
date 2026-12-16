package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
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

func TestTranslationBatchesJoinedParagraphPendingByMember(t *testing.T) {
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		splitBlock("p1-b1", 1, 0.08, 0.78, "First sentence here. Second sentence begins in this block and"),
		splitBlock("p1-b2", 1, 0.52, 0.08, "continues into the next block. Third sentence follows."),
	}}
	items := []TranslationBlock{newTranslation(m.Blocks[0]), newTranslation(m.Blocks[1])}
	batches := translationBatches(m, items, translationBatchCharacters)
	if len(batches) != 1 || len(batches[0].Paragraphs) != 1 || !batches[0].Paragraphs[0].joined() {
		t.Fatalf("joined paragraph not batched once: %+v", batches)
	}
	items[1].Status = "complete"
	if batches = translationBatches(m, items, translationBatchCharacters); len(batches) != 1 {
		t.Fatalf("joined paragraph dropped while a member is pending: %+v", batches)
	}
	items[0].Status = "complete"
	if batches = translationBatches(m, items, translationBatchCharacters); len(batches) != 0 {
		t.Fatalf("joined paragraph regenerated after both members completed: %+v", batches)
	}
}

// End to end: the provider receives one joined paragraph and both member
// blocks end up with their own complete rows.
func TestTranslationJoinedParagraphEndToEnd(t *testing.T) {
	s, p, m := translationFixture(t)
	m.Blocks[0].Bounds = pdfPageBounds{X: 0.08, Y: 0.78, Width: 0.4, Height: 0.12}
	m.Blocks[0].Text = "First sentence here. Second sentence begins in this block and"
	m.Blocks[1].Bounds = pdfPageBounds{X: 0.52, Y: 0.08, Width: 0.4, Height: 0.12}
	m.Blocks[1].Text = "continues into the next block. Third sentence follows."
	data, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	var requested []translationParagraph
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		batch := readTranslationInput(t, r).Batch
		requested = append(requested, batch.Paragraphs...)
		var out strings.Builder
		for _, paragraph := range batch.Paragraphs {
			row, _ := json.Marshal(map[string]any{"blockId": paragraph.BlockID, "sentences": []TranslationSentence{
				{Source: "First sentence here.", Target: "第一句。"},
				{Source: "Second sentence begins in this block and continues into the next block.", Target: "第二句。"},
				{Source: "Third sentence follows.", Target: "第三句。"},
			}})
			out.Write(row)
			out.WriteByte('\n')
		}
		writeAPIReply(w, out.String())
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.processTranslation(context.Background(), &p); err != nil {
		t.Fatal(err)
	}
	if len(requested) != 1 || requested[0].BlockID != "p1-b1" || !strings.Contains(requested[0].Source, "block and continues") {
		t.Fatalf("provider did not receive the joined paragraph: %+v", requested)
	}
	items, err := s.translations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || items[0].Status != "complete" || items[1].Status != "complete" {
		t.Fatalf("member rows not completed: %+v", items)
	}
	if len(items[0].Sentences) != 2 || len(items[1].Sentences) != 1 || items[1].Sentences[0].Target != "第三句。" {
		t.Fatalf("sentences not split back onto members: %+v / %+v", items[0].Sentences, items[1].Sentences)
	}
}

func TestJoinTranslationParagraphsTrimmedScopeKeepsBlockers(t *testing.T) {
	// A figure between the fragments is outside a two-block scope, but it
	// must still block the join: trimming may not manufacture adjacency.
	full := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		splitBlock("p1-b1", 1, 0.08, 0.78, "First sentence here. Second sentence begins in this block and"),
		{ID: "p1-b9", Page: 1, Label: "image"},
		splitBlock("p1-b2", 1, 0.52, 0.08, "continues into the next block. Third sentence follows."),
	}}
	scoped := selectTranslationBlocks(full, []string{"p1-b1", "p1-b2"})
	paragraphs := scoped.translationParagraphs()
	if len(paragraphs) != 2 || paragraphs[0].joined() || paragraphs[1].joined() {
		t.Fatalf("figure outside the scope must still block the join: %+v", paragraphs)
	}
	// The same pair, truly adjacent in the full manifest, still joins when
	// an unrelated block elsewhere is trimmed away.
	adjacent := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		splitBlock("p1-b1", 1, 0.08, 0.78, "First sentence here. Second sentence begins in this block and"),
		splitBlock("p1-b2", 1, 0.52, 0.08, "continues into the next block. Third sentence follows."),
		splitBlock("p1-b3", 1, 0.52, 0.3, "A separate paragraph."),
	}}
	scoped = selectTranslationBlocks(adjacent, []string{"p1-b1", "p1-b2"})
	paragraphs = scoped.translationParagraphs()
	if len(paragraphs) != 1 || !paragraphs[0].joined() {
		t.Fatalf("adjacent pair must still join inside a scope: %+v", paragraphs)
	}
}

// A joined group re-enters a batch while one member is still pending. The
// completed member's translation must survive a failed re-run through the
// replacement snapshot, instead of being lost when the group is reset to
// running.
func TestTranslationJoinedGroupFailureKeepsCompletedMember(t *testing.T) {
	s, p, m := translationFixture(t)
	m.Blocks[0].Bounds = pdfPageBounds{X: 0.08, Y: 0.78, Width: 0.4, Height: 0.12}
	m.Blocks[0].Text = "First sentence here. Second sentence begins in this block and"
	m.Blocks[1].Bounds = pdfPageBounds{X: 0.52, Y: 0.08, Width: 0.4, Height: 0.12}
	m.Blocks[1].Text = "continues into the next block. Third sentence follows."
	data, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	first := newTranslation(m.Blocks[0])
	first.Status = "complete"
	first.Sentences = []TranslationSentence{
		{Source: "First sentence here.", Target: "第一句。"},
		{Source: "Second sentence begins in this block and continues into the next block.", Target: "第二句。"},
	}
	if err := s.saveTranslation("doc", first); err != nil {
		t.Fatal(err)
	}
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeAPIReply(w, "这不是 JSONL 输出")
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.processTranslation(context.Background(), &p); err != nil {
		t.Fatal(err)
	}
	var body string
	if err := s.Store.DB.QueryRow("SELECT body FROM translation_previous WHERE document_id='doc' AND block_id=? AND source_hash=?", first.BlockID, first.SourceHash).Scan(&body); err != nil {
		t.Fatalf("completed member lost its replacement snapshot: %v", err)
	}
	items, err := s.visibleTranslations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.BlockID != first.BlockID {
			continue
		}
		if len(item.Sentences) != 2 || item.Sentences[1].Target != "第二句。" {
			t.Fatalf("completed member's translation was lost: %+v", item)
		}
		return
	}
	t.Fatal("completed member row missing")
}

func TestExpandJoinedMembers(t *testing.T) {
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		splitBlock("p1-b1", 1, 0.08, 0.78, "First sentence here. Second sentence begins in this block and"),
		splitBlock("p1-b2", 1, 0.52, 0.08, "continues into the next block. Third sentence follows."),
		splitBlock("p1-b3", 1, 0.52, 0.3, "A separate paragraph."),
	}}
	if got := expandJoinedMembers(m, []string{"p1-b2"}); len(got) != 2 || got[0] != "p1-b1" || got[1] != "p1-b2" {
		t.Fatalf("member request not expanded to the group: %v", got)
	}
	if got := expandJoinedMembers(m, []string{"p1-b3"}); len(got) != 1 || got[0] != "p1-b3" {
		t.Fatalf("separate paragraph changed: %v", got)
	}
	if got := expandJoinedMembers(m, []string{"p1-b2", "p1-b3"}); len(got) != 3 {
		t.Fatalf("mixed scope wrong: %v", got)
	}
}

// Retranslating one member of a joined paragraph must retranslate the
// whole virtual paragraph: the provider receives the joined source and
// both member rows are rewritten by the split, so the crossing sentence
// keeps its second half.
func TestTranslationSingleMemberRetranslationExpandsToGroup(t *testing.T) {
	s, p, m := translationFixture(t)
	m.Blocks[0].Bounds = pdfPageBounds{X: 0.08, Y: 0.78, Width: 0.4, Height: 0.12}
	m.Blocks[0].Text = "First sentence here. Second sentence begins in this block and"
	m.Blocks[1].Bounds = pdfPageBounds{X: 0.52, Y: 0.08, Width: 0.4, Height: 0.12}
	m.Blocks[1].Text = "continues into the next block. Third sentence follows."
	data, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	reply := func(targets ...string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			var out strings.Builder
			for _, paragraph := range readTranslationInput(t, r).Batch.Paragraphs {
				row, _ := json.Marshal(map[string]any{"blockId": paragraph.BlockID, "sentences": []TranslationSentence{
					{Source: "First sentence here.", Target: targets[0]},
					{Source: "Second sentence begins in this block and continues into the next block.", Target: targets[1]},
					{Source: "Third sentence follows.", Target: targets[2]},
				}})
				out.Write(row)
				out.WriteByte('\n')
			}
			writeAPIReply(w, out.String())
		}
	}
	provider := httptest.NewServer(reply("第一句。", "第二句。", "第三句。"))
	configureTranslationTest(t, s, provider.URL)
	if err := s.processTranslation(context.Background(), &p); err != nil {
		t.Fatal(err)
	}
	provider.Close()

	// Queue only the first member, as the single-paragraph action does.
	stored, err := s.Store.processing("doc")
	if err != nil {
		t.Fatal(err)
	}
	items, err := s.translations("doc", m)
	if err != nil || len(items) != 2 {
		t.Fatalf("first translation incomplete: %v %+v", err, items)
	}
	if err := s.queueTranslationBlock(stored, items[0]); err != nil {
		t.Fatal(err)
	}
	var requested []translationParagraph
	provider2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		batch := readTranslationInput(t, r).Batch
		requested = append(requested, batch.Paragraphs...)
		var out strings.Builder
		for _, paragraph := range batch.Paragraphs {
			row, _ := json.Marshal(map[string]any{"blockId": paragraph.BlockID, "sentences": []TranslationSentence{
				{Source: "First sentence here.", Target: "第一句改。"},
				{Source: "Second sentence begins in this block and continues into the next block.", Target: "第二句改。"},
				{Source: "Third sentence follows.", Target: "第三句改。"},
			}})
			out.Write(row)
			out.WriteByte('\n')
		}
		writeAPIReply(w, out.String())
	}))
	defer provider2.Close()
	configureTranslationTest(t, s, provider2.URL)
	stored, err = s.Store.processing("doc")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.processTranslation(context.Background(), &stored); err != nil {
		t.Fatal(err)
	}
	if len(requested) != 1 || !strings.Contains(requested[0].Source, "block and continues") {
		t.Fatalf("provider did not receive the joined paragraph: %+v", requested)
	}
	items, err = s.translations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 || items[0].Status != "complete" || items[1].Status != "complete" {
		t.Fatalf("member rows not completed: %+v", items)
	}
	if len(items[0].Sentences) != 2 || items[0].Sentences[1].Target != "第二句改。" ||
		len(items[1].Sentences) != 1 || items[1].Sentences[0].Target != "第三句改。" {
		t.Fatalf("group was not retranslated and split as a whole: %+v / %+v", items[0].Sentences, items[1].Sentences)
	}
}

// A later sentence that is a substring of an earlier one must not match
// inside the already consumed earlier sentence: the search cursor has to
// move past the whole matched anchor, or every sentence lands on the
// first member and the later member's row is saved empty.
func TestSplitJoinedSentencesLaterSentenceInsideEarlier(t *testing.T) {
	m := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		splitBlock("p1-b1", 1, 0.08, 0.78, `He wrote "Repeat." before`),
		splitBlock("p1-b2", 1, 0.52, 0.08, "leaving the office. Repeat."),
	}}
	joined := m.translationParagraphs()[0]
	if !joined.joined() {
		t.Fatalf("fixture blocks did not join: %+v", joined)
	}
	sentences := []TranslationSentence{
		{Source: `He wrote "Repeat." before leaving the office.`, Target: "他写道。"},
		{Source: "Repeat.", Target: "重复。"},
	}
	parts := splitJoinedSentences(joined, sentences)
	if len(parts["p1-b1"]) != 1 || parts["p1-b1"][0].Target != "他写道。" {
		t.Fatalf("first member rows wrong: %+v", parts["p1-b1"])
	}
	if len(parts["p1-b2"]) != 1 || parts["p1-b2"][0].Target != "重复。" {
		t.Fatalf("second member rows wrong: %+v", parts["p1-b2"])
	}
}
