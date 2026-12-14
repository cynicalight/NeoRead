package neoread

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// Issue #400, stage 1: a paragraph the layout split at a column break within
// one page reaches translation as two blocks, so the model translates two
// fragments and the text reads as cut mid-sentence. The merge here is
// virtual: blocks, anchors and saved rows stay per block; only the
// translation input joins the fragments into one paragraph, and the result
// is split back onto the member blocks when it is saved. Cross-page splits
// are deliberately out of scope for this stage.
//
// The conditions are conservative on purpose (the issue asks to leave the
// blocks apart whenever the evidence is not strong): both blocks are plain
// body text on the same page, nothing but page decorations sits between
// them, the first fragment does not end a sentence, the second starts like
// a continuation, and the geometry fits a column continuation.

// translationParagraphMember is one original block inside a joined
// paragraph, with the hash and source of its own saved row.
type translationParagraphMember struct {
	BlockID    string
	SourceHash string
	Source     string
}

// units returns the saved rows a paragraph stands for: itself, or every
// member of a joined paragraph.
func (p translationParagraph) units() []translationParagraphMember {
	if len(p.members) > 0 {
		return p.members
	}
	return []translationParagraphMember{{BlockID: p.BlockID, SourceHash: p.SourceHash, Source: p.Source}}
}

func (p translationParagraph) joined() bool { return len(p.members) > 1 }

// joinableTextBlock reports whether a block can take part in a virtual join:
// plain body text from the text layer, not a caption or an image.
func joinableTextBlock(b PDFBlock) bool {
	return b.Label == "text" && !b.OCR && b.Image == "" && !isImageAsset(b)
}

// endsSentence reports whether the text closes a sentence, allowing trailing
// quotes and brackets after the final punctuation.
func endsSentence(text string) bool {
	r, _ := utf8.DecodeLastRuneInString(text)
	for strings.ContainsRune(`"'”’»›）)】]」』`, r) {
		text = text[:len(text)-utf8.RuneLen(r)]
		if text == "" {
			return false
		}
		r, _ = utf8.DecodeLastRuneInString(text)
	}
	return strings.ContainsRune(".!?。！？:;：；", r)
}

// startsContinuation reports whether the text opens like the middle of a
// sentence: a lowercase letter or a digit, possibly after an opening quote
// or bracket. CJK openings are not judged in this stage.
func startsContinuation(text string) bool {
	for _, r := range text {
		if strings.ContainsRune(`"'(“‘«‹（[「『`, r) || unicode.IsSpace(r) {
			continue
		}
		return unicode.IsLower(r) || unicode.IsDigit(r)
	}
	return false
}

// continuesColumn reports whether next sits where a column continuation of
// prev would: directly below it in the same column without a paragraph
// indent, or at the top of the next column.
func continuesColumn(prev, next PDFBlock) bool {
	if next.Bounds.Y >= prev.Bounds.Y && next.Bounds.X >= prev.Bounds.X-0.02 && next.Bounds.X <= prev.Bounds.X+0.015 {
		return true // Same column, below, no indent.
	}
	return next.Bounds.X > prev.Bounds.X+0.05 && next.Bounds.Y < prev.Bounds.Y && next.Bounds.Y < 0.45
}

// shouldJoinSplitBlocks reports whether next continues prev's paragraph
// across a column break. between holds every block between the two in the
// manifest; only page decorations may sit there.
func shouldJoinSplitBlocks(prev, next PDFBlock, between []PDFBlock) bool {
	if prev.Page == 0 || prev.Page != next.Page {
		return false
	}
	if !joinableTextBlock(prev) || !joinableTextBlock(next) {
		return false
	}
	for _, b := range between {
		if !isPDFPageDecoration(b) {
			return false
		}
	}
	prevSource, nextSource := translationSource(prev), translationSource(next)
	if prevSource == "" || nextSource == "" {
		return false
	}
	if endsSentence(prevSource) || !startsContinuation(nextSource) {
		return false
	}
	return continuesColumn(prev, next)
}

// joinSources concatenates two fragments of one paragraph. A trailing
// hyphen is a word split, so no space is inserted; the translation prompt
// already asks the model to repair extraction splits like this.
func joinSources(first, second string) string {
	if strings.HasSuffix(first, "-") {
		return first + second
	}
	return first + " " + second
}

// joinTranslationParagraphs merges consecutive paragraphs whose blocks form
// one paragraph split at a column break. blocks are the manifest blocks the
// paragraphs were built from, in the same order.
func joinTranslationParagraphs(blocks []PDFBlock, paragraphs []translationParagraph) []translationParagraph {
	// Map each paragraph back to its block and remember the block span so
	// the blocks between two units can be checked.
	blockIndex := map[string]int{}
	for i, b := range blocks {
		blockIndex[b.ID] = i
	}
	out := []translationParagraph{}
	for i := 0; i < len(paragraphs); {
		group := []translationParagraph{paragraphs[i]}
		for i+len(group) < len(paragraphs) {
			prev, next := group[len(group)-1], paragraphs[i+len(group)]
			prevBlock, okPrev := lookupBlock(blocks, blockIndex, prev.BlockID)
			nextBlock, okNext := lookupBlock(blocks, blockIndex, next.BlockID)
			if !okPrev || !okNext {
				break
			}
			between := blocks[blockIndex[prev.BlockID]+1 : blockIndex[next.BlockID]]
			if !shouldJoinSplitBlocks(prevBlock, nextBlock, between) {
				break
			}
			group = append(group, next)
		}
		if len(group) == 1 {
			out = append(out, group[0])
		} else {
			out = append(out, mergeParagraphGroup(group))
		}
		i += len(group)
	}
	return out
}

// expandJoinedMembers returns ids extended with every member of a joined
// paragraph that contains one of them. A scoped run that kept only the
// requested block could not rebuild the virtual paragraph, so a single
// block retranslation would replace the whole crossing sentence with a
// translation of the physical fragment alone (#400). The expansion runs
// on the full input, before any scope trimming.
func expandJoinedMembers(m translationInput, ids []string) []string {
	layout, ok := m.(layoutManifest)
	if !ok {
		return ids
	}
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	seen := map[string]bool{}
	out := []string{}
	add := func(id string) {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for _, p := range layout.translationParagraphs() {
		units := p.units()
		hit := false
		for _, u := range units {
			if want[u.BlockID] {
				hit = true
			}
		}
		if !hit {
			continue
		}
		for _, u := range units {
			add(u.BlockID)
		}
	}
	// IDs no paragraph claims (a conversion-only block, a stale ID) keep
	// their place after the paragraph members.
	for _, id := range ids {
		add(id)
	}
	return out
}

func lookupBlock(blocks []PDFBlock, index map[string]int, id string) (PDFBlock, bool) {
	i, ok := index[id]
	if !ok {
		return PDFBlock{}, false
	}
	return blocks[i], true
}

// mergeParagraphGroup builds the joined paragraph for a group: the first
// member's ID, the joined source and prompt, and every member's own row
// identity for the write-back split.
func mergeParagraphGroup(group []translationParagraph) translationParagraph {
	merged := translationParagraph{BlockID: group[0].BlockID}
	source, prompt := group[0].Source, group[0].promptText()
	for _, p := range group[1:] {
		source = joinSources(source, p.Source)
		prompt = joinSources(prompt, p.promptText())
	}
	merged.Source = source
	merged.SourceHash = translationHash(source)
	if prompt != source {
		merged.Prompt = prompt
	}
	for _, p := range group {
		merged.citations = append(merged.citations, p.citations...)
		merged.members = append(merged.members, translationParagraphMember{BlockID: p.BlockID, SourceHash: p.SourceHash, Source: p.Source})
	}
	return merged
}

// promptText is what the model reads for a paragraph: the marked prompt
// when set, otherwise the source itself.
func (p translationParagraph) promptText() string {
	if p.Prompt != "" {
		return p.Prompt
	}
	return p.Source
}

// splitJoinedSentences distributes a joined paragraph's translated
// sentences back onto its member blocks. A sentence belongs to the member
// its source starts in: a sentence crossing a member boundary stays whole
// in the starting member only, and the next member's row begins with the
// following sentence. (Attribution confirmed with the maintainer in #408;
// duplicating the crossing sentence into both rows was rejected there as
// over-design.) Positions are matched on the whitespace-free text, the
// same normalisation the reply validation uses.
func splitJoinedSentences(p translationParagraph, sentences []TranslationSentence) map[string][]TranslationSentence {
	out := map[string][]TranslationSentence{}
	if !p.joined() {
		out[p.BlockID] = sentences
		return out
	}
	normalize := func(v string) []rune { return []rune(strings.Join(strings.Fields(v), "")) }
	// Member spans in the joined, whitespace-free source, in runes.
	type span struct {
		id         string
		start, end int
	}
	spans := []span{}
	offset := 0
	for _, member := range p.members {
		length := len(normalize(member.Source))
		spans = append(spans, span{member.BlockID, offset, offset + length})
		offset += length
	}
	joinedText := normalize(p.Source)
	indexRunes := func(haystack, needle []rune) int {
		if len(needle) == 0 || len(needle) > len(haystack) {
			return -1
		}
		for i := 0; i+len(needle) <= len(haystack); i++ {
			match := true
			for j := range needle {
				if haystack[i+j] != needle[j] {
					match = false
					break
				}
			}
			if match {
				return i
			}
		}
		return -1
	}
	searchFrom := 0
	for _, sentence := range sentences {
		text := sentence.Anchor
		if text == "" {
			text = sentence.Source
		}
		needle := normalize(text)
		start := -1
		inOrder := false
		if len(needle) > 0 {
			if i := indexRunes(joinedText[min(searchFrom, len(joinedText)):], needle); i >= 0 {
				start = searchFrom + i
				inOrder = true
			} else if i := indexRunes(joinedText, needle); i >= 0 {
				start = i
			}
		}
		if start < 0 {
			// The model repaired the source beyond recognition; keep the
			// sentence with the member the search had reached.
			start = searchFrom
		}
		// The sentence belongs to the member it starts in; a crossing
		// sentence is not duplicated into the next member (#408).
		owner := spans[len(spans)-1]
		for _, sp := range spans {
			if start < sp.end {
				owner = sp
				break
			}
		}
		out[owner.id] = append(out[owner.id], sentence)
		// Move past the whole matched anchor, not just its first rune:
		// a later sentence that also occurs inside this one (a quoted
		// "Repeat." followed by a standalone Repeat.) would otherwise
		// match the consumed text again and stay on this member,
		// leaving the member it belongs to with an empty row.
		if inOrder && start+len(needle) > searchFrom {
			searchFrom = start + len(needle)
		} else if start+1 > searchFrom {
			searchFrom = min(start+1, len(joinedText))
		}
	}
	return out
}
