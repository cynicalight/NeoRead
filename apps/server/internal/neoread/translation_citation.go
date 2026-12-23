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
	citationScript = regexp.MustCompile(`\b([A-Za-z]+[.,;:!?]?)\^\{([1-9][0-9]{0,3}(?:[,–-][1-9][0-9]{0,3})*)\}`)
	proseBefore    = regexp.MustCompile(`[A-Za-z]{2,}\s+$`)
	proseAfter     = regexp.MustCompile(`^\s+[A-Za-z]{2,}\b`)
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
		p.citations = append(p.citations, pdfCitation{marker, anchor, number, strings.Count(p.Prompt[:m[3]], anchor)})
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
	refs := p.citations
	var prior strings.Builder
	for i := range sentences {
		s := &sentences[i]
		for {
			a, b := strings.Index(s.Source, "[[cite:"), strings.Index(s.Target, "[[cite:")
			if a < 0 && b < 0 {
				break
			}
			if a < 0 || b < 0 || len(refs) == 0 {
				return false
			}
			ref := refs[0]
			prefix := strings.TrimSpace(s.Source[:a])
			if !strings.HasSuffix(prefix, ref.anchor) || strings.Count(prior.String(), ref.anchor)+strings.Count(prefix, ref.anchor) != ref.occurrence {
				return false
			}
			if !ref.restore(&s.Source, a) || !ref.restore(&s.Target, b) {
				return false
			}
			refs = refs[1:]
		}
		if len(refs) > 0 {
			prior.WriteString(s.Source)
			prior.WriteByte(' ')
		}
	}
	return len(refs) == 0
}

func (ref pdfCitation) restore(text *string, at int) bool {
	before := (*text)[:at]
	after, ok := strings.CutPrefix((*text)[at:], ref.marker)
	if !ok || strings.TrimSpace(before) == "" || strings.Count(before, "$")%2 != strings.Count(before, `\$`)%2 {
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
