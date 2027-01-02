package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"strings"
)

var libraryWriteAnnotationTool = libraryWriteSpec{
	description: "create: require document and blockId (copy blocks[].id from library_read, original text). Set kind=highlight (default) or note (requires note text). Supply a unique verbatim quote for a selection; omit for the whole block. update/delete: require document, annotationId and revision from the same read item (id, revision). update changes color and/or note only; delete removes the entire mark. Use the returned annotationId after a merge.",
	properties:  json.RawMessage(`{"blockId":{"type":"string"},"quote":{"type":"string"},"color":{"type":"string","pattern":"^#[0-9a-fA-F]{6}$"},"note":{"type":"string"},"annotationId":{"type":"string"},"revision":{"type":"string"}}`),
}

type libraryAnnotationWrite struct {
	Action       string  `json:"action"`
	DocumentID   string  `json:"document"`
	BlockID      string  `json:"blockId"`
	Quote        *string `json:"quote"`
	Kind         string  `json:"kind"`
	Color        *string `json:"color"`
	Note         *string `json:"note"`
	AnnotationID string  `json:"annotationId"`
	Revision     string  `json:"revision"`
}

// Hash the complete record before the read tool excerpts text or compacts locations.
func libraryAnnotationRevision(a Annotation) string {
	return libraryContentHash(jsonText(a))
}

func (c *chatInput) libraryWriteAnnotation(ctx context.Context, raw json.RawMessage, report *libraryToolReport) (any, error) {
	var in libraryAnnotationWrite
	if strictToolArgumentsWithin(raw, &in, toolArgumentMaxBytes("library_annotations")) != nil {
		return nil, invalidLibraryArgs("invalid_annotation_arguments", "批注参数无效。")
	}
	if in.Color != nil && !colorPattern.MatchString(*in.Color) {
		return nil, invalidLibraryArgs("invalid_annotation_color", "颜色须为 #rrggbb。")
	}
	switch in.Action {
	case "create":
		if in.Kind == "" {
			in.Kind = "highlight"
		}
		if in.AnnotationID != "" || in.Revision != "" || strings.TrimSpace(in.BlockID) == "" || (in.Kind != "highlight" && in.Kind != "note") {
			return nil, invalidLibraryArgs("invalid_annotation_create", "新建高亮或批注时，请指定原文段落 ID，不要指定已有批注。")
		}
		if in.Kind == "note" && (in.Note == nil || strings.TrimSpace(*in.Note) == "") {
			return nil, invalidLibraryArgs("empty_annotation_note", "批注内容不能为空。")
		}
	case "update", "delete":
		if strings.TrimSpace(in.AnnotationID) == "" || in.Revision == "" || in.BlockID != "" || in.Quote != nil || in.Kind != "" {
			return nil, invalidLibraryArgs("invalid_annotation_target", "请使用已有批注的 ID 和修订版本，不能更改类型或原文位置。")
		}
		if (in.Action == "update") != (in.Color != nil || in.Note != nil) {
			return nil, invalidLibraryArgs("invalid_annotation_fields", "仅更新时需要提供颜色或笔记内容。")
		}
	default:
		return nil, invalidLibraryArgs("invalid_annotation_action", "请选择新建、更新或删除批注。")
	}
	d, err := c.libraryWriteDocument(in.DocumentID)
	if err != nil {
		return nil, err
	}
	report.document(d)
	s := c.server
	var a Annotation
	if in.Action == "create" {
		a = Annotation{ID: id(), DocumentID: d.ID, Kind: in.Kind, Color: "#e6b94c", CreatedAt: now()}
		if in.Note != nil {
			a.Note = *in.Note
		}
		if in.Color != nil {
			a.Color = *in.Color
		}
		a.Location, a.Quote, err = s.libraryAnnotationAnchor(d, in.BlockID, in.Quote)
		if err != nil {
			return nil, err
		}
		if !validLocation(a.Location, d.Type) || !validAnnotationKind(a, d.Type) {
			return nil, libraryFailure("read_source", "invalid_annotation_location", "批注位置无效，请重新读取原文。")
		}
	}

	// Serialize with reader edits, merges and undo. Publish only
	// after the canonical mark (including any absorbed IDs) has committed.
	s.annotationMu.Lock()
	defer s.annotationMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	result := map[string]any{"documentId": d.ID, "action": in.Action}
	if in.Action == "create" {
		saved, err := s.Store.saveAnnotation(a)
		if err != nil {
			return nil, libraryFailure("write_annotation", "annotation_save_failed", "无法保存批注。")
		}
		result["merged"] = saved.ID != a.ID
		if len(saved.ReplacedIDs) > 0 {
			result["replacedIds"] = saved.ReplacedIDs
		}
		a = saved.Annotation
		report.detail = "已保存批注。"
	} else {
		a, err = s.Store.changeLibraryAnnotation(ctx, in)
		if err != nil {
			return nil, err
		}
		report.detail = "已更新批注。"
	}
	s.publishAnnotationChange(d.ID)
	result["annotationId"], result["kind"] = a.ID, a.Kind
	if in.Action == "delete" {
		report.detail = "已删除批注。"
	} else {
		result["revision"], result["color"] = libraryAnnotationRevision(a), a.Color
		report.resources = append(report.resources, LibraryResource{Kind: "annotation", DocumentID: d.ID, Title: d.Title, Label: documentExcerpt(a.Quote, 96), AnnotationID: a.ID})
	}
	return result, nil
}

func (s *Store) changeLibraryAnnotation(ctx context.Context, in libraryAnnotationWrite) (Annotation, error) {
	var a Annotation
	var body string
	err := s.DB.QueryRowContext(ctx, "SELECT body FROM annotations WHERE id=? AND document_id=?", in.AnnotationID, in.DocumentID).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return a, libraryFailure("read_annotations", "annotation_not_found", "在指定文档中找不到批注。")
	}
	if err != nil || json.Unmarshal([]byte(body), &a) != nil || a.ID != in.AnnotationID || a.DocumentID != in.DocumentID {
		return a, libraryFailure("read_annotations", "annotation_read_failed", "无法读取批注。")
	}
	if a.Kind != "highlight" && a.Kind != "note" {
		return a, invalidLibraryArgs("invalid_annotation_kind", "只能修改或删除高亮和笔记批注。")
	}
	stale := libraryFailure("write_annotation", "annotation_changed", "批注已更改，请重新读取批注并核对内容。")
	if libraryAnnotationRevision(a) != in.Revision {
		return a, stale
	}
	// Match the original row and patch only editable fields, preserving reader
	// metadata, linked answers, and fields introduced by newer clients.
	if in.Action == "delete" {
		err = s.DB.QueryRowContext(ctx, "DELETE FROM annotations WHERE id=? AND document_id=? AND body=? RETURNING id", a.ID, a.DocumentID, body).Scan(&a.ID)
	} else {
		if in.Note != nil {
			if a.Kind == "note" && strings.TrimSpace(*in.Note) == "" {
				return a, invalidLibraryArgs("empty_annotation_note", "批注内容不能为空。")
			}
			a.Note = *in.Note
		}
		if in.Color != nil {
			a.Color = *in.Color
		}
		err = s.DB.QueryRowContext(ctx, `UPDATE annotations SET body=json_set(body,'$.note',?,'$.color',?)
  WHERE id=? AND document_id=? AND body=? RETURNING id`, a.Note, a.Color, a.ID, a.DocumentID, body).Scan(&a.ID)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return a, stale
	}
	if err != nil {
		return a, libraryFailure("write_annotation", "annotation_write_failed", "无法修改批注。")
	}
	return a, nil
}

func (s *Server) libraryAnnotationAnchor(d Document, blockID string, requested *string) (json.RawMessage, string, error) {
	missing := libraryFailure("read_source", "annotation_block_unavailable", "请从原文中选择唯一的正文段落，不能使用图片、译文或页码。")
	var text string
	var pdf PDFBlock
	var epub EPUBReadingLocation
	switch d.Type {
	case "pdf":
		layout, err := s.readLayout(d.ID)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, "", pdfTextNotParsed
		}
		if err != nil {
			return nil, "", libraryFailure("read_source", "pdf_layout_read_failed", "无法读取 PDF 版面索引。")
		}
		for _, b := range layout.Blocks {
			if b.ID == blockID {
				if pdf.ID != "" || isPDFPageDecoration(b) || isImageAsset(b) {
					return nil, "", missing
				}
				pdf, text = b, libraryPDFText(b)
			}
		}
	case "epub":
		blocks, err := s.readEPUBBlocks(d.ID)
		if err != nil {
			return nil, "", libraryFailure("read_source", "epub_text_read_failed", "无法读取 EPUB 章节。")
		}
		for _, b := range blocks {
			if b.ID == blockID {
				if epub.BlockID != "" || b.Image != "" {
					return nil, "", missing
				}
				epub, text = b.Location, b.Text
			}
		}
	}
	if strings.TrimSpace(text) == "" {
		return nil, "", missing
	}
	quote, start := text, 0
	if requested != nil {
		quote = *requested
		index := strings.Index(text, quote)
		if strings.TrimSpace(quote) == "" || index < 0 || index != strings.LastIndex(text, quote) {
			return nil, "", invalidLibraryArgs("invalid_annotation_quote", "引用须逐字匹配段落中的唯一一处原文。")
		}
		start = utf16Length(text[:index])
	}
	end := start + utf16Length(quote)
	var location any
	if d.Type == "pdf" {
		// A paragraph rectangle alone would highlight the entire block and
		// merge disjoint selections. Use the reader's reflow text anchor.
		location = map[string]any{"type": "pdf", "page": pdf.Page, "quote": quote, "sourceAnchors": []map[string]any{{
			"blockId": pdf.ID, "page": pdf.Page, "bounds": pdf.Bounds,
			"text": text, "source": quote, "start": start, "end": end,
		}}}
	} else {
		epub.Quote, epub.Start, epub.End = quote, start, end
		location = epub
	}
	raw, _ := json.Marshal(location)
	return raw, quote, nil
}
