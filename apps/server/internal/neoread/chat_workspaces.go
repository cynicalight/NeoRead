package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type chatWorkspace struct {
	ID        string `json:"id"`
	Directory string `json:"directory"`
	Name      string `json:"name"`
	IsDefault bool   `json:"isDefault"`
}

const chatWorkspaceSelect = `SELECT r.id,r.directory,r.is_default,n.name
	FROM chat_workspace_registry r LEFT JOIN chat_workspace_names n ON n.workspace_id=r.id`

func (w *chatWorkspace) scan(row rowScanner) error {
	var name sql.NullString
	if err := row.Scan(&w.ID, &w.Directory, &w.IsDefault, &name); err != nil {
		return err
	}
	if name.Valid {
		w.Name = name.String
		return nil
	}
	w.Name = filepath.Base(w.Directory)
	if filepath.Dir(w.Directory) == w.Directory {
		w.Name = w.Directory
	}
	if w.IsDefault {
		w.Name = "默认工作区"
	}
	return nil
}

func (s *Server) listChatWorkspaces(w http.ResponseWriter, r *http.Request) {
	rows, err := s.Store.DB.QueryContext(r.Context(), chatWorkspaceSelect+" ORDER BY r.is_default DESC,r.rowid")
	if err != nil {
		fail(w, 500, "无法读取工作区列表")
		return
	}
	defer rows.Close()
	workspaces := []chatWorkspace{}
	for rows.Next() {
		var workspace chatWorkspace
		if err = workspace.scan(rows); err != nil {
			fail(w, 500, "无法读取工作区列表")
			return
		}
		workspaces = append(workspaces, workspace)
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取工作区列表")
		return
	}
	respond(w, 200, workspaces)
}

func (s *Server) registerChatWorkspace(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Directory string `json:"directory"`
	}
	if !decode(w, r, &req) {
		return
	}
	ctx := r.Context()
	directory, status, err := s.selectChatWorkspace(ctx, nil, &req.Directory)
	if err != nil {
		fail(w, status, err.Error())
		return
	}
	workspace, err := s.Store.registerChatWorkspace(ctx, directory)
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "chat.workspace.register_failed", "requestId", requestID(ctx), "errorCode", "storage")
		fail(w, 500, "无法保存工作区")
		return
	}
	respond(w, 200, workspace)
}

func (s *Store) registerChatWorkspace(ctx context.Context, directory string) (chatWorkspace, error) {
	var workspace chatWorkspace
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return workspace, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO chat_workspace_registry(id,directory) VALUES(?,?)
		ON CONFLICT(directory) DO NOTHING`, id(), directory); err != nil {
		return workspace, err
	}
	if err := workspace.scan(tx.QueryRowContext(ctx, chatWorkspaceSelect+" WHERE r.directory=?", directory)); err != nil {
		return workspace, err
	}
	return workspace, tx.Commit()
}

func (s *Server) renameChatWorkspace(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name json.RawMessage `json:"name"`
	}
	if !decode(w, r, &req) {
		return
	}
	name, err := metadataText(req.Name, 80, false)
	if err != nil {
		fail(w, 400, "请输入有效的工作区名称（最多 80 个字符）")
		return
	}
	ctx := r.Context()
	workspace, err := s.Store.renameChatWorkspace(ctx, r.PathValue("workspace"), name)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "工作区不存在")
		return
	}
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "chat.workspace.rename_failed", "requestId", requestID(ctx), "errorCode", "storage")
		fail(w, 500, "无法重命名工作区")
		return
	}
	respond(w, 200, workspace)
}

func (s *Store) renameChatWorkspace(ctx context.Context, workspaceID, name string) (chatWorkspace, error) {
	var workspace chatWorkspace
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return workspace, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO chat_workspace_names(workspace_id,name)
		SELECT id,? FROM chat_workspace_registry WHERE id=?
		ON CONFLICT(workspace_id) DO UPDATE SET name=excluded.name`, name, workspaceID); err != nil {
		return workspace, err
	}
	if err := workspace.scan(tx.QueryRowContext(ctx, chatWorkspaceSelect+" WHERE r.id=?", workspaceID)); err != nil {
		return workspace, err
	}
	return workspace, tx.Commit()
}

var (
	errChatWorkspaceActiveSessions = errors.New("工作区中有会话正在运行，请等待运行结束后再删除")
	errChatWorkspaceHasSessions    = errors.New("工作区仍有会话，请先将会话移到其他工作区")
	errChatWorkspaceDefault        = errors.New("不能移除默认工作区")
)

func (s *Server) deleteChatWorkspaceSessions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ids, err := s.deleteWorkspaceSessions(ctx, r.PathValue("workspace"))
	switch {
	case errors.Is(err, sql.ErrNoRows):
		fail(w, 404, "工作区不存在")
	case errors.Is(err, errChatWorkspaceActiveSessions):
		s.diagnosticEvent(slog.LevelWarn, "chat.workspace.delete_sessions_rejected", "requestId", requestID(ctx), "reasonCode", "active_sessions")
		fail(w, 409, err.Error())
	case err != nil:
		s.diagnosticEvent(slog.LevelError, "chat.workspace.delete_sessions_failed", "requestId", requestID(ctx), "errorCode", "storage")
		fail(w, 500, "无法删除工作区会话")
	default:
		s.diagnosticEvent(slog.LevelInfo, "chat.workspace.sessions_deleted", "requestId", requestID(ctx), "count", len(ids))
		for _, id := range ids {
			s.clearSessionWork(id)
		}
		respond(w, 200, map[string]int{"deleted": len(ids)})
	}
}

// The list filter and bulk delete must agree, even for unassigned legacy sessions.
const chatWorkspaceMatch = `(w.directory=g.directory OR (g.is_default AND w.session_id IS NULL))`

// deleteWorkspaceSessions permanently deletes every session in
// a workspace, including sessions without a directory for the default one.
// Nothing is deleted while any of them is running or reserved.
func (s *Server) deleteWorkspaceSessions(ctx context.Context, workspaceID string) ([]string, error) {
	// Match single-session deletion's lock order before taking the DB connection.
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	s.annotationMu.Lock()
	defer s.annotationMu.Unlock()
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	ids, err := chatWorkspaceSessionIDs(ctx, tx, workspaceID)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		if s.chatRuns[id] != nil || s.chatReservations[id] {
			return nil, errChatWorkspaceActiveSessions
		}
	}
	if err = deleteChatSessions(ctx, tx, ids); err != nil {
		return nil, err
	}
	return ids, tx.Commit()
}

func chatWorkspaceSessionIDs(ctx context.Context, tx *sql.Tx, workspaceID string) ([]string, error) {
	var found int
	if err := tx.QueryRowContext(ctx, "SELECT 1 FROM chat_workspace_registry WHERE id=?", workspaceID).Scan(&found); err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT c.id FROM chat_sessions c
		LEFT JOIN chat_workspaces w ON w.session_id=c.id
		JOIN chat_workspace_registry g ON g.id=? AND `+chatWorkspaceMatch, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *Server) removeChatWorkspace(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	err := s.unregisterChatWorkspace(ctx, r.PathValue("workspace"))
	switch {
	case errors.Is(err, sql.ErrNoRows):
		fail(w, 404, "工作区不存在")
	case errors.Is(err, errChatWorkspaceDefault):
		s.diagnosticEvent(slog.LevelWarn, "chat.workspace.remove_rejected", "requestId", requestID(ctx), "reasonCode", "default_workspace")
		fail(w, 409, err.Error())
	case errors.Is(err, errChatWorkspaceHasSessions):
		s.diagnosticEvent(slog.LevelWarn, "chat.workspace.remove_rejected", "requestId", requestID(ctx), "reasonCode", "bound_sessions")
		fail(w, 409, err.Error())
	case err != nil:
		s.diagnosticEvent(slog.LevelError, "chat.workspace.remove_failed", "requestId", requestID(ctx), "errorCode", "storage")
		fail(w, 500, "无法移除工作区")
	default:
		respond(w, 200, map[string]bool{"ok": true})
	}
}

func (s *Server) unregisterChatWorkspace(ctx context.Context, workspaceID string) error {
	// A session move resolves and saves its workspace under the same lock.
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var isDefault, hasSessions bool
	if err := tx.QueryRowContext(ctx, `SELECT r.is_default,EXISTS(SELECT 1 FROM chat_workspaces WHERE directory=r.directory)
		FROM chat_workspace_registry r WHERE r.id=?`, workspaceID).Scan(&isDefault, &hasSessions); err != nil {
		return err
	}
	if isDefault {
		return errChatWorkspaceDefault
	}
	if hasSessions {
		return errChatWorkspaceHasSessions
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM chat_workspace_registry WHERE id=?", workspaceID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Server) selectChatWorkspace(ctx context.Context, workspaceID, pickedDirectory *string) (string, int, error) {
	var directory string
	switch {
	case workspaceID != nil:
		err := s.Store.DB.QueryRowContext(ctx, "SELECT directory FROM chat_workspace_registry WHERE id=?", *workspaceID).Scan(&directory)
		if errors.Is(err, sql.ErrNoRows) {
			return "", 404, errors.New("工作区不存在")
		}
		if err != nil {
			s.diagnosticEvent(slog.LevelError, "chat.workspace.lookup_failed", "requestId", requestID(ctx), "errorCode", "storage", "reasonCode", "selected_workspace")
			return "", 500, errors.New("无法读取工作区")
		}
	case pickedDirectory != nil:
		resolved, err := resolveChatWorkDirectory(*pickedDirectory)
		if err != nil {
			return "", 400, err
		}
		return resolved, 200, nil
	default:
		err := s.Store.DB.QueryRowContext(ctx, "SELECT directory FROM chat_workspace_registry WHERE is_default=1").Scan(&directory)
		if errors.Is(err, sql.ErrNoRows) {
			created, err := s.prepareDefaultChatWorkspace(ctx)
			if err != nil {
				return "", 409, err
			}
			return created, 200, nil
		}
		if err != nil {
			s.diagnosticEvent(slog.LevelError, "chat.workspace.lookup_failed", "requestId", requestID(ctx), "errorCode", "storage", "reasonCode", "default_workspace")
			return "", 500, errors.New("无法读取默认工作区")
		}
	}
	// A registered directory can disappear or become a link to another folder.
	resolved, err := resolveChatWorkDirectory(directory)
	if err != nil || resolved != directory {
		return "", 409, errors.New("工作区目录已变化或不可用，请重新选择")
	}
	return directory, 200, nil
}

func (s *Server) prepareDefaultChatWorkspace(ctx context.Context) (string, error) {
	documents, err := systemDocumentsDirectory(ctx)
	if err != nil {
		s.diagnosticEvent(slog.LevelWarn, "chat.workspace.default_failed", "requestId", requestID(ctx), "reasonCode", "documents_unavailable")
		return "", errors.New("找不到系统文档目录，请选择其他文件夹")
	}
	directory, err := createDefaultChatWorkspace(documents)
	if err != nil {
		s.diagnosticEvent(slog.LevelWarn, "chat.workspace.default_failed", "requestId", requestID(ctx), "reasonCode", "directory_unavailable")
		return "", errors.New("无法创建默认工作区，请选择其他文件夹")
	}
	return directory, nil
}

func createDefaultChatWorkspace(documents string) (string, error) {
	if err := os.MkdirAll(documents, 0700); err != nil {
		return "", err
	}
	directory, err := resolveChatWorkDirectory(documents)
	if err != nil {
		return "", err
	}
	for _, name := range []string{"NeoRead", "default-workspace"} {
		directory = filepath.Join(directory, name)
		if err := os.Mkdir(directory, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return "", err
		}
		// Reuse real folders, but require a manual selection for a redirect.
		info, err := os.Lstat(directory)
		if err != nil {
			return "", err
		}
		if !info.IsDir() {
			return "", errors.New("default workspace path is not a directory")
		}
	}
	return resolveChatWorkDirectory(directory)
}

func systemDocumentsDirectory(ctx context.Context) (string, error) {
	directory := os.Getenv("NEOREAD_DOCUMENTS_DIRECTORY")
	if directory == "" {
		ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		var cmd *exec.Cmd
		switch runtime.GOOS {
		case "darwin":
			cmd = exec.CommandContext(ctx, "osascript", "-e", "POSIX path of (path to documents folder from user domain without folder creation)")
		case "windows":
			cmd = exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
				"[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath([Environment+SpecialFolder]::MyDocuments, [Environment+SpecialFolderOption]::DoNotVerify)")
		default:
			cmd = exec.CommandContext(ctx, "xdg-user-dir", "DOCUMENTS")
		}
		output, err := cmd.Output()
		if err != nil {
			return "", err
		}
		directory = strings.TrimRight(string(output), "\r\n")
		if runtime.GOOS == "linux" {
			home, _ := os.UserHomeDir()
			if filepath.Clean(directory) == home {
				return "", errors.New("Documents directory is disabled")
			}
		}
	}
	if !filepath.IsAbs(directory) {
		return "", errors.New("Documents directory is unavailable")
	}
	return directory, nil
}

// The desktop bridge uses Electron's own dialog. This route gives the local
// browser client a native dialog from the same host that runs the Agent.
// Resolve the actual directory for the trust prompt without creating a session
// or persisting a permission. Session creation revalidates the directory.
func (s *Server) defaultChatWorkspaceDirectory(w http.ResponseWriter, r *http.Request) {
	directory, status, err := s.selectChatWorkspace(r.Context(), nil, nil)
	if err != nil {
		fail(w, status, err.Error())
		return
	}
	respond(w, 200, map[string]string{"directory": directory})
}

func (s *Server) chooseChatWorkspaceDirectory(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	directory, err := pickSystemWorkspaceDirectory(ctx)
	if err != nil {
		if r.Context().Err() == nil {
			s.diagnosticEvent(slog.LevelWarn, "chat.workspace.picker_failed", "requestId", requestID(r.Context()), "reasonCode", "native_dialog_unavailable")
			fail(w, 503, "无法打开系统文件夹选择器，请在 NeoRead 桌面端添加工作区")
		}
		return
	}
	respond(w, 200, map[string]string{"directory": directory})
}

func pickSystemWorkspaceDirectory(ctx context.Context) (string, error) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "osascript", "-e", `try
			return POSIX path of (choose folder with prompt "选择 Pi 工作区目录")
		on error number -128
			return ""
		end try`)
	case "windows":
		cmd = exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-Command",
			`$ErrorActionPreference = 'Stop'
			[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
			Add-Type -AssemblyName System.Windows.Forms
			$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
			try {
				if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
					[Console]::WriteLine($dialog.SelectedPath)
				}
			} finally { $dialog.Dispose() }`)
	default:
		switch {
		case os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "":
			return "", errors.New("desktop display is unavailable")
		case runtime.GOOS != "linux":
			return "", errors.New("directory picker is unavailable")
		}
		if zenity, err := exec.LookPath("zenity"); err == nil {
			cmd = exec.CommandContext(ctx, zenity, "--file-selection", "--directory", "--title=选择 Pi 工作区目录")
		} else if kdialog, err := exec.LookPath("kdialog"); err == nil {
			cmd = exec.CommandContext(ctx, kdialog, "--getexistingdirectory", "--title", "选择 Pi 工作区目录")
		} else {
			return "", errors.New("directory picker is unavailable")
		}
	}
	output, err := cmd.Output()
	var exit *exec.ExitError
	if runtime.GOOS == "linux" && errors.As(err, &exit) && exit.ExitCode() == 1 && len(exit.Stderr) == 0 {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	directory := strings.TrimRight(string(output), "\r\n")
	if directory == "" {
		return "", nil
	}
	return resolveChatWorkDirectory(directory)
}
