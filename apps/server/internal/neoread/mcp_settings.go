package neoread

import (
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
)

const maxMCPBytes = 1 << 20

var mcpName = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
var mcpEnvKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

type mcpSettings struct {
	mu       sync.Mutex
	revision string
	status   []mcpStatus
}
type mcpStatus struct {
	Name  string `json:"name"`
	State string `json:"state"`
	Tools int    `json:"tools"`
}
type mcpSummary struct {
	mcpStatus
	Enabled  bool     `json:"enabled"`
	HTTP     bool     `json:"http"`
	Target   string   `json:"target,omitempty"`
	ArgCount int      `json:"argCount,omitempty"`
	EnvKeys  []string `json:"envKeys,omitempty"`
}
type mcpChange struct {
	Name        string             `json:"name"`
	Revision    string             `json:"revision"`
	Create      bool               `json:"create"`
	Enabled     bool               `json:"enabled"`
	Confirmed   bool               `json:"confirmed"`
	Command     string             `json:"command"`
	Args        *[]string          `json:"args"`
	KeepArgs    map[int]int        `json:"keepArgs"`
	Env         map[string]*string `json:"env"`
	URL         string             `json:"url"`
	Bearer      string             `json:"bearer"`
	ClearBearer bool               `json:"clearBearer"`
}

// Open the same agent directory as Pi, without following a redirected directory or file.
func (s *Server) mcpDirectory(create bool) (*os.Root, error) {
	root, err := os.OpenRoot(s.Store.Root)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if create {
		return createLocalDirectory(root, "pi-work")
	}
	info, err := root.Lstat("pi-work")
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, os.ErrInvalid
	}
	dir, err := root.OpenRoot("pi-work")
	if err != nil {
		return nil, err
	}
	if opened, err := dir.Stat("."); err != nil || !os.SameFile(info, opened) {
		dir.Close()
		return nil, os.ErrInvalid
	}
	return dir, nil
}
func (s *Server) readMCP() ([]byte, error) {
	dir, err := s.mcpDirectory(false)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	info, err := dir.Lstat("mcp.json")
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil || !info.Mode().IsRegular() {
		return nil, os.ErrInvalid
	}
	return agentReadFile(dir, "mcp.json", maxMCPBytes)
}
func (s *Server) mcpRevision() string {
	data, err := s.readMCP()
	if err != nil {
		return id()
	} // Never reuse a worker for an unreadable configuration.
	return sourceKey(string(data))
}
func (s *Server) writeMCP(data []byte) error {
	dir, err := s.mcpDirectory(true)
	if err != nil {
		return err
	}
	defer dir.Close()
	temp := ".mcp-" + id()
	file, err := dir.OpenFile(temp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer dir.Remove(temp)
	if _, err = file.Write(data); err == nil {
		err = file.Sync()
	}
	closed := file.Close()
	if err != nil {
		return err
	}
	if closed != nil {
		return closed
	}
	return dir.Rename(temp, "mcp.json")
}

func (c mcpChange) apply(servers map[string]map[string]any) string {
	entry, exists := servers[c.Name]
	if !mcpName.MatchString(c.Name) || exists == c.Create {
		return "服务器名称无效或已存在"
	}
	if c.Enabled && !c.Confirmed {
		return "请确认信任此服务器"
	}
	if c.Create {
		for name := range servers {
			if strings.ReplaceAll(name, "-", "_") == strings.ReplaceAll(c.Name, "-", "_") {
				return "服务器名称冲突"
			}
		}
		entry = map[string]any{"exposure": "direct"}
	}
	if entry == nil {
		return "服务器配置无效"
	}
	changed := c.Command != "" && entry["command"] != c.Command || c.URL != "" && entry["url"] != c.URL
	if changed {
		if len(c.KeepArgs) != 0 || entry["env"] != nil && c.Env == nil {
			return "更换命令时请重新填写参数和环境变量"
		}
		for _, key := range []string{"auth", "oauth", "headers", "cwd"} {
			if _, ok := entry[key]; ok {
				return "请先移除原有认证或高级配置，再修改目标"
			}
		}
	}
	if c.Command != "" {
		if entry["url"] != nil || strings.ContainsAny(c.Command, "\r\n\x00") || strings.TrimSpace(c.Command) == "" {
			return "无效的启动命令"
		}
		entry["command"] = c.Command
		if changed {
			delete(entry, "args")
		}
	}
	if c.Args != nil {
		if entry["command"] == nil {
			return "参数仅适用于本地命令"
		}
		args := *c.Args
		original, _ := entry["args"].([]any)
		for i, old := range c.KeepArgs {
			if i < 0 || i >= len(args) || args[i] != "" || old < 0 || old >= len(original) {
				return "无效的参数引用"
			}
			value, ok := original[old].(string)
			if !ok {
				return "无效的参数引用"
			}
			args[i] = value
		}
		entry["args"] = args
	}
	if c.Env != nil {
		if entry["command"] == nil {
			return "环境变量仅适用于本地命令"
		}
		original, _ := entry["env"].(map[string]any)
		env := make(map[string]string, len(c.Env))
		for key, value := range c.Env {
			if !mcpEnvKey.MatchString(key) || key == "__proto__" {
				return "环境变量名无效"
			}
			if value == nil {
				saved, ok := original[key].(string)
				if !ok || changed {
					return "更换命令时请重新填写参数和环境变量"
				}
				env[key] = saved
			} else {
				if strings.ContainsRune(*value, 0) {
					return "环境变量值无效"
				}
				// Pi treats ! as a shell command and $ as an environment reference.
				literal := strings.ReplaceAll(*value, "$", "$$")
				if strings.HasPrefix(literal, "!") {
					literal = "$" + literal
				}
				env[key] = literal
			}
		}
		if len(env) == 0 {
			delete(entry, "env")
		} else {
			entry["env"] = env
		}
	}
	if c.URL != "" {
		u, err := url.Parse(c.URL)
		if err != nil || entry["command"] != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && !(u.Scheme == "http" && slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, u.Hostname()))) {
			return "请使用 HTTPS 或本机 HTTP 地址，不要在地址中加入凭证或查询参数"
		}
		entry["url"] = c.URL
	}
	if (entry["command"] == nil) == (entry["url"] == nil) {
		return "请填写命令或服务器地址"
	}
	if c.Bearer != "" || c.ClearBearer {
		if entry["url"] == nil || entry["auth"] != nil || entry["oauth"] != nil || strings.ContainsAny(c.Bearer, "\r\n$") || (c.Bearer != "" && c.ClearBearer) {
			return "无法设置访问令牌"
		}
		headers, _ := entry["headers"].(map[string]any)
		if headers == nil {
			headers = map[string]any{}
		}
		for key := range headers {
			if strings.EqualFold(key, "Authorization") {
				delete(headers, key)
			}
		}
		if c.Bearer != "" {
			headers["Authorization"] = "Bearer " + c.Bearer
		}
		if len(headers) == 0 {
			delete(entry, "headers")
		} else {
			entry["headers"] = headers
		}
	}
	entry["enabled"] = c.Enabled
	servers[c.Name] = entry
	return ""
}

func (s *Server) manageMCP(w http.ResponseWriter, r *http.Request) {
	var change mcpChange
	if r.Method == http.MethodPost && !decodeSkillJSON(http.MaxBytesReader(w, r.Body, maxMCPBytes), &change) {
		fail(w, 400, "无效的服务器配置")
		return
	}
	s.mcp.mu.Lock()
	defer s.mcp.mu.Unlock()
	data, err := s.readMCP()
	root := map[string]json.RawMessage{}
	servers := map[string]map[string]any{}
	if err != nil || (data != nil && json.Unmarshal(data, &root) != nil) || root == nil || (root["mcpServers"] != nil && json.Unmarshal(root["mcpServers"], &servers) != nil) || servers == nil {
		fail(w, 422, "无法读取 MCP 配置，请检查文件格式和权限")
		return
	}
	rev := sourceKey(string(data))
	if r.Method == http.MethodPost {
		if change.Revision != rev {
			fail(w, 409, "配置已更改，请刷新后重试")
			return
		}
		if problem := change.apply(servers); problem != "" {
			fail(w, 400, problem)
			return
		}
		root["mcpServers"], err = json.Marshal(servers)
		if err == nil {
			data, err = json.MarshalIndent(root, "", "  ")
		}
		if err != nil || len(data) > maxMCPBytes {
			fail(w, 400, "MCP 配置无效或过大")
			return
		}
		if err = s.writeMCP(data); err != nil {
			fail(w, 500, "无法保存 MCP 配置")
			return
		}
		rev = sourceKey(string(data))
		s.diagnosticEvent(slog.LevelInfo, "mcp.saved", "count", len(servers))
	}
	list := make([]mcpSummary, 0, len(servers))
	for _, name := range slices.Sorted(maps.Keys(servers)) {
		entry := servers[name]
		item := mcpSummary{mcpStatus: mcpStatus{Name: name, State: "disconnected"}, Enabled: entry["enabled"] != false, HTTP: entry["url"] != nil}
		// Show the destination for the trust decision, never URL paths, userinfo, or arguments.
		if endpoint, ok := entry["url"].(string); ok {
			if u, err := url.Parse(endpoint); err == nil {
				item.Target = u.Host
			}
		} else if command, ok := entry["command"].(string); ok {
			switch args := entry["args"].(type) {
			case []any:
				item.ArgCount = len(args)
			case []string:
				item.ArgCount = len(args)
			}
			switch env := entry["env"].(type) {
			case map[string]any:
				item.EnvKeys = slices.Sorted(maps.Keys(env))
			case map[string]string:
				item.EnvKeys = slices.Sorted(maps.Keys(env))
			}
			if executable := filepath.Base(command); mcpName.MatchString(strings.TrimSuffix(executable, ".exe")) {
				item.Target = executable
			}
		}
		if !item.Enabled {
			item.State = "disabled"
		} else if !mcpName.MatchString(name) || (entry["command"] == nil) == (entry["url"] == nil) {
			item.State = "failed"
		} else if rev == s.mcp.revision {
			for _, status := range s.mcp.status {
				if status.Name == name {
					switch status.State {
					case "connected":
						item.State = "connected"
						item.Tools = status.Tools
					case "failed", "needs-auth":
						item.State = status.State
					}
					break
				}
			}
		}
		list = append(list, item)
	}
	respond(w, 200, map[string]any{"revision": rev, "servers": list})
}
