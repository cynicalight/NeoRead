package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"neoread.local/server/internal/scholar"
)

type paperReference struct {
	Reference          string        `json:"reference"`
	Title              string        `json:"title"`
	Metadata           PaperMetadata `json:"metadata"`
	TranslatedAbstract string        `json:"translatedAbstract,omitempty"`
	DocumentID         string        `json:"documentId,omitempty"`
	LookupError        string        `json:"lookupError,omitempty"`
	CanTranslate       bool          `json:"canTranslate"`
}

type bibliographyEntry struct {
	label string
	text  string
}

var bibliographyNumber = regexp.MustCompile(`(?:^|\s)\[([0-9]{1,4})\]|(?m:^|[ \t]+)([0-9]{1,4})\.`)
var bibliographyYear = regexp.MustCompile(`\b(?:19|20)[0-9]{2}[a-z]?\b`)
var bibliographyDateAfterAuthor = regexp.MustCompile(`(?:\.\s+|\(\s*)((?:19|20)[0-9]{2}[a-z]?)\b`)
var bibliographyLeadingDate = regexp.MustCompile(`^[ .,\t]*\(?((?:19|20)[0-9]{2}[a-z]?)\b`)

const bibliographyNaturalName = `[\p{L}][\p{L}\p{M}'’.-]*(?:[ \t]+[\p{L}][\p{L}\p{M}'’.-]*){0,3}`

var bibliographyNaturalAuthors = regexp.MustCompile(`^` + bibliographyNaturalName +
	`(?:(?:\s*,\s*(?:(?:and|&)\s+)?|\s+(?:and|&)\s+)` + bibliographyNaturalName + `)*(?:\s+et al)?$`)
var bibliographyAuthorSeparator = regexp.MustCompile(`(?i),|\s+(?:and|et\s+al\.?)\b|\s+&\s+`)
var bibliographyIdentifier = regexp.MustCompile(`(?i)\b(?:https?://|arxiv\s*:|doi\s*:)\S+`)
var referenceArXivVersion = regexp.MustCompile(`(?i)v[0-9]+$`)

type bibliographyNumberMarker struct {
	start int
	label string
}

func bibliographyNumberMarkers(text string) []bibliographyNumberMarker {
	var markers []bibliographyNumberMarker
	lastDot := 0
	for _, match := range bibliographyNumber.FindAllStringSubmatchIndex(text, -1) {
		if match[2] >= 0 {
			markers = append(markers, bibliographyNumberMarker{match[2] - 1, text[match[2]:match[3]]})
			lastDot = 0
			continue
		}
		tail := text[match[1]:]
		following := strings.TrimLeft(tail, " \t")
		if len(tail) == len(following) {
			continue
		}
		start := match[4]
		label := text[start:match[5]]
		number, _ := strconv.Atoi(label)
		// A dot label inside a line must continue an established list
		// and be followed by the next entry's text.
		if match[0] > 0 && text[match[0]-1] != '\n' {
			prev := text[match[0]-1]
			next, _ := utf8.DecodeRuneInString(following)
			if lastDot == 0 || number != lastDot+1 || !strings.ContainsRune(".!?", rune(prev)) || !unicode.IsLetter(next) {
				continue
			}
			// A field such as "Vol. 2." can have the same number as
			// the next entry, so keep it in the current entry.
			fieldStart := strings.LastIndexAny(text[:match[0]], " \t\r\n") + 1
			switch strings.ToLower(strings.TrimLeft(text[fieldStart:match[0]], "(")) {
			case "vol.", "no.", "p.", "pp.", "ch.", "sec.", "ed.":
				continue
			}
		}
		markers = append(markers, bibliographyNumberMarker{start, label})
		lastDot = number
	}
	return markers
}

// Keep the parser's block order; bibliography entries can span blocks/pages,
// and several numbered entries can share one layout block.
func bibliographyEntries(blocks []PDFBlock) []bibliographyEntry {
	var entries []bibliographyEntry
	numbered := false
	for _, b := range blocks {
		if (b.Label == "reference" || b.Label == "reference_content") && len(bibliographyNumberMarkers(b.Text)) > 0 {
			numbered = true
			break
		}
	}
	appendText := func(text, label string, start bool) {
		text = strings.TrimSpace(text)
		if text == "" || strings.EqualFold(text, "references") || text == "参考文献" {
			return
		}
		if start || len(entries) == 0 {
			entries = append(entries, bibliographyEntry{label: label, text: text})
		} else {
			entries[len(entries)-1].text += " " + text
		}
	}
	for _, b := range blocks {
		if b.Label != "reference" && b.Label != "reference_content" {
			continue
		}
		markers := bibliographyNumberMarkers(b.Text)
		if len(markers) > 0 {
			appendText(b.Text[:markers[0].start], "", false)
			for i, marker := range markers {
				end := len(b.Text)
				if i+1 < len(markers) {
					end = markers[i+1].start
				}
				appendText(b.Text[marker.start:end], marker.label, true)
			}
			continue
		}
		for _, line := range strings.Split(b.Text, "\n") {
			if numbered {
				appendText(line, "", false)
				continue
			}
			for i, part := range scholar.SplitAuthorDateReferences(line) {
				// Explicit author/date boundaries start new entries. Otherwise,
				// continuation lines stay attached to their preceding entry.
				start := i > 0 || startsUnnumberedBibliographyEntry(part)
				appendText(part, "", start)
			}
		}
	}
	return entries
}

func startsUnnumberedBibliographyEntry(text string) bool {
	text = strings.TrimSpace(text)
	if scholar.CitationInitialsAuthors(text) != "" {
		return true
	}
	authors, remainder := bibliographyNaturalAuthorPrefix(text)
	if date := bibliographyDateAfterAuthor.FindStringIndex(authors); date != nil {
		return bibliographyNaturalAuthors.MatchString(strings.TrimSpace(authors[:date[0]]))
	}
	return remainder != "" && bibliographyYear.MatchString(text) && bibliographyNaturalAuthors.MatchString(authors)
}

func bibliographyNaturalAuthorPrefix(text string) (authors, remainder string) {
	for offset := 0; offset < len(text); {
		next := strings.Index(text[offset:], ". ")
		if next < 0 {
			break
		}
		next += offset
		words := referenceWords(text[:next])
		if len(words) > 0 && utf8.RuneCountInString(words[len(words)-1]) > 1 {
			return text[:next], text[next+1:]
		}
		offset = next + 2
	}
	return text, ""
}

func referenceWords(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsMark(r) && !unicode.IsNumber(r) && !strings.ContainsRune("-'’", r)
	})
}

func bibliographyAuthorsAndYear(body string) (authors, year string) {
	authors = scholar.CitationInitialsAuthors(body)
	var remainder string
	if authors != "" {
		remainder = body[len(authors):]
	} else {
		authors, remainder = bibliographyNaturalAuthorPrefix(body)
	}
	if date := bibliographyDateAfterAuthor.FindStringSubmatch(authors); date != nil {
		return authors, date[1]
	}
	if date := bibliographyLeadingDate.FindStringSubmatch(remainder); date != nil {
		return authors, date[1]
	}
	// Some styles place the publication year after the title or venue.
	years := bibliographyYear.FindAllString(bibliographyIdentifier.ReplaceAllString(body, ""), -1)
	if len(years) > 0 {
		return authors, years[len(years)-1]
	}
	return authors, ""
}

func matchesBibliographyAuthorList(authors string, cited []string) bool {
	parts := scholar.CitationInitialsSurnames(authors)
	if len(parts) == 0 {
		parts = bibliographyAuthorSeparator.Split(authors, -1)
	}
	var names [][]string
	for _, part := range parts {
		words := referenceWords(part)
		if slices.ContainsFunc(words, func(word string) bool { return utf8.RuneCountInString(word) > 1 }) {
			names = append(names, words)
		}
	}
	if len(names) < 2 || len(names) > len(cited) {
		return false
	}
	// A capitalized prose lead-in may precede a list after a comma.
	// Compare the citation's suffix against the full bibliography author order.
	cited = cited[len(cited)-len(names):]
	for i, name := range names {
		if !slices.Contains(name, cited[i]) {
			return false
		}
	}
	return true
}

func findBibliographyEntry(entries []bibliographyEntry, label string) (bibliographyEntry, error) {
	authorLabel, authorYear := strings.CutPrefix(label, "author:")
	listLabel, authorList := strings.CutPrefix(label, "author-list:")
	if authorList {
		authorLabel = listLabel
	}
	author, year, _ := strings.Cut(authorLabel, ":")
	author = strings.ToLower(author)
	cited := strings.Split(author, ",")
	var found []bibliographyEntry
	for _, entry := range entries {
		match := entry.label == label
		if authorYear || authorList {
			body := entry.text
			if entry.label != "" {
				body = scholar.StripCitationNumber(body)
			}
			authors, publicationYear := bibliographyAuthorsAndYear(body)
			if publicationYear != year {
				continue
			}
			if authorList {
				match = matchesBibliographyAuthorList(authors, cited)
			} else {
				firstAuthor := bibliographyAuthorSeparator.Split(authors, 2)[0]
				match = slices.Contains(referenceWords(firstAuthor), author)
			}
		}
		if match {
			found = append(found, entry)
		}
	}
	if len(found) > 1 {
		return bibliographyEntry{}, errors.New("找到多条同名引用，请通过完整引用区分论文")
	}
	if len(found) == 0 {
		return bibliographyEntry{}, errors.New("尚未识别到这条参考文献，请等待论文解析完成后重试")
	}
	return found[0], nil
}

func (s *Server) cachedPaperReference(ctx context.Context, id, reference string) (paperReference, bool) {
	var raw string
	var result paperReference
	err := s.Store.DB.QueryRowContext(ctx, "SELECT body FROM reference_papers WHERE document_id=? AND reference=?", id, reference).Scan(&raw)
	if err != nil || json.Unmarshal([]byte(raw), &result) != nil {
		return result, false
	}
	return result, true
}

func (s *Server) savePaperReference(ctx context.Context, id string, result paperReference) (paperReference, error) {
	// Library membership and current provider availability are evaluated afresh.
	result.DocumentID, result.CanTranslate = "", false
	inserted, err := s.Store.DB.ExecContext(ctx, `INSERT INTO reference_papers(document_id,reference,body) VALUES(?,?,?)
 ON CONFLICT(document_id,reference) DO NOTHING`, id, result.Reference, jsonText(result))
	if err != nil {
		return result, err
	}
	if rows, err := inserted.RowsAffected(); err != nil || rows > 0 {
		return result, err
	}
	current, ok := s.cachedPaperReference(ctx, id, result.Reference)
	if !ok {
		return result, errors.New("论文信息缓存不可用")
	}
	return current, nil
}

// Commit each completed field independently so simultaneous card requests
// cannot overwrite the other field or replace a completed translation.
func (s *Server) saveReferenceTranslation(ctx context.Context, id, reference, field, text string) error {
	result, err := s.Store.DB.ExecContext(ctx, `UPDATE reference_papers
 SET body=json_set(body, ?, COALESCE(NULLIF(json_extract(body, ?), ''), ?))
 WHERE document_id=? AND reference=?`, field, field, text, id, reference)
	if err != nil {
		return err
	}
	if rows, err := result.RowsAffected(); err != nil || rows > 0 {
		return err
	}
	return errors.New("论文信息缓存不可用")
}

func matchReferenceDocument(result paperReference, docs []Document) Document {
	doi := NormalizeDOI(result.Metadata.DOI)
	arxiv := referenceArXivVersion.ReplaceAllString(NormalizeArXiv(result.Metadata.ArXiv), "")
	var matches [3]Document
	var counts [3]int
	for _, d := range docs {
		if d.Type != "pdf" || d.DeletedAt != "" {
			continue
		}
		localDOI := NormalizeDOI(d.Metadata.DOI)
		localArXiv := referenceArXivVersion.ReplaceAllString(NormalizeArXiv(d.Metadata.ArXiv), "")
		var rank int
		switch {
		case doi != "" && strings.EqualFold(doi, localDOI):
			rank = 0
		case arxiv != "" && strings.EqualFold(arxiv, localArXiv):
			rank = 1
		case doi != "" && localDOI != "", arxiv != "" && localArXiv != "":
			continue
		case result.Title != "" && samePaperTitle(result.Title, d.Title):
			rank = 2
		default:
			continue
		}
		if counts[rank] == 0 {
			matches[rank] = d
		}
		counts[rank]++
	}
	for rank, count := range counts {
		if count == 1 || (count > 1 && rank < 2) {
			return matches[rank]
		}
		if count > 1 {
			break
		}
	}
	return Document{}
}

func (s *Server) lookupPaperReference(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if doc, err := s.Store.Document(id); err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	var input struct {
		Label string `json:"label"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Label == "" || utf8.RuneCountInString(input.Label) > 200 {
		fail(w, 400, "引用标识无效")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	started := time.Now()
	cached := false
	cacheReady := false
	outcome, code, reason := "success", "", ""
	s.diagnosticEvent(slog.LevelInfo, "paper.reference.lookup.start", "requestId", requestID(r.Context()), "documentId", id)
	defer func() {
		if errors.Is(ctx.Err(), context.Canceled) {
			outcome, code, reason = "cancelled", "", ""
		} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			outcome, code, reason = "failed", "timeout", ""
		}
		level := slog.LevelInfo
		if outcome == "failed" {
			level = slog.LevelError
		}
		s.diagnosticEvent(level, "paper.reference.lookup.finish", "requestId", requestID(r.Context()), "documentId", id, "outcome", outcome, "errorCode", code, "reasonCode", reason, "cached", cached, "durationMs", time.Since(started).Milliseconds())
	}()
	layout, err := s.readLayout(id)
	if err != nil {
		outcome, code, reason = "failed", "source", "layout_unavailable"
		fail(w, 409, "论文正在解析，请稍后重试")
		return
	}
	entry, err := findBibliographyEntry(bibliographyEntries(layout.Blocks), input.Label)
	if err != nil {
		outcome, code, reason = "failed", "source", "unresolved_reference"
		fail(w, 404, err.Error())
		return
	}
	if utf8.RuneCountInString(entry.text) > 12000 {
		outcome, code, reason = "failed", "validation", "reference_too_long"
		fail(w, 422, "参考文献条目过长，请检查解析结果")
		return
	}
	result, cached := s.cachedPaperReference(ctx, id, entry.text)
	cacheReady = cached
	docs, err := s.Store.Documents()
	if err != nil {
		outcome, code, reason = "failed", "database", "library_read_failed"
		fail(w, 500, "无法读取文库，请重试")
		return
	}
	if !cached {
		result.Reference = entry.text
		// A paper already in the library can supply its metadata offline.
		ids := scholar.CitationIdentifiers(entry.text)
		result.Metadata = PaperMetadata{DOI: ids.DOI, ArXiv: ids.ArXiv}
		candidate := result
		if ids.DOI == "" && ids.ArXiv == "" {
			candidate.Title = scholar.CitationTitle(entry.text)
		}
		if d := matchReferenceDocument(candidate, docs); d.ID != "" {
			result.Title, result.Metadata = d.Title, d.Metadata
		}
		if result.Title == "" || result.Metadata.Abstract == "" {
			found, lookupErr := s.scholarClient().LookupCitation(ctx, entry.text)
			if lookupErr != nil {
				outcome, code, reason = "failed", "upstream", "lookup_failed"
				if errors.Is(lookupErr, scholar.ErrNotFound) {
					reason = "paper_not_found"
				}
				result.LookupError = lookupMessage(lookupErr)
			} else {
				result.Title = found.Title
				result.Metadata.Merge(fromScholar(found), "lookup")
			}
		}
		if result.Title != "" && result.LookupError == "" {
			result, err = s.savePaperReference(ctx, id, result)
			if err != nil {
				outcome, code, reason = "failed", "save", "metadata_cache_failed"
				fail(w, 500, "论文信息缓存保存失败，请重试")
				return
			}
			cacheReady = true
		}
	}
	result.DocumentID = matchReferenceDocument(result, docs).ID
	result.CanTranslate = cacheReady && s.taskGenerationService(s.aiConfig(), taskTranslation).ValidateInput(AIInput{}, false) == nil
	respond(w, 200, result)
}

func (s *Server) translatePaperReference(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if doc, err := s.Store.Document(id); err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	var input struct {
		Reference string `json:"reference"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Reference == "" || utf8.RuneCountInString(input.Reference) > 12000 {
		fail(w, 400, "参考文献无效")
		return
	}
	result, ok := s.cachedPaperReference(r.Context(), id, input.Reference)
	if !ok {
		fail(w, 404, "请先读取这篇引用论文的信息")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	g := s.taskGenerationService(s.aiConfig(), taskTranslation)
	if g.ValidateInput(AIInput{}, false) != nil {
		fail(w, 503, "请先在设置中配置可用的翻译模型")
		return
	}
	started, outcome, phase, code, reason := time.Now(), "failed", "title", "generation", "generation_failed"
	s.diagnosticEvent(slog.LevelInfo, "paper.reference.translation.start", "requestId", requestID(r.Context()), "documentId", id)
	defer func() {
		level := slog.LevelError
		if errors.Is(ctx.Err(), context.Canceled) {
			outcome, code, reason = "cancelled", "", ""
		} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			code, reason = "timeout", ""
		}
		if outcome != "failed" {
			level = slog.LevelInfo
		}
		s.diagnosticEvent(level, "paper.reference.translation.finish", "requestId", requestID(r.Context()), "documentId", id, "outcome", outcome, "phase", phase, "errorCode", code, "reasonCode", reason, "durationMs", time.Since(started).Milliseconds())
	}()
	translate := func(source, target, field string) error {
		if source == "" || target != "" {
			return nil
		}
		if utf8.RuneCountInString(source) > 12000 {
			code, reason = "validation", "source_too_long"
			return errors.New("摘要过长，请使用选区翻译")
		}
		text, err := generateSelectionTranslation(ctx, g, selectionTranslationInput{Text: source})
		if err != nil {
			return err
		}
		if err := s.saveReferenceTranslation(ctx, id, result.Reference, field, text); err != nil {
			code, reason = "save", "translation_cache_failed"
			return errors.New("译文缓存保存失败，请重试")
		}
		return nil
	}
	if err := translate(result.Title, result.Metadata.TranslatedTitle, "$.metadata.translatedTitle"); err != nil {
		fail(w, 502, err.Error())
		return
	}
	phase = "abstract"
	if err := translate(result.Metadata.Abstract, result.TranslatedAbstract, "$.translatedAbstract"); err != nil {
		fail(w, 502, err.Error())
		return
	}
	phase = "saved"
	result, ok = s.cachedPaperReference(ctx, id, result.Reference)
	if !ok {
		code, reason = "database", "cache_read_failed"
		fail(w, 500, "无法读取论文译文，请重试")
		return
	}
	outcome, code, reason = "success", "", ""
	result.CanTranslate = true
	if docs, err := s.Store.Documents(); err == nil {
		result.DocumentID = matchReferenceDocument(result, docs).ID
	}
	respond(w, 200, result)
}
