package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

type chatWorkspace struct {
	ID        string `json:"id"`
	Directory string `json:"directory"`
	Name      string `json:"name"`
	IsDefault bool   `json:"isDefault"`
}

func runWorkspace(c *client, f *options, args []string, out io.Writer) error {
	action := "list"
	if len(args) > 0 {
		action = args[0]
	}
	switch action {
	case "list":
		if len(args) > 1 {
			return usageError("用法：neoread workspace list")
		}
		workspaces := []chatWorkspace{}
		if err := c.get("/api/chat-workspaces", nil, &workspaces); err != nil {
			return err
		}
		if f.json {
			return writeJSON(out, workspaces)
		}
		if len(workspaces) == 0 {
			fmt.Fprintln(out, "没有已注册的工作区。")
			return nil
		}
		for _, ws := range workspaces {
			label := ws.Name
			if ws.IsDefault {
				label = label + " [默认]"
			}
			fmt.Fprintf(out, "%s\t%s\t%s\n", ws.ID, label, ws.Directory)
		}
		return nil
	case "add":
		if len(args) != 2 {
			return usageError("用法：neoread workspace add <目录>")
		}
		dir := expandWorkspaceDir(args[1])
		absDir, err := filepath.Abs(dir)
		if err != nil {
			return err
		}
		payload, err := json.Marshal(map[string]string{"directory": absDir})
		if err != nil {
			return err
		}
		var ws chatWorkspace
		if _, err := c.do("POST", "/api/chat-workspaces", bytes.NewReader(payload), "application/json", &ws); err != nil {
			return err
		}
		if f.json {
			return writeJSON(out, ws)
		}
		fmt.Fprintf(out, "已添加工作区：%s\t%s\t%s\n", ws.ID, ws.Name, ws.Directory)
		return nil
	case "remove":
		if len(args) != 2 || strings.TrimSpace(args[1]) == "" {
			return usageError("用法：neoread workspace remove <ID>")
		}
		target := strings.TrimSpace(args[1])
		var res map[string]any
		if _, err := c.do("DELETE", "/api/chat-workspaces/"+url.PathEscape(target), nil, "", &res); err != nil {
			return err
		}
		if f.json {
			return writeJSON(out, map[string]any{"ok": true, "id": target})
		}
		fmt.Fprintf(out, "已移除工作区：%s\n", target)
		return nil
	default:
		return usageError("未知工作区子命令 %q\n用法：neoread workspace [list|add <目录>|remove <ID>]", action)
	}
}

func expandWorkspaceDir(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "~" || strings.HasPrefix(raw, "~/") || strings.HasPrefix(raw, `~\`) {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			if raw == "~" {
				return home
			}
			return filepath.Join(home, raw[2:])
		}
	}
	return raw
}
