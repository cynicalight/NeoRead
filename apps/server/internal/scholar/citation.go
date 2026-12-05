package scholar

import (
	"context"
	"regexp"
	"strings"
	"unicode"
)

var citationArXiv = regexp.MustCompile(`(?i)(?:arxiv(?:\s*:\s*|\.org/(?:abs|pdf)/)|abs/|10\.48550/arxiv\.)(` + arxivNew + `|` + arxivOld + `)`)
var citationYearPrefix = regexp.MustCompile(`^,?\s*\(?[12][0-9]{3}[a-z]?\)?[.,]?\s+`)
var citationNumberPrefix = regexp.MustCompile(`^(?:\[[0-9]{1,4}\]\s*|[0-9]{1,4}\.\s+)`)

const citationSurname = `[\p{Lu}][\p{L}\p{M}'’-]*(?:[ \t]+[\p{L}\p{M}'’-]+)*`
const citationInitialsAfterSurname = `,[ \t]*\p{Lu}\.(?:[ \t\p{Pd}]*\p{Lu}\.)*`
const citationSurnameInitials = citationSurname + citationInitialsAfterSurname
const citationInitialsAuthors = citationSurnameInitials +
	`(?:(?:\s*,\s*(?:(?:and|&)\s+)?|\s+(?:and|&)\s+)` + citationSurnameInitials + `)*(?:\s+et al\.)?`

var citationAuthorPrefix = regexp.MustCompile(`^` + citationInitialsAuthors)
var citationSurnamePattern = regexp.MustCompile(`(` + citationSurname + `)` + citationInitialsAfterSurname)

var citationAuthorDate = regexp.MustCompile(`[.!?][ \t]+(` + citationInitialsAuthors +
	`)[ \t]*,?[ \t]*\(?(?:19|20)[0-9]{2}[a-z]?\b`)

// SplitAuthorDateReferences recovers boundaries in a flattened bibliography line
// when the next sentence begins with a surname/initials list and a publication year.
func SplitAuthorDateReferences(line string) []string {
	var entries []string
	start := 0
	for _, author := range citationAuthorDate.FindAllStringSubmatchIndex(line, -1) {
		entries = append(entries, line[start:author[2]])
		start = author[2]
	}
	return append(entries, line[start:])
}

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

// StripCitationNumber removes a bracketed or dot-numbered bibliography label.
func StripCitationNumber(reference string) string {
	return citationNumberPrefix.ReplaceAllString(strings.TrimSpace(reference), "")
}

// CitationInitialsAuthors returns the leading surname-first author list.
func CitationInitialsAuthors(reference string) string {
	return citationAuthorPrefix.FindString(reference)
}

// CitationInitialsSurnames returns surnames in a complete surname-first author list.
func CitationInitialsSurnames(authors string) []string {
	if CitationInitialsAuthors(authors) != authors {
		return nil
	}
	var surnames []string
	for _, match := range citationSurnamePattern.FindAllStringSubmatch(authors, -1) {
		surnames = append(surnames, match[1])
	}
	return surnames
}

// CitationTitle extracts a title from a recognized bibliography format.
func CitationTitle(reference string) string {
	// Quoted titles are common in IEEE bibliographies.
	for _, quotes := range [][2]string{{"“", "”"}, {`"`, `"`}} {
		if _, rest, ok := strings.Cut(reference, quotes[0]); ok {
			if title, _, ok := strings.Cut(rest, quotes[1]); ok {
				title = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(title), ","))
				if len(strings.Fields(title)) >= 3 {
					return title
				}
			}
		}
	}
	text := StripCitationNumber(reference)
	// In surname-first lists the last initial's period can also end the author list.
	if authors := CitationInitialsAuthors(text); authors != "" {
		return citationTitleAfterAuthors(text[len(authors):])
	}

	// Skip initials in natural-order names, then the author sentence.
	for offset := 0; offset < len(text); {
		next := strings.Index(text[offset:], ". ")
		if next < 0 {
			break
		}
		next += offset
		words := strings.Fields(text[:next])
		if len(words) > 0 && len([]rune(strings.Trim(words[len(words)-1], ",()"))) > 1 {
			if title := citationTitleAfterAuthors(text[next+2:]); title != "" {
				return title
			}
			break
		}
		offset = next + 2
	}
	return ""
}

func citationTitleAfterAuthors(tail string) string {
	tail = citationYearPrefix.ReplaceAllString(strings.TrimSpace(tail), "")
	title, _, hasVenue := strings.Cut(tail, ". ")
	if !hasVenue {
		title = strings.TrimSuffix(title, ".")
	}
	if len(strings.Fields(title)) >= 3 {
		return title
	}
	return ""
}

// LookupCitation retrieves metadata only. Title-search results must actually
// occur in the supplied bibliography entry before they can identify a paper.
func (c *Client) LookupCitation(ctx context.Context, reference string) (Metadata, error) {
	ids := CitationIdentifiers(reference)
	if ids.ArXiv != "" || ids.DOI != "" {
		return c.Lookup(ctx, ids)
	}
	query := CitationTitle(reference)
	if query == "" {
		query = reference
	}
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
			return overlay(p.metadata(), m), nil
		}
	}
	return p.metadata(), nil
}
