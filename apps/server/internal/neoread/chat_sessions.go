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
	Mode           string   `json:"mode,omitempty"`
	WorkDirectory  string   `json:"workDirectory,omitempty"`
	WorkPermission string   `json:"workPermission"`
	Pinned         bool     `json:"pinned,omitempty"`
	Archived       bool     `json:"archived,omitempty"`
	Automation     bool     `json:"automation,omitempty"`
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

const chatSessionTitleLimit = 80

// Older versions defaulted to full access, even in Chat. Only a separate
// confirmation for this session and folder can enable native Work tools.
const chatSessionColumns = `c.id,COALESCE(c.document_id,''),c.title,c.provider,c.created_at,c.updated_at,COALESCE(w.directory,''),` +
	`COALESCE(CASE p.permission WHEN 'full-access' THEN t.mode WHEN 'workspace-write' THEN p.permission END,'read-only'),
	COALESCE(b.pinned,0),COALESCE(b.archived,0),` +
	`CASE WHEN c.document_id IS NULL THEN EXISTS(SELECT 1 FROM workbench_automation_runs r WHERE r.session_id=c.id) ELSE 0 END`
const chatSessionTables = ` FROM chat_sessions c
	LEFT JOIN chat_workspaces w ON w.session_id=c.id
	LEFT JOIN chat_work_permissions p ON p.session_id=c.id
	LEFT JOIN chat_work_trust t ON t.session_id=w.session_id AND t.directory=w.directory
	LEFT JOIN chat_session_sidebar b ON b.session_id=c.id AND c.document_id IS NULL`

func (v *ChatSession) scan(row interface{ Scan(...any) error }) error {
	err := row.Scan(&v.ID, &v.DocumentID, &v.Title, &v.Provider, &v.CreatedAt, &v.UpdatedAt, &v.WorkDirectory, &v.WorkPermission, &v.Pinned, &v.Archived, &v.Automation)
	if v.DocumentID != "" {
		v.Mode = "chat"
		if v.WorkDirectory != "" {
			v.Mode = "work"
		}
	}
	return err
}

// ensureSessionWorkspace gives a session without a workspace the default one
// with read-only access before it runs. Callers hold chatMu.
func (s *Server) ensureSessionWorkspace(ctx context.Context, v *ChatSession) (int, error) {
	if v.WorkDirectory != "" {
		return 200, nil
	}
	directory, status, err := s.selectChatWorkspace(ctx, nil, nil)
	if err != nil {
		return status, err
	}
	oldPermission := v.WorkPermission
	v.WorkDirectory, v.WorkPermission = directory, workReadOnly
	if err = s.Store.updateChatSession(*v, "", oldPermission, true, false); err != nil {
		return 500, errors.New("无法保存会话")
	}
	s.diagnosticEvent(slog.LevelInfo, "chat.session.workspace_assigned", "requestId", requestID(ctx), "documentId", v.DocumentID, "sessionId", v.ID, "permission", v.WorkPermission)
	return 200, nil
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
	err := session.scan(s.DB.QueryRow("SELECT "+chatSessionColumns+chatSessionTables+" WHERE c.id=? AND c.document_id IS NULLIF(?,'')", sessionID, documentID))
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
	return s.Store.ensureDefaultChatSession(documentID, provider)
}
func (s *Server) listChatSessions(w http.ResponseWriter, r *http.Request) {
	documentID := r.PathValue("id")
	if documentID != "" {
		doc, err := s.Store.Document(documentID)
		if err != nil || doc.DeletedAt != "" {
			fail(w, 404, "文档不存在")
			return
		}
		provider := s.aiConfig().Primary
		if !validAgent(provider) {
			provider = "api"
		}
		if _, err := s.ensureChatSession(documentID, provider); err != nil {
			fail(w, 500, "无法迁移会话历史")
			return
		}
	}
	rows, err := s.Store.DB.Query("SELECT "+chatSessionColumns+chatSessionTables+" WHERE c.document_id IS NULLIF(?,'') ORDER BY c.rowid", documentID)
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
		Title       string  `json:"title"`
		Provider    string  `json:"provider"`
		WorkspaceID *string `json:"workspaceId"`
	}
	if !decode(w, r, &req) {
		return
	}
	if req.Title == "" {
		req.Title = "新会话"
	}
	title, err := metadataText(json.RawMessage(jsonText(req.Title)), chatSessionTitleLimit, false)
	if err != nil || !validAgent(req.Provider) {
		fail(w, 400, "会话名称或后端无效")
		return
	}
	documentID := r.PathValue("id")
	if documentID != "" {
		doc, lookupErr := s.Store.Document(documentID)
		if lookupErr != nil || doc.DeletedAt != "" {
			fail(w, 404, "文档不存在")
			return
		}
		if req.WorkspaceID != nil {
			fail(w, 400, "请在 Work 模式中选择工作区")
			return
		}
	}
	ctx, finish, err := s.beginChatTask(r.Context(), documentID)
	if err != nil {
		if documentID != "" {
			fail(w, 409, "文档不可用")
		} else {
			fail(w, 409, "会话暂不可用")
		}
		return
	}
	defer finish()
	stamp := now()
	v := ChatSession{ID: id(), DocumentID: documentID, Title: title, Provider: req.Provider, CreatedAt: stamp, UpdatedAt: stamp}
	if documentID != "" {
		if _, err := s.ensureChatSession(documentID, req.Provider); err != nil {
			fail(w, 500, "无法迁移会话历史")
			return
		}
		v.Mode, v.WorkPermission = "chat", workReadOnly
		_, err = s.Store.DB.ExecContext(ctx, "INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,?,?,?,?,?)", v.ID, v.DocumentID, v.Title, v.Provider, v.CreatedAt, v.UpdatedAt)
	} else {
		directory, status, lookupErr := s.selectChatWorkspace(ctx, req.WorkspaceID, nil)
		if lookupErr != nil && req.WorkspaceID != nil {
			fail(w, status, lookupErr.Error())
			return
		}
		v.WorkDirectory, v.WorkPermission = directory, workReadOnly
		err = s.Store.createWorkbenchChatSession(ctx, v, req.WorkspaceID)
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 404, "工作区不存在")
			return
		}
	}
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "chat.session.create_failed", "requestId", requestID(ctx), "documentId", documentID, "sessionId", v.ID, "errorCode", "storage")
		fail(w, 500, "无法创建会话")
		return
	}
	respond(w, 201, v)
}

func (s *Store) createWorkbenchChatSession(ctx context.Context, v ChatSession, workspaceID *string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,NULL,?,?,?,?)", v.ID, v.Title, v.Provider, v.CreatedAt, v.UpdatedAt); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO chat_work_permissions(session_id,permission) VALUES(?,?)", v.ID, v.WorkPermission); err != nil {
		return err
	}
	if workspaceID != nil {
		// Recheck registry ownership when binding, in case of a concurrent removal.
		var bound string
		if err := tx.QueryRowContext(ctx, `INSERT INTO chat_workspaces(session_id,directory)
			SELECT ?,directory FROM chat_workspace_registry WHERE id=? AND directory=?
			RETURNING directory`, v.ID, *workspaceID, v.WorkDirectory).Scan(&bound); err != nil {
			return err
		}
	} else if v.WorkDirectory != "" {
		if _, err := tx.ExecContext(ctx, `INSERT INTO chat_workspace_registry(id,directory,is_default) VALUES(?,?,1)
			ON CONFLICT(directory) DO UPDATE SET is_default=1`, id(), v.WorkDirectory); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO chat_workspaces(session_id,directory) VALUES(?,?)", v.ID, v.WorkDirectory); err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (s *Server) updateChatSession(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title            *string `json:"title"`
		Provider         *string `json:"provider"`
		Mode             *string `json:"mode"`
		WorkspaceID      *string `json:"workspaceId"`
		WorkDirectory    *string `json:"workDirectory"`
		WorkPermission   *string `json:"workPermission"`
		TrustedDirectory string  `json:"trustedDirectory"`
		Pinned           *bool   `json:"pinned"`
		Archived         *bool   `json:"archived"`
	}
	if !decode(w, r, &req) {
		return
	}
	documentID := r.PathValue("id")
	sidebarRequested := req.Pinned != nil || req.Archived != nil
	if documentID != "" && sidebarRequested {
		fail(w, 400, "只有独立会话支持置顶和归档")
		return
	}
	if documentID == "" && req.Mode != nil {
		fail(w, 400, "工作台会话不支持切换模式")
		return
	}
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	v, err := s.Store.chatSession(documentID, r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	pinned, archived := v.Pinned, v.Archived
	if req.Pinned != nil {
		v.Pinned = *req.Pinned
	}
	if req.Archived != nil {
		v.Archived = *req.Archived
	}
	sidebarChanged := pinned != v.Pinned || archived != v.Archived
	if sidebarRequested && req.Title == nil && req.Provider == nil && req.WorkspaceID == nil && req.WorkDirectory == nil && req.WorkPermission == nil {
		if sidebarChanged {
			if _, err := s.Store.DB.ExecContext(r.Context(), upsertChatSessionSidebar, v.ID, v.Pinned, v.Archived); err != nil {
				s.diagnosticEvent(slog.LevelError, "chat.session.sidebar_update_failed", "requestId", requestID(r.Context()), "sessionId", v.ID, "errorCode", "storage")
				fail(w, 500, "无法保存会话")
				return
			}
		}
		respond(w, 200, v)
		return
	}
	if req.Title != nil {
		title, e := metadataText(json.RawMessage(jsonText(*req.Title)), chatSessionTitleLimit, false)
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
	if req.WorkspaceID != nil && req.WorkDirectory != nil {
		fail(w, 400, "请选择一个工作区")
		return
	}
	changingWorkspace := req.WorkspaceID != nil || req.WorkDirectory != nil
	if v.Automation && (changingWorkspace || req.WorkPermission != nil || req.Provider != nil) {
		fail(w, 409, "自动化专用会话的模型和工作区由任务设置决定")
		return
	}
	registerDefault := false
	if documentID != "" {
		if changingWorkspace && (req.Mode == nil || *req.Mode != "work") {
			fail(w, 400, "工作区目录仅用于 Work 模式")
			return
		}
		if req.Mode != nil {
			v.Mode = *req.Mode
			changingWorkspace = true
		}
		if req.WorkPermission != nil && v.Mode != "work" {
			fail(w, 400, "请在 Work 会话中选择有效的权限")
			return
		}
	}
	if req.WorkPermission != nil && (!validWorkPermission(*req.WorkPermission) || v.WorkDirectory == "" && !changingWorkspace) {
		fail(w, 400, "权限无效")
		return
	}
	if (req.WorkPermission != nil || changingWorkspace) && (s.chatRuns[v.ID] != nil || s.chatReservations[v.ID]) {
		fail(w, 409, "请等待当前会话运行结束后切换工作区或权限")
		return
	}
	if changingWorkspace {
		switch v.Mode {
		case "chat":
			v.WorkDirectory = ""
		case "", "work":
			directory, status, err := s.selectChatWorkspace(r.Context(), req.WorkspaceID, req.WorkDirectory)
			if err != nil {
				fail(w, status, err.Error())
				return
			}
			v.WorkDirectory = directory
			registerDefault = req.WorkspaceID == nil && req.WorkDirectory == nil
		default:
			fail(w, 400, "会话模式无效")
			return
		}
	}
	if oldDirectory != v.WorkDirectory {
		v.WorkPermission = workReadOnly
	}
	if req.WorkPermission != nil {
		if grantsNativeTools(*req.WorkPermission) && (v.WorkDirectory == "" || req.TrustedDirectory != v.WorkDirectory) {
			s.diagnosticEvent(slog.LevelWarn, "chat.session.trust_required", "requestId", requestID(r.Context()), "sessionId", v.ID, "permission", *req.WorkPermission)
			fail(w, 409, "请先确认信任当前工作区")
			return
		}
		v.WorkPermission = *req.WorkPermission
	}
	v.UpdatedAt = now()
	if err = s.Store.updateChatSession(v, oldDirectory, oldPermission, registerDefault, sidebarChanged); err != nil {
		if sidebarChanged {
			s.diagnosticEvent(slog.LevelError, "chat.session.sidebar_update_failed", "requestId", requestID(r.Context()), "sessionId", v.ID, "errorCode", "storage")
		}
		fail(w, 500, "无法保存会话")
		return
	}
	if oldDirectory != v.WorkDirectory {
		s.diagnosticEvent(slog.LevelInfo, "chat.session.workspace_changed", "requestId", requestID(r.Context()), "documentId", v.DocumentID, "sessionId", v.ID)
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

const upsertChatSessionSidebar = `INSERT INTO chat_session_sidebar(session_id,pinned,archived) VALUES(?,?,?)
	ON CONFLICT(session_id) DO UPDATE SET pinned=excluded.pinned,archived=excluded.archived`

func (s *Store) updateChatSession(v ChatSession, oldDirectory, oldPermission string, registerDefault, sidebarChanged bool) error {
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
	if sidebarChanged {
		if _, err = tx.Exec(upsertChatSessionSidebar, v.ID, v.Pinned, v.Archived); err != nil {
			return err
		}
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
	if workspaceChanged || permissionChanged {
		permission := v.WorkPermission
		if grantsNativeTools(permission) {
			permission = workFullAccess
			_, err = tx.Exec(`INSERT OR REPLACE INTO chat_work_trust(session_id,directory,mode) VALUES(?,?,?)`, v.ID, v.WorkDirectory, v.WorkPermission)
		} else {
			_, err = tx.Exec(`DELETE FROM chat_work_trust WHERE session_id=?`, v.ID)
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(`INSERT INTO chat_work_permissions(session_id,permission) VALUES(?,?)
			ON CONFLICT(session_id) DO UPDATE SET permission=excluded.permission`, v.ID, permission); err != nil {
			return err
		}
		// A saved run cannot be reactivated across permission or workspace changes.
		if _, err = tx.Exec("UPDATE chat_runs SET body=json_remove(body,'$.piCheckpoint','$.resumable') WHERE session_id=? AND json_type(body,'$.piCheckpoint') IS NOT NULL", v.ID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// deleteChatSession removes a finished reader session with its messages, runs and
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
	if _, err = tx.Exec(`UPDATE annotations SET body=json_set(body,'$.answerIds',
  json((SELECT json_group_array(value) FROM json_each(body,'$.answerIds') WHERE value NOT IN (`+sessionMessages+`))))
  WHERE document_id=? AND EXISTS (SELECT 1 FROM json_each(body,'$.answerIds') WHERE value IN (`+sessionMessages+`))`,
		documentID, sessionID, documentID, documentID, sessionID); err != nil {
		return err
	}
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

// deleteGlobalChatSession permanently removes a workbench session and its
// transcript. Running sessions are refused, like document sessions.
func (s *Server) deleteGlobalChatSession(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	v, err := s.Store.chatSession("", r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	if s.chatRuns[v.ID] != nil || s.chatReservations[v.ID] {
		fail(w, 409, "请等待当前会话运行结束后删除")
		return
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err == nil {
		defer tx.Rollback()
		err = deleteGlobalChatSessions(ctx, tx, []string{v.ID})
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		s.diagnosticEvent(slog.LevelWarn, "chat.session.delete_failed", "requestId", requestID(ctx), "sessionId", v.ID, "errorCode", errorKind(err))
		fail(w, 500, "无法删除会话")
		return
	}
	s.diagnosticEvent(slog.LevelInfo, "chat.session.deleted", "requestId", requestID(ctx), "sessionId", v.ID)
	s.workWorkers.closeSession(v.ID)
	respond(w, 200, map[string]bool{"ok": true})
}

// deleteGlobalChatSessions removes document-free sessions with their messages.
// Runs, provider conversations, workspace, permission and sidebar rows follow
// by cascade. Usage records, automation history and published outputs stay.
// An automation that reused a deleted session starts a new one on its next run.
func deleteGlobalChatSessions(ctx context.Context, tx *sql.Tx, ids []string) error {
	const sessionMessages = "SELECT id FROM messages WHERE document_id IS NULL AND json_extract(body,'$.sessionId')=?"
	for _, sessionID := range ids {
		for _, q := range []string{
			"UPDATE annotations SET body=json_set(body,'$.answerId','') WHERE json_extract(body,'$.answerId') IN (" + sessionMessages + ")",
			"DELETE FROM messages WHERE document_id IS NULL AND json_extract(body,'$.sessionId')=?",
			"UPDATE workbench_automations SET session_id='' WHERE session_id=?",
			"DELETE FROM chat_sessions WHERE id=? AND document_id IS NULL",
		} {
			if _, err := tx.ExecContext(ctx, q, sessionID); err != nil {
				return err
			}
		}
	}
	return nil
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
	if err := s.Store.attachChatRuns(r.Context(), v.ID, messages); err != nil {
		s.diagnosticEvent(slog.LevelWarn, "chat.history.run_details_failed", "requestId", requestID(r.Context()), "sessionId", v.ID, "errorCode", "storage")
	}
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
	// Verify the staged references before taking the single SQLite connection.
	// The assistant message and all artifact rows still commit together below.
	if err := chat.verifyWorkbenchFiles(ctx); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var sourceError error
		switch {
		case errors.Is(err, errWorkbenchArtifactChanged):
			sourceError = errWorkbenchArtifactChanged
		case errors.Is(err, errWorkbenchArtifactMissing):
			sourceError = errWorkbenchArtifactMissing
		}
		if sourceError != nil {
			if chat.piInvalidateCheckpoint != nil {
				chat.piInvalidateCheckpoint()
			}
			return generationError(ErrorSave, sourceError.Error()+"，未保存回答或成果，请重新生成")
		}
		return err
	}
	message := Message{Usage: chat.usageSnapshot(), ID: id(), CreatedAt: now(), DocumentID: chat.DocumentID, SessionID: chat.SessionID, Role: "assistant", Content: text, Reasoning: visibleReasoning(reasoning), Tools: chat.toolSnapshot(), WebSources: chat.webSourcesSnapshot(), WorkTimeline: chat.workTimelineSnapshot()}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var body any = message
	var origin *workbenchArtifactOrigin
	if chat.globalLibraryTurn() {
		origin, err = chat.workbenchAnswerOrigin(ctx, tx)
		if err != nil {
			return err
		}
		if report, publish := latestWorkbenchReportDraft(chat.artifactDrafts); report != nil && chat.AutomationID == "" {
			report.Resources = completedWorkbenchArtifactRefs(chat, message, report.Content)
			report.Published = publish
			message.WorkbenchReportDraft = report
		}
		message.WorkbenchFolderPlan = chat.folderPlan
		body = workbenchArtifactMessage{Message: message, Origin: origin}
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO messages VALUES(?,NULLIF(?,''),?,?)", message.ID, message.DocumentID, jsonText(body), message.CreatedAt); err != nil {
		return err
	}
	if origin != nil {
		if err = saveCompletedWorkbenchArtifacts(ctx, tx, chat, message, *origin); err != nil {
			if chat.server != nil {
				chat.server.diagnosticEvent(slog.LevelError, "workbench.artifact.commit_failed", "requestId", requestID(ctx), "runId", chat.piRunID,
					"sessionId", chat.SessionID, "errorCode", "storage", "phase", "stage_transaction")
			}
			return err
		}
	}
	if chat.piConversation != nil {
		chat.piConversation.LastMessageID = message.ID
		if err = saveSessionConversation(ctx, tx, chat, *chat.piConversation); err != nil {
			return err
		}
	}
	return tx.Commit()
}
