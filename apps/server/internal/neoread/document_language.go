package neoread

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/html"
)

// The first language is the one the reader reads without translation. A
// document written in it needs no translation modes, and automatic translation
// must not spend model quota on it.
var primaryLanguages = map[string]bool{"zh": true, "en": true}

func validPrimaryLanguage(value string) bool { return primaryLanguages[value] }

// primaryLanguage returns the saved first language; Chinese until it is chosen.
// The settings snapshot is read without locks so it stays usable while a
// translation or processing lock is already held.
func (s *Server) primaryLanguage() string {
	var value string
	_ = s.Store.DB.QueryRow("SELECT value FROM settings WHERE key='neoread'").Scan(&value)
	var settings struct {
		PrimaryLanguage string `json:"primaryLanguage"`
	}
	if value != "" && json.Unmarshal([]byte(value), &settings) == nil && validPrimaryLanguage(settings.PrimaryLanguage) {
		return settings.PrimaryLanguage
	}
	return "zh"
}

// languageFamily keeps BCP 47 tags ("zh-CN", "en_US") and bare names comparable.
func languageFamily(value string) string {
	value = strings.ToLower(strings.TrimSpace(strings.ReplaceAll(value, "_", "-")))
	switch value {
	case "中文", "汉语", "chinese", "zho", "chi":
		return "zh"
	case "英语", "english", "eng":
		return "en"
	}
	return strings.Split(value, "-")[0]
}

type languageEstimate struct {
	SameLanguage bool    `json:"sameLanguage"`
	Samples      int     `json:"samples"`
	Share        float64 `json:"share"`
}

// Fixed, separated positions, without selecting the title page or final index
// in long documents. Short documents use each available position at most once.
func languageSamplePositions(count int) []int {
	out := []int{}
	for i := 0; i < 5 && count > 0; i++ {
		position := min(count-1, (2*i+1)*count/10)
		if len(out) == 0 || out[len(out)-1] != position {
			out = append(out, position)
		}
	}
	return out
}

// Script rules classify prose, not individual identifiers. Latin languages
// require matching bibliographic metadata; Latin characters alone cannot tell
// English from French. Unknown prose still contributes to the denominator.
//
// Scripts are compared in word-sized units: a Latin word counts once, like a
// single Han character, so Chinese prose quoting an English title or name stays
// Chinese. The returned weight remains the letter count.
func proseLanguage(text, metadata string) (string, int) {
	if strings.ContainsAny(text, "{}=\\") || strings.Contains(text, "http://") || strings.Contains(text, "https://") {
		return "", 0
	}
	var letters, han, kana, hangul, latin, latinWords int
	inWord := false
	for _, r := range text {
		if !unicode.IsLetter(r) {
			inWord = false
			continue
		}
		letters++
		latinLetter := false
		switch {
		case unicode.In(r, unicode.Han):
			han++
		case unicode.In(r, unicode.Hiragana, unicode.Katakana):
			kana++
		case unicode.In(r, unicode.Hangul):
			hangul++
		case unicode.In(r, unicode.Latin):
			latin++
			latinLetter = true
			if !inWord {
				latinWords++
			}
		}
		inWord = latinLetter
	}
	if letters < 30 {
		return "", 0
	}
	units := letters - latin + latinWords
	switch {
	case kana >= 3 && (han+kana)*2 >= units:
		return "", letters
	case hangul*2 >= units:
		return "", letters
	case han*2 >= units:
		// Japanese publications can contain paragraphs written only in kanji.
		if metadata == "ja" {
			return "", letters
		}
		return "zh", letters
	case latinWords*10 >= units*9:
		// Latin script alone cannot tell English from French, so the decision
		// needs English metadata; Chinese metadata on Latin prose is foreign.
		if metadata == "en" {
			return "en", letters
		}
	}
	return "", letters
}

// Inspect at most 500 Unicode characters per location, ignoring headings,
// code, formulas, and captions. Each location must provide real body evidence.
func languageSample(texts []string, metadata, target string) (int, int) {
	total, matching, budget := 0, 0, 500
	for _, text := range texts {
		if budget <= 0 {
			break
		}
		var part strings.Builder
		for _, r := range text {
			if budget <= 0 {
				break
			}
			part.WriteRune(r)
			budget--
		}
		language, weight := proseLanguage(part.String(), metadata)
		total += weight
		if language == target {
			matching += weight
		}
	}
	return matching, total
}

func estimateLanguage(samples [][]string, metadata, target string) languageEstimate {
	result := languageEstimate{}
	family := languageFamily(metadata)
	total, matching, agreeing := 0, 0, 0
	for _, sample := range samples {
		match, count := languageSample(sample, family, target)
		// Covers, image pages and copyright pages carry no body text; they
		// neither confirm nor contradict the language.
		if count < 100 {
			continue
		}
		result.Samples++
		total += count
		matching += match
		if match*10 >= count*8 {
			agreeing++
		}
	}
	if total > 0 {
		result.Share = float64(matching) / float64(total)
	}
	// At least 80% of the sampled chapters with body text must each be at least
	// 80% in the target language, so one chapter of quotations or citations does
	// not keep the translation modes. Two locations are needed unless the
	// document has only one.
	result.SameLanguage = result.Samples >= min(2, len(samples)) &&
		total >= 300 && agreeing*10 >= result.Samples*8
	return result
}

// pdfLanguageSamples selects the sampled pages of a parsed layout in reading
// order, so the parse-time gate and the reader agree on the evidence.
func pdfLanguageSamples(m layoutManifest) [][]string {
	positions := languageSamplePositions(m.Pages)
	byPage := map[int][]string{}
	for _, page := range positions {
		byPage[page+1] = []string{}
	}
	for _, b := range m.Blocks {
		if _, selected := byPage[b.Page]; selected && b.Label == "text" && !isPDFPageDecoration(b) {
			byPage[b.Page] = append(byPage[b.Page], b.Text)
		}
	}
	samples := make([][]string, 0, len(positions))
	for _, page := range positions {
		samples = append(samples, byPage[page+1])
	}
	return samples
}

// sameLanguagePDF reports whether a parsed PDF is written in the first language.
func (s *Server) sameLanguagePDF(metadata string, m layoutManifest) bool {
	return estimateLanguage(pdfLanguageSamples(m), metadata, s.primaryLanguage()).SameLanguage
}

// Read only a bounded prefix of each sampled chapter, without rendering it.
func epubLanguageSample(filename string) ([]string, error) {
	file, err := os.Open(filename)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	tokenizer := html.NewTokenizer(io.LimitReader(file, 128<<10))
	tokenizer.SetMaxBuf(64 << 10)
	texts := []string{}
	var paragraph strings.Builder
	characters, paragraphCharacters := 0, 0
	body, skipTag, skipDepth := false, "", 0
	flush := func() {
		text := strings.TrimSpace(paragraph.String())
		paragraph.Reset()
		if text != "" {
			texts = append(texts, text)
			characters += utf8.RuneCountInString(text)
		}
		paragraphCharacters = 0
	}
	for characters < 700 {
		kind := tokenizer.Next()
		if kind == html.ErrorToken {
			flush()
			if tokenizer.Err() != io.EOF {
				return texts, tokenizer.Err()
			}
			return texts, nil
		}
		if kind == html.StartTagToken || kind == html.EndTagToken || kind == html.SelfClosingTagToken {
			token := tokenizer.Token()
			tag := token.Data
			if skipTag != "" {
				if tag == skipTag {
					if kind == html.StartTagToken {
						skipDepth++
					}
					if kind == html.EndTagToken {
						skipDepth--
						if skipDepth == 0 {
							skipTag = ""
						}
					}
				}
				continue
			}
			if tag == "body" {
				body = kind == html.StartTagToken
			}
			if !body {
				continue
			}
			skip := false
			switch tag {
			case "head", "script", "style", "pre", "code", "nav", "table", "math", "svg", "h1", "h2", "h3", "h4", "h5", "h6":
				skip = true
			}
			for _, attr := range token.Attr {
				if attr.Key == "epub:type" || attr.Key == "type" || attr.Key == "role" {
					for _, value := range strings.Fields(attr.Val) {
						switch value {
						case "toc", "bibliography", "titlepage", "copyright-page", "doc-bibliography", "doc-toc":
							skip = true
						}
					}
				}
			}
			if skip && kind == html.StartTagToken {
				flush()
				skipTag, skipDepth = tag, 1
				continue
			}
			switch tag {
			case "p", "div", "li", "blockquote", "body":
				flush()
			}
		} else if kind == html.TextToken && body && skipTag == "" {
			for _, r := range string(tokenizer.Text()) {
				paragraph.WriteRune(r)
				paragraphCharacters++
				if paragraphCharacters+characters >= 700 {
					flush()
					return texts, nil
				}
			}
		}
	}
	return texts, nil
}

// Cache depends only on the selected source files, metadata and target language.
// A changed parse/EPUB chapter invalidates it; transient missing files never cache.
type cachedLanguageEstimate struct {
	Signature string           `json:"signature"`
	Estimate  languageEstimate `json:"estimate"`
}

func languageSignature(files []string, metadata, target string) string {
	h := sha256.New()
	fmt.Fprint(h, "language-sample-v3:", metadata, ":", target)
	for _, file := range files {
		info, err := os.Stat(file)
		if err != nil {
			return ""
		}
		fmt.Fprintf(h, ":%s:%d:%d", filepath.Base(file), info.Size(), info.ModTime().UnixNano())
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

func cachedLanguage(path, signature string) (languageEstimate, bool) {
	var cached cachedLanguageEstimate
	data, err := os.ReadFile(path)
	if signature == "" || err != nil || json.Unmarshal(data, &cached) != nil || cached.Signature != signature {
		return languageEstimate{}, false
	}
	return cached.Estimate, true
}

// documentLanguage decides whether the reader can drop translation modes for
// this document. Missing or mixed evidence always answers false.
func (s *Server) documentLanguage(w http.ResponseWriter, r *http.Request) {
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil || (d.Type != "epub" && d.Type != "pdf") {
		fail(w, 404, "文档不存在")
		return
	}
	// The reader names the language it is showing, so a choice still waiting
	// for its settings save is not answered with the previous language.
	target := r.URL.Query().Get("language")
	if !validPrimaryLanguage(target) {
		target = s.primaryLanguage()
	}
	samples := [][]string{}
	cachePath := filepath.Join(s.Store.Root, "cache", d.ID, "language-sample.json")
	signature := ""
	metadata := d.Metadata.Language
	if d.Type == "epub" {
		manifest, err := s.readerManifest(d.ID)
		if err != nil {
			respond(w, 200, languageEstimate{})
			return
		}
		if metadata == "" {
			var meta struct {
				Language json.RawMessage `json:"language"`
			}
			_ = json.Unmarshal(manifest.Metadata, &meta)
			if json.Unmarshal(meta.Language, &metadata) != nil {
				var languages []string
				if json.Unmarshal(meta.Language, &languages) == nil && len(languages) > 0 {
					metadata = languages[0]
				}
			}
		}
		files := []string{filepath.Join(s.Store.Root, "cache", d.ID, "manifest.json")}
		for _, position := range languageSamplePositions(len(manifest.ReadingOrder)) {
			name, e := safeResource(manifest.ReadingOrder[position].Href)
			if e != nil {
				respond(w, 200, languageEstimate{})
				return
			}
			files = append(files, filepath.Join(s.Store.Root, "cache", d.ID, filepath.FromSlash(name)))
		}
		signature = languageSignature(files, metadata, target)
		if cached, ok := cachedLanguage(cachePath, signature); ok {
			respond(w, 200, cached)
			return
		}
		for _, position := range languageSamplePositions(len(manifest.ReadingOrder)) {
			if r.Context().Err() != nil {
				return
			}
			name, _ := safeResource(manifest.ReadingOrder[position].Href)
			texts, e := epubLanguageSample(filepath.Join(s.Store.Root, "cache", d.ID, filepath.FromSlash(name)))
			if e != nil {
				// An unreadable chapter is missing evidence, not an empty page:
				// keep the translation modes and do not cache the answer.
				s.diagnosticEvent(slog.LevelWarn, "document.language.sample_unavailable", "requestId", requestID(r.Context()), "reason", "chapter_unavailable")
				respond(w, 200, languageEstimate{})
				return
			}
			samples = append(samples, texts)
		}
	} else {
		signature = languageSignature([]string{filepath.Join(s.analysisDir(d.ID), "manifest.json")}, metadata, target)
		if cached, ok := cachedLanguage(cachePath, signature); ok {
			respond(w, 200, cached)
			return
		}
		m, err := s.readLayout(d.ID)
		if err != nil {
			respond(w, 200, languageEstimate{})
			return
		}
		samples = pdfLanguageSamples(m)
	}
	result := estimateLanguage(samples, metadata, target)
	if signature != "" && r.Context().Err() == nil {
		data, _ := json.Marshal(cachedLanguageEstimate{Signature: signature, Estimate: result})
		if err := atomicFile(cachePath, data); err != nil {
			s.diagnosticEvent(slog.LevelWarn, "document.language.cache_failed", "requestId", requestID(r.Context()), "reason", "save")
		}
	}
	respond(w, 200, result)
}
