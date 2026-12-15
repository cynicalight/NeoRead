package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	workReadOnly       = "read-only"
	workWorkspaceWrite = "workspace-write"
	workFullAccess     = "full-access"

	workspaceToolTextLimit = 96 << 10
	workspaceToolArguments = 512 << 10
	workspaceToolListLimit = 200
)

func validWorkPermission(permission string) bool {
	switch permission {
	case workReadOnly, workWorkspaceWrite, workFullAccess:
		return true
	default:
		return false
	}
}

var workspaceReadTools = []documentToolDefinition{
	{"workspace_list", "List one directory inside the selected workspace. Use . for the root and nextOffset to continue.", json.RawMessage(`{"type":"object","properties":{"path":{"type":"string"},"offset":{"type":"integer","minimum":0}},"additionalProperties":false}`)},
	{"workspace_find", "Find files and directories by name inside the selected workspace. Paths are relative to the workspace.", json.RawMessage(`{"type":"object","properties":{"path":{"type":"string"},"query":{"type":"string","minLength":1}},"required":["query"],"additionalProperties":false}`)},
	{"workspace_read", "Read a UTF-8 file inside the selected workspace. Use a workspace-relative path and nextOffset to continue.", json.RawMessage(`{"type":"object","properties":{"path":{"type":"string","minLength":1},"offset":{"type":"integer","minimum":0}},"required":["path"],"additionalProperties":false}`)},
}

var workspaceWriteTools = []documentToolDefinition{
	workspaceCurlTool,
	{"workspace_write", "Create or replace a UTF-8 file inside the selected workspace. Use a workspace-relative path.", json.RawMessage(`{"type":"object","properties":{"path":{"type":"string","minLength":1},"content":{"type":"string"}},"required":["path","content"],"additionalProperties":false}`)},
	{"workspace_edit", "Replace exactly one matching text fragment in a UTF-8 file inside the selected workspace.", json.RawMessage(`{"type":"object","properties":{"path":{"type":"string","minLength":1},"oldText":{"type":"string","minLength":1},"newText":{"type":"string"}},"required":["path","oldText","newText"],"additionalProperties":false}`)},
}

func openScopedWorkspace(directory string) (*os.Root, error) {
	before, err := os.Lstat(directory)
	if err != nil || !before.IsDir() {
		return nil, errors.New("工作区目录已变化或不可用")
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, errors.New("无法打开工作区")
	}
	after, err := root.Stat(".")
	if err != nil || !os.SameFile(before, after) {
		root.Close()
		return nil, errors.New("工作区目录已变化或不可用")
	}
	return root, nil
}

type workspaceFileArgs struct {
	Path    string  `json:"path"`
	Query   string  `json:"query"`
	Offset  int64   `json:"offset"`
	Content *string `json:"content"`
	OldText string  `json:"oldText"`
	NewText *string `json:"newText"`
}

func runScopedWorkspaceTool(ctx context.Context, root *os.Root, permission, name string, args json.RawMessage) (any, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if root == nil || (permission != workReadOnly && permission != workWorkspaceWrite) {
		return nil, errors.New("当前会话没有受限工作区")
	}
	if name == "workspace_curl" {
		if permission != workWorkspaceWrite {
			return nil, workspaceDownloadError{ErrorPermission, "authorize", "read_only", "仅可查看，不能下载工作区文件"}
		}
		var download struct {
			URL string `json:"url"`
		}
		if strictToolArgumentsWithin(args, &download, webFetchArgumentMaxBytes) != nil || download.URL == "" {
			return nil, workspaceDownloadError{ErrorConfiguration, "validate_arguments", "invalid_arguments", "只接受一个公开下载地址"}
		}
		return downloadWorkspaceFile(ctx, root, download.URL)
	}
	var in workspaceFileArgs
	if strictToolArgumentsWithin(args, &in, workspaceToolArguments) != nil || in.Offset < 0 {
		return nil, errors.New("工作区工具参数无效")
	}
	if in.Path == "" && (name == "workspace_list" || name == "workspace_find") {
		in.Path = "."
	}
	if !filepath.IsLocal(in.Path) {
		return nil, errors.New("请使用工作区内的相对路径")
	}
	in.Path = filepath.Clean(in.Path)
	switch name {
	case "workspace_list":
		entries, err := fs.ReadDir(root.FS(), filepath.ToSlash(in.Path))
		if err != nil {
			return nil, errors.New("无法读取工作区目录")
		}
		start := int(min(in.Offset, int64(len(entries))))
		end := min(start+workspaceToolListLimit, len(entries))
		items := make([]map[string]any, 0, end-start)
		for _, entry := range entries[start:end] {
			items = append(items, map[string]any{"name": entry.Name(), "directory": entry.IsDir()})
		}
		result := map[string]any{"entries": items}
		if end < len(entries) {
			result["nextOffset"] = end
		}
		return result, nil
	case "workspace_find":
		query := strings.ToLower(strings.TrimSpace(in.Query))
		if query == "" {
			return nil, errors.New("请输入要查找的名称")
		}
		matches := []string{}
		truncated := false
		err := fs.WalkDir(root.FS(), filepath.ToSlash(in.Path), func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			if strings.Contains(strings.ToLower(entry.Name()), query) {
				if len(matches) >= workspaceToolListLimit {
					truncated = true
					return fs.SkipAll
				}
				matches = append(matches, path)
			}
			return nil
		})
		if err != nil {
			return nil, errors.New("无法查找工作区文件")
		}
		return map[string]any{"matches": matches, "truncated": truncated}, nil
	case "workspace_read":
		content, more, err := readWorkspaceText(root, in.Path, in.Offset)
		if err != nil {
			return nil, err
		}
		result := map[string]any{"content": content}
		if more {
			result["nextOffset"] = in.Offset + int64(len(content))
		}
		return result, nil
	case "workspace_write", "workspace_edit":
		if permission != workWorkspaceWrite {
			return nil, errors.New("当前权限仅可查看")
		}
		content := in.Content
		if name == "workspace_edit" {
			old, more, err := readWorkspaceText(root, in.Path, 0)
			if err != nil {
				return nil, err
			}
			if more || in.OldText == "" || in.NewText == nil || strings.Count(old, in.OldText) != 1 {
				return nil, errors.New("可编辑文件必须能完整读取，并且原文只匹配一处")
			}
			updated := strings.Replace(old, in.OldText, *in.NewText, 1)
			content = &updated
		}
		if content == nil {
			return nil, errors.New("请提供文件内容")
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if err := replaceWorkspaceText(root, in.Path, *content); err != nil {
			return nil, err
		}
		return map[string]any{"path": filepath.ToSlash(in.Path), "saved": true}, nil
	default:
		return nil, errors.New("未知的工作区文件工具")
	}
}

func readWorkspaceText(root *os.Root, path string, offset int64) (string, bool, error) {
	failure := errors.New("无法读取工作区内的普通文件")
	file, err := openWorkspaceFile(root, path)
	if err != nil {
		return "", false, failure
	}
	defer file.Close()
	if _, err := file.Seek(offset, io.SeekStart); err != nil {
		return "", false, failure
	}
	raw, err := io.ReadAll(io.LimitReader(file, workspaceToolTextLimit+1))
	if err != nil {
		return "", false, failure
	}
	more := len(raw) > workspaceToolTextLimit
	if more {
		boundary := workspaceToolTextLimit
		for boundary > workspaceToolTextLimit-utf8.UTFMax && !utf8.RuneStart(raw[boundary]) {
			boundary--
		}
		raw = raw[:boundary]
	}
	if !utf8.Valid(raw) || strings.IndexByte(string(raw), 0) >= 0 {
		return "", false, errors.New("只支持读取 UTF-8 文本文件")
	}
	return string(raw), more, nil
}

func replaceWorkspaceText(root *os.Root, path, content string) error {
	if strings.IndexByte(content, 0) >= 0 {
		return errors.New("只支持写入 UTF-8 文本文件")
	}
	failure := errors.New("无法保存工作区文件")
	mode := fs.FileMode(0600)
	info, err := root.Lstat(path)
	if err == nil {
		if !info.Mode().IsRegular() {
			return failure
		}
		mode = info.Mode().Perm()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return failure
	}
	parent := filepath.Dir(path)
	if err := root.MkdirAll(parent, 0700); err != nil {
		return failure
	}
	// Replace the entry instead of writing through a link to another inode.
	temporary := filepath.Join(parent, ".neoread-work-"+id()+".tmp")
	file, err := root.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return failure
	}
	defer root.Remove(temporary)
	_, writeErr := io.WriteString(file, content)
	syncErr := file.Sync()
	closeErr := file.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil || root.Rename(temporary, path) != nil {
		return failure
	}
	return nil
}

func (c *chatInput) logWorkspaceDownload(ctx context.Context, permission, status string, started time.Time, err error) {
	level := slog.LevelInfo
	fields := []any{"requestId", requestID(ctx), "sessionId", c.SessionID, "runId", c.piRunID,
		"status", status, "permission", permission, "durationMs", time.Since(started).Milliseconds()}
	if status == "cancelled" {
		err = ctx.Err()
	}
	if err != nil {
		level = slog.LevelError
		var failure workspaceDownloadError
		if !errors.As(err, &failure) {
			switch {
			case errors.Is(err, context.Canceled):
				level = slog.LevelInfo
				failure.code, failure.phase, failure.reason = ErrorCanceled, "cancel", "context_canceled"
			case errors.Is(err, context.DeadlineExceeded):
				failure.code, failure.phase, failure.reason = ErrorTimeout, "download", "deadline_exceeded"
			default:
				failure.code, failure.phase, failure.reason = ErrorPermission, "authorize", "workspace_unavailable"
			}
		}
		fields = append(fields, "errorCode", failure.code, "phase", failure.phase, "reasonCode", failure.reason)
	}
	c.server.diagnosticEvent(level, "chat.workspace.download", fields...)
}

func (c *chatInput) callScopedWorkspaceTool(ctx context.Context, root *os.Root, permission, name string, args json.RawMessage, callID string) ([]any, error) {
	activity := ToolActivity{ID: callID, Kind: "tool", Tool: name, Title: name, Status: "running", Work: c.hostToolTrace(args)}
	if err := c.recordTool(activity); err != nil {
		return nil, err
	}
	started := time.Now()
	writing := name == "workspace_write" || name == "workspace_edit"
	if writing {
		c.server.workspaceWriteMu.Lock()
	}
	result, err := runScopedWorkspaceTool(ctx, root, permission, name, args)
	if writing {
		c.server.workspaceWriteMu.Unlock()
	}
	activity.Status = "completed"
	if err != nil {
		activity.Status = "failed"
		activity.Detail = err.Error()
		result = map[string]string{"error": "workspace_tool_failed", "message": err.Error()}
	}
	if ctx.Err() != nil {
		activity.Status = "cancelled"
	}
	if name == "workspace_curl" {
		c.logWorkspaceDownload(ctx, permission, activity.Status, started, err)
	}
	raw := json.RawMessage(jsonText(result))
	activity.workResult(raw)
	if activity.Work != nil && name == "workspace_edit" && err == nil {
		var edit workspaceFileArgs
		if json.Unmarshal(args, &edit) == nil && edit.NewText != nil {
			// These ranges were validated and actually replaced by the tool.
			change := "-" + strings.ReplaceAll(edit.OldText, "\n", "\n-") + "\n+" + strings.ReplaceAll(*edit.NewText, "\n", "\n+")
			trace := *activity.Work
			trace.Diff = trace.preview(change)
			activity.Work = &trace
		}
	}
	if err := c.recordTool(activity); err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return []any{map[string]string{"type": "text", "text": string(raw)}}, nil
}
