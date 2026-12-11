package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	defaultAnnotationColor         = "#e6b94c"
	annotationNoteMaxRunes         = 20000
	annotationQuoteMaxRunes        = 8000
	annotationToolArgumentMaxBytes = 32768
)

var documentAnnotationToolDefinitions = []documentToolDefinition{
	{
		"list_annotations",
		"List existing annotations (highlights, underlines, notes, questions, bookmarks) on the current document. Use this before writing to avoid duplicate annotations, or to find annotationId values for update_annotation / delete_annotation.",
		json.RawMessage(`{"type":"object","properties":{"kind":{"type":"string","enum":["highlight","underline","note","question","bookmark"]},"page":{"type":"integer","minimum":1},"href":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":100}},"additionalProperties":false}`),
	},
	{
		"create_annotation",
		"Create a real annotation on the current document (shown live on the PDF/EPUB page and in the Annotations panel). Only call when the user explicitly asks to annotate, highlight, underline, add a note/question, or bookmark. First read the passage with read_passage/search_document to get the exact quote and page/href. Built-in palette colors: #e6b94c (yellow, default), #6cc58c (green), #5b9fe8 (blue), #e8746b (red). For note/question kinds, provide note text. For non-bookmark annotations, provide an exact quote from the target page/chapter (or blockId).",
		json.RawMessage(`{"type":"object","properties":{"kind":{"type":"string","enum":["highlight","underline","note","question","bookmark"]},"page":{"type":"integer","minimum":1},"href":{"type":"string"},"blockId":{"type":"string"},"side":{"type":"string","enum":["source","translation"]},"quote":{"type":"string"},"note":{"type":"string"},"comment":{"type":"string","description":"Alias for note. Supply only one of note or comment."},"color":{"type":"string","pattern":"^#[0-9a-fA-F]{6}$"},"tags":{"type":"array","items":{"type":"string","minLength":1,"maxLength":40},"maxItems":10}},"required":["kind"],"additionalProperties":false}`),
	},
	{
		"update_annotation",
		"Update an existing annotation on the current document by annotationId. Modify note text, color (#rrggbb), resolved status, or tags. Only call when the user explicitly asks to edit an annotation.",
		json.RawMessage(`{"type":"object","properties":{"annotationId":{"type":"string","minLength":1},"note":{"type":"string"},"color":{"type":"string","pattern":"^#[0-9a-fA-F]{6}$"},"resolved":{"type":"boolean"},"tags":{"type":"array","items":{"type":"string","minLength":1,"maxLength":40},"maxItems":10}},"required":["annotationId"],"additionalProperties":false}`),
	},
	{
		"delete_annotation",
		"Delete an existing annotation on the current document by annotationId. Only call when the user explicitly asks to remove an annotation.",
		json.RawMessage(`{"type":"object","properties":{"annotationId":{"type":"string","minLength":1}},"required":["annotationId"],"additionalProperties":false}`),
	},
}

func documentToolTitle(name string) string {
	switch name {
	case "list_annotations":
		return "查看批注"
	case "create_annotation":
		return "添加批注"
	case "update_annotation":
		return "更新批注"
	case "delete_annotation":
		return "删除批注"
	default:
		return "读取文档"
	}
}

type pdfSourceAnchor struct {
	BlockID string        `json:"blockId"`
	Source  string        `json:"source"`
	Page    int           `json:"page"`
	Bounds  pdfPageBounds `json:"bounds"`
	Start   int           `json:"start"`
	End     int           `json:"end"`
	Text    string        `json:"text"`
}

type quoteMatchResult struct {
	Matched    string
	UTF16Start int
	UTF16End   int
	Exact      bool
}

func expandLatinLigature(r rune) []rune {
	switch r {
	case '\ufb00':
		return []rune{'f', 'f'}
	case '\ufb01':
		return []rune{'f', 'i'}
	case '\ufb02':
		return []rune{'f', 'l'}
	case '\ufb03':
		return []rune{'f', 'f', 'i'}
	case '\ufb04':
		return []rune{'f', 'f', 'l'}
	case '\ufb05', '\ufb06':
		return []rune{'s', 't'}
	default:
		return nil
	}
}

// annotationMatchCharacters maps normalized runes back to original rune indexes.
// It extends recoveryCharacters by ignoring soft hyphens, expanding Latin
// ligatures, and optionally eliding line-break hyphens (e.g. "inter-\nnational").
func annotationMatchCharacters(text string, stripWrapHyphens bool) ([]rune, []int, []rune) {
	original := []rune(text)
	chars := make([]rune, 0, len(original))
	offsets := make([]int, 0, len(original))
	for i := 0; i < len(original); i++ {
		r := original[i]
		if r == '\u00ad' || unicode.IsSpace(r) {
			continue
		}
		if stripWrapHyphens && r == '-' {
			j := i + 1
			sawNewline := false
			for j < len(original) && unicode.IsSpace(original[j]) {
				if original[j] == '\n' || original[j] == '\r' {
					sawNewline = true
				}
				j++
			}
			if sawNewline && j < len(original) {
				i = j - 1
				continue
			}
		}
		if r >= 0xff01 && r <= 0xff5e {
			r -= 0xfee0
		}
		if expanded := expandLatinLigature(r); len(expanded) > 0 {
			for _, er := range expanded {
				chars = append(chars, er)
				offsets = append(offsets, i)
			}
			continue
		}
		chars = append(chars, r)
		offsets = append(offsets, i)
	}
	return chars, offsets, original
}

func findRuneSubslice(haystack, needle []rune) int {
	if len(needle) == 0 || len(needle) > len(haystack) {
		return -1
	}
	text := string(haystack)
	if at := strings.Index(text, string(needle)); at >= 0 {
		return utf8.RuneCountInString(text[:at])
	}
	return -1
}

// matchAnnotationQuote locates quote in target using exact or normalization-equivalent
// matching (whitespace, full-width ASCII, soft hyphens, Latin ligatures, and
// hyphenated PDF line breaks). It never silently accepts low-confidence fuzzy matches.
func matchAnnotationQuote(quote, target string) (quoteMatchResult, bool) {
	if quote == "" || target == "" {
		return quoteMatchResult{}, false
	}
	if idx := strings.Index(target, quote); idx >= 0 {
		start := utf16Length(target[:idx])
		end := start + utf16Length(quote)
		return quoteMatchResult{Matched: quote, UTF16Start: start, UTF16End: end, Exact: true}, true
	}
	trimmed := strings.TrimSpace(quote)
	if trimmed != "" && trimmed != quote {
		if idx := strings.Index(target, trimmed); idx >= 0 {
			start := utf16Length(target[:idx])
			end := start + utf16Length(trimmed)
			return quoteMatchResult{Matched: trimmed, UTF16Start: start, UTF16End: end, Exact: true}, true
		}
	}
	// First reuse recoveryCharacters for exact whitespace/full-width normalized matching.
	if recNeedle, _, _ := recoveryCharacters(trimmed); len(recNeedle) > 0 {
		recHaystack, recOffsets, recOriginal := recoveryCharacters(target)
		if pos := findRuneSubslice(recHaystack, recNeedle); pos >= 0 {
			origStart := recOffsets[pos]
			origEnd := recOffsets[pos+len(recNeedle)-1] + 1
			matched := string(recOriginal[origStart:origEnd])
			start := utf16Length(string(recOriginal[:origStart]))
			end := start + utf16Length(matched)
			return quoteMatchResult{Matched: matched, UTF16Start: start, UTF16End: end}, true
		}
	}
	for _, stripWrapHyphens := range []bool{false, true} {
		needle, _, _ := annotationMatchCharacters(trimmed, stripWrapHyphens)
		if len(needle) == 0 {
			return quoteMatchResult{}, false
		}
		haystack, offsets, original := annotationMatchCharacters(target, stripWrapHyphens)
		pos := findRuneSubslice(haystack, needle)
		if pos < 0 {
			continue
		}
		origStart := offsets[pos]
		origEnd := offsets[pos+len(needle)-1] + 1
		matched := string(original[origStart:origEnd])
		start := utf16Length(string(original[:origStart]))
		end := start + utf16Length(matched)
		return quoteMatchResult{
			Matched:    matched,
			UTF16Start: start,
			UTF16End:   end,
		}, true
	}
	return quoteMatchResult{}, false
}

type annotationCandidateSnippet struct {
	BlockID string  `json:"blockId,omitempty"`
	Page    int     `json:"page,omitempty"`
	Href    string  `json:"href,omitempty"`
	Excerpt string  `json:"excerpt"`
	score   float64 `json:"-"`
}

func closestAnnotationSnippets(ctx context.Context, quote string, candidates []annotationCandidateSnippet) []annotationCandidateSnippet {
	scored := make([]annotationCandidateSnippet, 0, len(candidates))
	for _, c := range candidates {
		if strings.TrimSpace(c.Excerpt) == "" {
			continue
		}
		score := 0.0
		if matched := matchRecoveryQuote(ctx, quote, c.Excerpt); matched != "" {
			score = 0.5 + 0.5*recoverySimilarity(ctx, quote, matched)
		} else {
			score = recoverySimilarity(ctx, quote, documentExcerpt(c.Excerpt, 600))
		}
		c.score = score
		c.Excerpt = documentExcerpt(strings.Join(strings.Fields(c.Excerpt), " "), 320)
		scored = append(scored, c)
	}
	sort.SliceStable(scored, func(i, j int) bool { return scored[i].score > scored[j].score })
	if len(scored) > 3 {
		scored = scored[:3]
	}
	return scored
}

func annotationSide(location json.RawMessage) string {
	var parsed struct {
		Translation json.RawMessage `json:"translation"`
	}
	if json.Unmarshal(location, &parsed) == nil && len(parsed.Translation) > 0 && string(parsed.Translation) != "null" {
		return "translation"
	}
	return "source"
}

func annotationLocationSummary(location json.RawMessage) (docType string, page int, href, blockID string) {
	var parsed struct {
		Type          string `json:"type"`
		Page          int    `json:"page"`
		Href          string `json:"href"`
		BlockID       string `json:"blockId"`
		SourceAnchors []struct {
			BlockID string `json:"blockId"`
		} `json:"sourceAnchors"`
		Translation *struct {
			BlockID string `json:"blockId"`
		} `json:"translation"`
	}
	_ = json.Unmarshal(location, &parsed)
	docType, page, href, blockID = parsed.Type, parsed.Page, parsed.Href, parsed.BlockID
	if blockID == "" && parsed.Translation != nil {
		blockID = parsed.Translation.BlockID
	}
	if blockID == "" && len(parsed.SourceAnchors) > 0 {
		blockID = parsed.SourceAnchors[0].BlockID
	}
	return docType, page, href, blockID
}

func summarizeAnnotationForAgent(a Annotation) map[string]any {
	docType, page, href, blockID := annotationLocationSummary(a.Location)
	item := map[string]any{
		"annotationId": a.ID,
		"kind":         a.Kind,
		"side":         annotationSide(a.Location),
		"quote":        a.Quote,
		"note":         a.Note,
		"color":        a.Color,
		"createdAt":    a.CreatedAt,
	}
	if docType == "pdf" && page > 0 {
		item["page"] = page
	}
	if docType == "epub" && href != "" {
		item["href"] = href
	}
	if blockID != "" {
		item["blockId"] = blockID
	}
	if a.Resolved {
		item["resolved"] = true
	}
	if len(a.Tags) > 0 {
		item["tags"] = a.Tags
	}
	return item
}

func (a *documentAgent) annotationUndoSession() string {
	if a.ctx != nil {
		if session, ok := a.ctx.Value(annotationUndoSessionKey{}).(string); ok {
			return session
		}
	}
	if a.sessionID != "" {
		s := "agent:" + a.sessionID
		if len(s) > 128 {
			return s[:128]
		}
		return s
	}
	return "agent"
}

func (a *documentAgent) logAnnotationWrite(ctx context.Context, tool, kind, outcome, reason string) {
	if a.server == nil {
		return
	}
	level := slog.LevelInfo
	if outcome == "failed" {
		level = slog.LevelError
	} else if outcome == "rejected" {
		level = slog.LevelWarn
	}
	a.server.diagnosticEvent(level, "agent.annotation.write",
		"requestId", requestID(ctx),
		"documentId", a.corpus.DocumentID,
		"tool", tool,
		"kind", kind,
		"outcome", outcome,
		"reasonCode", reason,
	)
}

func (a *documentAgent) listAnnotationsTool(ctx context.Context, args json.RawMessage, activity func(string) error) (map[string]any, error) {
	var q struct {
		Kind  string `json:"kind"`
		Page  int    `json:"page"`
		Href  string `json:"href"`
		Limit int    `json:"limit"`
	}
	if strictToolArguments(args, &q) != nil {
		return map[string]any{"error": "invalid_arguments", "message": "Invalid list_annotations arguments. Allowed fields: kind, page, href, limit."}, nil
	}
	if q.Kind != "" && q.Kind != "highlight" && q.Kind != "underline" && q.Kind != "note" && q.Kind != "question" && q.Kind != "bookmark" {
		return map[string]any{"error": "invalid_arguments", "message": "Invalid kind. Must be one of: highlight, underline, note, question, bookmark."}, nil
	}
	if q.Page < 0 || q.Limit < 0 || q.Limit > 100 {
		return map[string]any{"error": "invalid_arguments", "message": "Invalid page or limit."}, nil
	}
	if err := activity("正在查看当前文档已有批注"); err != nil {
		return nil, err
	}
	rawItems, err := a.server.Store.documentAnnotations(ctx, a.corpus.DocumentID)
	if err != nil {
		return nil, generationError(ErrorSave, "无法读取批注")
	}
	limit := q.Limit
	if limit == 0 {
		limit = 50
	}
	items := make([]any, 0, len(rawItems))
	total := 0
	for _, raw := range rawItems {
		var ann Annotation
		if json.Unmarshal(raw, &ann) != nil {
			continue
		}
		if q.Kind != "" && ann.Kind != q.Kind {
			continue
		}
		_, page, href, _ := annotationLocationSummary(ann.Location)
		if q.Page > 0 && page != q.Page {
			continue
		}
		if q.Href != "" && strings.Split(href, "#")[0] != strings.Split(q.Href, "#")[0] {
			continue
		}
		total++
		if len(items) < limit {
			items = append(items, summarizeAnnotationForAgent(ann))
		}
	}
	return map[string]any{
		"items":     items,
		"total":     total,
		"truncated": total > len(items),
	}, nil
}

type createAnnotationRequest struct {
	Kind    string          `json:"kind"`
	Page    int             `json:"page"`
	Href    string          `json:"href"`
	BlockID string          `json:"blockId"`
	Side    string          `json:"side"`
	Quote   string          `json:"quote"`
	Note    string          `json:"note"`
	Comment string          `json:"comment"`
	Color   string          `json:"color"`
	Tags    json.RawMessage `json:"tags"`
}

func (a *documentAgent) createAnnotationTool(ctx context.Context, args json.RawMessage, activity func(string) error) (map[string]any, error) {
	var q createAnnotationRequest
	if strictToolArgumentsWithin(args, &q, annotationToolArgumentMaxBytes) != nil {
		a.logAnnotationWrite(ctx, "create_annotation", "", "rejected", "invalid_arguments")
		return map[string]any{"error": "invalid_arguments", "message": "Invalid create_annotation arguments. Check the schema fields and types."}, nil
	}
	if q.Kind != "highlight" && q.Kind != "underline" && q.Kind != "note" && q.Kind != "question" && q.Kind != "bookmark" {
		a.logAnnotationWrite(ctx, "create_annotation", "unrecognized", "rejected", "invalid_kind")
		return map[string]any{"error": "invalid_arguments", "message": "Invalid kind. Must be one of: highlight, underline, note, question, bookmark."}, nil
	}
	side := strings.TrimSpace(q.Side)
	if side == "" {
		side = "source"
	}
	if side != "source" && side != "translation" {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", "invalid_side")
		return map[string]any{"error": "invalid_arguments", "message": "Invalid side. Must be 'source' or 'translation'."}, nil
	}
	q.Side = side
	if strings.TrimSpace(q.Comment) != "" {
		if strings.TrimSpace(q.Note) != "" {
			a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", "duplicate_note_fields")
			return map[string]any{"error": "invalid_arguments", "message": "Provide either note or comment."}, nil
		}
		q.Note = q.Comment
	}
	color := strings.TrimSpace(q.Color)
	if color == "" {
		color = defaultAnnotationColor
	}
	if !colorPattern.MatchString(color) {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", "invalid_color")
		return map[string]any{"error": "invalid_arguments", "message": "Invalid color. Expected #rrggbb (e.g. #e6b94c, #6cc58c, #5b9fe8, #e8746b)."}, nil
	}
	if utf8.RuneCountInString(q.Note) > annotationNoteMaxRunes {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", "note_too_long")
		return map[string]any{"error": "invalid_arguments", "message": fmt.Sprintf("Note exceeds maximum length of %d characters.", annotationNoteMaxRunes)}, nil
	}
	if utf8.RuneCountInString(q.Quote) > annotationQuoteMaxRunes {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", "quote_too_long")
		return map[string]any{"error": "invalid_arguments", "message": fmt.Sprintf("Quote exceeds maximum length of %d characters.", annotationQuoteMaxRunes)}, nil
	}
	if (q.Kind == "note" || q.Kind == "question") && strings.TrimSpace(q.Note) == "" {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", "missing_note")
		return map[string]any{"error": "invalid_arguments", "message": fmt.Sprintf("Annotations of kind %q require non-empty note content.", q.Kind)}, nil
	}
	var tags []string
	if len(q.Tags) > 0 && string(q.Tags) != "null" {
		var err error
		tags, err = normalizeTags(q.Tags)
		if err != nil || len(tags) > 10 {
			a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", "invalid_tags")
			return map[string]any{"error": "invalid_arguments", "message": "Tags must contain at most 10 items, each 1-40 characters."}, nil
		}
	}

	doc, err := a.server.Store.Document(a.corpus.DocumentID)
	if err != nil || doc.DeletedAt != "" {
		return nil, generationError(ErrorCanceled, "文档已不可用")
	}

	var location json.RawMessage
	var resolvedQuote string
	var errResp map[string]any
	anchorRequest := q
	if q.Kind == "bookmark" && strings.TrimSpace(q.Quote) != "" {
		anchorRequest.Kind = "highlight"
	}
	if doc.Type == "pdf" {
		location, resolvedQuote, errResp = a.resolvePDFAnnotation(ctx, doc, anchorRequest)
	} else {
		location, resolvedQuote, errResp = a.resolveEPUBAnnotation(ctx, doc, anchorRequest)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if errResp != nil {
		reason, _ := errResp["error"].(string)
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", reason)
		return errResp, nil
	}
	if !validLocation(location, doc.Type) {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "rejected", "invalid_location")
		return map[string]any{"error": "invalid_location", "message": "Resolved annotation location failed validation."}, nil
	}

	_, page, href, _ := annotationLocationSummary(location)
	notice := "正在写入批注"
	if doc.Type == "pdf" && page > 0 {
		notice = fmt.Sprintf("正在写入批注 · 第 %d 页", page)
	} else if doc.Type == "epub" && href != "" {
		notice = "正在写入批注 · " + documentActivityLabel(href)
	}
	if err := activity(notice); err != nil {
		return nil, err
	}

	candidate := Annotation{
		ID:         id(),
		DocumentID: doc.ID,
		Kind:       q.Kind,
		Location:   location,
		Quote:      resolvedQuote,
		Note:       strings.TrimSpace(q.Note),
		Color:      color,
		CreatedAt:  now(),
		Tags:       tags,
	}

	a.server.annotationMu.Lock()
	defer a.server.annotationMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	if existing, ok := a.findDuplicateAnnotationLocked(ctx, doc.ID, candidate); ok {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "duplicate", "")
		return map[string]any{
			"status":       "already_exists",
			"duplicate":    true,
			"annotationId": existing.ID,
			"annotation":   summarizeAnnotationForAgent(existing),
		}, nil
	}

	before, err := annotationSnapshot(a.server.Store.DB, doc.ID)
	if err != nil {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "failed", "snapshot_before")
		return nil, generationError(ErrorSave, "无法读取批注")
	}
	saved, err := a.server.Store.saveAnnotation(candidate)
	if err != nil {
		a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "failed", "save_annotation")
		return nil, generationError(ErrorSave, "批注保存失败")
	}
	if after, err := annotationSnapshot(a.server.Store.DB, doc.ID); err == nil {
		a.server.recordAnnotationChangeLocked(a.annotationUndoSession(), doc.ID, before, after)
	}
	a.server.publishAnnotationChange(doc.ID)
	a.logAnnotationWrite(ctx, "create_annotation", q.Kind, "created", "")

	out := map[string]any{
		"status":       "created",
		"duplicate":    false,
		"annotationId": saved.ID,
		"annotation":   summarizeAnnotationForAgent(saved.Annotation),
	}
	if len(saved.ReplacedIDs) > 0 {
		out["replacedIds"] = saved.ReplacedIDs
	}
	return out, nil
}

func (a *documentAgent) findDuplicateAnnotationLocked(ctx context.Context, documentID string, incoming Annotation) (Annotation, bool) {
	rows, err := a.server.Store.documentAnnotations(ctx, documentID)
	if err != nil {
		return Annotation{}, false
	}
	inType, inPage, inHref, inBlock := annotationLocationSummary(incoming.Location)
	inSide := annotationSide(incoming.Location)
	inQuote := recoveryNormalize(incoming.Quote)
	inNote := strings.TrimSpace(incoming.Note)
	for _, raw := range rows {
		var old Annotation
		if json.Unmarshal(raw, &old) != nil {
			continue
		}
		if old.Kind != incoming.Kind {
			continue
		}
		if annotationSide(old.Location) != inSide {
			continue
		}
		oldType, oldPage, oldHref, oldBlock := annotationLocationSummary(old.Location)
		if oldType != inType {
			continue
		}
		if inType == "pdf" && oldPage != inPage {
			continue
		}
		if inType == "epub" && strings.Split(oldHref, "#")[0] != strings.Split(inHref, "#")[0] {
			continue
		}
		if inBlock != "" && oldBlock != "" && oldBlock != inBlock {
			continue
		}
		if recoveryNormalize(old.Quote) != inQuote {
			continue
		}
		if strings.TrimSpace(old.Note) != inNote {
			continue
		}
		return old, true
	}
	return Annotation{}, false
}

func sameBounds(a, b pdfPageBounds) bool {
	const eps = 1e-4
	return math.Abs(a.X-b.X) <= eps && math.Abs(a.Y-b.Y) <= eps && math.Abs(a.Width-b.Width) <= eps && math.Abs(a.Height-b.Height) <= eps
}

// resolvePDFBlockFilter maps either a layout block ID (e.g. "p1-b2") or a corpus
// passage ID returned by search_document/read_passage to matching layout blocks.
func (a *documentAgent) resolvePDFBlockFilter(layout layoutManifest, blockID string) ([]PDFBlock, int, bool) {
	if blockID == "" {
		return nil, 0, false
	}
	for _, b := range layout.Blocks {
		if b.ID == blockID {
			return []PDFBlock{b}, b.Page, true
		}
	}
	// Model may pass the corpus passage blockId returned by search_document/read_passage.
	for _, p := range a.corpus.Passages {
		if p.ID != blockID {
			continue
		}
		var loc struct {
			Type  string          `json:"type"`
			Page  int             `json:"page"`
			Rects []pdfPageBounds `json:"rects"`
		}
		if json.Unmarshal(p.Location, &loc) != nil || loc.Type != "pdf" || loc.Page < 1 {
			return nil, 0, false
		}
		matched := []PDFBlock{}
		for _, b := range layout.Blocks {
			if b.Page != loc.Page || isPDFPageDecoration(b) {
				continue
			}
			if len(loc.Rects) > 0 && sameBounds(b.Bounds, loc.Rects[0]) {
				matched = append(matched, b)
			}
		}
		if len(matched) == 0 {
			for _, b := range layout.Blocks {
				if b.Page == loc.Page && !isPDFPageDecoration(b) && strings.Contains(b.Text, p.Text) {
					matched = append(matched, b)
				}
			}
		}
		return matched, loc.Page, true
	}
	return nil, 0, false
}

func (a *documentAgent) resolvePDFAnnotation(ctx context.Context, doc Document, q createAnnotationRequest) (json.RawMessage, string, map[string]any) {
	if q.Page < 0 || (q.Page == 0 && q.BlockID == "") || q.Href != "" {
		return nil, "", map[string]any{"error": "invalid_arguments", "message": "PDF annotations require a 1-based page or a blockId returned by a reading tool."}
	}
	layout, layoutErr := a.server.readLayout(doc.ID)
	totalPages := a.corpus.Coverage.TotalUnits
	if layoutErr == nil && layout.Pages > 0 {
		totalPages = layout.Pages
	}
	if q.Page > 0 && totalPages > 0 && q.Page > totalPages {
		return nil, "", map[string]any{
			"error":   "invalid_page",
			"message": fmt.Sprintf("Page %d is out of range (document has %d pages).", q.Page, totalPages),
		}
	}

	if q.Kind == "bookmark" {
		page := q.Page
		var anchorBlock *PDFBlock
		if q.BlockID != "" {
			if layoutErr == nil {
				blocks, inferredPage, found := a.resolvePDFBlockFilter(layout, q.BlockID)
				if !found {
					return nil, "", map[string]any{"error": "block_not_found", "message": "blockId was not found in this document."}
				}
				if page > 0 && inferredPage > 0 && page != inferredPage {
					return nil, "", map[string]any{"error": "invalid_arguments", "message": fmt.Sprintf("blockId belongs to page %d, which conflicts with page=%d.", inferredPage, page)}
				}
				if page == 0 {
					page = inferredPage
				}
				if len(blocks) > 0 {
					anchorBlock = &blocks[0]
				}
			} else {
				found := false
				for _, p := range a.corpus.Passages {
					if p.ID != q.BlockID {
						continue
					}
					var loc struct {
						Type string `json:"type"`
						Page int    `json:"page"`
					}
					if json.Unmarshal(p.Location, &loc) == nil && loc.Type == "pdf" && loc.Page > 0 {
						if page > 0 && page != loc.Page {
							return nil, "", map[string]any{"error": "invalid_arguments", "message": fmt.Sprintf("blockId belongs to page %d, which conflicts with page=%d.", loc.Page, page)}
						}
						page = loc.Page
						found = true
						break
					}
				}
				if !found {
					return nil, "", map[string]any{"error": "block_not_found", "message": "blockId was not found in this document."}
				}
			}
		}
		if page <= 0 {
			return nil, "", map[string]any{"error": "invalid_arguments", "message": "PDF bookmark requires page (1-based) or blockId."}
		}
		loc := map[string]any{"type": "pdf", "page": page}
		if anchorBlock != nil {
			loc["x"], loc["y"] = anchorBlock.Bounds.X, anchorBlock.Bounds.Y
		}
		return json.RawMessage(jsonText(loc)), "", nil
	}

	if q.Side == "translation" {
		return a.resolvePDFTranslationAnnotation(ctx, doc, layout, layoutErr, q)
	}

	// Source-side PDF annotation.
	if layoutErr != nil || (q.Page > 0 && !parsedPage(&layout, q.Page)) {
		return a.resolvePDFCorpusFallbackAnnotation(ctx, doc, q)
	}

	var candidates []PDFBlock
	targetPage := q.Page
	if q.BlockID != "" {
		blocks, inferredPage, found := a.resolvePDFBlockFilter(layout, q.BlockID)
		if !found {
			return nil, "", map[string]any{
				"error":   "block_not_found",
				"message": "blockId was not found in this document. Call search_document or read_passage first.",
			}
		}
		if targetPage > 0 && inferredPage > 0 && targetPage != inferredPage {
			return nil, "", map[string]any{
				"error":   "invalid_arguments",
				"message": fmt.Sprintf("blockId belongs to page %d, which conflicts with page=%d.", inferredPage, targetPage),
			}
		}
		if targetPage == 0 {
			targetPage = inferredPage
		}
		if targetPage > 0 && !parsedPage(&layout, targetPage) {
			return a.resolvePDFCorpusFallbackAnnotation(ctx, doc, q)
		}
		candidates = blocks
		// If blockId explicitly targets an image block and quote is empty, create a figure note.
		if len(candidates) == 1 && candidates[0].Image != "" && (q.Kind == "note" || q.Kind == "question") && strings.TrimSpace(q.Quote) == "" {
			b := candidates[0]
			caption := strings.TrimSpace(b.Caption)
			if caption == "" {
				caption = strings.TrimSpace(b.Text)
			}
			loc := map[string]any{"type": "pdf", "page": b.Page, "rects": []pdfPageBounds{b.Bounds}}
			if caption != "" {
				loc["quote"] = caption
			}
			return json.RawMessage(jsonText(loc)), caption, nil
		}
	} else {
		for _, b := range layout.Blocks {
			if isPDFPageDecoration(b) {
				continue
			}
			if targetPage > 0 && b.Page != targetPage {
				continue
			}
			candidates = append(candidates, b)
		}
	}

	quote := strings.TrimSpace(q.Quote)
	if quote == "" {
		return nil, "", map[string]any{
			"error":   "invalid_arguments",
			"message": "Non-bookmark annotations require a non-empty quote copied from the document text (or an image blockId).",
		}
	}

	type pdfBlockHit struct {
		block PDFBlock
		match quoteMatchResult
		image bool
	}
	hits := []pdfBlockHit{}
	for _, b := range candidates {
		if b.Image != "" {
			target := b.Caption
			if strings.TrimSpace(target) == "" {
				target = b.Text
			}
			if m, ok := matchAnnotationQuote(quote, target); ok && (q.Kind == "note" || q.Kind == "question") {
				hits = append(hits, pdfBlockHit{block: b, match: m, image: true})
			}
			continue
		}
		if m, ok := matchAnnotationQuote(quote, b.Text); ok {
			hits = append(hits, pdfBlockHit{block: b, match: m})
		}
	}
	if len(hits) > 1 {
		exact := make([]pdfBlockHit, 0, len(hits))
		for _, h := range hits {
			if h.match.Exact {
				exact = append(exact, h)
			}
		}
		if len(exact) == 1 {
			hits = exact
		}
	}
	if len(hits) == 1 {
		h := hits[0]
		if h.image {
			loc := map[string]any{
				"type":  "pdf",
				"page":  h.block.Page,
				"rects": []pdfPageBounds{h.block.Bounds},
				"quote": h.match.Matched,
			}
			return json.RawMessage(jsonText(loc)), h.match.Matched, nil
		}
		anchor := pdfSourceAnchor{
			BlockID: h.block.ID,
			Source:  h.match.Matched,
			Page:    h.block.Page,
			Bounds:  h.block.Bounds,
			Start:   h.match.UTF16Start,
			End:     h.match.UTF16End,
			Text:    h.block.Text,
		}
		rects, ok := a.annotationPDFRects(ctx, doc, []pdfSourceAnchor{anchor}, []PDFBlock{h.block})
		if !ok {
			return nil, "", missingPDFAnnotationGeometry(h.block.Page, h.block.ID, h.block.Text)
		}
		loc := map[string]any{
			"type":          "pdf",
			"page":          h.block.Page,
			"x":             rects[0].X,
			"y":             rects[0].Y,
			"rects":         rects,
			"quote":         h.match.Matched,
			"sourceAnchors": []pdfSourceAnchor{anchor},
		}
		return json.RawMessage(jsonText(loc)), h.match.Matched, nil
	}
	if len(hits) > 1 {
		matches := make([]map[string]any, 0, min(len(hits), 5))
		for i := 0; i < len(hits) && i < 5; i++ {
			matches = append(matches, map[string]any{
				"blockId": hits[i].block.ID,
				"page":    hits[i].block.Page,
				"excerpt": documentExcerpt(strings.Join(strings.Fields(hits[i].block.Text), " "), 240),
			})
		}
		return nil, "", map[string]any{
			"error":   "ambiguous_quote",
			"message": "Quote matched multiple blocks. Provide page and a longer quote, or specify blockId from the matches below.",
			"matches": matches,
		}
	}

	// Check consecutive text blocks on the same page for multi-paragraph quotes.
	if anchors, joinedQuote, ok := matchMultiBlockPDFQuote(candidates, quote); ok {
		first := anchors[0]
		rects, ok := a.annotationPDFRects(ctx, doc, anchors, candidates)
		if !ok {
			return nil, "", missingPDFAnnotationGeometry(first.Page, first.BlockID, first.Text)
		}
		loc := map[string]any{
			"type":          "pdf",
			"page":          first.Page,
			"x":             rects[0].X,
			"y":             rects[0].Y,
			"rects":         rects,
			"quote":         joinedQuote,
			"sourceAnchors": anchors,
		}
		return json.RawMessage(jsonText(loc)), joinedQuote, nil
	}

	snippets := make([]annotationCandidateSnippet, 0, len(candidates))
	for _, b := range candidates {
		text := b.Text
		if b.Image != "" && strings.TrimSpace(b.Caption) != "" {
			text = b.Caption
		}
		snippets = append(snippets, annotationCandidateSnippet{BlockID: b.ID, Page: b.Page, Excerpt: text})
	}
	resp := map[string]any{
		"error":          "quote_not_found",
		"message":        "Could not find an exact match for quote in the target PDF text. Re-read the page with read_passage and copy the exact substring from the original text.",
		"closestMatches": closestAnnotationSnippets(ctx, quote, snippets),
	}
	if targetPage > 0 {
		resp["page"] = targetPage
	}
	return nil, "", resp
}

func matchMultiBlockPDFQuote(candidates []PDFBlock, quote string) ([]pdfSourceAnchor, string, bool) {
	// Group consecutive non-image text blocks by page.
	for i := 0; i < len(candidates); i++ {
		if candidates[i].Image != "" || strings.TrimSpace(candidates[i].Text) == "" {
			continue
		}
		page := candidates[i].Page
		var combined strings.Builder
		type span struct {
			block     PDFBlock
			utf16From int
			utf16To   int
		}
		spans := []span{}
		for j := i; j < len(candidates) && len(spans) < 4; j++ {
			b := candidates[j]
			if b.Page != page || b.Image != "" || strings.TrimSpace(b.Text) == "" {
				break
			}
			if combined.Len() > 0 {
				combined.WriteByte(' ')
			}
			from := utf16Length(combined.String())
			combined.WriteString(b.Text)
			to := utf16Length(combined.String())
			spans = append(spans, span{block: b, utf16From: from, utf16To: to})
			if len(spans) < 2 {
				continue
			}
			m, ok := matchAnnotationQuote(quote, combined.String())
			if !ok {
				continue
			}
			anchors := []pdfSourceAnchor{}
			parts := []string{}
			for _, sp := range spans {
				if m.UTF16End <= sp.utf16From || m.UTF16Start >= sp.utf16To {
					continue
				}
				localStart := max(0, m.UTF16Start-sp.utf16From)
				localEnd := min(sp.utf16To-sp.utf16From, m.UTF16End-sp.utf16From)
				slice, ok := textMarkSlice(sp.block.Text, localStart, localEnd)
				if !ok || strings.TrimSpace(slice) == "" {
					continue
				}
				anchors = append(anchors, pdfSourceAnchor{
					BlockID: sp.block.ID,
					Source:  slice,
					Page:    sp.block.Page,
					Bounds:  sp.block.Bounds,
					Start:   localStart,
					End:     localEnd,
					Text:    sp.block.Text,
				})
				parts = append(parts, slice)
			}
			if len(anchors) >= 2 {
				return anchors, strings.Join(parts, " "), true
			}
		}
	}
	return nil, "", false
}

func (a *documentAgent) resolvePDFCorpusFallbackAnnotation(ctx context.Context, doc Document, q createAnnotationRequest) (json.RawMessage, string, map[string]any) {
	quote := strings.TrimSpace(q.Quote)
	if quote == "" {
		return nil, "", map[string]any{"error": "invalid_arguments", "message": "Non-bookmark annotations require a non-empty quote."}
	}
	type hit struct {
		passage documentPassage
		page    int
		rects   []pdfPageBounds
		match   quoteMatchResult
	}
	hits := []hit{}
	snippets := []annotationCandidateSnippet{}
	for _, p := range a.corpus.Passages {
		var loc struct {
			Type  string          `json:"type"`
			Page  int             `json:"page"`
			Rects []pdfPageBounds `json:"rects"`
		}
		if json.Unmarshal(p.Location, &loc) != nil || loc.Type != "pdf" || loc.Page < 1 {
			continue
		}
		if q.Page > 0 && loc.Page != q.Page {
			continue
		}
		if q.BlockID != "" && p.ID != q.BlockID {
			continue
		}
		snippets = append(snippets, annotationCandidateSnippet{BlockID: p.ID, Page: loc.Page, Excerpt: p.Text})
		if m, ok := matchAnnotationQuote(quote, p.Text); ok {
			hits = append(hits, hit{passage: p, page: loc.Page, rects: loc.Rects, match: m})
		}
	}
	if len(hits) == 0 {
		return nil, "", map[string]any{
			"error":          "quote_not_found",
			"message":        "Could not find an exact match for quote on the target PDF page. Re-read with read_passage and copy the exact text.",
			"closestMatches": closestAnnotationSnippets(ctx, quote, snippets),
		}
	}
	if len(hits) > 1 {
		matches := make([]map[string]any, 0, min(len(hits), 5))
		for i := 0; i < len(hits) && i < 5; i++ {
			matches = append(matches, map[string]any{"blockId": hits[i].passage.ID, "page": hits[i].page, "excerpt": documentExcerpt(hits[i].passage.Text, 240)})
		}
		return nil, "", map[string]any{
			"error":   "ambiguous_quote",
			"message": "Quote matched multiple passages. Specify page or blockId and a more specific quote.",
			"matches": matches,
		}
	}
	h := hits[0]
	bounds := pdfPageBounds{Width: 1, Height: 1}
	if len(h.rects) > 0 {
		bounds = h.rects[0]
	}
	anchor := pdfSourceAnchor{Page: h.page, Source: h.match.Matched, Bounds: bounds}
	rects, ok := a.annotationPDFRects(ctx, doc, []pdfSourceAnchor{anchor}, nil)
	if !ok {
		return nil, "", missingPDFAnnotationGeometry(h.page, h.passage.ID, h.passage.Text)
	}
	loc := map[string]any{"type": "pdf", "page": h.page, "quote": h.match.Matched, "rects": rects, "x": rects[0].X, "y": rects[0].Y}
	return json.RawMessage(jsonText(loc)), h.match.Matched, nil
}

func buildTranslationMarkRange(t TranslationBlock, match quoteMatchResult, epubLoc *EPUBReadingLocation) (translationMarkRange, bool) {
	var targetBuilder strings.Builder
	type sentSpan struct {
		index int
		from  int
		to    int
	}
	spans := make([]sentSpan, 0, len(t.Sentences))
	for i, s := range t.Sentences {
		from := utf16Length(targetBuilder.String())
		targetBuilder.WriteString(s.Target)
		to := utf16Length(targetBuilder.String())
		spans = append(spans, sentSpan{index: i, from: from, to: to})
	}
	targetText := targetBuilder.String()
	indexes := []int{}
	var sourceBuilder, sentTargetBuilder strings.Builder
	for _, sp := range spans {
		if match.UTF16End <= sp.from || match.UTF16Start >= sp.to {
			continue
		}
		indexes = append(indexes, sp.index)
		sourceBuilder.WriteString(recoverySentenceSource(t.Sentences[sp.index]))
		sentTargetBuilder.WriteString(t.Sentences[sp.index].Target)
	}
	if len(indexes) == 0 {
		return translationMarkRange{}, false
	}
	part := translationMarkRange{
		BlockID:         t.BlockID,
		SourceHash:      t.SourceHash,
		SentenceIndexes: indexes,
		Start:           match.UTF16Start,
		End:             match.UTF16End,
		Quote:           match.Matched,
		SourceText:      sourceBuilder.String(),
		TargetText:      targetText,
		RenderedText:    targetText,
		Recovered:       true,
		WholeSentence:   recoveryNormalize(match.Matched) == recoveryNormalize(sentTargetBuilder.String()),
		MatchedQuote:    match.Matched,
	}
	if epubLoc != nil {
		part.Location = json.RawMessage(jsonText(*epubLoc))
	}
	return part, true
}

func translationBlockTargetText(t TranslationBlock) string {
	var b strings.Builder
	for _, s := range t.Sentences {
		b.WriteString(s.Target)
	}
	return b.String()
}

func (a *documentAgent) resolvePDFTranslationAnnotation(ctx context.Context, doc Document, layout layoutManifest, layoutErr error, q createAnnotationRequest) (json.RawMessage, string, map[string]any) {
	if layoutErr != nil {
		return nil, "", map[string]any{"error": "translation_unavailable", "message": "PDF layout analysis is not ready, so translation-side anchoring is unavailable. Annotate the source side (side='source') instead."}
	}
	quote := strings.TrimSpace(q.Quote)
	if quote == "" {
		return nil, "", map[string]any{"error": "invalid_arguments", "message": "Non-bookmark translation annotations require a non-empty quote."}
	}
	translations, err := a.server.visibleTranslations(doc.ID, layout)
	if err != nil {
		return nil, "", map[string]any{"error": "translation_unavailable", "message": "Could not load translations for this document."}
	}
	blocksByID := map[string]PDFBlock{}
	for _, b := range layout.Blocks {
		blocksByID[b.ID] = b
	}
	allowedBlocks := map[string]bool{}
	targetPage := q.Page
	if q.BlockID != "" {
		blocks, inferredPage, found := a.resolvePDFBlockFilter(layout, q.BlockID)
		if !found {
			return nil, "", map[string]any{"error": "block_not_found", "message": "blockId was not found in this document."}
		}
		if targetPage > 0 && inferredPage > 0 && targetPage != inferredPage {
			return nil, "", map[string]any{"error": "invalid_arguments", "message": fmt.Sprintf("blockId belongs to page %d, which conflicts with page=%d.", inferredPage, targetPage)}
		}
		if targetPage == 0 {
			targetPage = inferredPage
		}
		for _, b := range blocks {
			allowedBlocks[b.ID] = true
		}
	}

	type hit struct {
		block PDFBlock
		tr    TranslationBlock
		match quoteMatchResult
	}
	hits := []hit{}
	snippets := []annotationCandidateSnippet{}
	completedCount := 0
	for _, t := range translations {
		if t.Status != "complete" || len(t.Sentences) == 0 {
			continue
		}
		b, ok := blocksByID[t.BlockID]
		if !ok || isPDFPageDecoration(b) {
			continue
		}
		if len(allowedBlocks) > 0 && !allowedBlocks[b.ID] {
			continue
		}
		if targetPage > 0 && b.Page != targetPage {
			continue
		}
		completedCount++
		targetText := translationBlockTargetText(t)
		snippets = append(snippets, annotationCandidateSnippet{BlockID: b.ID, Page: b.Page, Excerpt: targetText})
		if m, ok := matchAnnotationQuote(quote, targetText); ok {
			hits = append(hits, hit{block: b, tr: t, match: m})
		}
	}
	if completedCount == 0 {
		return nil, "", map[string]any{
			"error":   "translation_unavailable",
			"message": "No completed translation exists for the target page/block. Annotate the source side (side='source') instead.",
		}
	}
	if len(hits) == 0 {
		return nil, "", map[string]any{
			"error":          "quote_not_found",
			"message":        "Could not find an exact match for quote in the completed translation text.",
			"closestMatches": closestAnnotationSnippets(ctx, quote, snippets),
		}
	}
	if len(hits) > 1 {
		matches := make([]map[string]any, 0, min(len(hits), 5))
		for i := 0; i < len(hits) && i < 5; i++ {
			matches = append(matches, map[string]any{"blockId": hits[i].block.ID, "page": hits[i].block.Page, "excerpt": documentExcerpt(translationBlockTargetText(hits[i].tr), 240)})
		}
		return nil, "", map[string]any{
			"error":   "ambiguous_quote",
			"message": "Translation quote matched multiple blocks. Specify page or blockId and a more specific quote.",
			"matches": matches,
		}
	}
	h := hits[0]
	part, ok := buildTranslationMarkRange(h.tr, h.match, nil)
	if !ok {
		return nil, "", map[string]any{"error": "quote_not_found", "message": "Could not align quote to a translated sentence."}
	}
	mark := translationMark{translationMarkRange: part, Ranges: []translationMarkRange{part}}
	anchor := pdfSourceAnchor{BlockID: h.block.ID, Page: h.block.Page, Source: part.SourceText, Bounds: h.block.Bounds}
	rects, ok := a.annotationPDFRects(ctx, doc, []pdfSourceAnchor{anchor}, []PDFBlock{h.block})
	if !ok {
		return nil, "", missingPDFAnnotationGeometry(h.block.Page, h.block.ID, h.block.Text)
	}
	loc := map[string]any{
		"type":        "pdf",
		"page":        h.block.Page,
		"x":           rects[0].X,
		"y":           rects[0].Y,
		"rects":       rects,
		"quote":       h.match.Matched,
		"translation": mark,
	}
	return json.RawMessage(jsonText(loc)), h.match.Matched, nil
}

func (a *documentAgent) resolveEPUBBlockFilter(blocks epubTranslationDocument, blockID string) ([]EPUBReadingBlock, string, bool) {
	if blockID == "" {
		return nil, "", false
	}
	for _, b := range blocks {
		if b.ID == blockID {
			return []EPUBReadingBlock{b}, b.Location.Href, true
		}
	}
	for _, p := range a.corpus.Passages {
		if p.ID != blockID {
			continue
		}
		var loc EPUBReadingLocation
		if json.Unmarshal(p.Location, &loc) != nil || loc.Type != "epub" || loc.Href == "" {
			return nil, "", false
		}
		matched := []EPUBReadingBlock{}
		for _, b := range blocks {
			if loc.BlockID != "" && b.ID == loc.BlockID {
				matched = append(matched, b)
			}
		}
		if len(matched) == 0 {
			for _, b := range blocks {
				if strings.Split(b.Location.Href, "#")[0] == strings.Split(loc.Href, "#")[0] && strings.Contains(b.Text, p.Text) {
					matched = append(matched, b)
				}
			}
		}
		return matched, loc.Href, true
	}
	return nil, "", false
}

func (a *documentAgent) resolveEPUBAnnotation(ctx context.Context, doc Document, q createAnnotationRequest) (json.RawMessage, string, map[string]any) {
	if q.Page != 0 || (q.Href == "" && q.BlockID == "") {
		return nil, "", map[string]any{"error": "invalid_arguments", "message": "EPUB annotations require href (a chapter path) or blockId from a reading tool."}
	}
	blocks, err := a.server.readEPUBBlocks(doc.ID)
	if err != nil {
		return nil, "", map[string]any{"error": "epub_blocks_unavailable", "message": "EPUB chapter blocks are not available for anchoring."}
	}

	targetHref := strings.Split(strings.TrimSpace(q.Href), "#")[0]
	var candidates []EPUBReadingBlock
	if q.BlockID != "" {
		matched, inferredHref, found := a.resolveEPUBBlockFilter(blocks, q.BlockID)
		if !found {
			return nil, "", map[string]any{"error": "block_not_found", "message": "blockId was not found in this EPUB."}
		}
		inferredBase := strings.Split(inferredHref, "#")[0]
		if targetHref != "" && inferredBase != "" && targetHref != inferredBase {
			return nil, "", map[string]any{"error": "invalid_arguments", "message": fmt.Sprintf("blockId belongs to chapter %q, which conflicts with href=%q.", inferredBase, targetHref)}
		}
		if targetHref == "" {
			targetHref = inferredBase
		}
		candidates = matched
	} else {
		for _, b := range blocks {
			if targetHref != "" && strings.Split(b.Location.Href, "#")[0] != targetHref {
				continue
			}
			candidates = append(candidates, b)
		}
	}

	if q.Kind == "bookmark" {
		if targetHref == "" && len(candidates) > 0 {
			targetHref = candidates[0].Location.Href
		}
		if targetHref == "" {
			return nil, "", map[string]any{"error": "invalid_arguments", "message": "EPUB bookmark requires href (chapter path from get_outline/read_passage) or blockId."}
		}
		if len(candidates) == 0 {
			return nil, "", map[string]any{"error": "chapter_not_found", "message": "Use a chapter path or blockId returned by a reading tool."}
		}
		if q.BlockID != "" {
			if len(candidates) != 1 {
				return nil, "", map[string]any{"error": "ambiguous_block", "message": "The passage matches multiple paragraphs. Provide the stable blockId for one paragraph."}
			}
			block := candidates[0]
			location := EPUBReadingLocation{
				Type: "epub", Href: block.Location.Href, BlockID: block.ID,
				Start: block.Location.Start, End: block.Location.Start, Order: block.Location.Order,
			}
			return json.RawMessage(jsonText(location)), "", nil
		}
		loc := map[string]any{"type": "epub", "href": targetHref, "progression": 0}
		if candidates[0].Location.Order != nil {
			loc["order"] = candidates[0].Location.Order
		}
		return json.RawMessage(jsonText(loc)), strings.TrimSpace(q.Quote), nil
	}

	quote := strings.TrimSpace(q.Quote)
	if quote == "" {
		return nil, "", map[string]any{"error": "invalid_arguments", "message": "Non-bookmark EPUB annotations require a non-empty quote copied from the chapter text."}
	}

	if q.Side == "translation" {
		translations, err := a.server.visibleTranslations(doc.ID, blocks)
		if err != nil {
			return nil, "", map[string]any{"error": "translation_unavailable", "message": "Could not load EPUB translations."}
		}
		allowed := map[string]EPUBReadingBlock{}
		for _, b := range candidates {
			allowed[b.ID] = b
		}
		type hit struct {
			block EPUBReadingBlock
			tr    TranslationBlock
			match quoteMatchResult
		}
		hits := []hit{}
		snippets := []annotationCandidateSnippet{}
		completed := 0
		for _, t := range translations {
			if t.Status != "complete" || len(t.Sentences) == 0 {
				continue
			}
			b, ok := allowed[t.BlockID]
			if !ok {
				continue
			}
			completed++
			targetText := translationBlockTargetText(t)
			snippets = append(snippets, annotationCandidateSnippet{BlockID: b.ID, Href: b.Location.Href, Excerpt: targetText})
			if m, ok := matchAnnotationQuote(quote, targetText); ok {
				hits = append(hits, hit{block: b, tr: t, match: m})
			}
		}
		if completed == 0 {
			return nil, "", map[string]any{"error": "translation_unavailable", "message": "No completed EPUB translation exists for the target chapter/block."}
		}
		if len(hits) == 0 {
			return nil, "", map[string]any{"error": "quote_not_found", "message": "Could not find an exact match for quote in the completed EPUB translation.", "closestMatches": closestAnnotationSnippets(ctx, quote, snippets)}
		}
		if len(hits) > 1 {
			matches := make([]map[string]any, 0, min(len(hits), 5))
			for i := 0; i < len(hits) && i < 5; i++ {
				matches = append(matches, map[string]any{"blockId": hits[i].block.ID, "href": hits[i].block.Location.Href, "excerpt": documentExcerpt(translationBlockTargetText(hits[i].tr), 240)})
			}
			return nil, "", map[string]any{"error": "ambiguous_quote", "message": "Translation quote matched multiple EPUB blocks. Specify href or blockId.", "matches": matches}
		}
		h := hits[0]
		sourceLoc := h.block.Location
		part, ok := buildTranslationMarkRange(h.tr, h.match, &sourceLoc)
		if !ok {
			return nil, "", map[string]any{"error": "quote_not_found", "message": "Could not align quote to a translated EPUB sentence."}
		}
		mark := translationMark{translationMarkRange: part, Ranges: []translationMarkRange{part}}
		loc := map[string]any{
			"type":        "epub",
			"href":        h.block.Location.Href,
			"order":       h.block.Location.Order,
			"quote":       h.match.Matched,
			"translation": mark,
		}
		return json.RawMessage(jsonText(loc)), h.match.Matched, nil
	}

	type hit struct {
		block EPUBReadingBlock
		match quoteMatchResult
	}
	hits := []hit{}
	snippets := []annotationCandidateSnippet{}
	for _, b := range candidates {
		if b.Image != "" || strings.TrimSpace(b.Text) == "" {
			continue
		}
		snippets = append(snippets, annotationCandidateSnippet{BlockID: b.ID, Href: b.Location.Href, Excerpt: b.Text})
		if m, ok := matchAnnotationQuote(quote, b.Text); ok {
			hits = append(hits, hit{block: b, match: m})
		}
	}
	if len(hits) == 0 {
		return nil, "", map[string]any{
			"error":          "quote_not_found",
			"message":        "Could not find an exact match for quote in the target EPUB text. Re-read with read_passage and copy the exact text.",
			"closestMatches": closestAnnotationSnippets(ctx, quote, snippets),
		}
	}
	if len(hits) > 1 {
		matches := make([]map[string]any, 0, min(len(hits), 5))
		for i := 0; i < len(hits) && i < 5; i++ {
			matches = append(matches, map[string]any{"blockId": hits[i].block.ID, "href": hits[i].block.Location.Href, "excerpt": documentExcerpt(hits[i].block.Text, 240)})
		}
		return nil, "", map[string]any{
			"error":   "ambiguous_quote",
			"message": "Quote matched multiple EPUB paragraphs. Specify href or blockId and a longer quote.",
			"matches": matches,
		}
	}
	h := hits[0]
	loc := EPUBReadingLocation{
		Type:    "epub",
		Href:    h.block.Location.Href,
		Quote:   h.match.Matched,
		BlockID: h.block.ID,
		Start:   h.match.UTF16Start,
		End:     h.match.UTF16End,
		Order:   h.block.Location.Order,
	}
	return json.RawMessage(jsonText(loc)), h.match.Matched, nil
}

func (a *documentAgent) updateAnnotationTool(ctx context.Context, args json.RawMessage, activity func(string) error) (map[string]any, error) {
	var q struct {
		AnnotationID string          `json:"annotationId"`
		Note         *string         `json:"note"`
		Color        *string         `json:"color"`
		Resolved     *bool           `json:"resolved"`
		Tags         json.RawMessage `json:"tags"`
	}
	if strictToolArgumentsWithin(args, &q, annotationToolArgumentMaxBytes) != nil || strings.TrimSpace(q.AnnotationID) == "" {
		a.logAnnotationWrite(ctx, "update_annotation", "", "rejected", "invalid_arguments")
		return map[string]any{"error": "invalid_arguments", "message": "Invalid update_annotation arguments. Provide annotationId and at least one field to update (note, color, resolved, tags)."}, nil
	}
	if q.Color != nil && !colorPattern.MatchString(*q.Color) {
		a.logAnnotationWrite(ctx, "update_annotation", "", "rejected", "invalid_color")
		return map[string]any{"error": "invalid_arguments", "message": "Invalid color. Expected #rrggbb."}, nil
	}
	if q.Note != nil && utf8.RuneCountInString(*q.Note) > annotationNoteMaxRunes {
		a.logAnnotationWrite(ctx, "update_annotation", "", "rejected", "note_too_long")
		return map[string]any{"error": "invalid_arguments", "message": fmt.Sprintf("Note exceeds maximum length of %d characters.", annotationNoteMaxRunes)}, nil
	}
	var tags *string
	if len(q.Tags) > 0 && string(q.Tags) != "null" {
		normalized, err := normalizeTags(q.Tags)
		if err != nil || len(normalized) > 10 {
			a.logAnnotationWrite(ctx, "update_annotation", "", "rejected", "invalid_tags")
			return map[string]any{"error": "invalid_arguments", "message": "Tags must contain at most 10 items, each 1-40 characters."}, nil
		}
		b, _ := json.Marshal(normalized)
		text := string(b)
		tags = &text
	}
	if q.Note == nil && q.Color == nil && q.Resolved == nil && tags == nil {
		a.logAnnotationWrite(ctx, "update_annotation", "", "rejected", "missing_fields")
		return map[string]any{"error": "invalid_arguments", "message": "Provide at least one field to update: note, color, resolved, or tags."}, nil
	}
	if err := activity("正在更新批注"); err != nil {
		return nil, err
	}

	documentID := a.corpus.DocumentID
	a.server.annotationMu.Lock()
	defer a.server.annotationMu.Unlock()

	before, err := annotationSnapshot(a.server.Store.DB, documentID)
	if err != nil {
		a.logAnnotationWrite(ctx, "update_annotation", "", "failed", "snapshot_before")
		return nil, generationError(ErrorSave, "无法读取批注")
	}
	body, err := a.server.Store.patchAnnotation(ctx, documentID, q.AnnotationID, q.Note, q.Color, nil, q.Resolved, tags)
	if errors.Is(err, sql.ErrNoRows) {
		a.logAnnotationWrite(ctx, "update_annotation", "", "rejected", "annotation_not_found")
		return map[string]any{"error": "annotation_not_found", "message": "Annotation ID was not found on the current document. Call list_annotations to inspect existing annotation IDs."}, nil
	}
	if err != nil {
		a.logAnnotationWrite(ctx, "update_annotation", "", "failed", "update_annotation")
		return nil, generationError(ErrorSave, "批注更新失败")
	}
	if after, err := annotationSnapshot(a.server.Store.DB, documentID); err == nil {
		a.server.recordAnnotationChangeLocked(a.annotationUndoSession(), documentID, before, after)
	}
	a.server.publishAnnotationChange(documentID)
	var updated Annotation
	_ = json.Unmarshal([]byte(body), &updated)
	a.logAnnotationWrite(ctx, "update_annotation", updated.Kind, "updated", "")
	return map[string]any{
		"status":       "updated",
		"annotationId": updated.ID,
		"annotation":   summarizeAnnotationForAgent(updated),
	}, nil
}

func (a *documentAgent) deleteAnnotationTool(ctx context.Context, args json.RawMessage, activity func(string) error) (map[string]any, error) {
	var q struct {
		AnnotationID string `json:"annotationId"`
	}
	if strictToolArguments(args, &q) != nil || strings.TrimSpace(q.AnnotationID) == "" {
		a.logAnnotationWrite(ctx, "delete_annotation", "", "rejected", "invalid_arguments")
		return map[string]any{"error": "invalid_arguments", "message": "Invalid delete_annotation arguments. Provide annotationId."}, nil
	}
	if err := activity("正在删除批注"); err != nil {
		return nil, err
	}

	documentID := a.corpus.DocumentID
	a.server.annotationMu.Lock()
	defer a.server.annotationMu.Unlock()

	before, err := annotationSnapshot(a.server.Store.DB, documentID)
	if err != nil {
		a.logAnnotationWrite(ctx, "delete_annotation", "", "failed", "snapshot_before")
		return nil, generationError(ErrorSave, "无法读取批注")
	}
	deleted, err := a.server.Store.deleteAnnotation(ctx, documentID, q.AnnotationID)
	if err != nil {
		a.logAnnotationWrite(ctx, "delete_annotation", "", "failed", "delete_annotation")
		return nil, generationError(ErrorSave, "批注删除失败")
	}
	if !deleted {
		a.logAnnotationWrite(ctx, "delete_annotation", "", "rejected", "annotation_not_found")
		return map[string]any{"error": "annotation_not_found", "message": "Annotation ID was not found on the current document. Call list_annotations to inspect existing annotation IDs."}, nil
	}
	if after, err := annotationSnapshot(a.server.Store.DB, documentID); err == nil {
		a.server.recordAnnotationChangeLocked(a.annotationUndoSession(), documentID, before, after)
	}
	a.server.publishAnnotationChange(documentID)
	a.logAnnotationWrite(ctx, "delete_annotation", "", "deleted", "")
	return map[string]any{
		"status":       "deleted",
		"annotationId": q.AnnotationID,
	}, nil
}
