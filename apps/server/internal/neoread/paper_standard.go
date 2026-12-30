package neoread

import (
	"regexp"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
	"neoread.local/server/internal/scholar"
)

var (
	standardNumber    = regexp.MustCompile(`(?i)^(IEEE(?:\s*Std\.?)?|GB(?:\s*/\s*T)?)\s*(\d+(?:\.\d+)*)\s*[-‐‑‒–—−]\s*((?:19|20)\d\d)\b`)
	ieeeHeading       = regexp.MustCompile(`(?i)^IEEE\s+Standard\s+for(?:\s|$)`)
	ieeeCoverDetail   = regexp.MustCompile(`(?i)^(?:IEEE\b|developed by\b|sponsored by\b|approved\b|published\b|copyright\b|©|doi\b|10\.1109/|https?://|ISBN\b|abstract\b|keywords\b|the institute of electrical|.*\b(?:committee|society|standards board)\b)`)
	standardPublished = regexp.MustCompile(`(\d{4})\s*[-年]\s*(\d{1,2})\s*[-月]\s*(\d{1,2})日?\s*发\s*布`)
	ieeePublished     = regexp.MustCompile(`(?i)Published\s+(\d{1,2} [a-z]+ \d{4})`)
	standardLink      = regexp.MustCompile(`https?://(?:ieeexplore\.ieee\.org/document/\d+/?|(?:open)?std\.samr\.gov\.cn/[a-zA-Z0-9_./?=&%-]+)`)
	englishSubtitle   = regexp.MustCompile(`(\p{Han})\s+[A-Za-z]{2,}(?:[ -]+[A-Za-z]+)+[^\p{Han}]*$`)
)

func standardField(value string) string {
	value = strings.Join(strings.Fields(value), " ")
	switch strings.ToLower(value) {
	case "标题", "作者", "title", "author", "untitled", "unknown":
		return ""
	}
	return value
}

func standardCoverTitle(lines []string, ieee bool) string {
	for i, line := range lines {
		line = strings.TrimSpace(line)
		if ieee && ieeeHeading.MatchString(line) {
			parts := []string{line}
			for _, next := range lines[i+1:] {
				next = strings.TrimSpace(next)
				if next == "" {
					continue
				}
				if ieeeCoverDetail.MatchString(next) {
					break
				}
				parts = append(parts, next)
			}
			return standardField(strings.Join(parts, " "))
		}
		if !ieee && standardNumber.MatchString(line) {
			var title strings.Builder
			for _, next := range lines[i+1:] {
				next = standardField(next)
				if next == "" || strings.HasPrefix(next, "代替") {
					continue
				}
				if standardPublished.MatchString(next) || standardNumber.MatchString(next) ||
					strings.HasPrefix(next, "国家市场监督管理总局") || strings.HasPrefix(next, "国家标准化管理委员会") ||
					!strings.ContainsFunc(next, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
					break
				}
				title.WriteString(next)
			}
			return title.String()
		}
	}
	return ""
}

// Require a leading designation in the title, filename or a standard cover.
// A citation in an ordinary paper is not evidence for its own type.
func localStandard(filename string, pdf quickPaperMetadata) (PaperMetadata, string) {
	info := func(key string) string {
		value, _ := pdf.Metadata[key].(string)
		return standardField(value)
	}
	cover := ""
	if len(pdf.Pages) > 0 {
		cover = norm.NFKC.String(pdf.Pages[0])
	}
	pdfTitle := info("Title")
	if generatedPDFTitle(pdfTitle) {
		pdfTitle = ""
	}
	lines := strings.Split(cover, "\n")
	headings := lines[:min(len(lines), 24)]
	ieeeCover, gbCover := false, false
	for _, heading := range headings {
		heading = strings.TrimSpace(heading)
		if ieeeHeading.MatchString(heading) {
			ieeeCover = true
		}
		switch strings.Join(strings.Fields(heading), "") {
		case "中华人民共和国国家标准", "国家标准":
			gbCover = true
		}
	}
	var designation, year, subject, filenameSubject string
	var ieee bool
	candidates := []string{pdfTitle, filename}
	if ieeeCover || gbCover {
		candidates = append(candidates, headings...)
	}
	for i, raw := range candidates {
		line := strings.TrimSpace(norm.NFKC.String(raw))
		match := standardNumber.FindStringSubmatch(line)
		if match == nil {
			continue
		}
		source := strings.ReplaceAll(strings.ToUpper(match[1]), " ", "")
		isIEEE := strings.HasPrefix(source, "IEEE")
		if i >= 2 && ((isIEEE && !ieeeCover) || (!isIEEE && !gbCover)) {
			continue
		}
		ieee = isIEEE
		if ieee {
			source = "IEEE Std"
		}
		id := source + " " + match[2] + "-" + match[3]
		if designation != "" && id != designation {
			return PaperMetadata{}, ""
		}
		designation, year = id, match[3]
		tail := standardField(strings.TrimLeft(line[len(match[0]):], " _:：-"))
		if i == 1 {
			filenameSubject = tail
		} else if subject == "" {
			subject = tail
		}
	}
	if designation == "" {
		return PaperMetadata{}, ""
	}
	if subject == "" && !standardNumber.MatchString(norm.NFKC.String(pdfTitle)) {
		subject = pdfTitle
	}
	if subject == "" {
		subject = standardCoverTitle(lines, ieee)
	}
	if subject == "" {
		subject = filenameSubject
	}
	m := PaperMetadata{ItemType: "standard", Date: year, Publisher: info("Publisher")}
	if author := info("Author"); author != "" && len([]rune(author)) <= 200 {
		m.Creators = []Creator{{Name: author}}
	}
	text := strings.Join([]string{info("DOI"), info("URL"), info("Subject"), info("Keywords"), strings.Join(pdf.Pages, "\n")}, "\n")
	m.URL = standardLink.FindString(text)
	m.DOI = scholar.Detect(info("DOI")).DOI
	if ieee {
		m.Venue = "IEEE"
		if m.Publisher == "" {
			m.Publisher = "IEEE"
		}
		if match := ieeePublished.FindStringSubmatch(text); match != nil {
			if date, err := time.Parse("2 January 2006", match[1]); err == nil {
				m.Date = date.Format(time.DateOnly)
			}
		}
		if doi := scholar.Detect(text).DOI; strings.HasPrefix(strings.ToUpper(doi), "10.1109/IEEESTD.") {
			m.DOI = doi
		}
	} else {
		// Only a trailing English phrase can be a parallel title. Embedded
		// acronyms such as “信息技术 XML 数据交换规范” belong to the Chinese title.
		subject = englishSubtitle.ReplaceAllString(subject, "$1")
		if match := standardPublished.FindStringSubmatch(cover); match != nil {
			if date, err := time.Parse("2006-1-2", strings.Join(match[1:], "-")); err == nil {
				m.Date = date.Format(time.DateOnly)
			}
		}
		compact := strings.Join(strings.Fields(cover), "")
		if m.Publisher == "" && strings.Contains(compact, "国家市场监督管理总局") && strings.Contains(compact, "国家标准化管理委员会") {
			m.Publisher = "国家市场监督管理总局 / 国家标准化管理委员会"
		}
	}
	if m.URL == "" && m.DOI != "" {
		m.URL = "https://doi.org/" + m.DOI
	}
	return m, strings.TrimSpace(designation + " " + subject)
}
