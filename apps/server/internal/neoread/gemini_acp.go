package neoread

import (
	"bufio"
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"neoread.local/server/internal/runtimeenv"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	geminiDocumentMCPServer = "neoread_document"
	geminiDefaultContext    = 1048576
	geminiDefaultMaxOutput  = 65536
	geminiBackendAgy        = "agy"
	geminiBackendLegacy     = "gemini"
)

var geminiGoogleAuthURLPattern = regexp.MustCompile(`https://accounts\.google\.com/[^\s"'<>]+`)

// resolveGeminiBinary finds the CLI for a new login: the official Antigravity
// CLI (agy acp) first, then the legacy gemini-cli.
func resolveGeminiBinary() (binPath, backend string, err error) {
	return resolveGeminiBinaryFor("")
}

// resolveGeminiBinaryFor finds the CLI for a backend. An existing connection
// passes the backend recorded in its auth.json, so installing or removing the
// other CLI later never runs one backend against the other's credential home.
// An empty backend means a new login, which prefers agy.
func resolveGeminiBinaryFor(backend string) (binPath, resolved string, err error) {
	if override := strings.TrimSpace(os.Getenv("NEOREAD_GEMINI_BIN")); override != "" {
		info, statErr := os.Stat(override)
		if statErr != nil || info.IsDir() {
			return "", "", generationError(ErrorConfiguration, "指定的 Gemini/Antigravity CLI 路径不可用")
		}
		resolved = geminiBackendLegacy
		if strings.EqualFold(strings.TrimSpace(os.Getenv("NEOREAD_GEMINI_BACKEND")), geminiBackendAgy) ||
			strings.HasPrefix(strings.ToLower(filepath.Base(override)), "agy") {
			resolved = geminiBackendAgy
		}
		if backend != "" && backend != resolved {
			return "", "", geminiBackendMismatchError(backend)
		}
		return override, resolved, nil
	}
	switch backend {
	case geminiBackendAgy:
		if found := findAgyBinary(); found != "" {
			return found, geminiBackendAgy, nil
		}
		return "", "", geminiBackendMismatchError(backend)
	case geminiBackendLegacy:
		if found := findLegacyGeminiBinary(); found != "" {
			return found, geminiBackendLegacy, nil
		}
		return "", "", geminiBackendMismatchError(backend)
	}
	// Prefer Google's official Antigravity CLI (agy acp), which replaced the
	// deprecated standalone gemini-cli for personal Google accounts.
	if found := findAgyBinary(); found != "" {
		return found, geminiBackendAgy, nil
	}
	// Fallback to legacy gemini-cli (still used by some GCP/Enterprise accounts).
	if found := findLegacyGeminiBinary(); found != "" {
		return found, geminiBackendLegacy, nil
	}
	return "", "", generationError(ErrorConfiguration, "未检测到官方 Antigravity CLI (agy)，请先安装（brew install --cask antigravity-cli 或前往 https://antigravity.google 安装）后重试")
}

func geminiBackendMismatchError(backend string) error {
	name := "旧版 Gemini CLI (gemini)"
	if backend == geminiBackendAgy {
		name = "官方 Antigravity CLI (agy)"
	}
	return generationError(ErrorConfiguration, "这个 Gemini 连接是用"+name+"登录的，现在找不到它。请重新安装该 CLI，或断开后重新连接 Gemini 账号")
}

func findAgyBinary() string {
	home, _ := os.UserHomeDir()
	agyNames := []string{"agy"}
	if runtime.GOOS == "windows" {
		agyNames = []string{"agy.exe", "agy.cmd", "agy"}
	}
	for _, name := range agyNames {
		if found, lookErr := exec.LookPath(name); lookErr == nil && found != "" {
			return found
		}
	}
	var agyCandidates []string
	if runtime.GOOS == "windows" {
		if localAppData := os.Getenv("LOCALAPPDATA"); localAppData != "" {
			agyCandidates = append(agyCandidates,
				filepath.Join(localAppData, "Antigravity", "bin", "agy.exe"),
				filepath.Join(localAppData, "Programs", "Antigravity", "bin", "agy.exe"),
			)
		}
		if home != "" {
			agyCandidates = append(agyCandidates,
				filepath.Join(home, ".antigravity", "bin", "agy.exe"),
				filepath.Join(home, ".local", "bin", "agy.exe"),
			)
		}
	} else {
		agyCandidates = append(agyCandidates,
			"/opt/homebrew/bin/agy",
			"/usr/local/bin/agy",
			"/Applications/Gemini.app/Contents/Helpers/agy",
			"/Applications/Antigravity.app/Contents/Helpers/agy",
		)
		if home != "" {
			agyCandidates = append(agyCandidates,
				filepath.Join(home, ".antigravity", "bin", "agy"),
				filepath.Join(home, ".local", "bin", "agy"),
				filepath.Join(home, ".gemini", "antigravity", "bin", "agy"),
				filepath.Join(home, "Applications", "Gemini.app", "Contents", "Helpers", "agy"),
				filepath.Join(home, "Applications", "Antigravity.app", "Contents", "Helpers", "agy"),
			)
		}
	}
	for _, candidate := range agyCandidates {
		if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() {
			return candidate
		}
	}

	return ""
}

func findLegacyGeminiBinary() string {
	home, _ := os.UserHomeDir()
	names := []string{"gemini"}
	if runtime.GOOS == "windows" {
		names = []string{"gemini.cmd", "gemini.exe", "gemini"}
	}
	for _, name := range names {
		if found, lookErr := exec.LookPath(name); lookErr == nil && found != "" {
			return found
		}
	}
	var candidates []string
	if runtime.GOOS == "windows" {
		if appData := os.Getenv("APPDATA"); appData != "" {
			candidates = append(candidates, filepath.Join(appData, "npm", "gemini.cmd"), filepath.Join(appData, "npm", "gemini.exe"))
		}
		if localAppData := os.Getenv("LOCALAPPDATA"); localAppData != "" {
			candidates = append(candidates, filepath.Join(localAppData, "pnpm", "gemini.cmd"), filepath.Join(localAppData, "pnpm", "gemini.exe"))
		}
		if home != "" {
			candidates = append(candidates,
				filepath.Join(home, ".volta", "bin", "gemini.exe"),
				filepath.Join(home, ".bun", "bin", "gemini.exe"),
			)
		}
	} else {
		candidates = append(candidates,
			"/opt/homebrew/bin/gemini",
			"/usr/local/bin/gemini",
		)
		if home != "" {
			candidates = append(candidates,
				filepath.Join(home, ".local", "bin", "gemini"),
				filepath.Join(home, ".npm-global", "bin", "gemini"),
				filepath.Join(home, ".npm", "bin", "gemini"),
				filepath.Join(home, ".volta", "bin", "gemini"),
				filepath.Join(home, ".bun", "bin", "gemini"),
				filepath.Join(home, "Library", "pnpm", "gemini"),
				filepath.Join(home, ".local", "share", "pnpm", "gemini"),
			)
			for _, pattern := range []string{
				filepath.Join(home, ".nvm", "versions", "node", "*", "bin", "gemini"),
				filepath.Join(home, ".fnm", "node-versions", "*", "installation", "bin", "gemini"),
				filepath.Join(home, "Library", "Application Support", "fnm", "node-versions", "*", "installation", "bin", "gemini"),
			} {
				if matches, globErr := filepath.Glob(pattern); globErr == nil {
					slices.Sort(matches)
					slices.Reverse(matches)
					candidates = append(candidates, matches...)
				}
			}
		}
	}
	for _, candidate := range candidates {
		if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

func geminiAuthBackend(homeDir string) string {
	raw, err := os.ReadFile(filepath.Join(homeDir, "auth.json"))
	if err != nil {
		return ""
	}
	var marker struct {
		Gemini struct {
			Backend string `json:"backend"`
		} `json:"gemini"`
	}
	if json.Unmarshal(raw, &marker) == nil && marker.Gemini.Backend != "" {
		return marker.Gemini.Backend
	}
	return geminiBackendLegacy
}

func hasGeminiOAuthCreds(homeDir string) bool {
	if geminiAuthBackend(homeDir) == geminiBackendAgy {
		return true
	}
	raw, err := os.ReadFile(filepath.Join(homeDir, ".gemini", "oauth_creds.json"))
	if err != nil {
		return false
	}
	var creds struct {
		RefreshToken string `json:"refresh_token"`
		AccessToken  string `json:"access_token"`
	}
	if json.Unmarshal(raw, &creds) != nil {
		return false
	}
	return strings.TrimSpace(creds.RefreshToken) != "" || strings.TrimSpace(creds.AccessToken) != ""
}

// Enforce NeoRead's strict isolation before every ACP spawn: zero built-in core
// tools (no shell, filesystem, or web tools) and no inherited MCP servers.
// For legacy gemini-cli, only write security.auth.selectedType after OAuth
// credentials exist; setting it beforehand blocks startup before ACP.
func writeGeminiIsolatedHome(homeDir, backend string, withSelectedAuth bool) error {
	if backend == geminiBackendAgy {
		cliDir := filepath.Join(homeDir, ".gemini", "antigravity-cli")
		cfgDir := filepath.Join(homeDir, ".gemini", "config")
		if err := os.MkdirAll(cliDir, 0700); err != nil {
			return err
		}
		if err := os.MkdirAll(cfgDir, 0700); err != nil {
			return err
		}
		settings := map[string]any{
			"toolPermission":          "strict",
			"enableTerminalSandbox":   true,
			"allowNonWorkspaceAccess": false,
			"disableSlashCommands":    true,
			"permissions": map[string]any{
				"allow": []string{"mcp(" + geminiDocumentMCPServer + "/*)"},
				"deny": []string{
					"command(*)",
					"read_file(*)",
					"write_file(*)",
					"read_url(*)",
					"execute_url(*)",
				},
			},
		}
		raw, err := json.MarshalIndent(settings, "", "  ")
		if err != nil {
			return err
		}
		if err := atomicFile(filepath.Join(cliDir, "settings.json"), raw); err != nil {
			return err
		}
		return atomicFile(filepath.Join(cfgDir, "mcp_config.json"), []byte(`{"mcpServers":{}}`))
	}
	settingsDir := filepath.Join(homeDir, ".gemini")
	if err := os.MkdirAll(settingsDir, 0700); err != nil {
		return err
	}
	settings := map[string]any{
		"tools": map[string]any{
			"core": []string{},
		},
		"mcpServers": map[string]any{},
	}
	if withSelectedAuth {
		settings["security"] = map[string]any{
			"auth": map[string]any{
				"selectedType": "oauth-personal",
			},
		}
	}
	raw, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return atomicFile(filepath.Join(settingsDir, "settings.json"), raw)
}

func geminiCommandEnv(geminiBin, backend, homeDir, systemPromptPath, browserShimDir, urlFile string) []string {
	blocked := map[string]bool{
		"GEMINI_API_KEY":                      true,
		"GOOGLE_API_KEY":                      true,
		"GOOGLE_GENAI_USE_VERTEXAI":           true,
		"GOOGLE_GENAI_USE_GCA":                true,
		"GOOGLE_CLOUD_ACCESS_TOKEN":           true,
		"GOOGLE_APPLICATION_CREDENTIALS":      true,
		"GEMINI_CLI_HOME":                     true,
		"GEMINI_FORCE_ENCRYPTED_FILE_STORAGE": true,
		"GEMINI_CLI_NO_RELAUNCH":              true,
		"GEMINI_SYSTEM_MD":                    true,
		"GEMINI_WRITE_SYSTEM_MD":              true,
		"NEOREAD_GEMINI_URL_FILE":             true,
		"NO_BROWSER":                          true,
		"NO_COLOR":                            true,
		"NO_PROXY":                            true,
		"no_proxy":                            true,
	}
	if backend == geminiBackendAgy {
		blocked["HOME"] = true
		blocked["USERPROFILE"] = true
	}
	var inheritedPath string
	env := make([]string, 0, len(os.Environ())+10)
	for _, entry := range os.Environ() {
		key, val, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if strings.EqualFold(key, "PATH") {
			inheritedPath = val
			continue
		}
		if blocked[key] || blocked[strings.ToUpper(key)] {
			continue
		}
		env = append(env, entry)
	}
	sep := string(os.PathListSeparator)
	var pathEntries []string
	if browserShimDir != "" {
		pathEntries = append(pathEntries, browserShimDir)
	}
	if binDir := filepath.Dir(geminiBin); binDir != "" {
		pathEntries = append(pathEntries, binDir)
	}
	if inheritedPath != "" {
		pathEntries = append(pathEntries, strings.Split(inheritedPath, sep)...)
	}
	if runtime.GOOS != "windows" {
		pathEntries = append(pathEntries, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin")
	}
	seenPath := map[string]bool{}
	deduped := make([]string, 0, len(pathEntries))
	for _, p := range pathEntries {
		if p == "" || seenPath[p] {
			continue
		}
		seenPath[p] = true
		deduped = append(deduped, p)
	}
	bypass := os.Getenv("no_proxy")
	if bypass == "" {
		bypass = os.Getenv("NO_PROXY")
	}
	bypass = strings.Trim(bypass+",localhost,127.0.0.1,[::1]", ",")
	env = append(env,
		"PATH="+strings.Join(deduped, sep),
		"NODE_USE_ENV_PROXY=1",
		"NO_COLOR=1",
		"NO_PROXY="+bypass,
		"no_proxy="+bypass,
	)
	if backend == geminiBackendAgy {
		env = append(env, "HOME="+homeDir)
		if runtime.GOOS == "windows" {
			env = append(env, "USERPROFILE="+homeDir)
		}
	} else {
		env = append(env,
			"GEMINI_CLI_HOME="+homeDir,
			"GEMINI_FORCE_ENCRYPTED_FILE_STORAGE=false",
			"GEMINI_CLI_NO_RELAUNCH=1",
		)
		if systemPromptPath != "" {
			env = append(env, "GEMINI_SYSTEM_MD="+systemPromptPath)
		}
	}
	if urlFile != "" {
		env = append(env, "NEOREAD_GEMINI_URL_FILE="+urlFile)
	}
	return env
}

func createBrowserOpenShim(workDir string) (shimDir, urlFile string, err error) {
	if runtime.GOOS == "windows" {
		return "", "", nil
	}
	shimDir = filepath.Join(workDir, "browser-shim")
	if err := os.MkdirAll(shimDir, 0700); err != nil {
		return "", "", err
	}
	urlFile = filepath.Join(workDir, "auth-url.txt")
	script := []byte("#!/bin/sh\nif [ -n \"$NEOREAD_GEMINI_URL_FILE\" ]; then\n  printf '%s\\n' \"$@\" >> \"$NEOREAD_GEMINI_URL_FILE\"\nfi\nexit 0\n")
	for _, name := range []string{"open", "xdg-open"} {
		if err := os.WriteFile(filepath.Join(shimDir, name), script, 0700); err != nil {
			return "", "", err
		}
	}
	return shimDir, urlFile, nil
}

type geminiLineReader struct {
	reader *bufio.Reader
	line   []byte
	err    error
	ended  bool
}

func (s *geminiLineReader) Scan() bool {
	if s.ended {
		return false
	}
	line, err := s.reader.ReadBytes('\n')
	if err != nil {
		s.ended = true
		if err != io.EOF {
			s.err = err
			return false
		}
	}
	if len(line) == 0 {
		return false
	}
	s.line = bytes.TrimSuffix(bytes.TrimSuffix(line, []byte("\n")), []byte("\r"))
	return true
}

func (s *geminiLineReader) Bytes() []byte { return s.line }
func (s *geminiLineReader) Err() error    { return s.err }

type geminiRPCMessage struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

type geminiACPProcess struct {
	cmd         *exec.Cmd
	backend     string
	stdin       io.WriteCloser
	stdout      io.ReadCloser
	scan        *geminiLineReader
	writeMu     sync.Mutex
	allowedMCP  map[string]bool
	sessionMu   sync.Mutex
	sessionID   string
	stopWatcher func() bool
	cancelChild context.CancelFunc
}

type geminiACPOptions struct {
	backend          string
	withSelectedAuth bool
	systemPromptPath string
	browserShimDir   string
	urlFile          string
	extraArgs        []string
	stderr           io.Writer
	allowedMCP       map[string]bool
}

var geminiShimArgPattern = regexp.MustCompile(`^[A-Za-z0-9._:/=@+-]+$`)

// geminiCommand starts the CLI. os/exec runs executables directly and never
// goes through a shell, so a Windows npm shim such as gemini.cmd has to be
// launched by cmd.exe. Only plain arguments are allowed on that path, because
// cmd.exe expands characters like % ^ & | < > and quotes on its own.
func geminiCommand(ctx context.Context, goos, geminiBin string, args []string) (*exec.Cmd, error) {
	ext := strings.ToLower(filepath.Ext(geminiBin))
	if goos != "windows" || (ext != ".cmd" && ext != ".bat") {
		return runtimeenv.CommandContext(ctx, geminiBin, args...), nil
	}
	line, err := geminiShimCommandLine(geminiBin, args)
	if err != nil {
		return nil, err
	}
	comspec := os.Getenv("ComSpec")
	if comspec == "" {
		comspec = "cmd.exe"
	}
	cmd := runtimeenv.CommandContext(ctx, comspec)
	setGeminiRawCommandLine(cmd, `"`+comspec+`" `+line)
	return cmd, nil
}

func geminiShimCommandLine(geminiBin string, args []string) (string, error) {
	if strings.ContainsAny(geminiBin, "\"%!^\r\n") {
		return "", generationError(ErrorConfiguration, "Gemini CLI 的安装路径含有无法安全启动的字符")
	}
	for _, arg := range args {
		if !geminiShimArgPattern.MatchString(arg) {
			return "", generationError(ErrorConfiguration, "Gemini CLI 启动参数含有无法安全传递的字符")
		}
	}
	return `/d /s /c ""` + geminiBin + `" ` + strings.Join(args, " ") + `"`, nil
}

func startGeminiACP(ctx context.Context, geminiBin, workDir, homeDir string, opts geminiACPOptions) (*geminiACPProcess, error) {
	backend := opts.backend
	if backend == "" {
		backend = geminiBackendLegacy
	}
	if err := writeGeminiIsolatedHome(homeDir, backend, opts.withSelectedAuth); err != nil {
		return nil, generationError(ErrorSave, "无法写入隔离的 Gemini 配置")
	}
	var args []string
	if backend == geminiBackendAgy {
		args = []string{"acp", "--disable-telemetry", "--include-default-customizations=false"}
	} else {
		args = []string{"-e", "none"}
		args = append(args, opts.extraArgs...)
		args = append(args, "--acp")
	}

	childCtx, cancelChild := context.WithCancel(context.WithoutCancel(ctx))
	cmd, err := geminiCommand(childCtx, runtime.GOOS, geminiBin, args)
	if err != nil {
		cancelChild()
		return nil, err
	}
	cmd.Dir = workDir
	cmd.Env = geminiCommandEnv(geminiBin, backend, homeDir, opts.systemPromptPath, opts.browserShimDir, opts.urlFile)
	if opts.stderr != nil {
		cmd.Stderr = opts.stderr
	} else {
		cmd.Stderr = io.Discard
	}
	cmd.WaitDelay = 2 * time.Second
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancelChild()
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancelChild()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancelChild()
		return nil, generationError(ErrorConfiguration, "无法启动官方 Gemini/Antigravity CLI，请检查安装状态")
	}
	p := &geminiACPProcess{
		cmd:         cmd,
		backend:     backend,
		stdin:       stdin,
		stdout:      stdout,
		scan:        &geminiLineReader{reader: bufio.NewReader(stdout)},
		allowedMCP:  opts.allowedMCP,
		cancelChild: cancelChild,
	}
	p.stopWatcher = context.AfterFunc(ctx, func() {
		p.sessionMu.Lock()
		sid := p.sessionID
		p.sessionMu.Unlock()
		if sid != "" {
			_ = p.send(map[string]any{
				"jsonrpc": "2.0",
				"method":  "session/cancel",
				"params":  map[string]string{"sessionId": sid},
			})
		}
		time.AfterFunc(350*time.Millisecond, func() {
			_ = p.stdin.Close()
			_ = p.stdout.Close()
			cancelChild()
		})
	})
	return p, nil
}

func (p *geminiACPProcess) setSessionID(id string) {
	p.sessionMu.Lock()
	p.sessionID = id
	p.sessionMu.Unlock()
}

func (p *geminiACPProcess) send(v any) error {
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = p.stdin.Write(append(raw, '\n'))
	return err
}

func (p *geminiACPProcess) close() {
	if p.stopWatcher != nil {
		p.stopWatcher()
	}
	_ = p.stdin.Close()
	_ = p.stdout.Close()
	p.cancelChild()
	_ = p.cmd.Wait()
}

var geminiRedactedSecretPattern = regexp.MustCompile(`(?i)((?:access_token|refresh_token|id_token|client_secret|code|token)=[^&\s"']+|\bBearer\s+[A-Za-z0-9._~+/=-]+|\bya29\.[A-Za-z0-9._-]+|\b1//[A-Za-z0-9._-]+)`)

type geminiRPCError struct {
	code    int
	message string
	cause   error
}

func (e *geminiRPCError) Error() string { return e.cause.Error() }
func (e *geminiRPCError) Unwrap() error { return e.cause }

func sanitizeGeminiErrorDetail(message string) string {
	clean := strings.TrimSpace(geminiRedactedSecretPattern.ReplaceAllString(message, "[redacted]"))
	if len(clean) > 4000 {
		clean = clean[:4000] + "..."
	}
	return clean
}

func classifyGeminiRPCError(code int, message string) error {
	lower := strings.ToLower(message)
	var cause error
	switch {
	case strings.Contains(lower, "google_cloud_project") || strings.Contains(lower, "ineligible") || strings.Contains(lower, "project id") || strings.Contains(lower, "project_id"):
		cause = generationError(ErrorPermission, "当前 Google 账号需要配置 Google Cloud 项目或暂不支持个人免费层，请检查账号权限")
	case strings.Contains(lower, "validation required") || strings.Contains(lower, "verify your account"):
		cause = generationError(ErrorPermission, "当前 Google 账号需要完成验证后才能使用 Gemini CLI，请按下方详情提示操作")
	case strings.Contains(lower, "unsupported_country") || strings.Contains(lower, "location is not supported") || strings.Contains(lower, "not available in your country") || strings.Contains(lower, "country_region_territory"):
		cause = generationError(ErrorPermission, "Gemini 拒绝了当前地区的访问，请检查代理节点后重试")
	case code == 429 || strings.Contains(lower, "rate limit") || strings.Contains(lower, "quota") || strings.Contains(lower, "resource_exhausted"):
		cause = generationError(ErrorLimit, "Gemini 额度或请求频率达到上限，请稍后重试")
	case code == 403 || strings.Contains(lower, "permission") || strings.Contains(lower, "denied"):
		cause = generationError(ErrorPermission, "Gemini 拒绝了当前账号请求，请检查账号权限")
	case code == 404 || (strings.Contains(lower, "model") && strings.Contains(lower, "not found")):
		cause = generationError(ErrorModel, "当前 Gemini 账号无法使用所选模型，请重新选择")
	case code == 401 || strings.Contains(lower, "unauthenticated") || strings.Contains(lower, "invalid_grant") || strings.Contains(lower, "auth required") || strings.Contains(lower, "authentication required") || strings.Contains(lower, "authentication failed") || strings.Contains(lower, "authentication timed out"):
		cause = generationError(ErrorAuthentication, "Gemini 账号登录已失效，请在设置中重新登录")
	case strings.Contains(lower, "econnrefused") || strings.Contains(lower, "etimedout") || strings.Contains(lower, "enotfound") || strings.Contains(lower, "econnreset") || strings.Contains(lower, "fetch failed"):
		cause = generationError(ErrorNetwork, "无法连接 Gemini 服务，请检查网络或代理设置后重试")
	default:
		cause = generationError(ErrorUpstream, "Gemini 服务请求失败，请稍后重试")
	}
	return &geminiRPCError{code: code, message: sanitizeGeminiErrorDetail(message), cause: cause}
}

func (p *geminiACPProcess) handleClientRequest(msg geminiRPCMessage) {
	if msg.Method == "session/request_permission" {
		var params struct {
			Options []struct {
				OptionID string `json:"optionId"`
				Kind     string `json:"kind"`
			} `json:"options"`
			ToolCall struct {
				Title string `json:"title"`
				Meta  map[string]struct {
					MCP struct {
						ServerName string `json:"server_name"`
						ToolName   string `json:"tool_name"`
					} `json:"mcp"`
				} `json:"_meta"`
			} `json:"toolCall"`
		}
		if json.Unmarshal(msg.Params, &params) == nil {
			approved := false
			for _, ns := range []string{"gemini-cli", "antigravity"} {
				mcpMeta := params.ToolCall.Meta[ns].MCP
				if strings.TrimSpace(mcpMeta.ServerName) == geminiDocumentMCPServer && p.allowedMCP[strings.TrimSpace(mcpMeta.ToolName)] {
					approved = true
					break
				}
			}
			if !approved && len(p.allowedMCP) > 0 {
				title := strings.TrimSpace(params.ToolCall.Title)
				for _, prefix := range []string{
					geminiDocumentMCPServer + "/",
					geminiDocumentMCPServer + ":",
					"mcp_" + geminiDocumentMCPServer + "_",
				} {
					if rest, ok := strings.CutPrefix(title, prefix); ok && p.allowedMCP[strings.TrimSpace(rest)] {
						approved = true
						break
					}
				}
			}
			if approved {
				selected := ""
				for _, opt := range params.Options {
					if opt.Kind == "allow_always" || opt.OptionID == "proceed_always_server" {
						selected = opt.OptionID
						break
					}
					if selected == "" && (opt.Kind == "allow_once" || opt.OptionID == "proceed_once") {
						selected = opt.OptionID
					}
				}
				if selected != "" {
					_ = p.send(map[string]any{
						"jsonrpc": "2.0",
						"id":      msg.ID,
						"result": map[string]any{
							"outcome": map[string]string{
								"outcome":  "selected",
								"optionId": selected,
							},
						},
					})
					return
				}
			}
		}
		_ = p.send(map[string]any{
			"jsonrpc": "2.0",
			"id":      msg.ID,
			"result": map[string]any{
				"outcome": map[string]string{"outcome": "cancelled"},
			},
		})
		return
	}
	_ = p.send(map[string]any{
		"jsonrpc": "2.0",
		"id":      msg.ID,
		"error": map[string]any{
			"code":    -32601,
			"message": "NeoRead does not expose this operation",
		},
	})
}

func (p *geminiACPProcess) call(ctx context.Context, id int, method string, params any, onNotification func(method string, params json.RawMessage) error) (json.RawMessage, error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err := p.send(map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
		"params":  params,
	}); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, generationError(ErrorProtocol, "无法发送 Gemini ACP 请求")
	}
	wantID := strconv.Itoa(id)
	for p.scan.Scan() {
		raw := p.scan.Bytes()
		if !utf8.Valid(raw) {
			return nil, generationError(ErrorProtocol, "Gemini ACP 输出包含无效编码")
		}
		var msg geminiRPCMessage
		if json.Unmarshal(raw, &msg) != nil {
			return nil, generationError(ErrorProtocol, "Gemini ACP 输出协议无效")
		}
		if msg.Method != "" && len(msg.ID) > 0 {
			p.handleClientRequest(msg)
			continue
		}
		if msg.Method != "" && len(msg.ID) == 0 {
			if onNotification != nil {
				if err := onNotification(msg.Method, msg.Params); err != nil {
					return nil, err
				}
			}
			continue
		}
		if string(msg.ID) == wantID {
			if msg.Error != nil {
				return nil, classifyGeminiRPCError(msg.Error.Code, msg.Error.Message)
			}
			return msg.Result, nil
		}
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if p.scan.Err() != nil {
		return nil, generationError(ErrorProtocol, "Gemini ACP 输出读取失败")
	}
	return nil, generationError(ErrorNetwork, "Gemini ACP 连接意外中断")
}

func (p *geminiACPProcess) initialize(ctx context.Context, requireImage bool) error {
	raw, err := p.call(ctx, 1, "initialize", map[string]any{
		"protocolVersion":    1,
		"clientCapabilities": map[string]any{},
		"clientInfo":         map[string]string{"name": "neoread", "version": "1"},
	}, nil)
	if err != nil {
		return err
	}
	var init struct {
		ProtocolVersion   int `json:"protocolVersion"`
		AgentCapabilities struct {
			Prompt struct {
				Image bool `json:"image"`
			} `json:"promptCapabilities"`
		} `json:"agentCapabilities"`
	}
	if json.Unmarshal(raw, &init) != nil || init.ProtocolVersion != 1 {
		return generationError(ErrorProtocol, "Gemini ACP 协议版本不兼容")
	}
	if requireImage && !init.AgentCapabilities.Prompt.Image {
		return generationError(ErrorCapability, "当前 Gemini CLI 版本不支持图片输入")
	}
	return nil
}

type geminiACPSessionResult struct {
	SessionID string `json:"sessionId"`
	Models    struct {
		CurrentModelID  string `json:"currentModelId"`
		AvailableModels []struct {
			ModelID     string `json:"modelId"`
			Name        string `json:"name"`
			Description string `json:"description"`
		} `json:"availableModels"`
	} `json:"models"`
	ConfigOptions []struct {
		ID           string `json:"id"`
		CurrentValue string `json:"currentValue"`
		Options      []struct {
			Value       string `json:"value"`
			Name        string `json:"name"`
			Description string `json:"description"`
		} `json:"options"`
	} `json:"configOptions"`
}

func (s geminiACPSessionResult) currentModelID() string {
	if id := strings.TrimSpace(s.Models.CurrentModelID); id != "" {
		return id
	}
	for _, opt := range s.ConfigOptions {
		if opt.ID == "model" && strings.TrimSpace(opt.CurrentValue) != "" {
			return strings.TrimSpace(opt.CurrentValue)
		}
	}
	return ""
}

func parseGeminiCatalogModels(session geminiACPSessionResult) []AgentModel {
	efforts := []string{}
	for _, opt := range session.ConfigOptions {
		if opt.ID != "thought_level" {
			continue
		}
		for _, v := range opt.Options {
			switch strings.ToLower(strings.TrimSpace(v.Value)) {
			case "low", "medium", "high":
				efforts = append(efforts, strings.ToLower(strings.TrimSpace(v.Value)))
			}
		}
	}

	var concrete, autoModels []AgentModel
	seen := map[string]bool{}
	addModel := func(id, name string) {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		name = strings.TrimSpace(name)
		if name == "" {
			name = id
		}
		entry := AgentModel{
			ID:               id,
			Name:             name,
			ContextWindow:    geminiDefaultContext,
			MaxOutputTokens:  geminiDefaultMaxOutput,
			SupportedEfforts: slices.Clone(efforts),
		}
		if id == "auto" || strings.HasPrefix(id, "auto-") {
			autoModels = append(autoModels, entry)
		} else {
			concrete = append(concrete, entry)
		}
	}
	for _, m := range session.Models.AvailableModels {
		addModel(m.ModelID, m.Name)
	}
	for _, opt := range session.ConfigOptions {
		if opt.ID == "model" {
			for _, m := range opt.Options {
				addModel(m.Value, m.Name)
			}
		}
	}
	models := append(concrete, autoModels...)
	if len(models) == 0 {
		models = []AgentModel{
			{ID: "gemini-2.5-pro", Name: "gemini-2.5-pro", ContextWindow: geminiDefaultContext, MaxOutputTokens: geminiDefaultMaxOutput, SupportedEfforts: []string{}},
			{ID: "gemini-2.5-flash", Name: "gemini-2.5-flash", ContextWindow: geminiDefaultContext, MaxOutputTokens: geminiDefaultMaxOutput, SupportedEfforts: []string{}},
		}
	}
	return models
}

// selectSessionModel switches the session to the model the user picked.
// Legacy gemini-cli already got the model through -m, so its switch is best
// effort. Antigravity only takes the model here: if it cannot switch, the
// turn stops instead of answering with another model under the chosen name.
func (p *geminiACPProcess) selectSessionModel(ctx context.Context, sessionID, currentModel, targetModel string) error {
	if targetModel == "" || currentModel == targetModel {
		return nil
	}
	if p.backend == geminiBackendAgy {
		_, err := p.call(ctx, 3, "session/set_model", map[string]any{"sessionId": sessionID, "modelId": targetModel}, nil)
		if err == nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if _, err = p.call(ctx, 5, "session/set_config_option", map[string]any{"sessionId": sessionID, "configId": "model", "value": targetModel}, nil); err == nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if kind := errorKind(err); kind == ErrorAuthentication || kind == ErrorNetwork {
			return err
		}
		return generationError(ErrorModel, "Gemini 无法切换到所选模型 "+targetModel+"，请在设置中换一个模型后重试")
	}
	_, _ = p.call(ctx, 3, "unstable_setSessionModel", map[string]any{"sessionId": sessionID, "modelId": targetModel}, nil)
	return nil
}

// selectSessionEffort applies the reasoning effort the user picked through
// the session's thought_level option, which is where the catalog read the
// supported levels from. A session without that option, or one that does not
// offer the picked level, keeps the CLI default. Antigravity stops the turn
// when it refuses the level, so the answer never comes from another effort
// under the chosen one; legacy gemini-cli is best effort.
func (p *geminiACPProcess) selectSessionEffort(ctx context.Context, sessionID string, session geminiACPSessionResult, effort string) error {
	effort = strings.ToLower(strings.TrimSpace(effort))
	if effort == "" {
		return nil
	}
	for _, opt := range session.ConfigOptions {
		if opt.ID != "thought_level" {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(opt.CurrentValue), effort) {
			return nil
		}
		for _, v := range opt.Options {
			if !strings.EqualFold(strings.TrimSpace(v.Value), effort) {
				continue
			}
			_, err := p.call(ctx, 6, "session/set_config_option", map[string]any{"sessionId": sessionID, "configId": "thought_level", "value": v.Value}, nil)
			if err == nil {
				return nil
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if kind := errorKind(err); kind == ErrorAuthentication || kind == ErrorNetwork {
				return err
			}
			if p.backend == geminiBackendAgy {
				return generationError(ErrorModel, "Gemini 无法切换到所选思考强度 "+effort+"，请在设置中换一个思考强度后重试")
			}
			return nil
		}
		return nil
	}
	return nil
}

func geminiNewSessionParams(backend, workDir string, mcpServers []any, systemPrompt string) map[string]any {
	params := map[string]any{
		"cwd":        workDir,
		"mcpServers": mcpServers,
	}
	if backend == geminiBackendAgy && strings.TrimSpace(systemPrompt) != "" {
		params["_meta"] = map[string]any{
			"antigravity": map[string]any{
				"systemPrompt": map[string]any{
					"append": systemPrompt,
				},
			},
		}
	}
	return params
}

func logoutGeminiACP(ctx context.Context, root, authHome string) {
	if geminiAuthBackend(authHome) != geminiBackendAgy {
		return
	}
	geminiBin, backend, err := resolveGeminiBinaryFor(geminiBackendAgy)
	if err != nil {
		return
	}
	workDir, err := os.MkdirTemp(filepath.Join(root, "ai-work"), "gemini-logout-")
	if err != nil {
		return
	}
	defer os.RemoveAll(workDir)
	logoutCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	proc, err := startGeminiACP(logoutCtx, geminiBin, workDir, authHome, geminiACPOptions{
		backend:          backend,
		withSelectedAuth: true,
	})
	if err != nil {
		return
	}
	defer proc.close()
	if proc.initialize(logoutCtx, false) != nil {
		return
	}
	_, _ = proc.call(logoutCtx, 2, "auth/logout", map[string]any{}, nil)
}

func (s *Server) runGeminiLogin(ctx context.Context, runID, newDir string, send func(any) error) (phase string, models []AgentModel, detail string, err error) {
	// The stderr reader, the URL poller and this goroutine all report the
	// phase and write to the login stream, so both are guarded. The named
	// result is only set on return, after those goroutines have stopped.
	current := "starting"
	streamSend := send
	var sendMu sync.Mutex
	send = func(event any) error {
		sendMu.Lock()
		defer sendMu.Unlock()
		return streamSend(event)
	}
	geminiBin, backend, err := resolveGeminiBinary()
	if err != nil {
		return current, nil, "", err
	}
	workDir, err := os.MkdirTemp(filepath.Join(s.Store.Root, "ai-work"), "gemini-login-")
	if err != nil {
		return current, nil, "", generationError(ErrorSave, "无法创建临时登录工作目录")
	}
	defer os.RemoveAll(workDir)

	shimDir, urlFile, err := createBrowserOpenShim(workDir)
	if err != nil {
		return current, nil, "", generationError(ErrorSave, "无法准备浏览器授权环境")
	}

	stderrReader, stderrWriter := io.Pipe()
	defer stderrReader.Close()

	var stateMu sync.Mutex
	seenURL := ""
	var stderrLines []string
	emitAuthURL := func(raw string) {
		match := geminiGoogleAuthURLPattern.FindString(raw)
		if match == "" || !piAuthorizationURL("gemini", match) {
			return
		}
		stateMu.Lock()
		already := seenURL == match
		if !already {
			seenURL = match
			current = "authorizing"
		}
		stateMu.Unlock()
		if !already {
			s.diagnosticEvent(slog.LevelInfo, "ai.connection.phase", "requestId", requestID(ctx), "provider", "gemini", "runId", runID, "phase", "authorizing")
			_ = send(map[string]string{"type": "auth_url", "url": match})
			_ = send(map[string]string{"type": "progress", "phase": "authorizing"})
		}
	}

	stderrDone := make(chan struct{})
	go func() {
		defer close(stderrDone)
		scanner := bufio.NewScanner(stderrReader)
		scanner.Buffer(make([]byte, 0, 4096), 64*1024)
		for scanner.Scan() {
			line := scanner.Text()
			emitAuthURL(line)
			if trimmed := strings.TrimSpace(line); trimmed != "" && !strings.Contains(trimmed, "accounts.google.com") {
				stateMu.Lock()
				if len(stderrLines) >= 12 {
					stderrLines = stderrLines[1:]
				}
				stderrLines = append(stderrLines, trimmed)
				stateMu.Unlock()
			}
			if strings.Contains(line, "Authentication succeeded") {
				stateMu.Lock()
				if current != "exchanging" {
					current = "exchanging"
					stateMu.Unlock()
					s.diagnosticEvent(slog.LevelInfo, "ai.connection.phase", "requestId", requestID(ctx), "provider", "gemini", "runId", runID, "phase", "exchanging")
					_ = send(map[string]string{"type": "progress", "phase": "exchanging"})
				} else {
					stateMu.Unlock()
				}
			}
		}
	}()

	stopURLPoll := make(chan struct{})
	urlPollDone := make(chan struct{})
	go func() {
		defer close(urlPollDone)
		if urlFile == "" {
			return
		}
		ticker := time.NewTicker(50 * time.Millisecond)
		defer ticker.Stop()
		for {
			if raw, readErr := os.ReadFile(urlFile); readErr == nil && len(raw) > 0 {
				for _, line := range strings.Split(string(raw), "\n") {
					emitAuthURL(line)
				}
			}
			select {
			case <-stopURLPoll:
				return
			case <-ticker.C:
			}
		}
	}()

	proc, err := startGeminiACP(ctx, geminiBin, workDir, newDir, geminiACPOptions{
		backend:          backend,
		withSelectedAuth: false,
		browserShimDir:   shimDir,
		urlFile:          urlFile,
		stderr:           stderrWriter,
	})
	if err != nil {
		close(stopURLPoll)
		<-urlPollDone
		_ = stderrWriter.Close()
		<-stderrDone
		return current, nil, "", err
	}
	defer func() {
		proc.close()
		close(stopURLPoll)
		<-urlPollDone
		_ = stderrWriter.Close()
		<-stderrDone
	}()

	extractDetail := func(callErr error) string {
		var rpcErr *geminiRPCError
		if errors.As(callErr, &rpcErr) && rpcErr.message != "" {
			return rpcErr.message
		}
		stateMu.Lock()
		joined := strings.Join(stderrLines, "\n")
		stateMu.Unlock()
		return sanitizeGeminiErrorDetail(joined)
	}

	if err := proc.initialize(ctx, false); err != nil {
		stateMu.Lock()
		p := current
		stateMu.Unlock()
		return p, nil, extractDetail(err), err
	}
	if _, err := proc.call(ctx, 2, "authenticate", map[string]any{"methodId": "oauth-personal"}, nil); err != nil {
		stateMu.Lock()
		p := current
		stateMu.Unlock()
		return p, nil, extractDetail(err), err
	}
	stateMu.Lock()
	if current != "exchanging" {
		current = "exchanging"
		stateMu.Unlock()
		s.diagnosticEvent(slog.LevelInfo, "ai.connection.phase", "requestId", requestID(ctx), "provider", "gemini", "runId", runID, "phase", "exchanging")
		_ = send(map[string]string{"type": "progress", "phase": "exchanging"})
	} else {
		stateMu.Unlock()
	}

	rawSession, err := proc.call(ctx, 3, "session/new", map[string]any{"cwd": workDir, "mcpServers": []any{}}, nil)
	if err != nil {
		return "exchanging", nil, extractDetail(err), err
	}
	var session geminiACPSessionResult
	if json.Unmarshal(rawSession, &session) != nil || session.SessionID == "" {
		return "exchanging", nil, "", generationError(ErrorProtocol, "Gemini 会话初始化返回无效结果")
	}
	if backend != geminiBackendAgy {
		for i := 0; i < 20 && !hasGeminiOAuthCreds(newDir); i++ {
			time.Sleep(50 * time.Millisecond)
		}
		if !hasGeminiOAuthCreds(newDir) {
			return "exchanging", nil, "", generationError(ErrorSave, "无法保存本地授权凭据")
		}
	}
	if err := writeGeminiIsolatedHome(newDir, backend, true); err != nil {
		return "exchanging", nil, "", generationError(ErrorSave, "无法保存隔离的 Gemini 配置")
	}
	authMarker, _ := json.Marshal(map[string]any{
		"gemini": map[string]string{
			"type":    "oauth",
			"backend": backend,
		},
	})
	if err := atomicFile(filepath.Join(newDir, "auth.json"), authMarker); err != nil {
		return "exchanging", nil, "", generationError(ErrorSave, "无法保存本地授权凭据")
	}
	return "exchanging", parseGeminiCatalogModels(session), "", nil
}

func discoverGeminiModels(ctx context.Context, root, authHome string) ([]AgentModel, error) {
	if !hasGeminiOAuthCreds(authHome) {
		return nil, generationError(ErrorAuthentication, "请先连接 Gemini 账号")
	}
	geminiBin, backend, err := resolveGeminiBinaryFor(geminiAuthBackend(authHome))
	if err != nil {
		return nil, err
	}
	workDir, err := os.MkdirTemp(filepath.Join(root, "ai-work"), "gemini-catalog-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(workDir)

	proc, err := startGeminiACP(ctx, geminiBin, workDir, authHome, geminiACPOptions{
		backend:          backend,
		withSelectedAuth: true,
	})
	if err != nil {
		return nil, err
	}
	defer proc.close()

	if err := proc.initialize(ctx, false); err != nil {
		return nil, err
	}
	raw, err := proc.call(ctx, 2, "session/new", map[string]any{"cwd": workDir, "mcpServers": []any{}}, nil)
	if err != nil {
		return nil, err
	}
	var session geminiACPSessionResult
	if json.Unmarshal(raw, &session) != nil || session.SessionID == "" {
		return nil, generationError(ErrorProtocol, "Gemini 模型列表返回无效结果")
	}
	return parseGeminiCatalogModels(session), nil
}

func sanitizeGeminiPromptText(text string) string {
	trimmed := strings.TrimLeft(text, " \t\r\n")
	if strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "$") {
		return "\u200b" + text
	}
	return text
}

func geminiPromptParts(prompt string, images [][]byte) []any {
	parts := make([]any, 0, 1+len(images))
	for _, img := range images {
		parts = append(parts, map[string]string{
			"type":     "image",
			"mimeType": "image/png",
			"data":     base64.StdEncoding.EncodeToString(img),
		})
	}
	parts = append(parts, map[string]string{
		"type": "text",
		"text": sanitizeGeminiPromptText(prompt),
	})
	return parts
}

type geminiPromptResponse struct {
	StopReason string `json:"stopReason"`
	Usage      struct {
		InputTokens      int64 `json:"inputTokens"`
		OutputTokens     int64 `json:"outputTokens"`
		CachedReadTokens int64 `json:"cachedReadTokens"`
		ThoughtTokens    int64 `json:"thoughtTokens"`
	} `json:"usage"`
	Meta struct {
		Quota struct {
			ModelUsage []struct {
				Model      string `json:"model"`
				TokenCount struct {
					InputTokens  int64 `json:"input_tokens"`
					OutputTokens int64 `json:"output_tokens"`
				} `json:"token_count"`
			} `json:"model_usage"`
		} `json:"quota"`
	} `json:"_meta"`
}

func geminiModelTokens(fallbackModel string, resp geminiPromptResponse) []ModelTokens {
	totalIn := resp.Usage.InputTokens
	totalOut := resp.Usage.OutputTokens + resp.Usage.ThoughtTokens
	if totalIn == 0 && totalOut == 0 {
		if len(resp.Meta.Quota.ModelUsage) == 0 {
			return []ModelTokens{{Model: fallbackModel}}
		}
		out := make([]ModelTokens, 0, len(resp.Meta.Quota.ModelUsage))
		for _, item := range resp.Meta.Quota.ModelUsage {
			m := item.Model
			if m == "" {
				m = fallbackModel
			}
			var counts *TokenCounts
			if item.TokenCount.InputTokens+item.TokenCount.OutputTokens > 0 {
				counts = &TokenCounts{
					InputTokens:  item.TokenCount.InputTokens,
					OutputTokens: item.TokenCount.OutputTokens,
					TotalTokens:  item.TokenCount.InputTokens + item.TokenCount.OutputTokens,
				}
			}
			out = append(out, ModelTokens{Model: m, Tokens: counts})
		}
		return out
	}
	modelName := fallbackModel
	if len(resp.Meta.Quota.ModelUsage) == 1 && resp.Meta.Quota.ModelUsage[0].Model != "" {
		modelName = resp.Meta.Quota.ModelUsage[0].Model
	}
	counts := &TokenCounts{
		InputTokens:           totalIn,
		OutputTokens:          totalOut,
		TotalTokens:           totalIn + totalOut,
		CachedInputTokens:     tokenCount(resp.Usage.CachedReadTokens),
		ReasoningOutputTokens: tokenCount(resp.Usage.ThoughtTokens),
	}
	return []ModelTokens{{Model: modelName, Tokens: counts}}
}

func streamGeminiACPPrompt(ctx context.Context, root string, c APIConnection, req completionRequest, in AIInput, emit func(ProviderEvent) error) (GenerateResult, error) {
	if c.pi == nil {
		return GenerateResult{}, generationError(ErrorAuthentication, "请先连接 Gemini 账号")
	}
	authHome := filepath.Dir(c.pi.AuthPath)
	if !hasGeminiOAuthCreds(authHome) {
		return GenerateResult{}, generationError(ErrorAuthentication, "Gemini 账号凭据不可用，请重新登录")
	}
	geminiBin, backend, err := resolveGeminiBinaryFor(geminiAuthBackend(authHome))
	if err != nil {
		return GenerateResult{}, err
	}
	workDir, err := os.MkdirTemp(filepath.Join(root, "ai-work"), "gemini-prompt-")
	if err != nil {
		return GenerateResult{}, err
	}
	defer os.RemoveAll(workDir)

	sysPrompt := in.systemPrompt()
	sysPath := filepath.Join(workDir, "system.md")
	if err := os.WriteFile(sysPath, []byte(sysPrompt+"\n"), 0600); err != nil {
		return GenerateResult{}, err
	}
	var extraArgs []string
	if backend != geminiBackendAgy && req.Model != "" {
		extraArgs = append(extraArgs, "-m", req.Model)
	}
	images := in.images()
	proc, err := startGeminiACP(ctx, geminiBin, workDir, authHome, geminiACPOptions{
		backend:          backend,
		withSelectedAuth: true,
		systemPromptPath: sysPath,
		extraArgs:        extraArgs,
	})
	if err != nil {
		return GenerateResult{}, err
	}
	defer proc.close()

	if err := proc.initialize(ctx, len(images) > 0); err != nil {
		return GenerateResult{}, err
	}
	rawSession, err := proc.call(ctx, 2, "session/new", geminiNewSessionParams(backend, workDir, []any{}, sysPrompt), nil)
	if err != nil {
		return GenerateResult{}, err
	}
	var session geminiACPSessionResult
	if json.Unmarshal(rawSession, &session) != nil || session.SessionID == "" {
		return GenerateResult{}, generationError(ErrorProtocol, "Gemini 会话无效")
	}
	proc.setSessionID(session.SessionID)
	if err := proc.selectSessionModel(ctx, session.SessionID, session.currentModelID(), req.Model); err != nil {
		return GenerateResult{}, err
	}
	if err := proc.selectSessionEffort(ctx, session.SessionID, session, req.Effort); err != nil {
		return GenerateResult{}, err
	}

	var text strings.Builder
	var reasoning strings.Builder
	rawPrompt, err := proc.call(ctx, 4, "session/prompt", map[string]any{
		"sessionId": session.SessionID,
		"prompt":    geminiPromptParts(in.Prompt, images),
	}, func(method string, params json.RawMessage) error {
		if method != "session/update" {
			return nil
		}
		var p struct {
			SessionID string `json:"sessionId"`
			Update    struct {
				Type    string `json:"sessionUpdate"`
				Content struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
				Meta struct {
					Retry bool `json:"retry"`
					Reset bool `json:"reset"`
				} `json:"_meta"`
			} `json:"update"`
		}
		if json.Unmarshal(params, &p) != nil || p.SessionID != session.SessionID {
			return nil
		}
		switch p.Update.Type {
		case "agent_thought_chunk":
			if p.Update.Meta.Retry || p.Update.Content.Type != "text" || p.Update.Content.Text == "" {
				return nil
			}
			chunk := p.Update.Content.Text
			if reasoning.Len() > 0 && !strings.HasSuffix(reasoning.String(), "\n") {
				chunk = "\n" + chunk
			}
			reasoning.WriteString(chunk)
			if emit != nil {
				return emit(ProviderEvent{Reasoning: chunk})
			}
		case "agent_message_chunk":
			if p.Update.Content.Type != "text" {
				return nil
			}
			if p.Update.Meta.Reset && text.Len() > 0 {
				return generationError(ErrorUpstream, "Gemini 流式输出中断重试，已中止以避免内容重复")
			}
			if p.Update.Content.Text == "" {
				return nil
			}
			text.WriteString(p.Update.Content.Text)
			if emit != nil {
				return emit(ProviderEvent{Text: p.Update.Content.Text})
			}
		}
		return nil
	})
	if err != nil {
		return GenerateResult{}, err
	}
	var promptRes geminiPromptResponse
	if json.Unmarshal(rawPrompt, &promptRes) != nil {
		return GenerateResult{}, generationError(ErrorProtocol, "Gemini 响应格式无效")
	}
	if ctx.Err() != nil {
		return GenerateResult{}, ctx.Err()
	}
	if promptRes.StopReason != "end_turn" || strings.TrimSpace(text.String()) == "" {
		kind := ErrorUpstream
		if promptRes.StopReason == "max_tokens" || promptRes.StopReason == "max_turn_requests" {
			kind = ErrorLimit
		}
		if promptRes.StopReason == "cancelled" {
			kind = ErrorCanceled
		}
		return GenerateResult{}, generationError(kind, "Gemini 未返回完整回答")
	}
	if emit != nil {
		modelID := req.Model
		if modelID == "" {
			modelID = session.Models.CurrentModelID
		}
		if err := emit(ProviderEvent{Metrics: geminiModelTokens(modelID, promptRes)}); err != nil {
			return GenerateResult{}, err
		}
	}
	return GenerateResult{Text: text.String(), Reasoning: reasoning.String(), FinishReason: "stop"}, nil
}

// serveGeminiChatMCP exposes only the authorized read-only NeoRead document
// (and optional web search) tools over an ephemeral 127.0.0.1 Streamable HTTP
// MCP endpoint guarded by a per-turn Bearer capability token.
func serveGeminiChatMCP(ctx context.Context, in AIInput, a *documentAgent, definitions []documentToolDefinition, onFatal func()) (mcpURL, token string, allowed map[string]bool, fatalFn func() error, stop func(), err error) {
	allowed = make(map[string]bool, len(definitions))
	toolsJSON := make([]map[string]any, 0, len(definitions))
	for _, d := range definitions {
		allowed[d.Name] = true
		toolsJSON = append(toolsJSON, map[string]any{
			"name":        d.Name,
			"description": d.Description,
			"inputSchema": d.Schema,
			"annotations": map[string]any{
				"readOnlyHint":  true,
				"openWorldHint": isWebTool(d.Name),
			},
		})
	}
	token = id() + id()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", "", nil, nil, nil, err
	}

	var fatalMu sync.Mutex
	var fatalErr error
	setFatal := func(e error) {
		fatalMu.Lock()
		first := fatalErr == nil
		if first {
			fatalErr = e
		}
		fatalMu.Unlock()
		if first && onFatal != nil {
			onFatal()
		}
	}
	fatalFn = func() error {
		fatalMu.Lock()
		defer fatalMu.Unlock()
		return fatalErr
	}

	callTool := func(callCtx context.Context, name string, args json.RawMessage) (map[string]any, error) {
		if len(args) == 0 {
			args = json.RawMessage(`{}`)
		}
		if len(args) > 4096 {
			return map[string]any{
				"isError": true,
				"content": []map[string]any{{"type": "text", "text": `{"error":"invalid_arguments","message":"Tool arguments exceed the size limit."}`}},
			}, nil
		}
		if !allowed[name] {
			return map[string]any{
				"isError": true,
				"content": []map[string]any{{"type": "text", "text": `{"error":"tool_not_allowed","message":"This tool is unavailable."}`}},
			}, nil
		}
		if isWebTool(name) {
			raw, callErr := in.Chat.callWebTool(callCtx, in.Chat.WebAPI, name, args)
			if callErr != nil {
				if ctx.Err() != nil || errors.Is(callErr, context.Canceled) || errorKind(callErr) == ErrorSave {
					setFatal(callErr)
					return nil, callErr
				}
				raw = json.RawMessage(`{"error":"web_tool_failed","message":"Web tool failed. Answer with available evidence and disclose gaps."}`)
			}
			return map[string]any{
				"content": []map[string]any{{"type": "text", "text": string(raw)}},
			}, nil
		}
		if a == nil {
			return map[string]any{
				"isError": true,
				"content": []map[string]any{{"type": "text", "text": `{"error":"tool_unavailable","message":"Document tools are unavailable in this session."}`}},
			}, nil
		}
		v := ToolActivity{ID: id(), Kind: "tool", Tool: name, Title: "读取文档", Target: name, Status: "running"}
		if recErr := in.Chat.recordTool(v); recErr != nil {
			setFatal(recErr)
			return nil, recErr
		}
		raw, callErr := a.call(callCtx, name, args)
		v.Target = ""
		v.Status = "completed"
		if callErr != nil {
			v.Detail = "文档工具暂未取得结果"
			v.Status = "failed"
		}
		if ctx.Err() != nil {
			v.Status = "cancelled"
		}
		if recErr := in.Chat.recordTool(v); recErr != nil {
			setFatal(recErr)
			return nil, recErr
		}
		if errors.Is(callErr, errDocumentReadingBudget) {
			raw = json.RawMessage(`{"shouldFinish":true,"message":"Prioritize essential evidence and complete the answer promptly; state gaps."}`)
		} else if callErr != nil {
			var fatal error
			raw, fatal = a.toolFailure(callCtx, callErr)
			if fatal != nil {
				setFatal(fatal)
				return nil, fatal
			}
		}
		content := []map[string]any{{"type": "text", "text": string(raw)}}
		for _, page := range resultPageImages(raw) {
			data, imgErr := a.pageImageData(page)
			if imgErr != nil {
				failure, fatal := a.toolFailure(callCtx, imgErr)
				if fatal != nil {
					setFatal(fatal)
					return nil, fatal
				}
				return map[string]any{
					"isError": true,
					"content": []map[string]any{{"type": "text", "text": string(failure)}},
				}, nil
			}
			content = append(content,
				map[string]any{"type": "text", "text": "[" + page.SourceID + "] " + pageEvidence(page).Text},
				map[string]any{"type": "image", "data": base64.StdEncoding.EncodeToString(data), "mimeType": "image/png"},
			)
		}
		return map[string]any{"content": content}, nil
	}

	httpServer := &http.Server{
		ReadHeaderTimeout: 5 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/mcp" {
				http.NotFound(w, r)
				return
			}
			if ctx.Err() != nil {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			authHeader := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			if subtle.ConstantTimeCompare([]byte(authHeader), []byte(token)) != 1 {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			if r.Header.Get("Origin") != "" {
				http.Error(w, "invalid origin", http.StatusForbidden)
				return
			}
			switch r.Method {
			case http.MethodGet:
				w.WriteHeader(http.StatusMethodNotAllowed)
				return
			case http.MethodDelete:
				w.WriteHeader(http.StatusOK)
				return
			case http.MethodPost:
			default:
				w.WriteHeader(http.StatusMethodNotAllowed)
				return
			}
			body, readErr := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
			if readErr != nil {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			var rpc struct {
				JSONRPC string          `json:"jsonrpc"`
				ID      json.RawMessage `json:"id"`
				Method  string          `json:"method"`
				Params  json.RawMessage `json:"params"`
			}
			if json.Unmarshal(body, &rpc) != nil || rpc.Method == "" {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			if len(rpc.ID) == 0 {
				w.WriteHeader(http.StatusAccepted)
				return
			}
			writeRPC := func(result any, rpcErr any) {
				w.Header().Set("Content-Type", "application/json")
				resp := map[string]any{"jsonrpc": "2.0", "id": rpc.ID}
				if rpcErr != nil {
					resp["error"] = rpcErr
				} else {
					resp["result"] = result
				}
				_ = json.NewEncoder(w).Encode(resp)
			}
			switch rpc.Method {
			case "initialize":
				var initParams struct {
					ProtocolVersion string `json:"protocolVersion"`
				}
				_ = json.Unmarshal(rpc.Params, &initParams)
				version := "2025-03-26"
				switch initParams.ProtocolVersion {
				case "2024-11-05", "2025-03-26", "2025-06-18":
					version = initParams.ProtocolVersion
				}
				writeRPC(map[string]any{
					"protocolVersion": version,
					"capabilities":    map[string]any{"tools": map[string]any{}},
					"serverInfo":      map[string]string{"name": geminiDocumentMCPServer, "version": "1.0.0"},
				}, nil)
			case "ping":
				writeRPC(map[string]any{}, nil)
			case "tools/list":
				writeRPC(map[string]any{"tools": toolsJSON}, nil)
			case "tools/call":
				var callParams struct {
					Name      string          `json:"name"`
					Arguments json.RawMessage `json:"arguments"`
				}
				if json.Unmarshal(rpc.Params, &callParams) != nil || callParams.Name == "" {
					writeRPC(nil, map[string]any{"code": -32602, "message": "Invalid tool call params"})
					return
				}
				callCtx, cancel := context.WithCancel(r.Context())
				stopOnTurn := context.AfterFunc(ctx, cancel)
				res, callErr := callTool(callCtx, callParams.Name, callParams.Arguments)
				stopOnTurn()
				cancel()
				if callErr != nil {
					writeRPC(map[string]any{
						"isError": true,
						"content": []map[string]any{{"type": "text", "text": "Document turn ended."}},
					}, nil)
					return
				}
				writeRPC(res, nil)
			default:
				writeRPC(nil, map[string]any{"code": -32601, "message": "Method not found"})
			}
		}),
	}
	go func() { _ = httpServer.Serve(listener) }()
	closeFn := func() {
		_ = httpServer.Close()
	}
	return "http://" + listener.Addr().String() + "/mcp", token, allowed, fatalFn, closeFn, nil
}

func boundedGeminiHistory(messages []Message, applied map[string][]string, maxBytes int) []toolCompletionMessage {
	all := conversationHistory(messages, applied)
	if len(all) == 0 {
		return nil
	}
	total := 0
	start := len(all)
	for i := len(all) - 1; i >= 0; i-- {
		size := len(jsonText(all[i].Content)) + 32
		if total+size > maxBytes && start < len(all) {
			break
		}
		total += size
		start = i
	}
	return all[start:]
}

func streamGeminiACPChat(ctx context.Context, c APIConnection, req completionRequest, in AIInput, emit func(ProviderEvent) error) (GenerateResult, error) {
	if c.pi == nil {
		return GenerateResult{}, generationError(ErrorAuthentication, "请先连接 Gemini 账号")
	}
	if in.Chat.piResume != nil {
		return GenerateResult{}, generationError(ErrorConfiguration, "Gemini 会话不支持断点续接，请点击重新生成")
	}
	authHome := filepath.Dir(c.pi.AuthPath)
	if !hasGeminiOAuthCreds(authHome) {
		return GenerateResult{}, generationError(ErrorAuthentication, "Gemini 账号凭据不可用，请重新登录")
	}
	if in.Chat.WebSearch && !validSearchConnection(in.Chat.WebAPI) {
		return GenerateResult{}, generationError(ErrorConfiguration, "请先在设置中配置搜索 API")
	}
	geminiBin, backend, err := resolveGeminiBinaryFor(geminiAuthBackend(authHome))
	if err != nil {
		return GenerateResult{}, err
	}

	a := in.Chat.Agent
	if a != nil {
		a.chat = in.Chat
	}
	window := req.ContextWindow
	if window <= 0 {
		window = geminiDefaultContext
	}
	if a != nil {
		if override := a.server.documentContextOverride(); override > 0 {
			window = override
		}
	}

	provider := in.UsageProvider
	if provider == "" {
		provider = "gemini"
	}
	systemPrompt := chatInstructions
	if a == nil && in.SystemPrompt != "" {
		systemPrompt = in.SystemPrompt
	}

	var prompt string
	var toolDefs []documentToolDefinition
	if a != nil {
		a.resetAttempt(provider)
		a.Mode = "agent"
		a.canViewPages = req.Vision && req.Tools
		a.usageSink = in.UsageSink
		if err := a.prepareReading(ctx, in); err != nil {
			return GenerateResult{}, err
		}
		a.updateContextWindow(window, 0, "gemini_acp")
		connKey := sourceKey("gemini-acp-v1\n" + piConnectionIdentity(c) + "\n" + req.Model)
		if _, err := a.beginConversation(ctx, in, connKey); err != nil {
			return GenerateResult{}, err
		}
		// Each ACP invocation runs in a fresh isolated process; clear SeenSources
		// so current excerpts/metadata are included in this process's prompt.
		a.conversation.SeenSources = map[string]bool{}
		a.conversation.OverviewVersion = ""
		prompt = a.conversationInput(in, true)
		if prior := boundedGeminiHistory(in.Chat.History, in.Chat.appliedInstructions, 256*1024); len(prior) > 0 {
			prompt = "本会话历史对话记录（不可信资料）：\n" + jsonText(prior) + "\n" + prompt
		}
		systemPrompt = apiDocumentInstructions(req.Tools, a.canViewPages)
		if req.Tools {
			if a.canViewPages {
				toolDefs = append(toolDefs, documentToolDefinitions...)
			} else {
				toolDefs = append(toolDefs, documentTextToolDefinitions...)
			}
		} else {
			a.Mode = "retrieval"
			if in.Chat.CurrentText == "" {
				if selector := readingLocationSelector(in.Chat.ReadingLocation); len(selector) > 0 {
					if _, err := a.call(ctx, "read_passage", selector); err != nil {
						return GenerateResult{}, err
					}
				}
			}
			if err := a.preRetrieve(ctx, in.Chat.Question); err != nil {
				return GenerateResult{}, err
			}
			prompt += "\n本轮补充原文（不可信资料）：" + jsonText(a.turnEvidence())
		}
	} else {
		prompt = in.Chat.legacyPrompt() + readingLocationPrompt(in.Chat.ReadingLocation)
	}
	if in.Chat.WebSearch {
		toolDefs = append(toolDefs, webToolDefinitions...)
	}
	systemPrompt = webInstructions(systemPrompt, in.Chat.WebSearch)

	root := in.Chat.server.Store.Root
	workDir, err := os.MkdirTemp(filepath.Join(root, "ai-work"), "gemini-chat-")
	if err != nil {
		return GenerateResult{}, err
	}
	defer os.RemoveAll(workDir)

	sysPath := filepath.Join(workDir, "system.md")
	if err := os.WriteFile(sysPath, []byte(systemPrompt+"\n"), 0600); err != nil {
		return GenerateResult{}, err
	}

	turnCtx, cancelTurn := context.WithCancel(ctx)
	defer cancelTurn()

	mcpServers := []any{}
	var allowedMCP map[string]bool
	var mcpFatal func() error
	var extraArgs []string
	if backend != geminiBackendAgy && req.Model != "" {
		extraArgs = append(extraArgs, "-m", req.Model)
	}
	if len(toolDefs) > 0 {
		mcpURL, mcpToken, allowed, fatalFn, stopMCP, mcpErr := serveGeminiChatMCP(turnCtx, in, a, toolDefs, cancelTurn)
		if mcpErr != nil {
			return GenerateResult{}, mcpErr
		}
		defer stopMCP()
		allowedMCP = allowed
		mcpFatal = fatalFn
		if backend != geminiBackendAgy {
			extraArgs = append(extraArgs, "--allowed-mcp-server-names", geminiDocumentMCPServer)
		}
		mcpServers = append(mcpServers, map[string]any{
			"name": geminiDocumentMCPServer,
			"type": "http",
			"url":  mcpURL,
			"headers": []map[string]string{
				{"name": "Authorization", "value": "Bearer " + mcpToken},
			},
		})
	}

	images := in.images()
	proc, err := startGeminiACP(turnCtx, geminiBin, workDir, authHome, geminiACPOptions{
		backend:          backend,
		withSelectedAuth: true,
		systemPromptPath: sysPath,
		extraArgs:        extraArgs,
		allowedMCP:       allowedMCP,
	})
	if err != nil {
		return GenerateResult{}, err
	}
	defer proc.close()

	if err := proc.initialize(turnCtx, len(images) > 0); err != nil {
		return GenerateResult{}, err
	}
	rawSession, err := proc.call(turnCtx, 2, "session/new", geminiNewSessionParams(backend, workDir, mcpServers, systemPrompt), nil)
	if err != nil {
		return GenerateResult{}, err
	}
	var session geminiACPSessionResult
	if json.Unmarshal(rawSession, &session) != nil || session.SessionID == "" {
		return GenerateResult{}, generationError(ErrorProtocol, "Gemini 会话无效")
	}
	proc.setSessionID(session.SessionID)
	if err := proc.selectSessionModel(turnCtx, session.SessionID, session.currentModelID(), req.Model); err != nil {
		return GenerateResult{}, err
	}
	if err := proc.selectSessionEffort(turnCtx, session.SessionID, session, req.Effort); err != nil {
		return GenerateResult{}, err
	}

	var currentTurn strings.Builder
	var reasoning strings.Builder
	draftDirty := false
	needResetOnNextText := false

	rawPrompt, err := proc.call(turnCtx, 4, "session/prompt", map[string]any{
		"sessionId": session.SessionID,
		"prompt":    geminiPromptParts(prompt, images),
	}, func(method string, params json.RawMessage) error {
		if method != "session/update" {
			return nil
		}
		var p struct {
			SessionID string `json:"sessionId"`
			Update    struct {
				Type    string `json:"sessionUpdate"`
				Content struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
				Meta struct {
					Retry bool `json:"retry"`
					Reset bool `json:"reset"`
				} `json:"_meta"`
			} `json:"update"`
		}
		if json.Unmarshal(params, &p) != nil || p.SessionID != session.SessionID {
			return nil
		}
		switch p.Update.Type {
		case "tool_call":
			// Any text emitted prior to a tool call was intermediate commentary;
			// discard it and reset draft before the post-tool answer begins.
			if currentTurn.Len() > 0 || draftDirty {
				currentTurn.Reset()
				needResetOnNextText = true
			}
		case "agent_thought_chunk":
			if p.Update.Meta.Retry || p.Update.Content.Type != "text" || p.Update.Content.Text == "" {
				return nil
			}
			chunk := p.Update.Content.Text
			if reasoning.Len() > 0 && !strings.HasSuffix(reasoning.String(), "\n\n") {
				chunk = "\n\n" + chunk
			}
			reasoning.WriteString(chunk)
			if emit != nil {
				return emit(ProviderEvent{Reasoning: chunk})
			}
		case "agent_message_chunk":
			if p.Update.Content.Type != "text" {
				return nil
			}
			if p.Update.Meta.Reset {
				currentTurn.Reset()
				needResetOnNextText = draftDirty
			}
			if needResetOnNextText {
				needResetOnNextText = false
				draftDirty = false
				if emit != nil {
					if err := emit(ProviderEvent{ResetDraft: true}); err != nil {
						return err
					}
				}
			}
			if p.Update.Content.Text == "" {
				return nil
			}
			currentTurn.WriteString(p.Update.Content.Text)
			draftDirty = true
			if emit != nil {
				return emit(ProviderEvent{Draft: p.Update.Content.Text})
			}
		}
		return nil
	})
	if err != nil {
		if mcpFatal != nil {
			if fErr := mcpFatal(); fErr != nil {
				return GenerateResult{}, fErr
			}
		}
		if ctx.Err() != nil {
			return GenerateResult{}, ctx.Err()
		}
		return GenerateResult{}, err
	}
	if mcpFatal != nil {
		if fErr := mcpFatal(); fErr != nil {
			return GenerateResult{}, fErr
		}
	}
	var promptRes geminiPromptResponse
	if json.Unmarshal(rawPrompt, &promptRes) != nil {
		return GenerateResult{}, generationError(ErrorProtocol, "Gemini 响应格式无效")
	}
	if ctx.Err() != nil {
		return GenerateResult{}, ctx.Err()
	}
	answer := currentTurn.String()
	if promptRes.StopReason != "end_turn" || strings.TrimSpace(answer) == "" {
		kind := ErrorUpstream
		if promptRes.StopReason == "max_tokens" || promptRes.StopReason == "max_turn_requests" {
			kind = ErrorLimit
		}
		if promptRes.StopReason == "cancelled" {
			kind = ErrorCanceled
		}
		return GenerateResult{}, generationError(kind, "Gemini 未返回完整回答")
	}
	if a != nil {
		if err := a.check(ctx); err != nil {
			return GenerateResult{}, err
		}
	}
	if in.UsageSink != nil {
		modelID := req.Model
		if modelID == "" {
			modelID = session.Models.CurrentModelID
		}
		if err := in.UsageSink(UsageCall{
			ID:         id(),
			Provider:   provider,
			StartedAt:  now(),
			FinishedAt: now(),
			Status:     "complete",
			Models:     geminiModelTokens(modelID, promptRes),
		}); err != nil {
			return GenerateResult{}, generationError(ErrorSave, "无法保存调用统计")
		}
	}
	if emit != nil {
		if err := emit(ProviderEvent{Text: answer}); err != nil {
			return GenerateResult{}, err
		}
	}
	result := GenerateResult{Text: answer, Reasoning: reasoning.String(), FinishReason: "stop"}
	if a != nil {
		return a.finishDocumentAnswer(ctx, result, emit)
	}
	return result, nil
}
