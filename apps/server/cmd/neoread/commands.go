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
	ID                string   `json:"id"`
	Type              string   `json:"type"`
	Title             string   `json:"title"`
	Author            string   `json:"author"`
	Library           string   `json:"library"`
	Tags              []string `json:"tags"`
	Folders           []string `json:"folders"`
	ReadingStatus     string   `json:"readingStatus"`
	Percentage        float64  `json:"percentage"`
	NoteCount         int      `json:"noteCount"`
	HighlightCount    int      `json:"highlightCount"`
	OpenQuestionCount int      `json:"openQuestionCount"`
	CreatedAt         string   `json:"createdAt"`
	Metadata          metadata `json:"metadata"`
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

func importFlags(fs *flag.FlagSet, f *options) {
	fs.StringVar(&f.library, "library", "papers", "导入论文库（papers）或图书库（books）")
	fs.BoolVar(&f.allowLarge, "allow-large", false, "超过 100 页且大于 100 MB 的 PDF 仍导入论文库")
	fs.Var(&f.tags, "tag", "导入后添加标签（可重复指定）")
	fs.Var(&f.folders, "folder", "导入后添加分类（可重复指定）")
}

type importResult struct {
	File            string    `json:"file"`
	Status          string    `json:"status"`
	Document        *document `json:"document,omitempty"`
	MetadataApplied *bool     `json:"metadataApplied,omitempty"`
	Error           string    `json:"error,omitempty"`
}

func formatImportMetadataSuffix(result importResult, hasTags, hasFolders bool) string {
	if !hasTags && !hasFolders {
		return ""
	}
	if result.MetadataApplied != nil && !*result.MetadataApplied {
		return fmt.Sprintf("（%s）", result.Error)
	}
	if result.Document == nil {
		return ""
	}
	parts := []string{}
	if hasTags {
		parts = append(parts, "标签："+strings.Join(nonNilStrings(result.Document.Tags), "，"))
	}
	if hasFolders {
		parts = append(parts, "分类："+strings.Join(nonNilStrings(result.Document.Folders), "，"))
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
		if result.Status == "failed" {
			failed++
		} else if len(f.tags) > 0 || len(f.folders) > 0 {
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
				failed++
			} else {
				result.Document = &updated
				applied := true
				result.MetadataApplied = &applied
			}
		}
		results = append(results, result)
		if !f.json {
			suffix := formatImportMetadataSuffix(result, len(f.tags) > 0, len(f.folders) > 0)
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
