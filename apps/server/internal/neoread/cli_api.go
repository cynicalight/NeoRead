package neoread

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
)

// Plain-text access for the `neoread` command line. PDFs are read from the
// layout index, so a PDF has text only after its layout has been parsed.
// EPUB text comes from the chapters. Units are pages for a PDF and reading-order
// chapters for an EPUB.

type textBlock struct {
	ID          string `json:"id"`
	Unit        int    `json:"unit"`
	Href        string `json:"href,omitempty"`
	Label       string `json:"label"`
	Text        string `json:"text"`
	Translation string `json:"translation,omitempty"`
}
type documentText struct {
	DocumentID string `json:"documentId"`
	Type       string `json:"type"`
	// Units is the page count of a PDF or the chapter count of an EPUB.
	Units int `json:"units"`
	// Parsed is false for a PDF without a layout index; it then has no text.
	Parsed bool `json:"parsed"`
	// ParsedPages lists the parsed pages of a partly parsed book; empty means all.
	ParsedPages []int       `json:"parsedPages,omitempty"`
	Blocks      []textBlock `json:"blocks"`
}

func libraryPDFText(block PDFBlock) string {
	if isImageAsset(block) {
		return strings.TrimSpace(block.Caption)
	}
	return strings.TrimSpace(block.Text)
}

// readDocumentText returns the readable blocks of a document in reading order.
func (s *Server) readDocumentText(d Document, translations bool) (documentText, error) {
	return s.readDocumentTextContext(context.Background(), d, translations)
}

func (s *Server) readDocumentTextContext(ctx context.Context, d Document, translations bool) (documentText, error) {
	out := documentText{DocumentID: d.ID, Type: d.Type, Blocks: []textBlock{}}
	var source translationInput
	switch d.Type {
	case "pdf":
		m, err := s.readLayout(d.ID)
		if err != nil {
			return out, pdfLayoutReadError(err)
		}
		source = m
	case "epub":
		chapters, err := s.readEPUBBlocks(d.ID)
		if errors.Is(err, fs.ErrNotExist) {
			return out, libraryFailure("read_source", "epub_source_missing", "EPUB 的章节缓存不可用，请在阅读器重新解析。")
		}
		if err != nil {
			return out, libraryFailure("read_source", "epub_text_read_failed", "无法读取 EPUB 章节，请检查文件或重新解析。")
		}
		source = chapters
	default:
		return out, libraryFailure("read_source", "unsupported_document_type", "这个文档格式无法读取正文。")
	}
	return s.projectDocumentText(ctx, out, source, translations)
}

func pdfLayoutReadError(err error) error {
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	var fileError *fs.PathError
	if errors.As(err, &fileError) {
		return libraryFailure("read_source", "pdf_layout_read_failed", "无法读取 PDF 版面索引，请检查书库文件。")
	}
	return libraryFailure("read_source", "pdf_layout_invalid", "PDF 版面索引无效，请重新解析文档。")
}

func (s *Server) projectDocumentText(ctx context.Context, out documentText, source translationInput, translations bool) (documentText, error) {
	switch m := source.(type) {
	case layoutManifest:
		out.Parsed = true
		out.Units = m.Pages
		out.ParsedPages = m.ParsedPages
		for _, b := range m.Blocks {
			if isPDFPageDecoration(b) {
				continue
			}
			text := libraryPDFText(b)
			// A captionless table has no source text but may have converted Markdown.
			if text == "" && !(translations && isTable(b)) {
				continue
			}
			out.Blocks = append(out.Blocks, textBlock{ID: b.ID, Unit: b.Page, Label: b.Label, Text: text})
		}
	case epubTranslationDocument:
		out.Parsed = true
		chapter := map[string]int{}
		for _, b := range m {
			if _, ok := chapter[b.Location.Href]; !ok {
				chapter[b.Location.Href] = len(chapter) + 1
			}
			text := strings.TrimSpace(b.Text)
			if text == "" {
				continue
			}
			out.Blocks = append(out.Blocks, textBlock{ID: b.ID, Unit: chapter[b.Location.Href], Href: b.Location.Href, Label: b.Label, Text: text})
		}
		out.Units = len(chapter)
	}
	if !translations {
		return out, nil
	}
	items, err := s.translationRecordsContext(ctx, out.DocumentID, source, false)
	if err != nil {
		return out, libraryFailure("read_translation", "translation_read_failed", "无法读取已有译文，可先读取原文。")
	}
	targets := map[string]string{}
	for _, t := range items {
		// A captioned table's status is its caption's; the converted table
		// has its own and counts once it has Markdown.
		parts := []string{}
		if t.Status == "complete" {
			for _, sentence := range t.Sentences {
				parts = append(parts, sentence.Target)
			}
			if t.FormulaMarkdown != "" {
				parts = append(parts, t.FormulaMarkdown)
			}
		}
		target := strings.TrimSpace(strings.Join(parts, " "))
		// A Markdown table must start on its own line to stay a table.
		if t.Table != nil && t.Table.Markdown != "" {
			target = strings.TrimSpace(target + "\n\n" + t.Table.Markdown)
		}
		if target != "" {
			targets[t.BlockID] = target
		}
	}
	blocks := out.Blocks[:0]
	for _, b := range out.Blocks {
		b.Translation = targets[b.ID]
		if b.Text != "" || b.Translation != "" {
			blocks = append(blocks, b)
		}
	}
	out.Blocks = blocks
	return out, nil
}

func (s *Server) documentText(w http.ResponseWriter, r *http.Request) {
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil || d.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	query := r.URL.Query()
	side := query.Get("side")
	if side == "" {
		side = "source"
	}
	if side != "source" && side != "translation" && side != "both" {
		fail(w, 400, "side 只能是 source、translation 或 both")
		return
	}
	from, to := 1, 0
	for name, target := range map[string]*int{"from": &from, "to": &to} {
		if raw := query.Get(name); raw != "" {
			n, e := strconv.Atoi(raw)
			if e != nil || n < 1 {
				fail(w, 400, "页码或章节必须是正整数")
				return
			}
			*target = n
		}
	}
	if to != 0 && to < from {
		fail(w, 400, "结束页不能小于起始页")
		return
	}
	text, err := s.readDocumentText(d, side != "source")
	if err != nil {
		fail(w, 500, "无法读取正文")
		return
	}
	text.Blocks = documentTextRange(text.Blocks, from, to, side)
	respond(w, 200, text)
}

func documentTextRange(blocks []textBlock, from, to int, side string) []textBlock {
	selected := []textBlock{}
	for _, b := range blocks {
		if b.Unit < from || (to != 0 && b.Unit > to) {
			continue
		}
		if side == "translation" {
			b.Text = ""
		} else if side == "" || side == "source" {
			b.Translation = ""
		}
		selected = append(selected, b)
	}
	return selected
}

type searchHit struct {
	DocumentID string `json:"documentId"`
	Title      string `json:"title"`
	Type       string `json:"type"`
	Unit       int    `json:"unit"`
	Href       string `json:"href,omitempty"`
	BlockID    string `json:"blockId"`
	Side       string `json:"side"`
	Excerpt    string `json:"excerpt"`
	SourceHash string `json:"-"`
}

// searchTerms splits a query into lowercase terms; a block must contain all.
func searchTerms(q string) []string {
	terms := []string{}
	for _, term := range strings.Fields(strings.ToLower(q)) {
		terms = append(terms, term)
	}
	return terms
}
func matchesAll(text string, terms []string) bool {
	lower := strings.ToLower(text)
	for _, term := range terms {
		if !strings.Contains(lower, term) {
			return false
		}
	}
	return true
}

// searchExcerpt keeps about 160 characters around the first term.
func searchExcerpt(text, term string) string {
	runes := []rune(text)
	start := 0
	if index := strings.Index(strings.ToLower(text), term); index >= 0 {
		// Lowercasing can change byte lengths; count runes of the original prefix.
		start = len([]rune(strings.ToLower(text)[:index])) - 50
	}
	start = max(0, min(start, len(runes)))
	end := min(len(runes), start+160)
	excerpt := strings.Join(strings.Fields(string(runes[start:end])), " ")
	if start > 0 {
		excerpt = "…" + excerpt
	}
	if end < len(runes) {
		excerpt += "…"
	}
	return excerpt
}

var pdfTextNotParsed = libraryFailure("read_source", "pdf_not_parsed", "请求范围没有 PDF 版面解析结果，解析完成后即可读取。")

type librarySearchCoverage struct {
	Scanned     int            `json:"scanned"`
	Unparsed    int            `json:"unparsed"`
	Failed      int            `json:"failed"`
	Reasons     map[string]int `json:"failureCounts,omitempty"`
	lastFailure error
	matched     int
	cacheHits   int
}

// searchLibrary scans the text of every document in reading order. Documents
// are loaded on demand so the result limit still stops I/O early.
func (s *Server) searchLibrary(ctx context.Context, docs []Document, terms []string, offset, limit int, coverage *librarySearchCoverage) ([]searchHit, error) {
	hits := []searchHit{}
	for _, d := range docs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		text, err := s.searchText(ctx, d, coverage)
		if canceled := ctx.Err(); canceled != nil {
			return nil, canceled
		}
		if coverage != nil {
			coverage.Scanned++
			if err != nil {
				var failure libraryToolError
				if !errors.As(err, &failure) {
					failure = libraryFailure("read_source", "search_document_read_failed", "搜索时无法读取该文档。")
				}
				coverage.Failed++
				coverage.lastFailure = failure
				if coverage.Reasons == nil {
					coverage.Reasons = map[string]int{}
				}
				coverage.Reasons[failure.Reason]++
			} else if !text.Parsed {
				coverage.Unparsed++
			}
		}
		// Agent searches retain any original text already read if the
		// translation store failed. The CLI keeps its existing result shape.
		if err != nil && (coverage == nil || !text.Parsed) {
			continue
		}
		for _, b := range text.Blocks {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			for _, side := range []struct{ name, text string }{{"source", b.Text}, {"translation", b.Translation}} {
				if side.text == "" || !matchesAll(side.text, terms) {
					continue
				}
				if coverage != nil {
					coverage.matched++
				}
				if offset > 0 {
					offset--
					break
				}
				hit := searchHit{DocumentID: d.ID, Title: d.Title, Type: d.Type, Unit: b.Unit, Href: b.Href, BlockID: b.ID, Side: side.name, Excerpt: searchExcerpt(side.text, terms[0])}
				if coverage != nil {
					hit.SourceHash = libraryContentHash(b.Text)
				}
				hits = append(hits, hit)
				if len(hits) == limit {
					return hits, nil
				}
				break
			}
		}
	}
	return hits, nil
}

func (s *Server) librarySearch(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	terms := searchTerms(query.Get("q"))
	if len(terms) == 0 {
		fail(w, 400, "请输入搜索内容")
		return
	}
	limit := 20
	if raw := query.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 200 {
			fail(w, 400, "limit 必须在 1 到 200 之间")
			return
		}
		limit = n
	}
	library := query.Get("library")
	if library != "" && !validLibrary(library) {
		fail(w, 400, "未知书库")
		return
	}
	var docs []Document
	if id := query.Get("document"); id != "" {
		d, err := s.Store.Document(id)
		if err != nil || d.DeletedAt != "" {
			fail(w, 404, "文档不存在")
			return
		}
		docs = []Document{d}
	} else {
		all, err := s.Store.Documents()
		if err != nil {
			fail(w, 500, "无法读取书库")
			return
		}
		for _, d := range all {
			if library == "" || d.Library == library {
				docs = append(docs, d)
			}
		}
	}
	hits, err := s.searchLibrary(r.Context(), docs, terms, 0, limit, nil)
	if err != nil {
		return
	}
	respond(w, 200, hits)
}
