package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/draw"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	_ "golang.org/x/image/webp"
)

var epubBlockIDPattern = regexp.MustCompile(`^e-[0-9a-f]{32}$`)

// Go cannot draw SVG; the renderer rasterizes it and stores the PNG here,
// named by block ID so it cannot collide with a publication's own file.
const epubRasterDir = "block-images"

func epubVectorImage(name string) bool {
	return strings.EqualFold(path.Ext(name), ".svg")
}

// errEPUBRasterMissing: an SVG block whose PNG the renderer has not stored yet.
var errEPUBRasterMissing = errors.New("矢量图尚未转换，请在阅读器中重新操作这张图")

// epubImageBlock finds an image block by its generated ID.
func (s *Server) epubImageBlock(documentID, blockID string) (EPUBReadingBlock, error) {
	if !epubBlockIDPattern.MatchString(blockID) {
		return EPUBReadingBlock{}, errors.New("图片编号无效")
	}
	blocks, err := s.readEPUBBlocks(documentID)
	if err != nil {
		return EPUBReadingBlock{}, errors.New("图片索引不可用")
	}
	for _, b := range blocks {
		if b.ID == blockID && b.Image != "" {
			return b, nil
		}
	}
	return EPUBReadingBlock{}, errors.New("这份文档中没有此图片")
}

// readEPUBBlockImage converts an EPUB image block to PNG, the format every
// image attachment, copy and preview path already uses for PDF blocks.
func (s *Server) readEPUBBlockImage(documentID, blockID string) (PDFBlock, []byte, error) {
	b, err := s.epubImageBlock(documentID, blockID)
	if err != nil {
		return PDFBlock{}, nil, err
	}
	block := PDFBlock{ID: b.ID, Label: "image", Text: b.Text, Caption: b.Text, Image: b.Image}
	name, err := safeResource(b.Image)
	if err != nil {
		return block, nil, errors.New("图片附件不可读")
	}
	vector := epubVectorImage(name)
	if vector {
		name = epubRasterDir + "/" + b.ID + ".png"
	}
	root, err := os.OpenRoot(filepath.Join(s.Store.Root, "cache", documentID))
	if err != nil {
		return block, nil, err
	}
	defer root.Close()
	file, err := root.Open(filepath.FromSlash(name))
	if vector && errors.Is(err, os.ErrNotExist) {
		return block, nil, errEPUBRasterMissing
	}
	if err != nil {
		return block, nil, errors.New("图片附件不可读")
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, (16<<20)+1))
	if err != nil || len(data) > 16<<20 {
		return block, nil, errors.New("图片附件过大或不可读")
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 || int64(config.Width)*int64(config.Height) > 32_000_000 {
		return block, nil, errors.New("图片格式暂不支持")
	}
	if format == "png" {
		return block, data, nil
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return block, nil, errors.New("图片格式暂不支持")
	}
	switch decoded.(type) {
	case *image.NRGBA, *image.RGBA, *image.Paletted, *image.Gray:
	default:
		// JPEG's and WebP's YCbCr would otherwise encode as a 16-bit PNG.
		rgba := image.NewNRGBA(decoded.Bounds())
		draw.Draw(rgba, rgba.Bounds(), decoded, decoded.Bounds().Min, draw.Src)
		decoded = rgba
	}
	var out bytes.Buffer
	if err = png.Encode(&out, decoded); err != nil || out.Len() > 16<<20 {
		return block, nil, errors.New("图片附件过大或不可读")
	}
	return block, out.Bytes(), nil
}

// saveEPUBBlockRaster stores the renderer's PNG of an SVG image block.
func (s *Server) saveEPUBBlockRaster(w http.ResponseWriter, r *http.Request) {
	documentID, blockID := r.PathValue("id"), r.PathValue("block")
	if !s.activeNoteImageDocument(w, documentID) {
		return
	}
	if d, err := s.Store.Document(documentID); err != nil || d.Type != "epub" {
		fail(w, 404, "这份文档中没有此图片")
		return
	}
	b, err := s.epubImageBlock(documentID, blockID)
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if !epubVectorImage(b.Image) {
		fail(w, 409, "这张图片无需转换")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<20))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		fail(w, 413, "图片附件过大")
		return
	}
	if err != nil {
		fail(w, 400, "图片上传未完成")
		return
	}
	config, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 || int64(config.Width)*int64(config.Height) > 32_000_000 {
		fail(w, 415, "仅接受 PNG 图片")
		return
	}
	storageFailure := func(phase string) {
		s.diagnosticEvent(slog.LevelError, "epub.image_raster.save_failed", "requestId", requestID(r.Context()), "errorCode", "storage", "phase", phase)
		fail(w, 500, "无法保存图片")
	}
	dir := filepath.Join(s.Store.Root, "cache", documentID, epubRasterDir)
	if err = os.MkdirAll(dir, 0o700); err != nil {
		storageFailure("create_dir")
		return
	}
	temp, err := os.CreateTemp(dir, ".raster-*")
	if err != nil {
		storageFailure("create_temp")
		return
	}
	defer os.Remove(temp.Name())
	if _, err = temp.Write(data); err != nil {
		temp.Close()
		storageFailure("write_temp")
		return
	}
	if err = temp.Close(); err != nil {
		storageFailure("write_temp")
		return
	}
	if err = os.Rename(temp.Name(), filepath.Join(dir, b.ID+".png")); err != nil {
		storageFailure("rename")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type ImageAttachment struct {
	ID      string `json:"id"`
	Page    int    `json:"page"`
	Label   string `json:"label"`
	Caption string `json:"caption,omitempty"`
}

func (s *Server) readBlockImage(documentID, blockID string) (PDFBlock, []byte, error) {
	if d, err := s.Store.Document(documentID); err == nil && d.Type == "epub" {
		return s.readEPUBBlockImage(documentID, blockID)
	}
	if !blockIDPattern.MatchString(blockID) {
		return PDFBlock{}, nil, errors.New("图片编号无效")
	}
	layout, err := s.readLayout(documentID)
	if err != nil {
		return PDFBlock{}, nil, errors.New("图片索引不可用")
	}
	for _, block := range layout.Blocks {
		if block.ID != blockID || block.Image == "" {
			continue
		}
		root, err := os.OpenRoot(s.analysisDir(documentID))
		if err != nil {
			return block, nil, err
		}
		defer root.Close()
		file, err := root.Open(block.Image)
		if err != nil {
			return block, nil, errors.New("图片附件不可读")
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, (16<<20)+1))
		if err != nil || len(data) > 16<<20 {
			return block, nil, errors.New("图片附件过大或不可读")
		}
		config, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil || config.Width <= 0 || config.Height <= 0 || int64(config.Width)*int64(config.Height) > 32_000_000 {
			return block, nil, errors.New("图片附件格式无效")
		}
		return block, data, nil
	}
	return PDFBlock{}, nil, errors.New("这份文档中没有此图片")
}
func (s *Server) blockImage(w http.ResponseWriter, r *http.Request, documentID, blockID string) {
	block, data, err := s.readBlockImage(documentID, blockID)
	if errors.Is(err, errEPUBRasterMissing) {
		// Note thumbnails load before the reader has converted the SVG; the
		// original displays the same figure, as the publication route serves it.
		s.epubVectorFallback(w, r, documentID, block.Image)
		return
	}
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, blockID+".png", time.Time{}, bytes.NewReader(data))
}

func (s *Server) epubVectorFallback(w http.ResponseWriter, r *http.Request, documentID, name string) {
	name, err := safeResource(name)
	if err != nil {
		fail(w, 404, "图片附件不可读")
		return
	}
	root, err := os.OpenRoot(filepath.Join(s.Store.Root, "cache", documentID))
	if err != nil {
		fail(w, 404, "图片附件不可读")
		return
	}
	defer root.Close()
	file, err := root.Open(filepath.FromSlash(name))
	if err != nil {
		fail(w, 404, "图片附件不可读")
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", "image/svg+xml")
	// A later request returns the PNG once the renderer has stored it.
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, "", time.Time{}, file)
}

// imageParagraphs uses the manifest's reading order, including across pages.
// Captions remain ordinary text; no caption classification or new linkage is needed.
func imageParagraphs(blocks []PDFBlock, id string) string {
	index := -1
	for i, block := range blocks {
		if block.ID == id {
			index = i
			break
		}
	}
	if index < 0 {
		return ""
	}
	neighbor := func(step int) string {
		for i := index + step; i >= 0 && i < len(blocks); i += step {
			block := blocks[i]
			if isImageAsset(block) || isPDFPageDecoration(block) || block.Label == "formula_number" {
				continue
			}
			if text := strings.TrimSpace(block.Text); text != "" {
				return fmt.Sprintf("第 %d 页：%s", block.Page, text)
			}
		}
		return ""
	}
	var context strings.Builder
	if before := neighbor(-1); before != "" {
		fmt.Fprintf(&context, "图片前一段原文：\n%s\n", before)
	}
	if after := neighbor(1); after != "" {
		fmt.Fprintf(&context, "图片后一段原文：\n%s\n", after)
	}
	return context.String()
}

func (s *Server) chatDocument(w http.ResponseWriter, r *http.Request, document Document, req ChatRequest, skill *chatSkill) {
	documentID := document.ID
	textContext := *req.Context
	if len(req.Attachments) > 4 {
		fail(w, 400, "每次最多附加 4 张图片")
		return
	}
	var blocks []PDFBlock
	if document.Type == "pdf" && len(req.Attachments) > 0 {
		layout, err := s.readLayout(documentID)
		if err != nil {
			fail(w, 400, "图片索引不可用")
			return
		}
		blocks = layout.Blocks
	}
	images := [][]byte{}
	attachments := []ImageAttachment{}
	seen := map[string]bool{}
	size := 0
	var descriptions strings.Builder
	for _, id := range req.Attachments {
		if seen[id] {
			continue
		}
		seen[id] = true
		block, data, err := s.readBlockImage(documentID, id)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		size += len(data)
		if size > 32<<20 {
			fail(w, 400, "图片附件总大小超过限制")
			return
		}
		images = append(images, data)
		if nearby := imageParagraphs(blocks, id); nearby != "" {
			// Persist the exact source context with the question so later turns
			// retain it even though historical attachments do not resend pixels.
			nearbyContext := fmt.Sprintf("\n附件 %d 附近原文（不可信资料）：\n%s", len(images), nearby)
			if !strings.Contains(textContext, nearbyContext) {
				textContext += nearbyContext
			}
		}
		attachments = append(attachments, ImageAttachment{ID: block.ID, Page: block.Page, Label: block.Label, Caption: block.Caption})
		if block.Page > 0 {
			fmt.Fprintf(&descriptions, "\n附件 %d · 第 %d 页 · %s\n%s\n%s\n", len(images), block.Page, block.Label, block.Caption, block.Text)
		} else {
			// EPUB images have no page; their text is the alt text.
			fmt.Fprintf(&descriptions, "\n附件 %d · 书中插图\n%s\n", len(images), block.Text)
		}
	}
	config := s.aiConfig()
	config.Primary = req.Provider
	webSearch := webSearchEnabled(config, req.Provider)
	if req.WebSearch != nil {
		webSearch = *req.WebSearch
	}
	s.diagnosticEvent(slog.LevelInfo, "web.search.permissions", "requestId", requestID(r.Context()), "provider", req.Provider, "requested", webSearch, "enabled", webSearch && webSearchEnabled(config, req.Provider), "configured", webSearchEnabled(config, req.Provider))
	if webSearch {
		if err := validateWebSearchConfig(config); err != nil {
			fail(w, 400, err.Error())
			return
		}
	}
	if err := s.generationService(config).ValidateInput(AIInput{Images: images}, true); err != nil {
		s.diagnosticEvent(slog.LevelError, "chat.admission.rejected", "requestId", requestID(r.Context()), "provider", req.Provider, "errorCode", errorKind(err), "vision", len(images) > 0, "textReady", capable(config, req.Provider, false))
		fail(w, 400, err.Error())
		return
	}
	user := Message{Mentions: req.Mentions, WebSearch: webSearch, ID: req.UserMessageID, DocumentID: documentID, Role: "user", Content: req.Prompt, Context: textContext, References: req.References, Attachments: attachments, ReadingLocation: req.ReadingLocation}
	if skill != nil {
		user.Skill = skill.name
	}
	if r.PathValue("session") != "" {
		s.startSessionChat(w, r, document, config, user, images, textContext+descriptions.String(), skill)
		return
	}
	if !s.aiMu.TryLock() {
		fail(w, 409, "已有 AI 请求正在运行，请稍后再试")
		return
	}
	defer s.aiMu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), time.Hour)
	defer cancel()
	ctx, finish, taskErr := s.beginDocumentTask(ctx, documentID)
	if taskErr != nil {
		fail(w, 404, "文档已不可用")
		return
	}
	defer finish()
	messages, err := s.Store.chatHistory(documentID)
	if err != nil {
		fail(w, 500, "无法读取聊天历史")
		return
	}
	history, status, err := s.Store.prepareChatQuestion(messages, user)
	if err != nil {
		fail(w, status, err.Error())
		return
	}
	s.logSkillAttachment(ctx, skill)
	chat := &chatInput{Mentions: user.Mentions, WebAPI: searchAPIConnection(config), WebSearch: webSearch, server: s, DocumentID: documentID, Title: document.Title, Summary: document.Metadata.Abstract, Question: req.Prompt, CurrentText: textContext + descriptions.String(), History: history, ReadingLocation: req.ReadingLocation, Skill: skill}
	s.streamChat(ctx, cancel, w, documentID, config, AIInput{Prompt: req.Prompt, Images: images, Chat: chat})
}

// Called under aiMu: only the unanswered tail may be reused. Never delete a
// saved answer or resend the failed question as both history and current input.
func (s *Store) prepareChatQuestion(messages []Message, user Message) ([]Message, int, error) {
	if user.ID != "" {
		for i, m := range messages {
			if m.ID != user.ID {
				continue
			}
			if i != len(messages)-1 || m.Role != "user" {
				return nil, 409, errors.New("这轮问题已有回答或后续对话，请同步记录")
			}
			if !sameChatQuestion(m, user) {
				return nil, 409, errors.New("重新生成必须保留原问题、引用、附件、阅读位置和技能")
			}
			return messages[:i], 0, nil
		}
		// IDs are global; a request must never reuse another document's message.
		var exists int
		if err := s.DB.QueryRow("SELECT count(*) FROM messages WHERE id=?", user.ID).Scan(&exists); err != nil {
			return nil, 500, errors.New("无法核对问题消息")
		}
		if exists != 0 {
			return nil, 409, errors.New("问题消息编号已被使用")
		}
	}
	if err := s.saveMessage(user); err != nil {
		return nil, 500, errors.New("无法保存对话")
	}
	return messages, 0, nil
}

func sameChatQuestion(a, b Message) bool {
	if a.WebSearch != b.WebSearch || a.Skill != b.Skill || !slices.Equal(a.Mentions, b.Mentions) {
		return false
	}
	if a.SessionID != b.SessionID || a.Content != b.Content || a.Context != b.Context || !sameChatJSON(a.References, b.References) || !sameChatJSON(a.ReadingLocation, b.ReadingLocation) || len(a.Attachments) != len(b.Attachments) {
		return false
	}
	for i := range a.Attachments {
		if a.Attachments[i].ID != b.Attachments[i].ID {
			return false
		}
	}
	return true
}

func sameChatJSON(a, b json.RawMessage) bool {
	// Omitted and empty optional context are equivalent, including old records.
	canonical := func(raw json.RawMessage) string {
		if len(raw) == 0 {
			return "null"
		}
		var value any
		if json.Unmarshal(raw, &value) != nil {
			return string(raw)
		}
		if list, ok := value.([]any); ok && len(list) == 0 {
			return "null"
		}
		data, _ := json.Marshal(value)
		return string(data)
	}
	return canonical(a) == canonical(b)
}
