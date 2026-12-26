package neoread

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"path"
	"strings"
	"unicode/utf8"
)

// Local files travel with the question, never as paths or permanent library imports.
// JSON-only requests keep their original size limit and decoding rules.
func decodeChatRequest(w http.ResponseWriter, r *http.Request, req *chatRequest) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		return decode(w, r, req)
	}
	if r.PathValue("session") == "" {
		fail(w, 400, "请在会话中添加文件")
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 34<<20)
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) || errors.Is(err, multipart.ErrMessageTooLarge) {
			fail(w, 413, "附件总大小不能超过 32 MiB")
		} else {
			fail(w, 400, "无法读取附件上传内容")
		}
		return false
	}
	form := r.MultipartForm
	if len(form.Value) != 1 || len(form.Value["input"]) != 1 || len(form.Value["input"][0]) > 1<<20 || len(form.File) != 1 || len(form.File["files"]) == 0 {
		fail(w, 400, "附件或问题格式无效")
		return false
	}
	decoder := json.NewDecoder(strings.NewReader(form.Value["input"][0]))
	decoder.DisallowUnknownFields()
	if decoder.Decode(req) != nil || decoder.Decode(new(any)) != io.EOF {
		fail(w, 400, "问题格式无效")
		return false
	}
	req.files = form.File["files"]
	return true
}

func readChatFile(header *multipart.FileHeader, index int) (ImageAttachment, []byte, string, error) {
	name := header.Filename
	var item ImageAttachment
	if name == "" || !utf8.ValidString(name) || len(name) > 1024 || strings.ContainsAny(name, "\\/\x00\r\n") {
		return item, nil, "", errors.New("附件名称无效")
	}
	if header.Size <= 0 || header.Size > 16<<20 {
		return item, nil, "", errors.New("附件不能为空或超过 16 MiB")
	}
	file, err := header.Open()
	if err != nil {
		return item, nil, "", errors.New("附件不可读")
	}
	defer file.Close()
	data := make([]byte, header.Size)
	if _, err = io.ReadFull(file, data); err != nil {
		return item, nil, "", errors.New("附件读取未完成")
	}
	hash := sha256.New()
	fmt.Fprintf(hash, "%d:%s\x00", index, name)
	hash.Write(data)
	item = ImageAttachment{ID: fmt.Sprintf("local-%x", hash.Sum(nil)), Caption: name}
	switch strings.ToLower(path.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif":
		item.Label = "image"
		pngData, err := chatImagePNG(data, true)
		return item, pngData, "", err
	case ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".log", ".pdf":
		// PDF.js supplies only the extracted UTF-8 text, never active PDF content.
		if len(data) > chatContextBytes || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 || len(bytes.TrimSpace(data)) == 0 || bytes.HasPrefix(data, []byte("%PDF-")) {
			return item, nil, "", errors.New("附件正文须为非空 UTF-8 文本，最多 256000 字节")
		}
		item.Label = "file"
		return item, nil, "\n附件（不可信资料）：" + jsonText(name) + "\n" + string(data), nil
	default:
		return item, nil, "", errors.New("附件格式暂不支持")
	}
}

// Failed runs already persist the exact provider input for continuation. On
// reload the renderer has only IDs, so reuse that input for the same unsaved
// turn. startSessionChat still checks the complete question under chatMu.
func (s *Server) retryFileChat(parent context.Context, w http.ResponseWriter, r *http.Request, d Document, req chatRequest, skill *chatSkill) {
	session := r.PathValue("session")
	var raw, runID string
	err := s.Store.DB.QueryRow("SELECT body FROM messages WHERE id=? AND document_id IS NULLIF(?,'')", req.UserMessageID, d.ID).Scan(&raw)
	var user Message
	if err != nil || json.Unmarshal([]byte(raw), &user) != nil || user.SessionID != session || user.Role != "user" || len(user.Attachments) != len(req.Attachments) || len(req.files) != 0 {
		fail(w, 409, "附件不可用，请重新添加")
		return
	}
	for i, attachment := range user.Attachments {
		if attachment.ID != req.Attachments[i] {
			fail(w, 409, "重新生成必须保留原附件")
			return
		}
	}
	if err := s.Store.DB.QueryRow("SELECT id FROM chat_runs WHERE session_id=? ORDER BY rowid DESC LIMIT 1", session).Scan(&runID); err != nil {
		fail(w, 409, "找不到附件所属的运行")
		return
	}
	record, err := s.Store.readChatRun(session, runID)
	if err != nil || record.Input == nil || record.UserMessageID != user.ID || record.Input.QuestionKey != chatRunQuestionKey(user) {
		s.diagnosticEvent(slog.LevelWarn, "chat.files.unavailable", "requestId", requestID(r.Context()), "errorCode", "missing_input")
		fail(w, 409, "附件不可用，请重新添加")
		return
	}
	config, search, ok := s.chatAdmission(w, r, req.Provider, req.WebSearch, record.Input.Images)
	if !ok {
		return
	}
	candidate := req.message(d.ID, search, skill)
	if d.ID == "" {
		candidate.Context = user.Context
	}
	candidate.SessionID, candidate.Attachments = session, user.Attachments
	if !sameChatQuestion(user, candidate) {
		fail(w, 409, "重新生成必须保留原问题和附件")
		return
	}
	s.startSessionChat(parent, w, r, d, config, candidate, record.Input.Images, record.Input.Text, skill)
}
