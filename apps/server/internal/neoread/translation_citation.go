package neoread

import (
	"fmt"
	"regexp"
	"strings"
)

type pdfCitation struct {
	marker, anchor, number string
}

var (
	citationScript = regexp.MustCompile(`\b([A-Za-z]+[.,;:!?)]?)\^\{([1-9][0-9]{0,3}(?:[,–-][1-9][0-9]{0,3})*)\}`)
	proseBefore    = regexp.MustCompile(`[A-Za-z]{2,}\s+$`)
	proseAfter     = regexp.MustCompile(`^\s*[.,;:!?]?\s+[A-Za-z]{2,}\b`)
)

// Only the model-facing copy has layout information. Keep the extracted text
// unchanged for hashing, PDF selection and sentence anchors.
func (p *translationParagraph) protectCitations() {
	if !strings.Contains(p.Prompt, "^{") || strings.Contains(p.Prompt, "[[cite:") {
		return
	}
	var out strings.Builder
	last := 0
	for _, m := range citationScript.FindAllStringSubmatchIndex(p.Prompt, -1) {
		anchor, number := p.Prompt[m[2]:m[3]], p.Prompt[m[4]:m[5]]
		// Without punctuation, require prose on both sides. Leave short
		// variables, units and ambiguous small powers to math restoration.
		if !strings.ContainsAny(anchor, ".,;:!?") && (len(anchor) < 4 || len(number) == 1 ||
			!proseBefore.MatchString(p.Prompt[:m[0]]) || !proseAfter.MatchString(p.Prompt[m[1]:])) {
			continue
		}
		marker := fmt.Sprintf("[[cite:%s:%d]]", p.BlockID, len(p.citations)+1)
		p.citations = append(p.citations, pdfCitation{marker, anchor, number})
		out.WriteString(p.Prompt[last:m[3]])
		out.WriteString(marker)
		last = m[1]
	}
	if last != 0 {
		out.WriteString(p.Prompt[last:])
		p.Prompt = out.String()
	}
}

// Validate the source position as well as source/target pairing: both sides
// can move a reference to the next sentence, even one ending in the same word.
func (p translationParagraph) restoreCitations(sentences []TranslationSentence) bool {
	if len(p.citations) == 0 && strings.Contains(p.Source, "[[cite:") {
		return true // literal document text
	}
	var prose strings.Builder
	var parts []string
	type position struct{ sentence, source, target int }
	positions := make([]position, 0, len(p.citations))
	for i, s := range sentences {
		source, target := s.Source, s.Target
		for {
			a, b := strings.Index(source, "[[cite:"), strings.Index(target, "[[cite:")
			if a < 0 && b < 0 {
				break
			}
			if a < 0 || b < 0 || len(positions) == len(p.citations) {
				return false
			}
			ref := p.citations[len(positions)]
			if !strings.HasSuffix(strings.TrimSpace(source[:a]), ref.anchor) ||
				!strings.HasPrefix(source[a:], ref.marker) || !strings.HasPrefix(target[b:], ref.marker) {
				return false
			}
			prose.WriteString(source[:a])
			parts = append(parts, prose.String())
			prose.Reset()
			positions = append(positions, position{i, len(s.Source) - len(source) + a, len(s.Target) - len(target) + b})
			source, target = source[a+len(ref.marker):], target[b+len(ref.marker):]
		}
		if len(p.citations) > 0 {
			prose.WriteString(source)
			prose.WriteByte(' ')
		}
	}
	if len(positions) != len(p.citations) {
		return false
	}
	if len(parts) > 0 && !p.citationsAligned(append(parts, prose.String())) {
		return false
	}
	// Restore from right to left so the original byte offsets stay valid.
	for i := len(positions) - 1; i >= 0; i-- {
		pos, ref := positions[i], p.citations[i]
		s := &sentences[pos.sentence]
		if !ref.restore(&s.Source, pos.source) || !ref.restore(&s.Target, pos.target) {
			return false
		}
	}
	return true
}

// A citation must not cut through matching prose. Compare the number of
// letters that can be aligned within each span with the best alignment of
// the whole paragraph. Formula repairs may change letters on either side.
func (p translationParagraph) citationsAligned(parts []string) bool {
	var original, model []rune
	rest, matched := p.Prompt, 0
	for i, part := range parts {
		before := rest
		if i < len(p.citations) {
			before, rest, _ = strings.Cut(rest, p.citations[i].marker)
		}
		a, b := comparableLetters(before), comparableLetters(part)
		matched += citationMatches(a, b)
		original = append(original, a...)
		model = append(model, b...)
	}
	return matched == min(len(original), len(model)) || matched == citationMatches(original, model)
}

// Most repairs affect only a small region. Exclude identical ends before
// computing the longest common subsequence, especially for long paragraphs.
func citationMatches(a, b []rune) int {
	matches := 0
	for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
		a, b = a[1:], b[1:]
		matches++
	}
	for len(a) > 0 && len(b) > 0 && a[len(a)-1] == b[len(b)-1] {
		a, b = a[:len(a)-1], b[:len(b)-1]
		matches++
	}
	if len(a) == 0 || len(b) == 0 {
		return matches
	}
	return matches + lcsLength(a, b)
}

func (ref pdfCitation) restore(text *string, at int) bool {
	before, after := (*text)[:at], (*text)[at+len(ref.marker):]
	if strings.TrimSpace(before) == "" || strings.Count(before, "$")%2 != strings.Count(before, `\$`)%2 {
		return false
	}
	// Adjacent inline math must not form a display-math delimiter.
	if strings.HasSuffix(before, "$") {
		before += " "
	}
	if strings.HasPrefix(after, "$") {
		after = " " + after
	}
	*text = before + `$^{\text{` + ref.number + `}}$` + after
	return true
}

// restoreCitationsBestEffort replaces any recognized [[cite:...]] markers even
// when a model moved, duplicated, or dropped a citation, so a valid translation
// is never discarded over superscript alignment.
func (p translationParagraph) restoreCitationsBestEffort(sentences []TranslationSentence) {
	replace := func(text string) string {
		for _, ref := range p.citations {
			for {
				at := strings.Index(text, ref.marker)
				if at < 0 {
					break
				}
				before, after := text[:at], text[at+len(ref.marker):]
				inMath := strings.Count(before, "$")%2 != strings.Count(before, `\$`)%2
				if inMath {
					text = before + `^{\text{` + ref.number + `}}` + after
					continue
				}
				if strings.HasSuffix(before, "$") {
					before += " "
				}
				if strings.HasPrefix(after, "$") {
					after = " " + after
				}
				text = before + `$^{\text{` + ref.number + `}}$` + after
			}
		}
		return text
	}
	for i := range sentences {
		sentences[i].Source = replace(sentences[i].Source)
		sentences[i].Target = replace(sentences[i].Target)
	}
}
