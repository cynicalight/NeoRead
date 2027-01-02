package neoread

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type translationExportAsset struct {
	source string
	name   string
}

type exportSourceAssets struct {
	names map[string]string
	files []translationExportAsset
}

func (a *exportSourceAssets) add(source string) string {
	if name, exists := a.names[source]; exists {
		return name
	}
	if a.names == nil {
		a.names = make(map[string]string)
	}
	name := fmt.Sprintf("assets/image-%04d%s", len(a.files)+1, strings.ToLower(filepath.Ext(source)))
	a.names[source] = name
	a.files = append(a.files, translationExportAsset{source, name})
	return name
}

// Only metadata and image labels are escaped. Translation targets already
// contain Markdown, including math and tables, and must remain intact.
func exportMarkdownLabel(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	return strings.NewReplacer("\\", "\\\\", "`", "\\`", "*", "\\*", "_", "\\_", "[", "\\[", "]", "\\]", "<", "&lt;", ">", "&gt;", "#", "\\#", "!", "\\!").Replace(text)
}

// marks is nil when annotations are not requested.
func translationExportMarkdown(title string, source translationInput, items []TranslationBlock, assets *exportSourceAssets, marks *translationExportMarks, bilingual bool) (string, error) {
	translations := map[string]TranslationBlock{}
	complete := 0
	for _, item := range items {
		translations[item.BlockID] = item
		// A converted table counts on its own, whatever its caption's status.
		if item.Group != nil || item.Status == "complete" && (item.FormulaMarkdown != "" || len(item.Sentences) > 0) || item.Table != nil && item.Table.Markdown != "" {
			complete++
		}
	}
	if complete == 0 {
		return "", errors.New("还没有可导出的已完成译文")
	}
	var out strings.Builder
	hasPair := false
	// Group owners hold all translated sentences. Use the actual source blocks,
	// since a sentence's Source may have been repaired during translation.
	groupText := map[string]string{}
	if bilingual {
		fmt.Fprintf(&out, "# %s\n\n", exportMarkdownLabel(title))
	} else {
		fmt.Fprintf(&out, "# %s\n\n> 已完成 %d / %d 个翻译单元。导出内容为当前已保存的译文。\n\n", exportMarkdownLabel(title), complete, len(items))
	}
	writeText := func(label, text string) {
		text = strings.TrimSpace(text)
		if text == "" {
			return
		}
		switch label {
		case "doc_title", "paragraph_title":
			if !strings.HasPrefix(text, "#") {
				text = "### " + text
			}
		case "algorithm":
			fence := "```"
			for strings.Contains(text, fence) {
				fence += "`"
			}
			text = fence + "text\n" + text + "\n" + fence
		}
		out.WriteString(text + "\n\n")
	}
	writeImage := func(source, label string) {
		fmt.Fprintf(&out, "![%s](%s)\n\n", exportMarkdownLabel(label), assets.add(source))
	}
	writeBlock := func(b PDFBlock) {
		t, requested := translations[b.ID]
		var notes []translationExportEntry
		defer func() { writeTranslationExportNotes(&out, notes) }()
		if isFormula(b) && t.Status == "complete" && t.FormulaMarkdown != "" {
			out.WriteString(strings.TrimSpace(t.FormulaMarkdown) + "\n\n")
			notes = marks.block(b.ID, t, nil, false)
			return
		}
		if isTable(b) && t.Table != nil && t.Table.Markdown != "" {
			out.WriteString(strings.TrimSpace(t.Table.Markdown) + "\n\n")
		} else if b.Image != "" {
			label := b.Caption
			if label == "" {
				label = b.Text
			}
			if label == "" {
				label = "原文图片"
			}
			writeImage(b.Image, label)
		}
		// A captionless table's record holds only its conversion.
		if isTable(b) && translationSource(b) == "" {
			return
		}
		text := b.Text
		if requested {
			if t.Group != nil && t.Group.Members[0] != b.ID {
				return
			}
			if bilingual {
				// EPUB text has no PDF geometry for identifying margin numbers.
				original := b.Text
				if _, pdf := source.(layoutManifest); pdf {
					original = translationSource(b)
				}
				if t.Group != nil {
					parts := make([]string, 0, len(t.Group.Members))
					for _, id := range t.Group.Members {
						parts = append(parts, groupText[id])
					}
					original = strings.Join(parts, " ")
				}
				writeText(b.Label, original)
			}
			if (t.Status != "complete" && t.Group == nil) || len(t.Sentences) == 0 {
				if bilingual {
					return
				}
				status := "此段尚未翻译"
				if isFormula(b) {
					status = "此公式尚未完成转换"
				} else if t.Status == "failed" {
					status = "此段翻译失败"
				}
				fmt.Fprintf(&out, "> %s\n\n", status)
				return
			}
			parts := make([]string, 0, len(t.Sentences))
			for _, sentence := range t.Sentences {
				parts = append(parts, strings.TrimSpace(sentence.Target))
			}
			// Preserve sentence boundaries, especially Markdown lists and tables.
			notes = marks.block(b.ID, t, parts, b.Label != "algorithm")
			for i, sentence := range t.Sentences {
				if sentence.ParagraphStart && i < len(parts) {
					parts[i] = "\n" + parts[i]
				}
			}
			text = strings.Join(parts, "\n")
			if bilingual && strings.TrimSpace(text) != "" {
				hasPair = true
			}
		} else if b.Image != "" {
			return
		}
		writeText(b.Label, text)
	}
	switch m := source.(type) {
	case layoutManifest:
		pages := map[int][]PDFBlock{}
		for _, b := range m.Blocks {
			if !isPDFPageDecoration(b) {
				pages[b.Page] = append(pages[b.Page], b)
				if bilingual && translations[b.ID].Group != nil {
					groupText[b.ID] = translationSource(b)
				}
			}
		}
		parsed := map[int]bool{}
		for _, page := range m.ParsedPages {
			parsed[page] = true
		}
		for page := 1; page <= m.Pages; page++ {
			fmt.Fprintf(&out, "## 第 %d 页\n\n", page)
			if len(parsed) > 0 && !parsed[page] {
				out.WriteString("> 此页尚未解析，未包含正文。\n\n")
				continue
			}
			for _, b := range pages[page] {
				writeBlock(b)
			}
		}
	case epubTranslationDocument:
		for _, b := range m {
			writeBlock(PDFBlock{ID: b.ID, Label: b.Label, Text: b.Text, Image: b.Image})
		}
	}
	if bilingual && !hasPair {
		return "", errors.New("还没有可导出的已完成译文")
	}
	if notes := marks.unplaced(); len(notes) > 0 {
		out.WriteString("## 未定位的译文批注\n\n")
		writeTranslationExportNotes(&out, notes)
	}
	return out.String(), nil
}

func (s *Server) exportTranslation(w http.ResponseWriter, r *http.Request) {
	var extra struct {
		NotesMarkdown string   `json:"notesMarkdown"`
		Sources       []string `json:"sources"`
	}
	if r.Method == http.MethodPost {
		// Long notes and chat histories can exceed the normal API body limit.
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&extra); err != nil {
			fail(w, 400, "导出内容无效或超过 16 MB")
			return
		}
	}
	format := r.URL.Query().Get("format")
	if format == "" {
		format = "markdown"
	}
	bilingual := format == "bilingual" && r.Method == http.MethodGet
	if format != "markdown" && format != "zip" && !bilingual {
		fail(w, 400, "不支持的导出格式")
		return
	}
	// Translated marks are rendered by the print document only.
	annotated := r.URL.Query().Get("annotations") == "1"
	if annotated && (format != "markdown" || r.Method != http.MethodGet) {
		fail(w, 400, "仅单独导出译文时可包含译文批注")
		return
	}
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil || (d.Type != "pdf" && d.Type != "epub") {
		fail(w, 404, "文档不存在")
		return
	}
	notes := strings.TrimSpace(extra.NotesMarkdown)
	translated, original := extra.Sources == nil, false
	if extra.Sources != nil && format != "zip" {
		fail(w, 400, "合并导出仅支持 ZIP")
		return
	}
	for _, selection := range extra.Sources {
		switch selection {
		case "translation":
			translated = true
		case "original":
			original = true
		default:
			fail(w, 400, "不支持的导出内容")
			return
		}
	}
	if !translated && !original && notes == "" {
		fail(w, 400, "没有可导出的内容")
		return
	}
	var source translationInput
	if translated || original {
		source, err = s.readTranslationSource(d.ID)
		if err != nil {
			fail(w, 409, "正文尚未解析完成，暂时无法导出")
			return
		}
	}
	var markdown string
	var assets exportSourceAssets
	if translated {
		items, err := s.readTranslationRecords(d.ID, source, translationReadOptions{visible: true, savedResults: bilingual})
		if err != nil {
			fail(w, 500, "无法读取译文")
			return
		}
		var marks *translationExportMarks
		if annotated {
			if marks, err = s.translationExportMarks(d.ID); err != nil {
				fail(w, 500, "无法读取译文批注")
				return
			}
		}
		markdown, err = translationExportMarkdown(d.Title, source, items, &assets, marks, bilingual)
		if err != nil {
			fail(w, 409, err.Error())
			return
		}
		if notes != "" {
			markdown += "---\n\n" + notes + "\n"
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	rootPath := filepath.Join(s.Store.Root, "cache", d.ID)
	if d.Type == "pdf" {
		rootPath = s.analysisDir(d.ID)
	}
	if format == "markdown" || bilingual {
		markdown, err = inlineTranslationImages(rootPath, markdown, assets.files)
		if err != nil {
			fail(w, 500, "无法读取导出图片，请重试")
			return
		}
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		filename := d.Title + "-译文.md"
		if bilingual {
			filename = d.Title + "-双语对照.md"
		}
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
		_, _ = io.WriteString(w, markdown)
		return
	}
	docs := make([]markdownExportDocument, 0, 2)
	if original {
		originalMarkdown, hasContent := originalArchiveMarkdown(d.Title, source, &assets)
		if !hasContent {
			fail(w, 409, "正文尚未解析，暂时无法导出 Markdown")
			return
		}
		if !translated && notes != "" {
			originalMarkdown += "---\n\n" + notes + "\n"
		}
		docs = append(docs, markdownExportDocument{"original.md", originalMarkdown})
	}
	if translated {
		docs = append(docs, markdownExportDocument{"translation.md", markdown})
	}
	if !original && !translated {
		docs = append(docs, markdownExportDocument{"notes.md", notes + "\n"})
	}
	filename := "notes.zip"
	if translated {
		filename = "translation.zip"
	} else if original {
		filename = "original.zip"
	}
	// Build on disk before sending any bytes: missing images must not produce a
	// successful but incomplete download, and large books need bounded memory.
	file, err := os.CreateTemp("", "neoread-markdown-*.zip")
	if err != nil {
		fail(w, 500, "无法创建导出文件")
		return
	}
	defer os.Remove(file.Name())
	defer file.Close()
	err = s.writeMarkdownArchive(file, rootPath, docs, assets.files, notes)
	if err != nil {
		fail(w, 500, "无法打包导出图片，请重试")
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
	http.ServeContent(w, r, filename, time.Time{}, file)
}

// Inline assets keep a standalone Markdown file portable and let PDF export
// render images without network or library credentials in the print document.
func inlineTranslationImages(rootPath, markdown string, assets []translationExportAsset) (string, error) {
	if len(assets) == 0 {
		return markdown, nil
	}
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		return "", err
	}
	defer root.Close()
	for _, asset := range assets {
		data, mimeType, err := readTranslationExportImage(root, asset.source)
		if err != nil {
			return "", err
		}
		markdown = strings.ReplaceAll(markdown, "]("+asset.name+")", "](data:"+mimeType+";base64,"+base64.StdEncoding.EncodeToString(data)+")")
		if len(markdown) > 16<<20 {
			return "", errors.New("inline image export exceeds limit")
		}
	}
	return markdown, nil
}

func readTranslationExportImage(root *os.Root, source string) ([]byte, string, error) {
	types := map[string]string{".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".avif": "image/avif"}
	mimeType, ok := types[strings.ToLower(filepath.Ext(source))]
	if !ok {
		return nil, "", errors.New("unsupported image resource")
	}
	f, err := root.Open(source)
	if err != nil {
		return nil, "", err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, (32<<20)+1))
	if err != nil || len(data) > 32<<20 {
		return nil, "", errors.New("image resource exceeds export limit")
	}
	if mimeType == "image/svg+xml" {
		data, _, err = sanitizeContent(data)
		if err != nil {
			return nil, "", err
		}
	}
	return data, mimeType, nil
}
