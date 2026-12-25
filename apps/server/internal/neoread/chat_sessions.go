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
	WorkExtensions bool     `json:"workExtensions"`
	Pinned         bool     `json:"pinned,omitempty"`
	Archived       bool     `json:"archived,omitempty"`
	Automation     bool     `json:"automation,omitempty"`
	LatestRun      *ChatRun `json:"latestRun,omitempty"`
}

const chatWorkPermissionSchema = `(
	session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
	permission TEXT NOT NULL CHECK(permission IN ('default','read-only','workspace-write','full-access')),
	work_extensions INTEGER NOT NULL DEFAULT 0 CHECK(work_extensions=0 OR (work_extensions=1 AND permission='full-access'))
)`

// Older versions stored full-access even in Chat. Both native modes required
// a separate grant for this session and directory; neither authorized project code.
func migrateChatWorkPermissions(db *sql.DB) (err error) {
	phase := "inspect_schema"
	defer func() {
		if err != nil {
			slog.Error("chat.work_permission_migration.failed", "phase", phase, "errorCode", "storage")
			err = errors.New("chat work permission migration: " + phase)
		}
	}()
	var current bool
	if err = db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('chat_work_permissions') WHERE name='work_extensions')`).Scan(&current); err != nil || current {
		return err
	}
	phase = "begin"
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	phase = "migrate_permissions"
	// Libraries predating explicit trust have no grants to join.
	_, err = tx.Exec(`
		CREATE TABLE IF NOT EXISTS chat_work_trust(session_id TEXT PRIMARY KEY, directory TEXT NOT NULL, mode TEXT NOT NULL);
		CREATE TABLE chat_work_permissions_new` + chatWorkPermissionSchema + `;
		INSERT INTO chat_work_permissions_new(session_id,permission)
		SELECT p.session_id, CASE
			WHEN p.permission='full-access' AND t.mode IN ('workspace-native','full-access')
				AND w.directory<>'' AND t.directory=w.directory THEN 'full-access'
			WHEN p.permission='workspace-write' THEN 'workspace-write'
			ELSE 'read-only' END
		FROM chat_work_permissions p
		LEFT JOIN chat_workspaces w ON w.session_id=p.session_id
		LEFT JOIN chat_work_trust t ON t.session_id=p.session_id;
		UPDATE chat_runs SET body=json_remove(body,'$.piCheckpoint','$.resumable')
		WHERE session_id IN (SELECT session_id FROM chat_work_trust
			UNION SELECT session_id FROM chat_work_permissions WHERE permission='full-access')
			AND json_type(body,'$.piCheckpoint') IS NOT NULL;
		DROP TABLE chat_work_trust;
		DROP TABLE chat_work_permissions;
		ALTER TABLE chat_work_permissions_new RENAME TO chat_work_permissions;`)
	if err != nil {
		return err
	}
	phase = "commit"
	return tx.Commit()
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
	// Only fresh readers get the new preference for a future switch to Work.
	if _, err = tx.Exec(`INSERT INTO chat_work_permissions(session_id,permission)
		SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM messages WHERE document_id=?)
		AND NOT EXISTS(SELECT 1 FROM document_conversations WHERE document_id=?)`, sessionID, workDefault, documentID, documentID); err != nil {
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

// Missing permissions remain read-only. Full access requires a bound directory.
const chatSessionColumns = `c.id,COALESCE(c.document_id,''),c.title,c.provider,c.created_at,c.updated_at,COALESCE(w.directory,''),` +
	`CASE WHEN COALESCE(w.directory,'')='' AND p.permission='full-access' THEN 'read-only' ELSE COALESCE(p.permission,'read-only') END,
	COALESCE(w.directory<>'' AND p.permission='full-access' AND p.work_extensions,0),
	COALESCE(b.pinned,0),COALESCE(b.archived,0),` +
	`CASE WHEN c.document_id IS NULL THEN EXISTS(SELECT 1 FROM workbench_automation_runs r WHERE r.session_id=c.id) ELSE 0 END`
const chatSessionTables = ` FROM chat_sessions c
	LEFT JOIN chat_workspaces w ON w.session_id=c.id
	LEFT JOIN chat_work_permissions p ON p.session_id=c.id
	LEFT JOIN chat_session_sidebar b ON b.session_id=c.id AND c.document_id IS NULL`

func (v *ChatSession) scan(row interface{ Scan(...any) error }) error {
	err := row.Scan(&v.ID, &v.DocumentID, &v.Title, &v.Provider, &v.CreatedAt, &v.UpdatedAt, &v.WorkDirectory, &v.WorkPermission, &v.WorkExtensions, &v.Pinned, &v.Archived, &v.Automation)
	if v.DocumentID != "" {
		v.Mode = "chat"
		if v.WorkDirectory != "" {
			v.Mode = "work"
		}
	}
	return err
}

// A reader's Work preference only takes effect after explicitly selecting Work.
func (v *ChatSession) applyChatMode() {
	if v.Mode == "chat" {
		v.WorkPermission = workReadOnly
	}
}

// Assign the default workspace before a manual workbench run. Callers hold chatMu.
func (s *Server) ensureSessionWorkspace(ctx context.Context, v *ChatSession) (int, error) {
	if v.WorkDirectory != "" {
		return 200, nil
	}
	directory, status, err := s.selectChatWorkspace(ctx, nil, nil)
	if err != nil {
		return status, err
	}
	assigned := *v
	assigned.WorkDirectory = directory
	if err = s.saveChatSession(v, &assigned, true); err != nil {
		return 500, errors.New("无法保存会话")
	}
	v.WorkDirectory = directory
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
	session, err := s.chatSessionSettings(documentID, sessionID)
	session.applyChatMode()
	return session, err
}

func (s *Store) chatSessionSettings(documentID, sessionID string) (ChatSession, error) {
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
		v.applyChatMode()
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
		v.Mode = "chat"
	} else {
		directory, status, lookupErr := s.selectChatWorkspace(ctx, req.WorkspaceID, nil)
		if lookupErr != nil && req.WorkspaceID != nil {
			fail(w, status, lookupErr.Error())
			return
		}
		v.WorkDirectory = directory
	}
	v.WorkPermission = workDefault
	err = s.Store.createManualChatSession(ctx, v, req.WorkspaceID)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "工作区不存在")
		return
	}
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "chat.session.create_failed", "requestId", requestID(ctx), "documentId", documentID, "sessionId", v.ID, "errorCode", "storage")
		fail(w, 500, "无法创建会话")
		return
	}
	v.applyChatMode()
	respond(w, 201, v)
}

func (s *Store) createManualChatSession(ctx context.Context, v ChatSession, workspaceID *string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,NULLIF(?,''),?,?,?,?)", v.ID, v.DocumentID, v.Title, v.Provider, v.CreatedAt, v.UpdatedAt); err != nil {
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
		WorkExtensions   *bool   `json:"workExtensions"`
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
	v, err := s.Store.chatSessionSettings(documentID, r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	old := v
	if req.Pinned != nil {
		v.Pinned = *req.Pinned
	}
	if req.Archived != nil {
		v.Archived = *req.Archived
	}
	sidebarChanged := old.Pinned != v.Pinned || old.Archived != v.Archived
	permissionsRequested := req.WorkPermission != nil || req.WorkExtensions != nil
	changingWorkspace := req.WorkspaceID != nil || req.WorkDirectory != nil
	if sidebarRequested && req.Title == nil && req.Provider == nil && !changingWorkspace && !permissionsRequested {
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
	if req.WorkspaceID != nil && req.WorkDirectory != nil {
		fail(w, 400, "请选择一个工作区")
		return
	}
	if v.Automation && (changingWorkspace || permissionsRequested || req.Provider != nil) {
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
		if permissionsRequested && v.Mode != "work" {
			fail(w, 400, "请在 Work 会话中选择有效的权限")
			return
		}
	}
	if req.WorkPermission != nil && (!validWorkPermission(*req.WorkPermission) || v.WorkDirectory == "" && !changingWorkspace) {
		fail(w, 400, "权限无效")
		return
	}
	if (permissionsRequested || changingWorkspace) && (s.chatRuns[v.ID] != nil || s.chatReservations[v.ID]) {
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
	if old.WorkDirectory != v.WorkDirectory && old.WorkPermission == workFullAccess {
		v.WorkPermission = workReadOnly
		v.WorkExtensions = false
	}
	if req.WorkPermission != nil {
		v.WorkPermission = *req.WorkPermission
		if v.WorkPermission != workFullAccess {
			v.WorkExtensions = false
		}
	}
	if req.WorkExtensions != nil {
		if *req.WorkExtensions && v.WorkPermission != workFullAccess {
			fail(w, 409, "请先为当前工作区开启完全权限，再启用项目扩展")
			return
		}
		v.WorkExtensions = *req.WorkExtensions
	}
	if v.WorkPermission == workFullAccess && (req.WorkPermission != nil || req.WorkExtensions != nil && *req.WorkExtensions) {
		if v.WorkDirectory == "" || req.TrustedDirectory != v.WorkDirectory {
			s.diagnosticEvent(slog.LevelWarn, "chat.session.trust_required", "requestId", requestID(r.Context()), "sessionId", v.ID, "permission", v.WorkPermission, "workExtensions", v.WorkExtensions)
			fail(w, 409, "请先确认信任当前工作区")
			return
		}
		if !changingWorkspace {
			if resolved, err := resolveChatWorkDirectory(v.WorkDirectory); err != nil || resolved != v.WorkDirectory {
				fail(w, 409, "工作区目录已变化或不可用，请重新选择")
				return
			}
		}
	}
	v.UpdatedAt = now()
	if err = s.saveChatSession(&old, &v, registerDefault); err != nil {
		if sidebarChanged {
			s.diagnosticEvent(slog.LevelError, "chat.session.sidebar_update_failed", "requestId", requestID(r.Context()), "sessionId", v.ID, "errorCode", "storage")
		}
		fail(w, 500, "无法保存会话")
		return
	}
	if old.WorkDirectory != v.WorkDirectory {
		s.diagnosticEvent(slog.LevelInfo, "chat.session.workspace_changed", "requestId", requestID(r.Context()), "documentId", v.DocumentID, "sessionId", v.ID)
	}
	old.applyChatMode()
	v.applyChatMode()
	if old.WorkPermission != v.WorkPermission || old.WorkExtensions != v.WorkExtensions {
		s.diagnosticEvent(slog.LevelInfo, "chat.session.work_permission_changed", "requestId", requestID(r.Context()), "sessionId", v.ID, "permission", v.WorkPermission, "workExtensions", v.WorkExtensions)
	}
	respond(w, 200, v)
}

const upsertChatSessionSidebar = `INSERT INTO chat_session_sidebar(session_id,pinned,archived) VALUES(?,?,?)
	ON CONFLICT(session_id) DO UPDATE SET pinned=excluded.pinned,archived=excluded.archived`

// Callers hold chatMu through both the commit and trust invalidation.
func (s *Server) saveChatSession(old, v *ChatSession, registerDefault bool) error {
	workspaceChanged := old.WorkDirectory != v.WorkDirectory
	trustChanged := workspaceChanged || old.WorkPermission != v.WorkPermission || old.WorkExtensions != v.WorkExtensions
	tx, err := s.Store.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("UPDATE chat_sessions SET title=?,provider=?,updated_at=? WHERE id=?", v.Title, v.Provider, v.UpdatedAt, v.ID); err != nil {
		return err
	}
	if old.Pinned != v.Pinned || old.Archived != v.Archived {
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
	if trustChanged {
		if _, err = tx.Exec(`INSERT INTO chat_work_permissions(session_id,permission,work_extensions) VALUES(?,?,?)
			ON CONFLICT(session_id) DO UPDATE SET permission=excluded.permission,work_extensions=excluded.work_extensions`, v.ID, v.WorkPermission, v.WorkExtensions); err != nil {
			return err
		}
		// A checkpoint can contain tools or project code from the old settings.
		if _, err = tx.Exec("UPDATE chat_runs SET body=json_remove(body,'$.piCheckpoint','$.resumable') WHERE session_id=? AND json_type(body,'$.piCheckpoint') IS NOT NULL", v.ID); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if trustChanged {
		s.clearSessionWork(v.ID)
	}
	return nil
}

func (s *Server) clearSessionWork(sessionID string) {
	s.clearWorkGrants(sessionID)
	s.workWorkers.closeSession(sessionID)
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
	s.clearSessionWork(v.ID)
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
	s.clearSessionWork(v.ID)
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
