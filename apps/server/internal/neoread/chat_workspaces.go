package neoread

import (
	"context"
	"database/sql"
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

func (s *Server) listChatWorkspaces(w http.ResponseWriter, r *http.Request) {
	rows, err := s.Store.DB.QueryContext(r.Context(), "SELECT id,directory,is_default FROM chat_workspace_registry ORDER BY is_default DESC,rowid")
	if err != nil {
		fail(w, 500, "无法读取工作区列表")
		return
	}
	defer rows.Close()
	workspaces := []chatWorkspace{}
	for rows.Next() {
		var workspace chatWorkspace
		if err = rows.Scan(&workspace.ID, &workspace.Directory, &workspace.IsDefault); err != nil {
			fail(w, 500, "无法读取工作区列表")
			return
		}
		workspace.Name = filepath.Base(workspace.Directory)
		if filepath.Dir(workspace.Directory) == workspace.Directory {
			workspace.Name = workspace.Directory
		}
		if workspace.IsDefault {
			workspace.Name = "默认工作区"
		}
		workspaces = append(workspaces, workspace)
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取工作区列表")
		return
	}
	respond(w, 200, workspaces)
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
