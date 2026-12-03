package scholar

import (
	"context"
	"regexp"
	"strings"
	"unicode"
)

var citationArXiv = regexp.MustCompile(`(?i)(?:arxiv(?:\s*:\s*|\.org/(?:abs|pdf)/)|abs/|10\.48550/arxiv\.)(` + arxivNew + `|` + arxivOld + `)`)
var citationYearPrefix = regexp.MustCompile(`^\(?[12][0-9]{3}[a-z]?\)?[.,]?\s+`)

// CitationIdentifiers recognizes identifiers in bibliography entries, including
// CoRR's abs/ form and arXiv DOIs, using the same resolver as paper imports.
func CitationIdentifiers(reference string) Identifiers {
	ids := Detect(reference)
	if m := citationArXiv.FindStringSubmatch(reference); m != nil {
		ids.ArXiv = m[1]
	}
	return ids
}

func citationTitleText(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, text)
}

func citationTitleQuery(reference string) string {
	// Quoted titles are common in IEEE bibliographies.
	for _, quotes := range [][2]string{{"“", "”"}, {`"`, `"`}} {
		if _, rest, ok := strings.Cut(reference, quotes[0]); ok {
			if title, _, ok := strings.Cut(rest, quotes[1]); ok && len(strings.Fields(title)) >= 3 {
				return title
			}
		}
	}
	// Skip author initials, then the author sentence (and optional APA year).
	for offset := 0; offset < len(reference); {
		next := strings.Index(reference[offset:], ". ")
		if next < 0 {
			break
		}
		next += offset
		words := strings.Fields(reference[:next])
		if len(words) > 0 && len([]rune(strings.Trim(words[len(words)-1], ",()"))) > 1 {
			tail := citationYearPrefix.ReplaceAllString(strings.TrimSpace(reference[next+2:]), "")
			title, _, _ := strings.Cut(tail, ". ")
			if len(strings.Fields(title)) >= 3 {
				return title
			}
			break
		}
		offset = next + 2
	}
	return reference
}

// LookupCitation retrieves metadata only. Title-search results must actually
// occur in the supplied bibliography entry before they can identify a paper.
func (c *Client) LookupCitation(ctx context.Context, reference string) (Metadata, error) {
	ids := CitationIdentifiers(reference)
	if ids.ArXiv != "" || ids.DOI != "" {
		return c.Lookup(ctx, ids)
	}
	query := citationTitleQuery(reference)
	p, err := c.s2Search(ctx, query)
	if err != nil {
		return Metadata{}, err
	}
	title := citationTitleText(p.Title)
	if title == "" || (query != reference && citationTitleText(query) != title) ||
		(query == reference && (len([]rune(title)) < 10 || !strings.Contains(citationTitleText(reference), title))) {
		return Metadata{}, ErrNotFound
	}
	if p.ExternalIDs.DOI != "" {
		if m, _, e := c.doiMetadata(ctx, p.ExternalIDs.DOI); e == nil && citationTitleText(m.Title) == title {
			return m, nil
		}
	}
	return p.metadata(), nil
}
