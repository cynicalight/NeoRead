package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"runtime"
	"strings"
	"time"

	"neoread.local/server/internal/workspaceshell"
)

const workspaceShellName = "workspace_shell"

func workspaceShellDefinition() documentToolDefinition {
	shell := "Bash"
	if runtime.GOOS == "windows" {
		shell = "Windows cmd.exe (not PowerShell)"
	}
	return documentToolDefinition{workspaceShellName, "Run an offline " + shell + " command in the selected workspace. Only workspace and private temporary files are writable. No network, host configuration, or background jobs. Use relative paths. Returns exitCode and up to 48 KiB of combined output. Default timeout 30 seconds.", json.RawMessage(`{"type":"object","properties":{"command":{"type":"string","minLength":1},"timeout":{"type":"integer","minimum":1,"maximum":120}},"required":["command"],"additionalProperties":false}`)}
}

func (c *chatInput) runWorkspaceShell(ctx context.Context, root *os.Root, permission string, args json.RawMessage) (any, error) {
	if root == nil || permission != workWorkspaceWrite || c.WorkPermission != permission || c.AutomationID != "" || c.SessionID == "" || c.WorkDirectory != root.Name() {
		return nil, errors.New("当前会话不允许工作区命令")
	}
	var in struct {
		Command string `json:"command"`
		Timeout int    `json:"timeout"`
	}
	in.Timeout = 30
	if strictToolArguments(args, &in) != nil || strings.TrimSpace(in.Command) == "" || strings.ContainsRune(in.Command, 0) || in.Timeout < 1 || in.Timeout > 120 {
		return nil, errors.New("请提供有效命令，超时范围为 1 至 120 秒")
	}
	s := c.server
	// The session API refuses changes while a run is reserved or active.
	// Also reject stale bindings before launching a process, including retries.
	saved, err := s.Store.chatSession(c.DocumentID, c.SessionID)
	if err != nil || saved.Automation || saved.WorkPermission != permission || saved.WorkDirectory != root.Name() {
		return nil, errors.New("工作区或权限已变化，未执行命令")
	}
	if !s.reserveShell(root) {
		return nil, errors.New("工作区正忙或不可用，未执行命令")
	}
	defer func() {
		s.workspaceWriteMu.Lock()
		delete(s.runningShells, root)
		s.workspaceWriteMu.Unlock()
	}()
	started := time.Now()
	s.diagnosticEvent(slog.LevelInfo, "chat.workspace.shell_started", "sessionId", c.SessionID, "requestId", requestID(ctx), "platform", runtime.GOOS)
	result, err := workspaceshell.Run(ctx, root, s.Store.Root, in.Command, time.Duration(in.Timeout)*time.Second)
	level, reason := slog.LevelInfo, "completed"
	switch {
	case errors.Is(err, context.Canceled):
		reason = "cancelled"
	case errors.Is(err, context.DeadlineExceeded):
		level, reason = slog.LevelError, "timeout"
		err = errors.New("工作区命令超时，已停止")
	case errors.Is(err, workspaceshell.ErrWorkspace):
		level, reason = slog.LevelError, "workspace_unavailable"
	case err != nil:
		level, reason = slog.LevelError, "sandbox_unavailable"
	case result.ExitCode != 0:
		level, reason = slog.LevelError, "command_failed"
		err = errors.New("工作区命令执行失败，请检查退出码和输出")
	}
	failedToRun := err != nil && reason != "command_failed"
	if failedToRun {
		result.ExitCode = -1
	}
	s.diagnosticEvent(level, "chat.workspace.shell_finished", "sessionId", c.SessionID, "requestId", requestID(ctx), "reasonCode", reason, "durationMs", time.Since(started).Milliseconds(), "exitCode", result.ExitCode)
	if failedToRun {
		return nil, err
	}
	return result, err
}

// Serialize conflicting writes, not unrelated sessions or the entire server.
func (s *Server) reserveShell(root *os.Root) bool {
	s.workspaceWriteMu.Lock()
	defer s.workspaceWriteMu.Unlock()
	if s.shellBusy(root) {
		return false
	}
	if s.runningShells == nil {
		s.runningShells = make(map[*os.Root]bool)
	}
	s.runningShells[root] = true
	return true
}

func (s *Server) shellBusy(root *os.Root) bool {
	if len(s.runningShells) == 0 {
		return false
	}
	if root == nil {
		return true
	}
	info, err := root.Stat(".")
	for active := range s.runningShells {
		other, e := active.Stat(".")
		if err != nil || e != nil || os.SameFile(info, other) {
			return true
		}
	}
	return false
}
