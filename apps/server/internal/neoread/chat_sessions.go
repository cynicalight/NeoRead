package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type ChatSession struct {
	ID             string   `json:"id"`
	DocumentID     string   `json:"documentId"`
	Title          string   `json:"title"`
	Provider       string   `json:"provider"`
	CreatedAt      string   `json:"createdAt"`
	UpdatedAt      string   `json:"updatedAt"`
	Mode           string   `json:"mode"`
	WorkDirectory  string   `json:"workDirectory,omitempty"`
	WorkPermission string   `json:"workPermission"`
	LatestRun      *ChatRun `json:"latestRun,omitempty"`
}

// Migrate in a single transaction. IDs, evidence, reading positions and annotation
// links stay intact; the old provider continuation moves with the transcript.
func (s *Store) ensureDefaultChatSession(documentID, provider string) (string, error) {
	tx, err := s.DB.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var sessionID string
	err = tx.QueryRow("SELECT id FROM chat_sessions WHERE document_id=? ORDER BY rowid LIMIT 1", documentID).Scan(&sessionID)
	if err == nil {
		return sessionID, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	sessionID = id()
	stamp := now()
	if _, err = tx.Exec("INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,?,?,?,?,?)", sessionID, documentID, "默认会话", provider, stamp, stamp); err != nil {
		return "", err
	}
	if _, err = tx.Exec("UPDATE messages SET body=json_set(body,'$.sessionId',?) WHERE document_id=? AND COALESCE(json_extract(body,'$.sessionId'),'')=''", sessionID, documentID); err != nil {
		return "", err
	}
	if _, err = tx.Exec("UPDATE document_conversations SET provider='session:' || ? || ':' || provider WHERE document_id=? AND provider NOT LIKE 'session:%'", sessionID, documentID); err != nil {
		return "", err
	}
	return sessionID, tx.Commit()
}

const chatSessionColumns = "c.id,c.document_id,c.title,c.provider,c.created_at,c.updated_at,COALESCE(w.directory,''),COALESCE(p.permission,'" + workFullAccess + "')"
const chatSessionTables = " FROM chat_sessions c LEFT JOIN chat_workspaces w ON w.session_id=c.id LEFT JOIN chat_work_permissions p ON p.session_id=c.id"

func (v *ChatSession) scan(row interface{ Scan(...any) error }) error {
	err := row.Scan(&v.ID, &v.DocumentID, &v.Title, &v.Provider, &v.CreatedAt, &v.UpdatedAt, &v.WorkDirectory, &v.WorkPermission)
	v.Mode = "chat"
	if v.WorkDirectory != "" {
		v.Mode = "work"
	}
	return err
}

func resolveChatWorkDirectory(input string) (string, error) {
	if !filepath.IsAbs(input) {
		return "", errors.New("请选择工作区的绝对路径")
	}
	directory, err := filepath.EvalSymlinks(input)
	if err != nil {
		return "", errors.New("无法访问工作区目录")
	}
	info, err := os.Stat(directory)
	if err != nil || !info.IsDir() {
		return "", errors.New("无法访问工作区目录")
	}
	return directory, nil
}

func (s *Store) chatSession(documentID, sessionID string) (ChatSession, error) {
	var session ChatSession
	err := session.scan(s.DB.QueryRow("SELECT "+chatSessionColumns+chatSessionTables+" WHERE c.id=? AND c.document_id=?", sessionID, documentID))
	return session, err
}

// Avoid taking the legacy generation lock for ordinary session polling.
func (s *Server) ensureChatSession(documentID, provider string) (string, error) {
	var existing string
	err := s.Store.DB.QueryRow("SELECT id FROM chat_sessions WHERE document_id=? ORDER BY rowid LIMIT 1", documentID).Scan(&existing)
	if err == nil {
		return existing, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	s.aiMu.Lock()
	defer s.aiMu.Unlock()
	session, err := s.Store.ensureDefaultChatSession(documentID, provider)
	if err == nil {
	}
	return session, err
}
func (s *Server) listChatSessions(w http.ResponseWriter, r *http.Request) {
	doc, err := s.Store.Document(r.PathValue("id"))
	if err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	provider := s.aiConfig().Primary
	if !validAgent(provider) {
		provider = "api"
	}
	_, err = s.ensureChatSession(doc.ID, provider)
	if err != nil {
		fail(w, 500, "无法迁移会话历史")
		return
	}
	rows, err := s.Store.DB.Query("SELECT "+chatSessionColumns+chatSessionTables+" WHERE c.document_id=? ORDER BY c.rowid", doc.ID)
	if err != nil {
		fail(w, 500, "无法读取会话")
		return
	}
	sessions := []ChatSession{}
	for rows.Next() {
		var v ChatSession
		if err = v.scan(rows); err != nil {
			break
		}
		sessions = append(sessions, v)
	}
	rowErr := rows.Err()
	rows.Close()
	if err != nil || rowErr != nil {
		fail(w, 500, "无法读取会话")
		return
	}
	for i := range sessions {
		run, err := s.Store.latestChatRun(sessions[i].ID)
		if err == nil {
			sessions[i].LatestRun = &run
		} else if !errors.Is(err, sql.ErrNoRows) {
			fail(w, 500, "无法读取运行状态")
			return
		}
	}
	respond(w, 200, sessions)
}
func (s *Server) createChatSession(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title    string `json:"title"`
		Provider string `json:"provider"`
	}
	if !decode(w, r, &req) {
		return
	}
	if req.Title == "" {
		req.Title = "新会话"
	}
	title, err := metadataText(json.RawMessage(jsonText(req.Title)), 80, false)
	if err != nil || !validAgent(req.Provider) {
		fail(w, 400, "会话名称或后端无效")
		return
	}
	doc, err := s.Store.Document(r.PathValue("id"))
	if err != nil || doc.DeletedAt != "" {
		fail(w, 404, "文档不存在")
		return
	}
	ctx, finish, err := s.beginDocumentTask(r.Context(), doc.ID)
	if err != nil {
		fail(w, 409, "文档不可用")
		return
	}
	defer finish()
	_, err = s.ensureChatSession(doc.ID, req.Provider)
	if err != nil {
		fail(w, 500, "无法迁移会话历史")
		return
	}
	v := ChatSession{ID: id(), DocumentID: doc.ID, Title: title, Provider: req.Provider, CreatedAt: now(), UpdatedAt: now(), Mode: "chat", WorkPermission: workFullAccess}
	_, err = s.Store.DB.ExecContext(ctx, "INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,?,?,?,?,?)", v.ID, v.DocumentID, v.Title, v.Provider, v.CreatedAt, v.UpdatedAt)
	if err != nil {
		fail(w, 500, "无法创建会话")
		return
	}
	respond(w, 201, v)
}
func (s *Server) updateChatSession(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title          *string `json:"title"`
		Provider       *string `json:"provider"`
		Mode           *string `json:"mode"`
		WorkspaceID    *string `json:"workspaceId"`
		WorkDirectory  *string `json:"workDirectory"`
		WorkPermission *string `json:"workPermission"`
	}
	if !decode(w, r, &req) {
		return
	}
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	v, err := s.Store.chatSession(r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	if req.Title != nil {
		title, e := metadataText(json.RawMessage(jsonText(*req.Title)), 80, false)
		if e != nil {
			fail(w, 400, "会话名称无效")
			return
		}
		v.Title = title
	}
	if req.Provider != nil {
		if !validAgent(*req.Provider) {
			fail(w, 400, "后端无效")
			return
		}
		if s.chatRuns[v.ID] != nil || s.chatReservations[v.ID] {
			fail(w, 409, "请等待当前会话运行结束后切换后端")
			return
		}
		v.Provider = *req.Provider
	}
	oldDirectory, oldPermission := v.WorkDirectory, v.WorkPermission
	if req.WorkPermission != nil {
		mode := v.Mode
		if req.Mode != nil {
			mode = *req.Mode
		}
		if mode != "work" || !validWorkPermission(*req.WorkPermission) {
			fail(w, 400, "请在 Work 会话中选择有效的权限")
			return
		}
		if s.chatRuns[v.ID] != nil || s.chatReservations[v.ID] {
			fail(w, 409, "请等待当前会话运行结束后切换权限")
			return
		}
	}
	var registerDefault bool
	if (req.WorkspaceID != nil || req.WorkDirectory != nil) && (req.Mode == nil || *req.Mode != "work") {
		fail(w, 400, "工作区目录仅用于 Work 模式")
		return
	}
	if req.WorkspaceID != nil && req.WorkDirectory != nil {
		fail(w, 400, "请选择一个工作区")
		return
	}
	if req.Mode != nil {
		if s.chatRuns[v.ID] != nil || s.chatReservations[v.ID] {
			fail(w, 409, "请等待当前会话运行结束后切换模式")
			return
		}
		switch *req.Mode {
		case "chat":
			v.Mode, v.WorkDirectory = "chat", ""
		case "work":
			directory, status, err := s.selectChatWorkspace(r.Context(), req.WorkspaceID, req.WorkDirectory)
			if err != nil {
				fail(w, status, err.Error())
				return
			}
			v.Mode, v.WorkDirectory = "work", directory
			registerDefault = req.WorkspaceID == nil && req.WorkDirectory == nil
		default:
			fail(w, 400, "会话模式无效")
			return
		}
	}
	if req.WorkPermission != nil {
		v.WorkPermission = *req.WorkPermission
	}
	v.UpdatedAt = now()
	if err = s.Store.updateChatSession(v, oldDirectory, oldPermission, registerDefault); err != nil {
		fail(w, 500, "无法保存会话")
		return
	}
	if oldDirectory != v.WorkDirectory {
		s.diagnosticEvent(slog.LevelInfo, "chat.session.mode_changed", "requestId", requestID(r.Context()), "documentId", v.DocumentID, "sessionId", v.ID, "mode", v.Mode)
	}
	if oldDirectory != v.WorkDirectory || oldPermission != v.WorkPermission {
		// The Work process belongs to the old workspace and permission.
		s.workWorkers.closeSession(v.ID)
	}
	if oldPermission != v.WorkPermission {
		s.diagnosticEvent(slog.LevelInfo, "chat.session.work_permission_changed", "requestId", requestID(r.Context()), "sessionId", v.ID, "permission", v.WorkPermission)
	}
	respond(w, 200, v)
}

func (s *Store) updateChatSession(v ChatSession, oldDirectory, oldPermission string, registerDefault bool) error {
	workspaceChanged := oldDirectory != v.WorkDirectory
	permissionChanged := oldPermission != v.WorkPermission
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("UPDATE chat_sessions SET title=?,provider=?,updated_at=? WHERE id=?", v.Title, v.Provider, v.UpdatedAt, v.ID); err != nil {
		return err
	}
	if v.WorkDirectory != "" && (workspaceChanged || registerDefault) {
		_, err = tx.Exec(`INSERT INTO chat_workspace_registry(id,directory,is_default) VALUES(?,?,?)
			ON CONFLICT(directory) DO UPDATE SET is_default=MAX(is_default,excluded.is_default)`, id(), v.WorkDirectory, registerDefault)
		if err != nil {
			return err
		}
	}
	if workspaceChanged {
		if v.WorkDirectory == "" {
			_, err = tx.Exec("DELETE FROM chat_workspaces WHERE session_id=?", v.ID)
		} else {
			_, err = tx.Exec("INSERT INTO chat_workspaces(session_id,directory) VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET directory=excluded.directory", v.ID, v.WorkDirectory)
		}
		if err != nil {
			return err
		}
	}
	if permissionChanged {
		if _, err = tx.Exec(`INSERT INTO chat_work_permissions(session_id,permission) VALUES(?,?)
			ON CONFLICT(session_id) DO UPDATE SET permission=excluded.permission`, v.ID, v.WorkPermission); err != nil {
			return err
		}
	}
	if workspaceChanged || permissionChanged {
		// A saved run cannot be reactivated across permission or workspace changes.
		if _, err = tx.Exec("UPDATE chat_runs SET body=json_remove(body,'$.piCheckpoint','$.resumable') WHERE session_id=? AND json_type(body,'$.piCheckpoint') IS NOT NULL", v.ID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// deleteChatSession removes a finished session with its messages, runs and
// provider conversations. Annotations keep their text but lose the link to a
// deleted answer; usage records are kept so totals stay accurate.
func (s *Server) deleteChatSession(w http.ResponseWriter, r *http.Request) {
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	v, err := s.Store.chatSession(r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	if s.chatRuns[v.ID] != nil || s.chatReservations[v.ID] {
		fail(w, 409, "请等待当前会话运行结束后删除")
		return
	}
	if err = s.Store.deleteChatSession(v.DocumentID, v.ID); err != nil {
		s.diagnosticEvent(slog.LevelWarn, "chat.session.delete_failed", "documentId", v.DocumentID, "sessionId", v.ID, "errorCode", errorKind(err))
		fail(w, 500, "无法删除会话")
		return
	}
	s.diagnosticEvent(slog.LevelInfo, "chat.session.deleted", "documentId", v.DocumentID, "sessionId", v.ID)
	s.workWorkers.closeSession(v.ID)
	respond(w, 200, map[string]bool{"ok": true})
}

func (s *Store) deleteChatSession(documentID, sessionID string) error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	const sessionMessages = "SELECT id FROM messages WHERE document_id=? AND json_extract(body,'$.sessionId')=?"
	for _, q := range []string{
		"UPDATE annotations SET body=json_set(body,'$.answerId','') WHERE document_id=? AND json_extract(body,'$.answerId') IN (" + sessionMessages + ")",
		"DELETE FROM chat_agent_runs WHERE document_id=? AND json_extract(body,'$.messageId') IN (" + sessionMessages + ")",
	} {
		if _, err = tx.Exec(q, documentID, documentID, sessionID); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("DELETE FROM messages WHERE document_id=? AND json_extract(body,'$.sessionId')=?", documentID, sessionID); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM document_conversations WHERE document_id=? AND provider LIKE 'session:' || ? || ':%'", documentID, sessionID); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM chat_sessions WHERE id=? AND document_id=?", sessionID, documentID); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Server) sessionMessages(w http.ResponseWriter, r *http.Request) {
	v, err := s.Store.chatSession(r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	messages, err := s.Store.chatHistory(v.DocumentID, v.ID)
	if err != nil {
		fail(w, 500, "无法读取对话")
		return
	}
	if messages == nil {
		messages = []Message{}
	}
	s.Store.restoreWorkTimelines(r.Context(), v.ID, messages)
	respond(w, 200, messages)
}
func conversationProvider(session, provider string) string {
	if session == "" {
		return provider
	}
	return "session:" + session + ":" + provider
}
func (a *documentAgent) conversationProvider() string {
	return conversationProvider(a.sessionID, a.provider)
}
func sessionTitle(question string) string {
	runes := []rune(strings.Join(strings.Fields(question), " "))
	if len(runes) > 32 {
		return string(runes[:32]) + "…"
	}
	return string(runes)
}

// visibleReasoning drops reasoning with no visible text; some providers stream
// thinking that is only line breaks.
func visibleReasoning(reasoning string) string {
	if strings.TrimSpace(reasoning) == "" {
		return ""
	}
	return reasoning
}

func (s *Store) saveChatAnswer(ctx context.Context, chat *chatInput, text, reasoning string) error {
	message := Message{Proposals: chat.proposalSnapshot(), Usage: chat.usageSnapshot(), ID: id(), CreatedAt: now(), DocumentID: chat.DocumentID, SessionID: chat.SessionID, Role: "assistant", Content: text, Reasoning: visibleReasoning(reasoning), Tools: chat.toolSnapshot(), WebSources: chat.webSourcesSnapshot(), WorkTimeline: chat.workTimelineSnapshot()}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "INSERT INTO messages VALUES(?,?,?,?)", message.ID, message.DocumentID, jsonText(message), message.CreatedAt); err != nil {
		return err
	}
	if chat.piConversation != nil {
		chat.piConversation.LastMessageID = message.ID
		if err = saveDocumentConversation(ctx, tx, chat.DocumentID, conversationProvider(chat.SessionID, chat.piProvider), *chat.piConversation); err != nil {
			return err
		}
	}
	return tx.Commit()
}
