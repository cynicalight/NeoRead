package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type creator struct {
	Given  string `json:"given"`
	Family string `json:"family"`
	Name   string `json:"name"`
}
type metadata struct {
	ItemType        string    `json:"itemType"`
	TranslatedTitle string    `json:"translatedTitle"`
	Creators        []creator `json:"creators"`
	Date            string    `json:"date"`
	Venue           string    `json:"venue"`
	DOI             string    `json:"doi"`
	ArXiv           string    `json:"arxiv"`
	ISBN            string    `json:"isbn"`
	URL             string    `json:"url"`
	Abstract        string    `json:"abstract"`
	Remark          string    `json:"remark"`
}
type document struct {
	ID                   string   `json:"id"`
	Type                 string   `json:"type"`
	Title                string   `json:"title"`
	Author               string   `json:"author"`
	Library              string   `json:"library"`
	Category             string   `json:"category,omitempty"`
	CategorySource       string   `json:"categorySource,omitempty"`
	ClassificationStatus string   `json:"classificationStatus,omitempty"`
	ClassificationError  string   `json:"classificationError,omitempty"`
	Tags                 []string `json:"tags"`
	Folders              []string `json:"folders"`
	ReadingStatus        string   `json:"readingStatus"`
	Percentage           float64  `json:"percentage"`
	NoteCount            int      `json:"noteCount"`
	HighlightCount       int      `json:"highlightCount"`
	OpenQuestionCount    int      `json:"openQuestionCount"`
	CreatedAt            string   `json:"createdAt"`
	Metadata             metadata `json:"metadata"`
}

func (d document) short() string { return d.ID[:min(8, len(d.ID))] }
func (d document) authors() string {
	names := []string{}
	for _, c := range d.Metadata.Creators {
		switch {
		case c.Name != "":
			names = append(names, c.Name)
		case c.Given != "" && c.Family != "":
			names = append(names, c.Given+" "+c.Family)
		default:
			names = append(names, c.Given+c.Family)
		}
	}
	if len(names) == 0 && d.Author != "" {
		return d.Author
	}
	if len(names) > 3 {
		return strings.Join(names[:3], ", ") + " 等"
	}
	return strings.Join(names, ", ")
}
func (d document) year() string {
	if len(d.Metadata.Date) >= 4 {
		return d.Metadata.Date[:4]
	}
	return ""
}

func writeJSON(out io.Writer, v any) error {
	e := json.NewEncoder(out)
	e.SetEscapeHTML(false)
	e.SetIndent("", "  ")
	return e.Encode(v)
}

func (c *client) documents() ([]document, error) {
	docs := []document{}
	return docs, c.get("/api/documents", nil, &docs)
}

// resolve accepts an ID, a unique ID prefix or a unique piece of a title.
func (c *client) resolve(ref string) (document, error) {
	docs, err := c.documents()
	if err != nil {
		return document{}, err
	}
	ref = strings.TrimSpace(ref)
	lower := strings.ToLower(ref)
	var byID, byTitle []document
	for _, d := range docs {
		if d.ID == ref {
			return d, nil
		}
		if len(ref) >= 4 && strings.HasPrefix(d.ID, lower) {
			byID = append(byID, d)
		}
		if strings.Contains(strings.ToLower(d.Title), lower) || strings.Contains(strings.ToLower(d.Metadata.TranslatedTitle), lower) {
			byTitle = append(byTitle, d)
		}
	}
	for _, matches := range [][]document{byID, byTitle} {
		if len(matches) == 1 {
			return matches[0], nil
		}
		if len(matches) > 1 {
			lines := []string{fmt.Sprintf("%q 对应 %d 份文档，请改用 ID：", ref, len(matches))}
			for i, d := range matches {
				if i == 10 {
					lines = append(lines, "  …")
					break
				}
				lines = append(lines, "  "+d.short()+"  "+d.Title)
			}
			return document{}, exitError{1, strings.Join(lines, "\n")}
		}
	}
	return document{}, exitError{1, fmt.Sprintf("没有找到文档 %q，运行 neoread list 查看全部文档", ref)}
}

func runStatus(c *client, f *options, args []string, out io.Writer) error {
	docs, err := c.documents()
	if err != nil {
		return err
	}
	if f.json {
		return writeJSON(out, map[string]any{"running": true, "url": c.base, "version": c.version, "library": c.library, "documents": len(docs)})
	}
	fmt.Fprintf(out, "NeoRead %s 正在运行（%s）\n书库：%s\n文档：%d 份\n", c.version, c.base, c.library, len(docs))
	return nil
}

func listFlags(fs *flag.FlagSet, f *options) {
	fs.StringVar(&f.library, "library", "", "只列出论文库（papers）或图书库（books）")
	fs.StringVar(&f.docType, "type", "", "只列出 pdf 或 epub")
	fs.StringVar(&f.tag, "tag", "", "只列出带这个标签的文档")
	fs.StringVar(&f.folder, "folder", "", "只列出这个分类（含子分类）中的文档")
	fs.StringVar(&f.status, "status", "", "阅读状态：unread、reading 或 read")
	fs.StringVar(&f.query, "query", "", "标题、作者、出处或 DOI 中包含的文字")
	fs.IntVar(&f.limit, "limit", 0, "最多列出几份，0 表示全部")
}
func runList(c *client, f *options, args []string, out io.Writer) error {
	if len(args) > 0 {
		return usageError("list 不接受参数；用 --query 按文字筛选")
	}
	if f.library != "" && f.library != "papers" && f.library != "books" {
		return usageError("--library 只能是 papers 或 books")
	}
	docs, err := c.documents()
	if err != nil {
		return err
	}
	query := strings.ToLower(f.query)
	selected := []document{}
	for _, d := range docs {
		if (f.library != "" && d.Library != f.library) || (f.docType != "" && d.Type != f.docType) || (f.status != "" && d.ReadingStatus != f.status) {
			continue
		}
		if f.tag != "" && !containsFold(d.Tags, f.tag) {
			continue
		}
		if f.folder != "" && !inFolder(d.Folders, f.folder) {
			continue
		}
		if query != "" && !strings.Contains(strings.ToLower(strings.Join([]string{d.Title, d.Metadata.TranslatedTitle, d.authors(), d.Metadata.Venue, d.Metadata.DOI, d.Metadata.ArXiv}, "\n")), query) {
			continue
		}
		selected = append(selected, d)
		if f.limit > 0 && len(selected) == f.limit {
			break
		}
	}
	if f.json {
		return writeJSON(out, selected)
	}
	for _, d := range selected {
		details := []string{}
		for _, part := range []string{d.authors(), d.year(), d.Metadata.Venue} {
			if part != "" {
				details = append(details, part)
			}
		}
		line := fmt.Sprintf("%s  %-4s  %s", d.short(), strings.ToUpper(d.Type), d.Title)
		if len(details) > 0 {
			line += "（" + strings.Join(details, "，") + "）"
		}
		for _, tag := range d.Tags {
			line += "  #" + tag
		}
		fmt.Fprintln(out, line)
	}
	fmt.Fprintf(out, "共 %d 份\n", len(selected))
	return nil
}
func containsFold(values []string, want string) bool {
	for _, v := range values {
		if strings.EqualFold(v, want) {
			return true
		}
	}
	return false
}
func inFolder(folders []string, want string) bool {
	want = strings.Trim(want, "/")
	for _, f := range folders {
		if strings.EqualFold(f, want) || strings.HasPrefix(strings.ToLower(f), strings.ToLower(want)+"/") {
			return true
		}
	}
	return false
}

func runShow(c *client, f *options, args []string, out io.Writer) error {
	ref, err := oneDocument(args, "show")
	if err != nil {
		return err
	}
	d, err := c.resolve(ref)
	if err != nil {
		return err
	}
	if f.json {
		return writeJSON(out, d)
	}
	fmt.Fprintln(out, d.Title)
	rows := [][2]string{
		{"ID", d.ID},
		{"译名", d.Metadata.TranslatedTitle},
		{"类型", strings.ToUpper(d.Type) + "，" + map[string]string{"papers": "论文库", "books": "图书库"}[d.Library]},
		{"作者", d.authors()},
		{"日期", d.Metadata.Date},
		{"出处", d.Metadata.Venue},
		{"DOI", d.Metadata.DOI},
		{"arXiv", d.Metadata.ArXiv},
		{"ISBN", d.Metadata.ISBN},
		{"链接", d.Metadata.URL},
		{"标签", strings.Join(d.Tags, "，")},
		{"分类", strings.Join(d.Folders, "，")},
		{"阅读", fmt.Sprintf("%s，%.0f%%", map[string]string{"unread": "未读", "reading": "在读", "read": "已读"}[d.ReadingStatus], d.Percentage*100)},
		{"批注", fmt.Sprintf("%d 条高亮，%d 条笔记，%d 个待回答的问题", d.HighlightCount, d.NoteCount, d.OpenQuestionCount)},
		{"备注", d.Metadata.Remark},
	}
	for _, row := range rows {
		if strings.Trim(row[1], "，% 0") != "" {
			fmt.Fprintf(out, "  %s：%s\n", row[0], row[1])
		}
	}
	if abstract := trimLines(d.Metadata.Abstract); abstract != "" {
		fmt.Fprintf(out, "\n摘要\n%s\n", abstract)
	}
	return nil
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
}

func searchFlags(fs *flag.FlagSet, f *options) {
	fs.StringVar(&f.doc, "doc", "", "只在这份文档中搜索")
	fs.StringVar(&f.library, "library", "", "只搜索论文库（papers）或图书库（books）")
	fs.IntVar(&f.limit, "limit", 20, "最多返回几条（1–200）")
}
func runSearch(c *client, f *options, args []string, out io.Writer) error {
	q := strings.TrimSpace(strings.Join(args, " "))
	if q == "" {
		return usageError("用法：neoread search <关键词…>")
	}
	query := url.Values{"q": {q}, "limit": {strconv.Itoa(f.limit)}}
	if f.library != "" {
		query.Set("library", f.library)
	}
	if f.doc != "" {
		d, err := c.resolve(f.doc)
		if err != nil {
			return err
		}
		query.Set("document", d.ID)
	}
	hits := []searchHit{}
	if err := c.get("/api/search", query, &hits); err != nil {
		return err
	}
	if f.json {
		return writeJSON(out, hits)
	}
	for _, h := range hits {
		side := ""
		if h.Side == "translation" {
			side = "  [译文]"
		}
		fmt.Fprintf(out, "%s  %s  %s%s\n    %s\n", h.DocumentID[:min(8, len(h.DocumentID))], h.Title, unitName(h.Type, h.Unit), side, h.Excerpt)
	}
	fmt.Fprintf(out, "共 %d 条", len(hits))
	if len(hits) == f.limit {
		fmt.Fprint(out, "（已达上限，可用 --limit 调大）")
	}
	fmt.Fprintln(out, "\n只搜索已解析版面的 PDF 和 EPUB。")
	return nil
}
func unitName(docType string, unit int) string {
	if docType == "epub" {
		return fmt.Sprintf("第 %d 章", unit)
	}
	return fmt.Sprintf("第 %d 页", unit)
}

type textBlock struct {
	ID          string `json:"id"`
	Unit        int    `json:"unit"`
	Href        string `json:"href,omitempty"`
	Label       string `json:"label"`
	Text        string `json:"text"`
	Translation string `json:"translation,omitempty"`
}
type documentText struct {
	DocumentID  string      `json:"documentId"`
	Title       string      `json:"title"`
	Type        string      `json:"type"`
	Units       int         `json:"units"`
	Parsed      bool        `json:"parsed"`
	ParsedPages []int       `json:"parsedPages,omitempty"`
	Blocks      []textBlock `json:"blocks"`
}

func readFlags(fs *flag.FlagSet, f *options) {
	fs.StringVar(&f.pages, "pages", "", "PDF 页码范围，如 3 或 3-5")
	fs.StringVar(&f.chapters, "chapters", "", "EPUB 章节范围（按阅读顺序），如 2 或 2-4")
	fs.StringVar(&f.side, "side", "source", "source（原文）、translation（译文）或 both（对照）")
}

// parseRange reads "3" or "3-5"; an open end such as "3-" reads to the end.
func parseRange(raw string) (from, to int, err error) {
	start, end, ranged := strings.Cut(strings.TrimSpace(raw), "-")
	if from, err = strconv.Atoi(start); err != nil || from < 1 {
		return 0, 0, usageError("范围 %q 无效，应为 3 或 3-5", raw)
	}
	if !ranged {
		return from, from, nil
	}
	if end == "" {
		return from, 0, nil
	}
	if to, err = strconv.Atoi(end); err != nil || to < from {
		return 0, 0, usageError("范围 %q 无效，应为 3 或 3-5", raw)
	}
	return from, to, nil
}

func runRead(c *client, f *options, args []string, out io.Writer) error {
	ref, err := oneDocument(args, "read")
	if err != nil {
		return err
	}
	if f.side != "source" && f.side != "translation" && f.side != "both" {
		return usageError("--side 只能是 source、translation 或 both")
	}
	d, err := c.resolve(ref)
	if err != nil {
		return err
	}
	raw := f.pages
	if d.Type == "epub" {
		if f.pages != "" {
			return usageError("EPUB 没有页码，请用 --chapters")
		}
		raw = f.chapters
	} else if f.chapters != "" {
		return usageError("PDF 按页读取，请用 --pages")
	}
	query := url.Values{"side": {f.side}}
	if raw != "" {
		from, to, err := parseRange(raw)
		if err != nil {
			return err
		}
		query.Set("from", strconv.Itoa(from))
		if to > 0 {
			query.Set("to", strconv.Itoa(to))
		}
	}
	var text documentText
	if err = c.get("/api/documents/"+url.PathEscape(d.ID)+"/text", query, &text); err != nil {
		return err
	}
	text.Title = d.Title
	if f.json {
		return writeJSON(out, text)
	}
	if !text.Parsed {
		return exitError{1, "这份 PDF 还没有完成版面解析，暂时读不到正文。论文导入后会自动解析，请等待解析完成；解析失败时可在 NeoRead 中重试。"}
	}
	fmt.Fprintf(out, "# %s\n", d.Title)
	unit, untranslated := 0, 0
	for _, b := range text.Blocks {
		body := b.Text
		if f.side == "translation" {
			body = b.Translation
		}
		if body == "" {
			untranslated++
			continue
		}
		if b.Unit != unit {
			unit = b.Unit
			fmt.Fprintf(out, "\n## %s\n", unitName(text.Type, unit))
		}
		fmt.Fprintf(out, "\n%s\n", formatBlock(b.Label, body))
		if f.side == "both" {
			switch strings.TrimSpace(b.Translation) {
			case "":
				untranslated++
			case strings.TrimSpace(b.Text):
				// Names, emails and code come back unchanged; don't print them twice.
			default:
				fmt.Fprintf(out, "\n译：%s\n", b.Translation)
			}
		}
	}
	if len(text.Blocks) == 0 {
		fmt.Fprintln(out, "\n（这个范围内没有正文）")
	}
	if f.side != "source" && untranslated > 0 {
		fmt.Fprintf(out, "\n（%d 段尚未翻译）\n", untranslated)
	}
	if len(text.ParsedPages) > 0 {
		fmt.Fprintf(out, "\n（这本书只解析了 %d 页；在 NeoRead 中翻译对应章节后可读到更多）\n", len(text.ParsedPages))
	}
	return nil
}

// formatBlock renders a layout block as Markdown-like text.
func formatBlock(label, text string) string {
	switch label {
	case "doc_title", "paragraph_title":
		return "### " + text
	case "chart", "image", "table", "seal":
		return "[" + map[string]string{"chart": "图表", "image": "图片", "table": "表格", "seal": "印章"}[label] + "] " + text
	case "display_formula":
		return "[公式] " + text
	case "algorithm":
		return "[算法]\n" + text
	}
	return text
}

type annotation struct {
	ID        string          `json:"id"`
	Kind      string          `json:"kind"`
	Location  json.RawMessage `json:"location"`
	Quote     string          `json:"quote"`
	Note      string          `json:"note"`
	Color     string          `json:"color"`
	CreatedAt string          `json:"createdAt"`
	AnswerID  string          `json:"answerId,omitempty"`
	Resolved  bool            `json:"resolved,omitempty"`
	Tags      []string        `json:"tags,omitempty"`
	// Answer is the chat reply that answers a question, added by this command.
	Answer string `json:"answer,omitempty"`
}

func annotationFlags(fs *flag.FlagSet, f *options) {
	fs.StringVar(&f.kind, "kind", "", "只列出一种：highlight、underline、note、question 或 bookmark")
}
func runAnnotations(c *client, f *options, args []string, out io.Writer) error {
	ref, err := oneDocument(args, "annotations")
	if err != nil {
		return err
	}
	d, err := c.resolve(ref)
	if err != nil {
		return err
	}
	all := []annotation{}
	if err = c.get("/api/documents/"+url.PathEscape(d.ID)+"/annotations", nil, &all); err != nil {
		return err
	}
	list := []annotation{}
	answers := false
	for _, a := range all {
		if f.kind == "" || a.Kind == f.kind {
			list = append(list, a)
			answers = answers || a.AnswerID != ""
		}
	}
	if answers {
		messages := []struct {
			ID      string `json:"id"`
			Content string `json:"content"`
		}{}
		if err = c.get("/api/documents/"+url.PathEscape(d.ID)+"/messages", nil, &messages); err != nil {
			return err
		}
		content := map[string]string{}
		for _, m := range messages {
			content[m.ID] = m.Content
		}
		for i := range list {
			list[i].Answer = content[list[i].AnswerID]
		}
	}
	if f.json {
		return writeJSON(out, list)
	}
	names := map[string]string{"highlight": "高亮", "underline": "下划线", "note": "笔记", "question": "问题", "bookmark": "书签"}
	for _, a := range list {
		fmt.Fprintf(out, "[%s] %s\n", names[a.Kind], locationName(a.Location))
		if quote := trimLines(a.Quote); quote != "" {
			fmt.Fprintf(out, "  > %s\n", strings.ReplaceAll(quote, "\n", "\n  > "))
		}
		if note := trimLines(a.Note); note != "" {
			fmt.Fprintf(out, "  %s\n", strings.ReplaceAll(note, "\n", "\n  "))
		}
		if a.Answer != "" {
			fmt.Fprintf(out, "  回答：%s\n", strings.ReplaceAll(trimLines(a.Answer), "\n", "\n  "))
		}
		fmt.Fprintln(out)
	}
	fmt.Fprintf(out, "共 %d 条\n", len(list))
	return nil
}
func locationName(raw json.RawMessage) string {
	var l struct {
		Type string `json:"type"`
		Page int    `json:"page"`
		Href string `json:"href"`
	}
	_ = json.Unmarshal(raw, &l)
	if l.Type == "pdf" && l.Page > 0 {
		return fmt.Sprintf("第 %d 页", l.Page)
	}
	return l.Href
}

type documentNote struct {
	Body      string `json:"body"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

func noteFlags(fs *flag.FlagSet, f *options) {
	fs.Var(&f.noteSet, "set", "直接写入笔记内容")
	fs.StringVar(&f.noteFile, "file", "", "从文件读取笔记内容，传入 - 从标准输入读取")
	fs.BoolVar(&f.append, "append", false, "追加到已有笔记末尾（默认覆盖）")
}

func readNoteContent(f *options) (string, error) {
	if f.noteSet.set {
		return f.noteSet.value, nil
	}
	if f.noteFile == "-" {
		in := f.stdin
		if in == nil {
			in = os.Stdin
		}
		data, err := io.ReadAll(io.LimitReader(in, 4<<20))
		if err != nil {
			return "", fmt.Errorf("无法读取标准输入：%w", err)
		}
		return string(data), nil
	}
	info, err := os.Stat(f.noteFile)
	if err != nil {
		return "", fmt.Errorf("无法读取文件 %s：%w", f.noteFile, err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("%s 是一个目录", f.noteFile)
	}
	data, err := os.ReadFile(f.noteFile)
	if err != nil {
		return "", fmt.Errorf("无法读取文件 %s：%w", f.noteFile, err)
	}
	return string(data), nil
}

func runNote(c *client, f *options, args []string, out io.Writer) error {
	ref, err := oneDocument(args, "note")
	if err != nil {
		return err
	}
	if f.noteSet.set && f.noteFile != "" {
		return usageError("--set 和 --file 不能同时使用")
	}
	writing := f.noteSet.set || f.noteFile != ""
	if f.append && !writing {
		return usageError("--append 必须与 --set 或 --file 一起使用")
	}
	d, err := c.resolve(ref)
	if err != nil {
		return err
	}
	notePath := "/api/documents/" + url.PathEscape(d.ID) + "/note"
	if !writing {
		var note documentNote
		if err = c.get(notePath, nil, &note); err != nil {
			return err
		}
		if f.json {
			return writeJSON(out, note)
		}
		if strings.TrimSpace(note.Body) == "" {
			fmt.Fprintln(out, "（这份文档还没有笔记）")
			return nil
		}
		fmt.Fprintln(out, trimLines(note.Body))
		return nil
	}
	content, err := readNoteContent(f)
	if err != nil {
		return err
	}
	body := content
	if f.append {
		var current documentNote
		if err = c.get(notePath, nil, &current); err != nil {
			return err
		}
		existing := strings.TrimRight(current.Body, "\r\n")
		switch {
		case existing == "":
			body = content
		case content == "":
			body = current.Body
		default:
			body = existing + "\n" + content
		}
	}
	var saved documentNote
	if err = c.put(notePath, map[string]string{"body": body}, &saved); err != nil {
		return err
	}
	if f.json {
		return writeJSON(out, saved)
	}
	if f.append {
		fmt.Fprintf(out, "已追加笔记  %s  %s（共 %d 字）\n", d.short(), d.Title, utf8.RuneCountInString(saved.Body))
		return nil
	}
	fmt.Fprintf(out, "已更新笔记  %s  %s（%d 字）\n", d.short(), d.Title, utf8.RuneCountInString(saved.Body))
	return nil
}

type paperAttachment struct {
	ID         string `json:"id"`
	DocumentID string `json:"documentId"`
	Kind       string `json:"kind"`
	Title      string `json:"title"`
	Filename   string `json:"filename"`
	MediaType  string `json:"mediaType"`
	Size       int64  `json:"size"`
	URL        string `json:"url"`
	CreatedAt  string `json:"createdAt"`
}

func (a paperAttachment) short() string { return a.ID[:min(8, len(a.ID))] }

func attachmentLabel(a paperAttachment) string {
	if a.Kind == "file" && a.Filename != "" {
		if a.Title != "" && a.Title != a.Filename {
			return fmt.Sprintf("%s（%s）", a.Title, a.Filename)
		}
		return a.Filename
	}
	if a.Title != "" {
		return a.Title
	}
	return a.ID
}

func safeAttachmentFilename(a paperAttachment) string {
	name := strings.TrimSpace(filepath.Base(strings.ReplaceAll(a.Filename, "\\", "/")))
	if name == "" || name == "." || name == ".." {
		return a.ID
	}
	return name
}

func formatSize(n int64) string {
	switch {
	case n < 1024:
		return fmt.Sprintf("%d B", n)
	case n < 1024*1024:
		return fmt.Sprintf("%.1f KB", float64(n)/1024)
	case n < 1024*1024*1024:
		return fmt.Sprintf("%.1f MB", float64(n)/(1024*1024))
	default:
		return fmt.Sprintf("%.1f GB", float64(n)/(1024*1024*1024))
	}
}

func resolveAttachment(items []paperAttachment, ref string) (paperAttachment, error) {
	ref = strings.TrimSpace(ref)
	lower := strings.ToLower(ref)
	var byID, byExact, byPartial []paperAttachment
	for _, a := range items {
		if a.ID == ref {
			return a, nil
		}
		if len(ref) >= 4 && strings.HasPrefix(strings.ToLower(a.ID), lower) {
			byID = append(byID, a)
		}
		if (a.Filename != "" && strings.EqualFold(a.Filename, ref)) || (a.Title != "" && strings.EqualFold(a.Title, ref)) {
			byExact = append(byExact, a)
		} else if (a.Filename != "" && strings.Contains(strings.ToLower(a.Filename), lower)) || (a.Title != "" && strings.Contains(strings.ToLower(a.Title), lower)) {
			byPartial = append(byPartial, a)
		}
	}
	for _, matches := range [][]paperAttachment{byID, byExact, byPartial} {
		if len(matches) == 1 {
			return matches[0], nil
		}
		if len(matches) > 1 {
			lines := []string{fmt.Sprintf("%q 对应 %d 个附件，请改用 ID：", ref, len(matches))}
			for i, a := range matches {
				if i == 10 {
					lines = append(lines, "  …")
					break
				}
				lines = append(lines, "  "+a.short()+"  "+attachmentLabel(a))
			}
			return paperAttachment{}, exitError{1, strings.Join(lines, "\n")}
		}
	}
	return paperAttachment{}, exitError{1, fmt.Sprintf("没有找到附件 %q，运行 neoread attachments <文档> 查看全部附件", ref)}
}

func attachmentFlags(fs *flag.FlagSet, f *options) {
	fs.StringVar(&f.out, "out", "", "下载保存路径（仅用于 get）")
}

func runAttachments(c *client, f *options, args []string, out io.Writer) error {
	if len(args) == 0 {
		return usageError("用法：neoread %s", attachmentsSummary)
	}
	switch args[0] {
	case "list":
		if f.out != "" {
			return usageError("--out 只能用于 attachments get")
		}
		if len(args) != 2 {
			return usageError("用法：neoread attachments list <文档>")
		}
		return runAttachmentsList(c, f, args[1], out)
	case "add":
		if f.out != "" {
			return usageError("--out 只能用于 attachments get")
		}
		if len(args) < 3 {
			return usageError("用法：neoread attachments add <文档> <文件…>")
		}
		return runAttachmentsAdd(c, f, args[1], args[2:], out)
	case "get":
		if len(args) != 3 {
			return usageError("用法：neoread attachments get <文档> <附件ID或文件名> [--out 路径]")
		}
		return runAttachmentsGet(c, f, args[1], args[2], out)
	case "remove":
		if f.out != "" {
			return usageError("--out 只能用于 attachments get")
		}
		if len(args) != 3 {
			return usageError("用法：neoread attachments remove <文档> <附件ID或文件名>")
		}
		return runAttachmentsRemove(c, f, args[1], args[2], out)
	default:
		if len(args) == 1 {
			if f.out != "" {
				return usageError("--out 只能用于 attachments get")
			}
			return runAttachmentsList(c, f, args[0], out)
		}
		return usageError("未知子命令 %q，用法：neoread %s", args[0], attachmentsSummary)
	}
}

func (c *client) listAttachments(documentID string) ([]paperAttachment, error) {
	items := []paperAttachment{}
	return items, c.get("/api/documents/"+url.PathEscape(documentID)+"/attachments", nil, &items)
}

func runAttachmentsList(c *client, f *options, docRef string, out io.Writer) error {
	d, err := c.resolve(docRef)
	if err != nil {
		return err
	}
	items, err := c.listAttachments(d.ID)
	if err != nil {
		return err
	}
	if f.json {
		return writeJSON(out, items)
	}
	for _, a := range items {
		if a.Kind == "link" {
			fmt.Fprintf(out, "%s  LINK  %s  %s\n", a.short(), attachmentLabel(a), a.URL)
			continue
		}
		fmt.Fprintf(out, "%s  FILE  %s  %s  %s\n", a.short(), attachmentLabel(a), a.MediaType, formatSize(a.Size))
	}
	fmt.Fprintf(out, "共 %d 个附件\n", len(items))
	return nil
}

type attachmentAddResult struct {
	File       string           `json:"file"`
	Status     string           `json:"status"`
	Attachment *paperAttachment `json:"attachment,omitempty"`
	Error      string           `json:"error,omitempty"`
}

func runAttachmentsAdd(c *client, f *options, docRef string, paths []string, out io.Writer) error {
	d, err := c.resolve(docRef)
	if err != nil {
		return err
	}
	results := []attachmentAddResult{}
	failed := 0
	for _, path := range paths {
		result := attachmentAddResult{File: path}
		info, statErr := os.Stat(path)
		switch {
		case statErr != nil:
			result.Status, result.Error = "failed", "无法读取文件"
		case info.IsDir():
			result.Status, result.Error = "failed", "这是一个目录"
		default:
			var a paperAttachment
			status, err := c.uploadAttachment(d.ID, path, &a)
			switch {
			case err != nil:
				var exit exitError
				if errors.As(err, &exit) {
					return err
				}
				result.Status, result.Error = "failed", err.Error()
			case status == 201:
				result.Status, result.Attachment = "added", &a
			default:
				result.Status, result.Attachment = "existing", &a
			}
		}
		if result.Status == "failed" {
			failed++
		}
		results = append(results, result)
		if !f.json {
			switch result.Status {
			case "added":
				fmt.Fprintf(out, "已添加  %s  %s（%s）\n", result.Attachment.short(), attachmentLabel(*result.Attachment), formatSize(result.Attachment.Size))
			case "existing":
				fmt.Fprintf(out, "已存在  %s  %s（%s）\n", result.Attachment.short(), attachmentLabel(*result.Attachment), formatSize(result.Attachment.Size))
			default:
				fmt.Fprintf(out, "失败    %s：%s\n", path, result.Error)
			}
		}
	}
	if f.json {
		if err := writeJSON(out, results); err != nil {
			return err
		}
	}
	if failed > 0 {
		return exitError{1, fmt.Sprintf("%d 个附件添加失败", failed)}
	}
	return nil
}

type attachmentDownloadResult struct {
	DocumentID string          `json:"documentId"`
	Attachment paperAttachment `json:"attachment"`
	Path       string          `json:"path"`
	Bytes      int64           `json:"bytes"`
}

func runAttachmentsGet(c *client, f *options, docRef, attRef string, out io.Writer) error {
	d, err := c.resolve(docRef)
	if err != nil {
		return err
	}
	items, err := c.listAttachments(d.ID)
	if err != nil {
		return err
	}
	a, err := resolveAttachment(items, attRef)
	if err != nil {
		return err
	}
	if a.Kind != "file" {
		return exitError{1, fmt.Sprintf("附件 %q 是链接（%s），无法下载文件", attachmentLabel(a), a.URL)}
	}
	filename := safeAttachmentFilename(a)
	destPath := filename
	if f.out != "" {
		destPath = f.out
		if info, statErr := os.Stat(f.out); statErr == nil && info.IsDir() {
			destPath = filepath.Join(f.out, filename)
		}
	}
	endpoint := "/api/documents/" + url.PathEscape(d.ID) + "/attachments/" + url.PathEscape(a.ID) + "/file"
	written, err := c.downloadFile(endpoint, destPath)
	if err != nil {
		return err
	}
	if f.json {
		return writeJSON(out, attachmentDownloadResult{DocumentID: d.ID, Attachment: a, Path: destPath, Bytes: written})
	}
	fmt.Fprintf(out, "已下载  %s  %s -> %s（%s）\n", a.short(), attachmentLabel(a), destPath, formatSize(written))
	return nil
}

type attachmentRemoveResult struct {
	DocumentID string          `json:"documentId"`
	Removed    bool            `json:"removed"`
	Attachment paperAttachment `json:"attachment"`
}

func runAttachmentsRemove(c *client, f *options, docRef, attRef string, out io.Writer) error {
	d, err := c.resolve(docRef)
	if err != nil {
		return err
	}
	items, err := c.listAttachments(d.ID)
	if err != nil {
		return err
	}
	a, err := resolveAttachment(items, attRef)
	if err != nil {
		return err
	}
	endpoint := "/api/documents/" + url.PathEscape(d.ID) + "/attachments/" + url.PathEscape(a.ID)
	if err = c.delete(endpoint); err != nil {
		return err
	}
	if f.json {
		return writeJSON(out, attachmentRemoveResult{DocumentID: d.ID, Removed: true, Attachment: a})
	}
	fmt.Fprintf(out, "已删除  %s  %s\n", a.short(), attachmentLabel(a))
	return nil
}

func nonNilStrings(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

func validateLabels(values []string, label string) error {
	for _, v := range values {
		if strings.TrimSpace(v) == "" {
			return usageError("%s不能为空", label)
		}
	}
	return nil
}

// mergeLabels applies case-insensitive removals and idempotent additions while
// preserving all unrelated items and existing casing.
func mergeLabels(current, add, remove []string, label string) ([]string, error) {
	if err := validateLabels(add, label); err != nil {
		return nil, err
	}
	if err := validateLabels(remove, label); err != nil {
		return nil, err
	}
	removed := map[string]bool{}
	for _, r := range remove {
		removed[strings.ToLower(strings.TrimSpace(r))] = true
	}
	result := []string{}
	seen := map[string]bool{}
	for _, item := range current {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		key := strings.ToLower(item)
		if removed[key] || seen[key] {
			continue
		}
		seen[key] = true
		result = append(result, item)
	}
	for _, item := range add {
		item = strings.TrimSpace(item)
		key := strings.ToLower(item)
		if seen[key] {
			continue
		}
		seen[key] = true
		result = append(result, item)
	}
	return result, nil
}

type tagResult struct {
	DocumentID string   `json:"documentId"`
	Title      string   `json:"title"`
	Tags       []string `json:"tags"`
}

func tagFlags(fs *flag.FlagSet, f *options) {
	fs.Var(&f.add, "add", "添加标签（可重复指定）")
	fs.Var(&f.remove, "remove", "移除标签（可重复指定）")
}

func runTag(c *client, f *options, args []string, out io.Writer) error {
	ref, err := oneDocument(args, "tag")
	if err != nil {
		return err
	}
	if err := validateLabels(f.add, "标签"); err != nil {
		return err
	}
	if err := validateLabels(f.remove, "标签"); err != nil {
		return err
	}
	d, err := c.resolve(ref)
	if err != nil {
		return err
	}
	if len(f.add) == 0 && len(f.remove) == 0 {
		tags := nonNilStrings(d.Tags)
		if f.json {
			return writeJSON(out, tagResult{DocumentID: d.ID, Title: d.Title, Tags: tags})
		}
		if len(tags) == 0 {
			fmt.Fprintf(out, "%s  %s\n（这份文档还没有标签）\n", d.short(), d.Title)
			return nil
		}
		fmt.Fprintf(out, "%s  %s\n标签：%s\n", d.short(), d.Title, strings.Join(tags, "，"))
		return nil
	}
	next, err := mergeLabels(d.Tags, f.add, f.remove, "标签")
	if err != nil {
		return err
	}
	var updated document
	if err = c.patch("/api/documents/"+url.PathEscape(d.ID), map[string]any{"tags": next}, &updated); err != nil {
		return err
	}
	tags := nonNilStrings(updated.Tags)
	if f.json {
		return writeJSON(out, tagResult{DocumentID: updated.ID, Title: updated.Title, Tags: tags})
	}
	if len(tags) == 0 {
		fmt.Fprintf(out, "已更新  %s  %s\n标签：（无）\n", updated.short(), updated.Title)
		return nil
	}
	fmt.Fprintf(out, "已更新  %s  %s\n标签：%s\n", updated.short(), updated.Title, strings.Join(tags, "，"))
	return nil
}

type folderResult struct {
	DocumentID string   `json:"documentId"`
	Title      string   `json:"title"`
	Folders    []string `json:"folders"`
}

func folderFlags(fs *flag.FlagSet, f *options) {
	fs.Var(&f.add, "add", "添加分类（可重复指定，子分类用 / 分隔）")
	fs.Var(&f.remove, "remove", "移除分类（可重复指定）")
}

func runFolder(c *client, f *options, args []string, out io.Writer) error {
	ref, err := oneDocument(args, "folder")
	if err != nil {
		return err
	}
	if err := validateLabels(f.add, "分类"); err != nil {
		return err
	}
	if err := validateLabels(f.remove, "分类"); err != nil {
		return err
	}
	d, err := c.resolve(ref)
	if err != nil {
		return err
	}
	if len(f.add) == 0 && len(f.remove) == 0 {
		folders := nonNilStrings(d.Folders)
		if f.json {
			return writeJSON(out, folderResult{DocumentID: d.ID, Title: d.Title, Folders: folders})
		}
		if len(folders) == 0 {
			fmt.Fprintf(out, "%s  %s\n（这份文档还没有分类）\n", d.short(), d.Title)
			return nil
		}
		fmt.Fprintf(out, "%s  %s\n分类：%s\n", d.short(), d.Title, strings.Join(folders, "，"))
		return nil
	}
	next, err := mergeLabels(d.Folders, f.add, f.remove, "分类")
	if err != nil {
		return err
	}
	var updated document
	if err = c.patch("/api/documents/"+url.PathEscape(d.ID), map[string]any{"folders": next}, &updated); err != nil {
		return err
	}
	folders := nonNilStrings(updated.Folders)
	if f.json {
		return writeJSON(out, folderResult{DocumentID: updated.ID, Title: updated.Title, Folders: folders})
	}
	if len(folders) == 0 {
		fmt.Fprintf(out, "已更新  %s  %s\n分类：（无）\n", updated.short(), updated.Title)
		return nil
	}
	fmt.Fprintf(out, "已更新  %s  %s\n分类：%s\n", updated.short(), updated.Title, strings.Join(folders, "，"))
	return nil
}

var pollInterval = time.Second

type processingStage struct {
	Status  string `json:"status"`
	Detail  string `json:"detail"`
	Warning string `json:"warning,omitempty"`
}

type processingStatus struct {
	DocumentID        string           `json:"documentId"`
	Phase             string           `json:"phase"`
	Status            string           `json:"status"`
	Enabled           bool             `json:"enabled"`
	ManualTranslation bool             `json:"manualTranslation,omitempty"`
	Retranslating     bool             `json:"retranslating,omitempty"`
	Reparsing         bool             `json:"reparsing,omitempty"`
	PagesDone         int              `json:"pagesDone"`
	PagesTotal        int              `json:"pagesTotal"`
	TranslationsDone  int              `json:"translationsDone"`
	TranslationsTotal int              `json:"translationsTotal"`
	Detail            string           `json:"detail"`
	WaitReason        string           `json:"waitReason,omitempty"`
	Warning           string           `json:"warning,omitempty"`
	Translating       *processingStage `json:"translating,omitempty"`
	Converting        *processingStage `json:"converting,omitempty"`
	UpdatedAt         string           `json:"updatedAt,omitempty"`
}

type translationSummary struct {
	Total    int `json:"total"`
	Complete int `json:"complete"`
	Pending  int `json:"pending"`
	Running  int `json:"running"`
	Failed   int `json:"failed"`
	Idle     int `json:"idle"`
}

type chapterTranslateResult struct {
	Chapter    int    `json:"chapter"`
	Href       string `json:"href"`
	Title      string `json:"title,omitempty"`
	Queued     int    `json:"queued"`
	Characters int    `json:"characters"`
}

type translateResult struct {
	DocumentID   string                   `json:"documentId"`
	Title        string                   `json:"title"`
	Type         string                   `json:"type"`
	Library      string                   `json:"library"`
	Mode         string                   `json:"mode"`
	Status       string                   `json:"status"`
	Queued       bool                     `json:"queued"`
	Parsing      bool                     `json:"parsing,omitempty"`
	FromPage     int                      `json:"fromPage,omitempty"`
	ToPage       int                      `json:"toPage,omitempty"`
	FromChapter  int                      `json:"fromChapter,omitempty"`
	ToChapter    int                      `json:"toChapter,omitempty"`
	QueuedBlocks int                      `json:"queuedBlocks,omitempty"`
	Characters   int                      `json:"characters,omitempty"`
	Chapters     []chapterTranslateResult `json:"chapters,omitempty"`
	Waited       bool                     `json:"waited,omitempty"`
	Message      string                   `json:"message,omitempty"`
	Processing   *processingStatus        `json:"processing,omitempty"`
	Summary      *translationSummary      `json:"summary,omitempty"`
}

func (c *client) assistance(documentID string) (processingStatus, error) {
	var p processingStatus
	return p, c.get("/api/documents/"+url.PathEscape(documentID)+"/assistance", nil, &p)
}

func (c *client) setAssistance(documentID, action string) (processingStatus, error) {
	var p processingStatus
	_, err := c.post("/api/documents/"+url.PathEscape(documentID)+"/assistance", map[string]string{"action": action}, &p)
	return p, err
}

func (c *client) translationSummary(documentID string) (*translationSummary, error) {
	items := []struct {
		Status string `json:"status"`
	}{}
	if err := c.get("/api/documents/"+url.PathEscape(documentID)+"/translations", nil, &items); err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return nil, nil
	}
	summary := &translationSummary{Total: len(items)}
	for _, item := range items {
		switch item.Status {
		case "complete":
			summary.Complete++
		case "pending":
			summary.Pending++
		case "running":
			summary.Running++
		case "failed":
			summary.Failed++
		case "idle":
			summary.Idle++
		}
	}
	return summary, nil
}

func (c *client) pdfPageCount(documentID string) int {
	if p, err := c.assistance(documentID); err == nil && p.PagesTotal > 0 {
		return p.PagesTotal
	}
	var text documentText
	if err := c.get("/api/documents/"+url.PathEscape(documentID)+"/text", url.Values{"side": {"source"}}, &text); err == nil && text.Units > 0 {
		return text.Units
	}
	return 0
}

func translateFlags(fs *flag.FlagSet, f *options) {
	fs.StringVar(&f.pages, "pages", "", "PDF 页码范围，如 1-5 或 3（不传时论文库 PDF 触发整篇翻译）")
	fs.StringVar(&f.chapters, "chapters", "", "EPUB 章节范围（按阅读顺序），如 2 或 2-4")
	fs.BoolVar(&f.wait, "wait", false, "阻塞等待翻译完成或失败后再返回（默认立即返回触发状态）")
	fs.DurationVar(&f.timeout, "timeout", 30*time.Minute, "配合 --wait 使用的等待超时（0 表示不限）")
}

func triggerPaperWholeTranslation(c *client, d document) (translateResult, error) {
	result := translateResult{
		DocumentID: d.ID,
		Title:      d.Title,
		Type:       d.Type,
		Library:    d.Library,
		Mode:       "document",
	}
	p, err := c.assistance(d.ID)
	if err != nil {
		return result, err
	}
	if p.Phase == "learning" && !p.Retranslating {
		if !p.Enabled || (p.Status != "queued" && p.Status != "running") {
			updated, startErr := c.setAssistance(d.ID, "start")
			if startErr != nil {
				return result, startErr
			}
			p = updated
		}
		result.Status = "parsing"
		result.Parsing = true
		result.Queued = false
		result.Processing = &p
		result.Message = "PDF 正在进行版面解析，解析完成后才能开始翻译；可使用 --wait 等待解析并自动触发翻译，或稍后重试"
		return result, nil
	}
	if !p.Enabled || p.Status == "paused" || p.Status == "failed" {
		updated, startErr := c.setAssistance(d.ID, "start")
		if startErr != nil {
			return result, startErr
		}
		result.Queued = true
		result.Processing = &updated
		result.Status = updated.Status
		if result.Status == "" {
			result.Status = "queued"
		}
		return result, nil
	}
	var resp struct {
		Queued bool `json:"queued"`
	}
	_, err = c.post("/api/documents/"+url.PathEscape(d.ID)+"/translations", map[string]any{"blockId": "", "force": false}, &resp)
	var api apiError
	if errors.As(err, &api) && api.Status == 409 && api.Error() == "请先开始翻译" {
		updated, startErr := c.setAssistance(d.ID, "start")
		if startErr != nil {
			return result, startErr
		}
		result.Queued = true
		result.Processing = &updated
		result.Status = updated.Status
		if result.Status == "" {
			result.Status = "queued"
		}
		return result, nil
	}
	if err != nil {
		return result, err
	}
	if latest, assistErr := c.assistance(d.ID); assistErr == nil {
		p = latest
	}
	result.Queued = resp.Queued
	result.Processing = &p
	result.Status = p.Status
	if result.Status == "" {
		if resp.Queued {
			result.Status = "queued"
		} else {
			result.Status = "complete"
		}
	}
	return result, nil
}

func triggerPDFRangeTranslation(c *client, d document, from, to int) (translateResult, error) {
	result := translateResult{
		DocumentID: d.ID,
		Title:      d.Title,
		Type:       d.Type,
		Library:    d.Library,
		Mode:       "pages",
		FromPage:   from,
		ToPage:     to,
	}
	var resp struct {
		Queued     int  `json:"queued"`
		Characters int  `json:"characters"`
		NextPage   int  `json:"nextPage"`
		Parsing    bool `json:"parsing"`
	}
	_, err := c.post("/api/documents/"+url.PathEscape(d.ID)+"/translations/range", map[string]any{
		"fromPage":    from,
		"toPage":      to,
		"retranslate": false,
	}, &resp)
	var api apiError
	if errors.As(err, &api) && api.Status == 409 && api.Error() == "正文仍在解析中" {
		p, assistErr := c.assistance(d.ID)
		if assistErr == nil {
			if p.Phase == "learning" && (!p.Enabled || (p.Status != "queued" && p.Status != "running")) {
				if updated, startErr := c.setAssistance(d.ID, "start"); startErr == nil {
					p = updated
				}
			}
			result.Processing = &p
		}
		result.Status = "parsing"
		result.Parsing = true
		result.Queued = false
		result.Message = "PDF 正在进行版面解析，解析完成后才能按页翻译；可使用 --wait 等待解析并自动触发翻译，或稍后重试"
		return result, nil
	}
	if err != nil {
		return result, err
	}
	var pPtr *processingStatus
	if latest, assistErr := c.assistance(d.ID); assistErr == nil {
		pPtr = &latest
	}
	result.QueuedBlocks = resp.Queued
	result.Characters = resp.Characters
	result.Parsing = resp.Parsing
	result.Processing = pPtr
	switch {
	case resp.Parsing:
		result.Status = "parsing"
		result.Queued = false
		result.Message = "正在解析所选页面，解析完成后将自动开始翻译"
	case resp.Queued > 0:
		result.Status = "queued"
		result.Queued = true
	case pPtr != nil && (pPtr.Status == "running" || pPtr.Status == "queued"):
		result.Status = pPtr.Status
		result.Queued = false
	default:
		result.Status = "complete"
		result.Queued = false
		result.Message = "该页码范围内没有需要新增翻译的段落"
	}
	return result, nil
}

func triggerEPUBChaptersTranslation(c *client, d document, from, to int) (translateResult, error) {
	result := translateResult{
		DocumentID:  d.ID,
		Title:       d.Title,
		Type:        d.Type,
		Library:     d.Library,
		Mode:        "chapters",
		FromChapter: from,
	}
	var chaptersResp struct {
		Chapters []struct {
			Href       string `json:"href"`
			Title      string `json:"title"`
			Index      int    `json:"index"`
			Characters int    `json:"characters"`
		} `json:"chapters"`
	}
	if err := c.get("/api/documents/"+url.PathEscape(d.ID)+"/epub-chapters", url.Values{"summary": {"1"}}, &chaptersResp); err != nil {
		return result, err
	}
	if len(chaptersResp.Chapters) == 0 {
		return result, exitError{1, "这份 EPUB 没有可翻译的章节"}
	}
	if to == 0 {
		to = len(chaptersResp.Chapters)
	}
	if from < 1 || to > len(chaptersResp.Chapters) {
		return result, usageError("章节范围 %d-%d 超出范围（共 %d 章）", from, to, len(chaptersResp.Chapters))
	}
	result.ToChapter = to
	result.Chapters = make([]chapterTranslateResult, 0, to-from+1)
	for ch := from; ch <= to; ch++ {
		chapter := chaptersResp.Chapters[ch-1]
		var resp struct {
			Queued     int  `json:"queued"`
			Characters int  `json:"characters"`
			HasMore    bool `json:"hasMore"`
		}
		_, err := c.post("/api/documents/"+url.PathEscape(d.ID)+"/translations/chapter", map[string]any{
			"location": map[string]any{
				"type": "epub",
				"href": chapter.Href,
			},
			"retranslate": false,
		}, &resp)
		if err != nil {
			return result, err
		}
		result.QueuedBlocks += resp.Queued
		result.Characters += resp.Characters
		result.Chapters = append(result.Chapters, chapterTranslateResult{
			Chapter:    ch,
			Href:       chapter.Href,
			Title:      chapter.Title,
			Queued:     resp.Queued,
			Characters: resp.Characters,
		})
	}
	var pPtr *processingStatus
	if latest, assistErr := c.assistance(d.ID); assistErr == nil {
		pPtr = &latest
	}
	result.Processing = pPtr
	switch {
	case result.QueuedBlocks > 0:
		result.Status = "queued"
		result.Queued = true
	case pPtr != nil && (pPtr.Status == "running" || pPtr.Status == "queued"):
		result.Status = pPtr.Status
		result.Queued = false
	default:
		result.Status = "complete"
		result.Queued = false
		result.Message = "该章节范围内没有需要新增翻译的段落"
	}
	return result, nil
}

func formatTranslateFailure(prefix, detail string) string {
	detail = strings.TrimSpace(detail)
	if detail == "" {
		return prefix
	}
	return prefix + "：" + detail
}

func waitSleep(deadline time.Time, hasTimeout bool) {
	d := pollInterval
	if hasTimeout {
		if remaining := time.Until(deadline); remaining < d {
			d = remaining
		}
	}
	if d <= 0 {
		return
	}
	timer := time.NewTimer(d)
	<-timer.C
	timer.Stop()
}

func waitForTranslation(c *client, d document, result *translateResult, deferredTrigger func() (translateResult, error), timeout time.Duration) error {
	result.Waited = true
	waitingForDeferred := deferredTrigger != nil
	hasTimeout := timeout > 0
	var deadline time.Time
	if hasTimeout {
		deadline = time.Now().Add(timeout)
	}
	for {
		p, err := c.assistance(d.ID)
		if err != nil {
			return err
		}
		result.Processing = &p
		if p.Phase == "learning" && !p.Retranslating {
			switch p.Status {
			case "failed":
				result.Status = "failed"
				result.Parsing = false
				result.Message = formatTranslateFailure("PDF 版面解析失败", p.Detail)
				return exitError{1, result.Message}
			case "paused":
				result.Status = "paused"
				result.Parsing = false
				result.Message = formatTranslateFailure("PDF 版面解析已暂停", p.Detail)
				return exitError{1, result.Message}
			}
		} else {
			result.Parsing = false
			if waitingForDeferred {
				waitingForDeferred = false
				next, triggerErr := deferredTrigger()
				if triggerErr != nil {
					return triggerErr
				}
				next.Waited = true
				*result = next
				if next.Status == "complete" {
					if summary, sumErr := c.translationSummary(d.ID); sumErr == nil {
						result.Summary = summary
					}
					return nil
				}
				continue
			}
			stageDetail := p.Detail
			if p.Translating != nil && p.Translating.Detail != "" {
				stageDetail = p.Translating.Detail
			}
			switch {
			case p.Status == "complete" || p.Phase == "ready":
				result.Status = "complete"
				result.Message = ""
				if summary, sumErr := c.translationSummary(d.ID); sumErr == nil {
					result.Summary = summary
				}
				return nil
			case p.Status == "failed":
				result.Status = "failed"
				result.Message = stageDetail
				if summary, sumErr := c.translationSummary(d.ID); sumErr == nil {
					result.Summary = summary
				}
				return exitError{1, formatTranslateFailure("翻译失败", stageDetail)}
			case p.Status == "waiting":
				result.Status = "waiting"
				result.Message = stageDetail
				if summary, sumErr := c.translationSummary(d.ID); sumErr == nil {
					result.Summary = summary
				}
				return exitError{1, formatTranslateFailure("翻译等待模型配置或凭证", stageDetail)}
			case p.Status == "paused":
				if (result.Mode == "pages" || result.Mode == "chapters") && stageDetail == "其余段落等待手动翻译" {
					result.Status = "complete"
					result.Message = "所选范围翻译完成（其余段落等待手动翻译）"
					if summary, sumErr := c.translationSummary(d.ID); sumErr == nil {
						result.Summary = summary
					}
					return nil
				}
				result.Status = "paused"
				result.Message = stageDetail
				if summary, sumErr := c.translationSummary(d.ID); sumErr == nil {
					result.Summary = summary
				}
				return exitError{1, formatTranslateFailure("翻译已暂停", stageDetail)}
			}
		}
		if hasTimeout && !time.Now().Before(deadline) {
			result.Status = "timeout"
			result.Message = fmt.Sprintf("等待翻译超时（%s）", timeout)
			if summary, sumErr := c.translationSummary(d.ID); sumErr == nil {
				result.Summary = summary
			}
			return exitError{1, result.Message}
		}
		waitSleep(deadline, hasTimeout)
	}
}

func formatPageRange(from, to int) string {
	if from == to {
		return fmt.Sprintf("第 %d 页", from)
	}
	return fmt.Sprintf("第 %d–%d 页", from, to)
}

func formatChapterRange(from, to int) string {
	if from == to {
		return fmt.Sprintf("第 %d 章", from)
	}
	return fmt.Sprintf("第 %d–%d 章", from, to)
}

func writeTranslateText(out io.Writer, d document, result translateResult) {
	short := d.short()
	switch result.Status {
	case "parsing":
		switch result.Mode {
		case "pages":
			fmt.Fprintf(out, "正在解析版面  %s  %s（%s）\n", short, d.Title, formatPageRange(result.FromPage, result.ToPage))
		default:
			fmt.Fprintf(out, "正在解析版面  %s  %s\n", short, d.Title)
		}
		if result.Message != "" {
			fmt.Fprintln(out, result.Message)
		}
	case "complete":
		prefix := "翻译完成"
		if !result.Waited && !result.Queued {
			prefix = "无需新增翻译"
		}
		switch result.Mode {
		case "pages":
			fmt.Fprintf(out, "%s  %s  %s（%s）\n", prefix, short, d.Title, formatPageRange(result.FromPage, result.ToPage))
		case "chapters":
			fmt.Fprintf(out, "%s  %s  %s（%s）\n", prefix, short, d.Title, formatChapterRange(result.FromChapter, result.ToChapter))
		default:
			fmt.Fprintf(out, "%s  %s  %s\n", prefix, short, d.Title)
		}
		if result.Summary != nil {
			fmt.Fprintf(out, "译文统计：共 %d 段，已完成 %d 段，失败 %d 段\n", result.Summary.Total, result.Summary.Complete, result.Summary.Failed)
		}
		if result.Message != "" {
			fmt.Fprintln(out, result.Message)
		}
	case "queued", "running":
		switch result.Mode {
		case "pages":
			if result.QueuedBlocks > 0 {
				fmt.Fprintf(out, "已触发按页翻译  %s  %s（%s，入队 %d 段，约 %d 字）\n", short, d.Title, formatPageRange(result.FromPage, result.ToPage), result.QueuedBlocks, result.Characters)
			} else {
				fmt.Fprintf(out, "翻译进行中  %s  %s（%s）\n", short, d.Title, formatPageRange(result.FromPage, result.ToPage))
			}
		case "chapters":
			if result.QueuedBlocks > 0 {
				fmt.Fprintf(out, "已触发按章翻译  %s  %s（%s，入队 %d 段，约 %d 字）\n", short, d.Title, formatChapterRange(result.FromChapter, result.ToChapter), result.QueuedBlocks, result.Characters)
			} else {
				fmt.Fprintf(out, "翻译进行中  %s  %s（%s）\n", short, d.Title, formatChapterRange(result.FromChapter, result.ToChapter))
			}
		default:
			fmt.Fprintf(out, "已触发整篇翻译  %s  %s\n", short, d.Title)
		}
		if result.Processing != nil {
			if result.Processing.TranslationsTotal > 0 {
				fmt.Fprintf(out, "进度：%d/%d 段（%s）\n", result.Processing.TranslationsDone, result.Processing.TranslationsTotal, result.Processing.Detail)
			} else if result.Processing.Detail != "" {
				fmt.Fprintf(out, "状态：%s\n", result.Processing.Detail)
			}
		}
	default:
		fmt.Fprintf(out, "翻译未完成  %s  %s（%s）\n", short, d.Title, result.Status)
		if result.Message != "" {
			fmt.Fprintln(out, result.Message)
		}
	}
}

func runTranslate(c *client, f *options, args []string, out io.Writer) error {
	ref, err := oneDocument(args, "translate")
	if err != nil {
		return err
	}
	if f.pages != "" && f.chapters != "" {
		return usageError("--pages 和 --chapters 不能同时使用")
	}
	if f.timeout < 0 {
		return usageError("--timeout 不能为负数")
	}
	var from, to int
	if f.pages != "" {
		if from, to, err = parseRange(f.pages); err != nil {
			return err
		}
	}
	if f.chapters != "" {
		if from, to, err = parseRange(f.chapters); err != nil {
			return err
		}
	}
	d, err := c.resolve(ref)
	if err != nil {
		return err
	}
	if d.Type == "epub" {
		if f.pages != "" {
			return usageError("EPUB 不支持 --pages，请改用 --chapters")
		}
		if f.chapters == "" {
			return usageError("EPUB 图书请使用 --chapters 指定章节范围（如 --chapters 1 或 --chapters 1-3，--chapters 1- 表示全部章节）；服务端按章节翻译")
		}
	} else if d.Type == "pdf" {
		if f.chapters != "" {
			return usageError("PDF 不支持 --chapters，请改用 --pages")
		}
		if f.pages == "" && d.Library == "books" {
			return usageError("图书库 PDF 请使用 --pages 指定页码范围（如 --pages 1-20）；服务端仅支持论文库 PDF 整篇翻译")
		}
	} else {
		return exitError{1, fmt.Sprintf("不支持翻译 %q 类型的文档", d.Type)}
	}

	var result translateResult
	var deferredTrigger func() (translateResult, error)
	switch {
	case d.Type == "epub":
		result, err = triggerEPUBChaptersTranslation(c, d, from, to)
	case f.pages != "":
		if to == 0 {
			pages := c.pdfPageCount(d.ID)
			if pages == 0 {
				return usageError("未解析的 PDF 无法自动推断总页数，请明确指定结束页（如 --pages %d-20）", from)
			}
			if from > pages {
				return usageError("页码范围 %d- 超出总页数（共 %d 页）", from, pages)
			}
			to = pages
		}
		result, err = triggerPDFRangeTranslation(c, d, from, to)
		if err == nil && result.Parsing && d.Library == "papers" {
			deferredTrigger = func() (translateResult, error) {
				return triggerPDFRangeTranslation(c, d, from, to)
			}
		}
	default:
		result, err = triggerPaperWholeTranslation(c, d)
		if err == nil && result.Parsing {
			deferredTrigger = func() (translateResult, error) {
				return triggerPaperWholeTranslation(c, d)
			}
		}
	}
	if err != nil {
		return err
	}

	var waitErr error
	if f.wait && (result.Status != "complete" || deferredTrigger != nil) {
		waitErr = waitForTranslation(c, d, &result, deferredTrigger, f.timeout)
	}
	if f.json {
		if err := writeJSON(out, result); err != nil {
			return err
		}
		return waitErr
	}
	writeTranslateText(out, d, result)
	return waitErr
}

type classifyResult struct {
	DocumentID           string `json:"documentId"`
	Title                string `json:"title"`
	Type                 string `json:"type"`
	Library              string `json:"library"`
	Category             string `json:"category"`
	CategorySource       string `json:"categorySource"`
	ClassificationStatus string `json:"classificationStatus"`
	ClassificationError  string `json:"classificationError,omitempty"`
	Waited               bool   `json:"waited,omitempty"`
	Timeout              bool   `json:"timeout,omitempty"`
}

func categoryLabel(category string) string {
	switch category {
	case "book":
		return "图书"
	case "article":
		return "文章"
	case "paper":
		return "论文"
	default:
		return category
	}
}

func classifyFlags(fs *flag.FlagSet, f *options) {
	fs.BoolVar(&f.wait, "wait", false, "阻塞等待 AI 分类完成或失败后再返回（默认立即返回当前状态）")
	fs.DurationVar(&f.timeout, "timeout", 5*time.Minute, "配合 --wait 使用的等待超时（0 表示不限）")
}

func (c *client) findDocumentByID(id string) (document, error) {
	docs, err := c.documents()
	if err != nil {
		return document{}, err
	}
	for _, d := range docs {
		if d.ID == id {
			return d, nil
		}
	}
	return document{}, exitError{1, fmt.Sprintf("文档 %s 不存在", id)}
}

func runClassify(c *client, f *options, args []string, out io.Writer) error {
	ref, err := oneDocument(args, "classify")
	if err != nil {
		return err
	}
	if f.timeout < 0 {
		return usageError("--timeout 不能为负数")
	}
	d, err := c.resolve(ref)
	if err != nil {
		return err
	}
	var updated document
	if _, err = c.post("/api/documents/"+url.PathEscape(d.ID)+"/classification", nil, &updated); err != nil {
		return err
	}
	result := classifyResult{
		DocumentID:           updated.ID,
		Title:                updated.Title,
		Type:                 updated.Type,
		Library:              updated.Library,
		Category:             updated.Category,
		CategorySource:       updated.CategorySource,
		ClassificationStatus: updated.ClassificationStatus,
		ClassificationError:  updated.ClassificationError,
	}
	var waitErr error
	if f.wait && (result.ClassificationStatus == "pending" || result.ClassificationStatus == "running") {
		result.Waited = true
		hasTimeout := f.timeout > 0
		var deadline time.Time
		if hasTimeout {
			deadline = time.Now().Add(f.timeout)
		}
		for {
			if hasTimeout && !time.Now().Before(deadline) {
				result.Timeout = true
				waitErr = exitError{1, fmt.Sprintf("等待 AI 分类超时（%s）", f.timeout)}
				break
			}
			waitSleep(deadline, hasTimeout)
			current, readErr := c.findDocumentByID(d.ID)
			if readErr != nil {
				return readErr
			}
			result.Category = current.Category
			result.CategorySource = current.CategorySource
			result.ClassificationStatus = current.ClassificationStatus
			result.ClassificationError = current.ClassificationError
			if current.ClassificationStatus == "done" || current.CategorySource == "manual" {
				break
			}
			if current.ClassificationStatus == "failed" {
				waitErr = exitError{1, formatTranslateFailure("AI 分类失败", current.ClassificationError)}
				break
			}
		}
	} else if result.ClassificationStatus == "failed" {
		waitErr = exitError{1, formatTranslateFailure("AI 分类失败", result.ClassificationError)}
	}
	if f.json {
		if err := writeJSON(out, result); err != nil {
			return err
		}
		return waitErr
	}
	switch {
	case result.Timeout:
		fmt.Fprintf(out, "等待分类超时  %s  %s（状态：%s）\n", updated.short(), updated.Title, result.ClassificationStatus)
	case result.ClassificationStatus == "done":
		fmt.Fprintf(out, "已完成分类  %s  %s\n类型：%s（%s，来源：%s）\n", updated.short(), updated.Title, categoryLabel(result.Category), result.Category, result.CategorySource)
	case result.ClassificationStatus == "running":
		fmt.Fprintf(out, "正在分类中  %s  %s\n当前类型：%s（%s，状态：running）\n", updated.short(), updated.Title, categoryLabel(result.Category), result.Category)
	case result.ClassificationStatus == "failed":
		fmt.Fprintf(out, "分类失败  %s  %s：%s\n", updated.short(), updated.Title, result.ClassificationError)
	default:
		fmt.Fprintf(out, "已加入分类队列  %s  %s\n当前类型：%s（%s，状态：%s）\n", updated.short(), updated.Title, categoryLabel(result.Category), result.Category, result.ClassificationStatus)
	}
	return waitErr
}

func importFlags(fs *flag.FlagSet, f *options) {
	fs.StringVar(&f.library, "library", "papers", "导入论文库（papers）或图书库（books）")
	fs.BoolVar(&f.allowLarge, "allow-large", false, "超过 100 页且大于 100 MB 的 PDF 仍导入论文库")
	fs.Var(&f.tags, "tag", "导入后添加标签（可重复指定）")
	fs.Var(&f.folders, "folder", "导入后添加分类（可重复指定）")
	fs.BoolVar(&f.translate, "translate", false, "导入成功后触发翻译（仅论文库 PDF；未解析完成的 PDF 会确保解析队列已启动）")
	fs.BoolVar(&f.classify, "classify", false, "导入成功后触发 AI 自动分类")
}

type importTranslationResult struct {
	Status  string `json:"status"`
	Queued  bool   `json:"queued"`
	Parsing bool   `json:"parsing,omitempty"`
	Message string `json:"message,omitempty"`
	Error   string `json:"error,omitempty"`
}

type importClassificationResult struct {
	Status         string `json:"status"`
	Category       string `json:"category,omitempty"`
	CategorySource string `json:"categorySource,omitempty"`
	Error          string `json:"error,omitempty"`
}

type importResult struct {
	File            string                      `json:"file"`
	Status          string                      `json:"status"`
	Document        *document                   `json:"document,omitempty"`
	MetadataApplied *bool                       `json:"metadataApplied,omitempty"`
	Translation     *importTranslationResult    `json:"translation,omitempty"`
	Classification  *importClassificationResult `json:"classification,omitempty"`
	Error           string                      `json:"error,omitempty"`
}

func formatImportSuffix(result importResult, hasTags, hasFolders bool) string {
	parts := []string{}
	if hasTags || hasFolders {
		if result.MetadataApplied != nil && !*result.MetadataApplied {
			parts = append(parts, result.Error)
		} else if result.Document != nil {
			if hasTags {
				parts = append(parts, "标签："+strings.Join(nonNilStrings(result.Document.Tags), "，"))
			}
			if hasFolders {
				parts = append(parts, "分类："+strings.Join(nonNilStrings(result.Document.Folders), "，"))
			}
		}
	}
	if result.Translation != nil {
		switch result.Translation.Status {
		case "parsing":
			parts = append(parts, "翻译：等待版面解析完成")
		case "skipped":
			parts = append(parts, "翻译：需按页或按章指定")
		case "failed":
			parts = append(parts, "翻译失败："+result.Translation.Error)
		case "complete":
			parts = append(parts, "翻译：已完成")
		default:
			parts = append(parts, "翻译：已入队")
		}
	}
	if result.Classification != nil {
		switch result.Classification.Status {
		case "done":
			parts = append(parts, "AI分类："+categoryLabel(result.Classification.Category))
		case "running":
			parts = append(parts, "AI分类：运行中")
		case "failed":
			parts = append(parts, "AI分类失败："+result.Classification.Error)
		default:
			parts = append(parts, "AI分类：已入队")
		}
	}
	if len(parts) == 0 {
		return ""
	}
	if (hasTags || hasFolders) && result.MetadataApplied != nil && !*result.MetadataApplied && result.Translation == nil && result.Classification == nil {
		return fmt.Sprintf("（%s）", result.Error)
	}
	return "  [" + strings.Join(parts, "；") + "]"
}

func runImport(c *client, f *options, args []string, out io.Writer) error {
	if len(args) == 0 {
		return usageError("用法：neoread import <文件…>")
	}
	if f.library != "papers" && f.library != "books" {
		return usageError("--library 只能是 papers 或 books")
	}
	if err := validateLabels(f.tags, "标签"); err != nil {
		return err
	}
	if err := validateLabels(f.folders, "分类"); err != nil {
		return err
	}
	results := []importResult{}
	failed := 0
	for _, path := range args {
		result := importResult{File: path}
		ext := strings.ToLower(filepath.Ext(path))
		info, statErr := os.Stat(path)
		switch {
		case statErr != nil:
			result.Status, result.Error = "failed", "无法读取文件"
		case info.IsDir():
			result.Status, result.Error = "failed", "这是一个目录"
		case ext != ".pdf" && ext != ".epub":
			result.Status, result.Error = "failed", "只支持 PDF 和 EPUB"
		default:
			var d document
			status, err := c.upload(path, f.library, f.allowLarge, &d)
			var api apiError
			switch {
			case errors.As(err, &api) && api.Body["code"] == "large-paper":
				result.Status, result.Error = "failed", fmt.Sprintf("%v（%v 页）。加 --allow-large 仍导入论文库，或用 --library books 导入图书库", api, api.Body["pages"])
			case err != nil:
				var exit exitError
				if errors.As(err, &exit) {
					return err
				}
				result.Status, result.Error = "failed", err.Error()
			case status == 201:
				result.Status, result.Document = "imported", &d
			default:
				result.Status, result.Document = "existing", &d
			}
		}
		fileFailed := result.Status == "failed"
		if !fileFailed && (len(f.tags) > 0 || len(f.folders) > 0) {
			patch := map[string]any{}
			if len(f.tags) > 0 {
				merged, err := mergeLabels(result.Document.Tags, f.tags, nil, "标签")
				if err != nil {
					return err
				}
				patch["tags"] = merged
			}
			if len(f.folders) > 0 {
				merged, err := mergeLabels(result.Document.Folders, f.folders, nil, "分类")
				if err != nil {
					return err
				}
				patch["folders"] = merged
			}
			var updated document
			if err := c.patch("/api/documents/"+url.PathEscape(result.Document.ID), patch, &updated); err != nil {
				var exit exitError
				if errors.As(err, &exit) {
					return err
				}
				applied := false
				result.MetadataApplied = &applied
				result.Error = fmt.Sprintf("已入库，但更新标签/分类失败：%v", err)
				fileFailed = true
			} else {
				result.Document = &updated
				applied := true
				result.MetadataApplied = &applied
			}
		}
		if result.Status != "failed" && f.translate {
			if result.Document.Type == "pdf" && result.Document.Library == "papers" {
				tr, err := triggerPaperWholeTranslation(c, *result.Document)
				if err != nil {
					var exit exitError
					if errors.As(err, &exit) {
						return err
					}
					result.Translation = &importTranslationResult{Status: "failed", Error: err.Error()}
					fileFailed = true
				} else {
					result.Translation = &importTranslationResult{
						Status:  tr.Status,
						Queued:  tr.Queued,
						Parsing: tr.Parsing,
						Message: tr.Message,
					}
				}
			} else {
				result.Translation = &importTranslationResult{
					Status:  "skipped",
					Queued:  false,
					Message: "图书/EPUB 需按页或按章节翻译，请运行 neoread translate <文档> --pages/--chapters",
				}
			}
		}
		if result.Status != "failed" && f.classify {
			var classified document
			if _, err := c.post("/api/documents/"+url.PathEscape(result.Document.ID)+"/classification", nil, &classified); err != nil {
				var exit exitError
				if errors.As(err, &exit) {
					return err
				}
				result.Classification = &importClassificationResult{Status: "failed", Error: err.Error()}
				fileFailed = true
			} else {
				result.Document = &classified
				result.Classification = &importClassificationResult{
					Status:         classified.ClassificationStatus,
					Category:       classified.Category,
					CategorySource: classified.CategorySource,
				}
			}
		}
		if fileFailed {
			failed++
		}
		results = append(results, result)
		if !f.json {
			suffix := formatImportSuffix(result, len(f.tags) > 0, len(f.folders) > 0)
			switch result.Status {
			case "imported":
				fmt.Fprintf(out, "已导入  %s  %s%s\n", result.Document.short(), result.Document.Title, suffix)
			case "existing":
				fmt.Fprintf(out, "已存在  %s  %s（%s）%s\n", result.Document.short(), result.Document.Title, map[string]string{"papers": "论文库", "books": "图书库"}[result.Document.Library], suffix)
			default:
				fmt.Fprintf(out, "失败    %s：%s\n", path, result.Error)
			}
		}
	}
	if f.json {
		if err := writeJSON(out, results); err != nil {
			return err
		}
	}
	if failed > 0 {
		return exitError{1, fmt.Sprintf("%d 个文件导入失败", failed)}
	}
	return nil
}
