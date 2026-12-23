package neoread

import (
	"fmt"
	"regexp"
	"strings"
)

type pdfCitation struct {
	marker, anchor, number string
	occurrence             int
}

var (
	citationScript     = regexp.MustCompile(`\b([A-Za-z]+[.,;:!?]?)\^\{([1-9][0-9]{0,3}(?:[,–-][1-9][0-9]{0,3})*)\}`)
	proseBefore        = regexp.MustCompile(`[A-Za-z]{2,}\s+$`)
	proseAfter         = regexp.MustCompile(`^\s+[A-Za-z]{2,}\b`)
	citationFormatting = regexp.MustCompile(`-\s+|\\[A-Za-z]+`)
)

// Count words consistently across PDF line breaks and restored formulas.
// Ignore command names like \text but keep their arguments and byte offsets
// in the original sentence untouched.
func citationOccurrences(text, anchor string) int {
	if strings.ContainsAny(text, `-\`) {
		text = citationFormatting.ReplaceAllString(text, "")
	}
	return strings.Count(text, anchor)
}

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
		p.citations = append(p.citations, pdfCitation{marker, anchor, number, citationOccurrences(p.Prompt[:m[3]], anchor)})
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
	// Keep both the markers and generated KaTeX commands out of the word
	// count. In particular, every restored reference introduces a "text".
	var prose strings.Builder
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
			prose.WriteString(source[:a])
			if !strings.HasSuffix(strings.TrimSpace(source[:a]), ref.anchor) || citationOccurrences(prose.String(), ref.anchor) != ref.occurrence ||
				!strings.HasPrefix(source[a:], ref.marker) || !strings.HasPrefix(target[b:], ref.marker) {
				return false
			}
			positions = append(positions, position{i, len(s.Source) - len(source) + a, len(s.Target) - len(target) + b})
			source, target = source[a+len(ref.marker):], target[b+len(ref.marker):]
		}
		if len(positions) < len(p.citations) {
			prose.WriteString(source)
			prose.WriteByte(' ')
		}
	}
	if len(positions) != len(p.citations) {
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
