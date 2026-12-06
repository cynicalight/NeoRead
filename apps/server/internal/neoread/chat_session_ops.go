package neoread

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"
)

type forkSessionRequest struct {
	UpToMessageID  string `json:"upToMessageId"`
	Title          string `json:"title"`
	ExcludeMessage bool   `json:"excludeMessage"`
}

type compactSessionResponse struct {
	OK             bool `json:"ok"`
	BeforeTokens   int  `json:"beforeTokens"`
	AfterTokens    int  `json:"afterTokens"`
	SavedTokens    int  `json:"savedTokens"`
	CompactedTurns int  `json:"compactedTurns"`
}

func decodeOptionalJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	if r.Body == nil {
		return true
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		fail(w, 400, "请求参数无效")
		return false
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return true
	}
	if json.Unmarshal(raw, dst) != nil {
		fail(w, 400, "请求参数无效")
		return false
	}
	return true
}

func forkTitle(baseTitle, requested string) string {
	title := strings.TrimSpace(requested)
	if title == "" {
		base := strings.TrimSpace(baseTitle)
		if base == "" {
			base = "会话"
		}
		title = base + " (分支)"
	}
	runes := []rune(title)
	if len(runes) > 80 {
		title = string(runes[:80])
	}
	return title
}

func sliceForkMessages(messages []Message, upToID string, exclude bool) ([]Message, bool, bool) {
	if upToID == "" {
		return slices.Clone(messages), true, true
	}
	idx := -1
	for i, m := range messages {
		if m.ID == upToID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return nil, false, false
	}
	end := idx + 1
	if exclude {
		end = idx
	}
	return slices.Clone(messages[:end]), end == len(messages), true
}

func cloneMessageForFork(m Message, newSessionID string) Message {
	m.ID = id()
	m.SessionID = newSessionID
	if len(m.Proposals) > 0 {
		cloned := make([]ActionProposal, len(m.Proposals))
		for i, p := range m.Proposals {
			p.ID = id()
			p.Items = slices.Clone(p.Items)
			cloned[i] = p
		}
		m.Proposals = cloned
	}
	return m
}

// Each provider may have synchronized a different prefix of the visible history.
// A state whose cursor is unavailable must be rebuilt from the fork's transcript.
func forkConversation(body string, messageIDs map[string]string) (documentConversation, bool) {
	var state documentConversation
	if json.Unmarshal([]byte(body), &state) != nil {
		return state, false
	}
	if state.LastMessageID != "" {
		mapped, ok := messageIDs[state.LastMessageID]
		if !ok {
			return state, false
		}
		state.LastMessageID = mapped
	}
	state.ID = id()
	return state, true
}

func (s *Server) forkChatSession(w http.ResponseWriter, r *http.Request) {
	var req forkSessionRequest
	if !decodeOptionalJSON(w, r, &req) {
		return
	}
	doc, err := s.Store.Document(r.PathValue("id"))
	if err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	sourceID := r.PathValue("session")
	source, err := s.Store.chatSession(doc.ID, sourceID)
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	history, err := s.Store.chatHistory(doc.ID, sourceID)
	if err != nil {
		fail(w, 500, "无法读取会话历史")
		return
	}
	sliced, isFullFork, ok := sliceForkMessages(history, req.UpToMessageID, req.ExcludeMessage)
	if !ok {
		fail(w, 404, "指定的历史消息不存在")
		return
	}
	newID := id()
	stamp := now()
	title := forkTitle(source.Title, req.Title)

	tx, err := s.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		fail(w, 500, "无法创建分支会话")
		return
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(r.Context(), "INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,?,?,?,?,?)", newID, doc.ID, title, source.Provider, stamp, stamp); err != nil {
		fail(w, 500, "无法创建分支会话")
		return
	}
	for _, query := range []string{
		"INSERT INTO chat_workspaces(session_id,directory) SELECT ?,directory FROM chat_workspaces WHERE session_id=?",
		"INSERT INTO chat_work_permissions(session_id,permission) SELECT ?,permission FROM chat_work_permissions WHERE session_id=?",
	} {
		if _, err = tx.ExecContext(r.Context(), query, newID, sourceID); err != nil {
			fail(w, 500, "无法复制会话工作区设置")
			return
		}
	}
	messageIDs := make(map[string]string, len(sliced))
	for _, m := range sliced {
		cloned := cloneMessageForFork(m, newID)
		messageIDs[m.ID] = cloned.ID
		if _, err = tx.ExecContext(r.Context(), "INSERT INTO messages VALUES(?,?,?,?)", cloned.ID, doc.ID, jsonText(cloned), cloned.CreatedAt); err != nil {
			fail(w, 500, "无法复制会话消息")
			return
		}
	}
	if isFullFork && len(sliced) > 0 {
		rows, qErr := tx.QueryContext(r.Context(), "SELECT provider,body FROM document_conversations WHERE document_id=? AND provider LIKE ?", doc.ID, "session:"+sourceID+":%")
		if qErr == nil {
			type convRow struct {
				provider string
				body     string
			}
			var convs []convRow
			for rows.Next() {
				var c convRow
				if rows.Scan(&c.provider, &c.body) == nil {
					convs = append(convs, c)
				}
			}
			rows.Close()
			prefix := "session:" + sourceID + ":"
			newPrefix := "session:" + newID + ":"
			for _, c := range convs {
				parsed, ok := forkConversation(c.body, messageIDs)
				if !ok {
					continue
				}
				newProvider := newPrefix + strings.TrimPrefix(c.provider, prefix)
				if err = saveDocumentConversation(r.Context(), tx, doc.ID, newProvider, parsed); err != nil {
					fail(w, 500, "无法复制会话状态")
					return
				}
			}
		}
	}
	var fork ChatSession
	if err = fork.scan(tx.QueryRowContext(r.Context(), "SELECT "+chatSessionColumns+chatSessionTables+" WHERE c.id=?", newID)); err != nil {
		fail(w, 500, "无法读取分支会话")
		return
	}
	if err = tx.Commit(); err != nil {
		fail(w, 500, "无法保存分支会话")
		return
	}
	respond(w, 201, fork)
}

func (s *Server) forkLibraryChatSession(w http.ResponseWriter, r *http.Request) {
	var req forkSessionRequest
	if !decodeOptionalJSON(w, r, &req) {
		return
	}
	source, ok := s.librarySession(w, r)
	if !ok {
		return
	}
	sourceID := source.ID
	history, err := s.Store.libraryHistory(r.Context(), sourceID)
	if err != nil {
		fail(w, 500, "无法读取书库会话历史")
		return
	}
	sliced, isFullFork, ok := sliceForkMessages(history, req.UpToMessageID, req.ExcludeMessage)
	if !ok {
		fail(w, 404, "指定的历史消息不存在")
		return
	}
	newID := id()
	stamp := now()
	title := forkTitle(source.Title, req.Title)

	tx, err := s.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		fail(w, 500, "无法创建分支会话")
		return
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(r.Context(), "INSERT INTO library_chat_sessions(id,title,provider,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?)", newID, title, source.Provider, jsonText(source.Scope), stamp, stamp); err != nil {
		fail(w, 500, "无法创建分支会话")
		return
	}
	messageIDs := make(map[string]string, len(sliced))
	for _, m := range sliced {
		cloned := cloneMessageForFork(m, newID)
		messageIDs[m.ID] = cloned.ID
		if _, err = tx.ExecContext(r.Context(), "INSERT INTO library_chat_messages VALUES(?,?,?,?)", cloned.ID, newID, jsonText(cloned), cloned.CreatedAt); err != nil {
			fail(w, 500, "无法复制书库会话消息")
			return
		}
	}
	if isFullFork && len(sliced) > 0 {
		rows, qErr := tx.QueryContext(r.Context(), "SELECT connection_key,body FROM library_chat_conversations WHERE session_id=?", sourceID)
		if qErr == nil {
			type convRow struct {
				key  string
				body string
			}
			var convs []convRow
			for rows.Next() {
				var c convRow
				if rows.Scan(&c.key, &c.body) == nil {
					convs = append(convs, c)
				}
			}
			rows.Close()
			for _, c := range convs {
				parsed, ok := forkConversation(c.body, messageIDs)
				if !ok {
					continue
				}
				if _, err = tx.ExecContext(r.Context(), "INSERT INTO library_chat_conversations(session_id,connection_key,body) VALUES(?,?,?)", newID, c.key, jsonText(parsed)); err != nil {
					fail(w, 500, "无法复制书库会话状态")
					return
				}
			}
		}
	}
	if err = tx.Commit(); err != nil {
		fail(w, 500, "无法保存分支会话")
		return
	}
	respond(w, 201, LibraryChatSession{
		ID:        newID,
		Title:     title,
		Provider:  source.Provider,
		Scope:     source.Scope,
		CreatedAt: stamp,
		UpdatedAt: stamp,
	})
}

func buildCompactTranscriptSummary(messages []Message) (string, int) {
	if len(messages) <= 2 {
		return "", 0
	}
	cutoff := len(messages) - 2
	var b strings.Builder
	b.WriteString("【手动压缩的早期对话摘要】\n")
	for _, m := range messages[:cutoff] {
		role := "用户"
		if m.Role == "assistant" {
			role = "助手"
		}
		text := strings.TrimSpace(m.Content)
		if utf8.RuneCountInString(text) > 160 {
			text = string([]rune(text)[:160]) + "…"
		}
		if text != "" {
			b.WriteString("- ")
			b.WriteString(role)
			b.WriteString("：")
			b.WriteString(strings.ReplaceAll(text, "\n", " "))
			b.WriteString("\n")
		}
	}
	return b.String(), cutoff
}

func compactStoredConversation(c *documentConversation, history []Message) (before, after, compactedTurns int) {
	if len(c.PiEntries) > 0 {
		before += estimateDocumentTokens(string(c.PiEntries))
	}
	if len(c.Messages) > 0 {
		before += conversationTokens(c.Messages)
	}
	if before == 0 {
		before = estimateDocumentTokens(jsonText(history))
	}
	summary, turns := buildCompactTranscriptSummary(history)
	compactedTurns = turns
	if turns == 0 && len(c.PiEntries) == 0 && len(c.Messages) == 0 {
		return before, before, 0
	}
	// Reset raw verbose PiEntries/Messages to a compact summary + latest pair
	// so the next turn starts with a lean prefix while keeping visible messages intact.
	c.PiEntries = nil
	c.ReadPages = nil
	if len(c.Messages) > 0 {
		var next []toolCompletionMessage
		if len(c.Messages) > 0 && c.Messages[0].Role == "system" {
			next = append(next, c.Messages[0])
		}
		if summary != "" {
			next = append(next, toolCompletionMessage{Role: "user", Content: summary})
		}
		tailStart := max(0, len(history)-2)
		for _, m := range history[tailStart:] {
			next = append(next, toolCompletionMessage{Role: m.Role, Content: m.Content})
		}
		c.Messages = next
		c.CompactedSummary = ""
		after = conversationTokens(next)
	} else {
		tailStart := max(0, len(history)-2)
		c.CompactedSummary = summary
		if turns > 0 {
			c.LastMessageID = history[turns-1].ID
		} else {
			c.LastMessageID = ""
		}
		after = estimateDocumentTokens(summary + "\n" + jsonText(history[tailStart:]))
	}
	c.Compactions++
	if after > before {
		after = before
	}
	return before, after, compactedTurns
}

func (s *Server) compactChatSession(w http.ResponseWriter, r *http.Request) {
	doc, err := s.Store.Document(r.PathValue("id"))
	if err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	sessionID := r.PathValue("session")
	if _, err := s.Store.chatSession(doc.ID, sessionID); err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	s.chatMu.Lock()
	running := s.chatRuns[sessionID] != nil || s.chatReservations[sessionID]
	s.chatMu.Unlock()
	if running {
		fail(w, 409, "会话正在运行，请等待结束后再压缩")
		return
	}
	history, err := s.Store.chatHistory(doc.ID, sessionID)
	if err != nil {
		fail(w, 500, "无法读取会话历史")
		return
	}
	tx, err := s.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		fail(w, 500, "无法压缩会话")
		return
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(r.Context(), "SELECT provider,body FROM document_conversations WHERE document_id=? AND provider LIKE ?", doc.ID, "session:"+sessionID+":%")
	if err != nil && err != sql.ErrNoRows {
		fail(w, 500, "无法读取会话上下文")
		return
	}
	type convRow struct {
		provider string
		body     string
	}
	var convs []convRow
	if rows != nil {
		for rows.Next() {
			var c convRow
			if rows.Scan(&c.provider, &c.body) == nil {
				convs = append(convs, c)
			}
		}
		rows.Close()
	}
	beforeTotal, afterTotal, compactedTurns := 0, 0, 0
	if len(convs) == 0 {
		var tmp documentConversation
		beforeTotal, afterTotal, compactedTurns = compactStoredConversation(&tmp, history)
	} else {
		for _, row := range convs {
			var parsed documentConversation
			if json.Unmarshal([]byte(row.body), &parsed) != nil {
				continue
			}
			b, a, t := compactStoredConversation(&parsed, history)
			beforeTotal += b
			afterTotal += a
			if t > compactedTurns {
				compactedTurns = t
			}
			if err = saveDocumentConversation(r.Context(), tx, doc.ID, row.provider, parsed); err != nil {
				fail(w, 500, "无法保存压缩后的会话上下文")
				return
			}
		}
	}
	if err = tx.Commit(); err != nil {
		fail(w, 500, "无法保存压缩结果")
		return
	}
	respond(w, 200, compactSessionResponse{
		OK:             true,
		BeforeTokens:   beforeTotal,
		AfterTokens:    afterTotal,
		SavedTokens:    max(0, beforeTotal-afterTotal),
		CompactedTurns: compactedTurns,
	})
}

func (s *Server) compactLibraryChatSession(w http.ResponseWriter, r *http.Request) {
	source, ok := s.librarySession(w, r)
	if !ok {
		return
	}
	sessionID := source.ID
	s.chatMu.Lock()
	running := s.chatRuns[sessionID] != nil || s.chatReservations[sessionID]
	s.chatMu.Unlock()
	if running {
		fail(w, 409, "会话正在运行，请等待结束后再压缩")
		return
	}
	history, err := s.Store.libraryHistory(r.Context(), sessionID)
	if err != nil {
		fail(w, 500, "无法读取书库会话历史")
		return
	}
	tx, err := s.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		fail(w, 500, "无法压缩书库会话")
		return
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(r.Context(), "SELECT connection_key,body FROM library_chat_conversations WHERE session_id=?", sessionID)
	if err != nil && err != sql.ErrNoRows {
		fail(w, 500, "无法读取书库会话上下文")
		return
	}
	type convRow struct {
		key  string
		body string
	}
	var convs []convRow
	if rows != nil {
		for rows.Next() {
			var c convRow
			if rows.Scan(&c.key, &c.body) == nil {
				convs = append(convs, c)
			}
		}
		rows.Close()
	}
	beforeTotal, afterTotal, compactedTurns := 0, 0, 0
	for _, row := range convs {
		var parsed documentConversation
		if json.Unmarshal([]byte(row.body), &parsed) != nil {
			continue
		}
		visible := scopedLibraryHistory(history, parsed.LibraryScopeKey)
		if len(visible) == 0 {
			continue
		}
		b, a, t := compactStoredConversation(&parsed, visible)
		beforeTotal += b
		afterTotal += a
		if t > compactedTurns {
			compactedTurns = t
		}
		if _, err = tx.ExecContext(r.Context(), "UPDATE library_chat_conversations SET body=? WHERE session_id=? AND connection_key=?", jsonText(parsed), sessionID, row.key); err != nil {
			fail(w, 500, "无法保存压缩后的书库上下文")
			return
		}
	}
	if err = tx.Commit(); err != nil {
		fail(w, 500, "无法保存压缩结果")
		return
	}
	respond(w, 200, compactSessionResponse{
		OK:             true,
		BeforeTokens:   beforeTotal,
		AfterTokens:    afterTotal,
		SavedTokens:    max(0, beforeTotal-afterTotal),
		CompactedTurns: compactedTurns,
	})
}
