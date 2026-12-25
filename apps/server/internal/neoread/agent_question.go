package neoread

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"neoread.local/server/internal/runtimeenv"
)

func (o AgentOptions) configureSearch(cfg *AIConfig) error {
	if o.SearchProvider == "" && o.SearchURL == "" && o.SearchKey == "" && !o.SearchKeyStdin {
		return nil
	}
	if o.SearchProvider == "deepseek" && strings.TrimSpace(o.SearchKey) == "" {
		return errors.New("DeepSeek 备用搜索 API 需要独立密钥")
	}
	if o.SearchProvider == "auto" && (o.SearchURL != "" || o.SearchKey != "" || o.SearchKeyStdin) {
		return errors.New("自动联网搜索不接受搜索地址或密钥")
	}
	if o.SearchProvider == "" || o.SearchProvider == "keenable" && o.SearchURL != "" {
		return errors.New("请指定 --search-provider；Keenable 使用固定地址")
	}
	search := &WebSearchConfig{Provider: o.SearchProvider, URL: o.SearchURL, Key: o.SearchKey}
	if err := mergeWebSearchConfig(search, nil); err != nil {
		return err
	}
	cfg.WebSearch = search
	return validateWebSearchConfig(*cfg)
}

func (o AgentOptions) searchEnabled(cfg AIConfig) bool {
	if o.WebSearch != nil {
		return *o.WebSearch
	}
	return webSearchEnabled(cfg, o.Provider)
}

type agentForm struct {
	bytes.Buffer
	contentType string
}

// Use the same JSON / multipart request as the renderer. Explicit input files
// are confined to the selected workspace.
func (s *Server) agentQuestion(ctx context.Context, turn *agentTurn, o AgentOptions, dir string, libraries []string) (any, error) {
	if o.searchEnabled(turn.config) {
		if err := validateWebSearchConfig(turn.config); err != nil {
			return nil, err
		}
	}
	if len(o.Attachments) > 4 || len(o.Documents) > 32 || len(o.Seeds) > 32 {
		return nil, errors.New("最多 4 个附件、32 份指定文档和 32 份书库文件")
	}
	if len(o.Steer) > maxRunInstructions {
		return nil, errors.New("补充指令过多")
	}
	for _, v := range o.Steer {
		if strings.TrimSpace(v) == "" || len(v) > maxInstructionBytes || strings.ContainsRune(v, 0) {
			return nil, errors.New("补充指令无效或过长")
		}
	}
	q := chatRequest{Provider: o.Provider, Prompt: strings.TrimSpace(o.Prompt), Context: new(string), Libraries: libraries, WebSearch: o.WebSearch, Skill: o.Skill}
	if o.Approval == "each" {
		q.ApprovalPolicy = "each"
	}
	if len(o.Attachments)+len(o.Documents)+len(o.Seeds) == 0 && o.Skill == "" && o.FocusDocument == "" {
		return q, nil
	}
	if o.Workspace == "" {
		return nil, errors.New("附件、文档和技能需要 --workspace")
	}
	root, err := openScopedWorkspace(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if o.Skill != "" {
		if filepath.Base(o.Skill) != o.Skill || o.Skill == "." || o.Skill == ".." {
			return nil, errors.New("技能名称无效")
		}
		for _, source := range localSkillSources {
			name := filepath.Join("."+source, "skills", o.Skill, skillFilename)
			data, e := agentReadFile(root, name, maxSkillBytes)
			if e != nil {
				continue
			}
			meta, body, ok := parseSkill(data)
			if ok && meta.Name == o.Skill {
				turn.skill = &chatSkill{name: meta.Name, body: body}
				break
			}
		}
		if turn.skill == nil {
			return nil, errors.New("工作区没有对应的有效 SKILL.md")
		}
	}
	if err := s.agentDocuments(ctx, root, o, &q); err != nil {
		return nil, err
	}
	if len(o.Attachments) == 0 {
		return q, nil
	}
	form := &agentForm{}
	w := multipart.NewWriter(form)
	form.contentType = w.FormDataContentType()
	if err := w.WriteField("input", jsonText(q)); err != nil {
		return nil, err
	}
	total := 0
	for _, name := range o.Attachments {
		data, err := agentReadFile(root, name, 16<<20)
		if err != nil {
			return nil, err
		}
		total += len(data)
		if total > 32<<20 {
			return nil, errors.New("附件总大小不能超过 32 MiB")
		}
		if strings.EqualFold(filepath.Ext(name), ".pdf") {
			if !bytes.HasPrefix(data, []byte("%PDF-")) {
				return nil, errors.New("附件不是 PDF")
			}
			node, extractor := os.Getenv("NEOREAD_NODE"), os.Getenv("NEOREAD_AGENT_PDF")
			if !filepath.IsAbs(node) || !filepath.IsAbs(extractor) || filepath.Base(extractor) != "agent-pdf.mjs" {
				return nil, errors.New("请从 agent:run 启动 PDF 附件提取器")
			}
			child, cancel := context.WithTimeout(ctx, 30*time.Second)
			cmd := runtimeenv.CommandContext(child, node, extractor)
			cmd.Stdin = bytes.NewReader(data)
			data, err = cmd.Output()
			cancel()
			if err != nil || len(data) == 0 {
				return nil, errors.New("无法提取 PDF 附件正文，请检查文件与大小限制")
			}
		}
		part, err := w.CreateFormFile("files", filepath.Base(name))
		if err != nil {
			return nil, err
		}
		if _, err = part.Write(data); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return form, nil
}

func agentOpenFile(root *os.Root, name string, limit int64) (*os.File, error) {
	bad := errors.New("输入文件须为工作区内可读、非空且未超限的普通文件")
	if !filepath.IsLocal(name) || strings.ContainsAny(name, "\r\n") {
		return nil, bad
	}
	f, err := root.OpenFile(name, os.O_RDONLY|skillReadFlags, 0)
	if err != nil {
		return nil, bad
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > limit {
		_ = f.Close()
		return nil, bad
	}
	return f, nil
}
func agentReadFile(root *os.Root, name string, limit int64) ([]byte, error) {
	f, err := agentOpenFile(root, name, limit)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(b)) > limit {
		return nil, errors.New("读取工作区文件失败或超过限制")
	}
	return b, nil
}

// Import explicit inputs once. Focus is navigation for this turn, never an
// implicit addition to the allowlist or a substitute for the chat corpus.
func (s *Server) agentDocuments(ctx context.Context, root *os.Root, o AgentOptions, q *chatRequest) error {
	for _, name := range o.Seeds {
		if name == o.FocusDocument || slices.Contains(o.Documents, name) {
			continue
		}
		if _, err := s.agentImport(ctx, root, name, q.Libraries); err != nil {
			return err
		}
	}
	var focus Document
	for _, name := range o.Documents {
		doc, err := s.agentImport(ctx, root, name, q.Libraries)
		if err != nil {
			return err
		}
		q.DocumentIDs = append(q.DocumentIDs, doc.ID)
		if name == o.FocusDocument {
			focus = doc
		}
	}
	if o.FocusDocument == "" {
		return nil
	}
	if focus.ID == "" {
		var err error
		focus, err = s.agentImport(ctx, root, o.FocusDocument, q.Libraries)
		if err != nil {
			return err
		}
		if len(q.DocumentIDs) > 0 && !slices.Contains(q.DocumentIDs, focus.ID) {
			return errors.New("--focus-document 必须在 --document 指定的范围内")
		}
	}
	q.FocusedDocumentID = focus.ID
	switch {
	case o.Page > 0:
		if total, err := pdfPageCount(s.Store.File(focus)); err == nil && o.Page > total {
			return errors.New("--page 超出 PDF 页数")
		}
		q.ReadingLocation = mustJSON(map[string]any{"type": "pdf", "page": o.Page})
	case o.Href != "":
		manifest, err := s.readerManifest(focus.ID)
		if err != nil {
			return errors.New("无法读取 EPUB 章节目录")
		}
		chapter, _, _ := strings.Cut(o.Href, "#")
		if !slices.ContainsFunc(manifest.ReadingOrder, func(link epubReaderLink) bool {
			href, _, _ := strings.Cut(link.Href, "#")
			return href == chapter
		}) {
			return errors.New("--href 不在 EPUB 阅读顺序中")
		}
		q.ReadingLocation = mustJSON(map[string]string{"type": "epub", "href": o.Href})
	}
	return nil
}

func (s *Server) agentImport(ctx context.Context, root *os.Root, name string, libraries []string) (Document, error) {
	library := libraries[0]
	if prefix, rest, ok := strings.Cut(name, ":"); ok && validLibrary(prefix) {
		library, name = prefix, rest
	} else if len(libraries) > 1 {
		return Document{}, errors.New("多书库输入请使用 papers:路径 或 books:路径")
	}
	if !slices.Contains(libraries, library) {
		return Document{}, errors.New("文件不在所选书库范围内")
	}
	f, err := agentOpenFile(root, name, maxImportBytes)
	if err != nil {
		return Document{}, err
	}
	defer f.Close()
	if ext := strings.ToLower(filepath.Ext(name)); ext != ".pdf" && ext != ".epub" {
		return Document{}, errors.New("指定文档须为 PDF 或 EPUB")
	}
	tmp, err := os.CreateTemp(s.Store.Root, "import-*")
	if err != nil {
		return Document{}, errors.New("无法暂存文档")
	}
	defer os.Remove(tmp.Name())
	stop := context.AfterFunc(ctx, func() { _ = f.Close() })
	defer stop()
	_, err = io.Copy(tmp, io.LimitReader(f, maxImportBytes+1))
	if tmp.Close() != nil || err != nil {
		return Document{}, errors.New("无法暂存文档")
	}
	doc, _, err := s.importFile(ctx, tmp.Name(), filepath.Base(name), library, false)
	if err == nil && doc.Library != library {
		return Document{}, errors.New("相同文档已属于另一书库")
	}
	return doc, err
}

func (w *agentStream) follow(o AgentOptions, store *Store, run ChatRun) error {
	w.steer = o.Steer
	w.answers = o.ApprovalAnswers
	for {
		path := fmt.Sprintf("%s/events?items=1&after=%d", w.base, w.seq)
		if err := w.client.request(w.ctx, "GET", path, nil, w); err != nil {
			return err
		}
		if w.terminal && len(w.steer) > 0 {
			return errors.New("本轮已结束，未发送补充指令")
		}
		if !w.failed || !o.AskContinue || w.confirm == nil || w.ctx.Err() != nil {
			return w.failure
		}
		latest, err := store.latestChatRun(run.SessionID)
		if err != nil || latest.ID != run.ID || !latest.Resumable || w.confirm(w.ctx, "本轮已中断，从已确认的检查点继续（可能产生额外费用）？", false) != "approve" {
			return w.failure
		}
		if err := w.client.call(w.ctx, "POST", w.base+"/continue", nil, nil); err != nil {
			return err
		}
		w.failure = nil
		w.failed = false
		if err := w.output.Encode(map[string]string{"event": "continued", "runId": run.ID}); err != nil {
			return err
		}
	}
}
