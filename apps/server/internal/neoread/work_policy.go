package neoread

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// This is a pre-execution approval policy, not a filesystem sandbox. Only
// actions with a verified, ordinary file target can be remembered. Never
// grant a shell, extension, directory tree or tool name wholesale.
type workAction struct {
	reason string // empty means automatic
	key    [32]byte
	file   os.FileInfo
	script string
}

// NeoRead still validates document/library scope and requires its own
// business confirmation for plans. No prefix-based trust for new tools.
func automaticWorkTool(name string) bool {
	switch name {
	case "get_outline", "search_document", "read_passage", "read_pdf_pages",
		"library_status", "library_list", "library_show", "library_search", "library_read",
		"library_annotations", "library_note", "library_attachments", "library_import_paper",
		libraryFoldersToolName, libraryFolderPlanToolName, libraryDeletionPlanToolName,
		workbenchArtifactToolName, "web_search", "web_fetch", "tool_search":
		return true
	}
	return false
}

func classifyWorkTool(workspace *piWorkspace, e piEvent) workAction {
	if automaticWorkTool(e.Name) {
		return workAction{}
	}
	switch e.Name {
	case "bash", "powershell":
		var args map[string]json.RawMessage
		var command string
		if json.Unmarshal(e.Args, &args) == nil && json.Unmarshal(args["command"], &command) == nil {
			// Whole literals only. Do not parse shell syntax, trust prefixes or
			// assume that the contents of an approved script stay the same.
			if action, ok := reviewLocalScript(workspace, e, command); ok {
				return action
			}
			switch command {
			case "pwd", "ls":
				return workAction{}
			case "ls -l", "ls -a", "ls -la", "ls -al", "uname", "uname -a":
				if e.Name == "bash" {
					return workAction{}
				}
			case "Get-Location", "Get-ChildItem":
				if e.Name == "powershell" {
					return workAction{}
				}
			}
		}
		return workAction{reason: "运行命令或脚本可能修改文件、访问工作区外的内容或联网"}
	case "codemode":
		return workAction{reason: "将执行代码，代码调用的工具仍需单独检查"}
	case "read", "ls", "find", "grep", "write", "edit", "library_import":
		return classifyWorkFiles(workspace, e)
	default:
		return workAction{reason: "无法确认此工具的访问范围和影响"}
	}
}

// Remember only a bare, isolated Python invocation. Neither compound shell
// syntax nor arbitrary arguments can use this grant. -I is not an OS sandbox.
var isolatedScript = regexp.MustCompile(`^python3? -I ([a-zA-Z0-9_][a-zA-Z0-9_.-]*\.py)$`)

func reviewLocalScript(w *piWorkspace, e piEvent, command string) (workAction, bool) {
	match := isolatedScript.FindStringSubmatch(command)
	if match == nil || w == nil || w.Permission != workDefault {
		return workAction{}, false
	}
	root, err := openScopedWorkspace(w.Directory)
	if err != nil {
		return workAction{}, false
	}
	defer root.Close()
	const maxPreview = 32 << 10
	info, err := root.Lstat(match[1])
	if err != nil || !info.Mode().IsRegular() || info.Size() < 1 || info.Size() > maxPreview {
		return workAction{}, false
	}
	f, err := root.Open(match[1])
	if err != nil {
		return workAction{}, false
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return workAction{}, false
	}
	data, err := io.ReadAll(io.LimitReader(f, maxPreview+1))
	if err != nil || int64(len(data)) != opened.Size() || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return workAction{}, false
	}
	script := string(data)
	key := sha256.Sum256([]byte(jsonText([]any{w.Directory, e.Name, e.Args, script})))
	return workAction{reason: "脚本可以访问本机文件和网络。记住此操作只核对命令和脚本本身，不包括依赖。", script: script, key: key, file: opened}, true
}

func classifyWorkFiles(workspace *piWorkspace, e piEvent) workAction {
	uncertain := workAction{reason: "无法确认文件的实际位置或操作范围"}
	if workspace == nil || workspace.Permission != workDefault {
		return uncertain
	}
	root, err := resolveChatWorkDirectory(workspace.Directory)
	if err != nil || root != workspace.Directory {
		return uncertain
	}
	if e.Name == "library_import" {
		var in libraryImportRequest
		if strictToolArguments(e.Args, &in) != nil || len(in.Paths) == 0 {
			return uncertain
		}
		for _, path := range in.Paths {
			// The importer opens the original absolute path, not Pi's
			// lexically normalized path. Resolve links before any '..'.
			if !filepath.IsAbs(path) || filepath.Clean(path) != filepath.FromSlash(path) {
				return uncertain
			}
			if action := classifyWorkPath(root, path, e, nil); action.reason != "" {
				return action
			}
		}
		return workAction{}
	}

	// JS keys are case sensitive. Go struct decoding would let an unrelated
	// field such as "Path" shadow the value actually used by the SDK.
	var args map[string]json.RawMessage
	if json.Unmarshal(e.Args, &args) != nil || args == nil {
		return uncertain
	}
	var path string
	if raw, ok := args["path"]; ok && json.Unmarshal(raw, &path) != nil {
		return uncertain
	}
	if e.Name == "ls" || e.Name == "find" || e.Name == "grep" {
		if path == "" {
			path = "."
		}
	}
	if e.Name == "find" || e.Name == "grep" {
		field := "pattern"
		if e.Name == "grep" {
			field = "glob"
		}
		if raw, ok := args[field]; ok {
			var glob string
			if json.Unmarshal(raw, &glob) != nil || strings.Contains(glob, "..") || filepath.IsAbs(glob) || sensitiveWorkPath(glob) {
				return uncertain
			}
		}
	}
	// Don't mistake Pi's home expansion, file URLs, Windows drive aliases
	// or @-prefixed references for ordinary workspace-relative paths.
	if path == "" || strings.HasPrefix(path, "@") || strings.HasPrefix(path, "~") || strings.HasPrefix(path, "file:") || strings.IndexByte(path, 0) >= 0 {
		return uncertain
	}
	if runtime.GOOS == "windows" && (strings.HasPrefix(filepath.ToSlash(path), "/") || strings.Contains(path[len(filepath.VolumeName(path)):], ":")) {
		return uncertain
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(root, path)
	}
	return classifyWorkPath(root, filepath.Clean(path), e, args["edits"])
}

func classifyWorkPath(root, path string, e piEvent, edits json.RawMessage) workAction {
	real, info, ok := workFileTarget(path)
	if !ok || info == nil && e.Name != "write" && e.Name != "library_import" {
		// In particular, read may try alternate Unicode file names when the
		// requested file is missing. Don't authorize a guessed target.
		return workAction{reason: "无法确认文件的实际位置"}
	}
	inside := true
	for _, candidate := range []string{path, real} {
		rel, err := filepath.Rel(root, candidate)
		if err != nil || !filepath.IsLocal(rel) {
			inside = false
			rel = candidate
		}
		if sensitiveWorkPath(rel) {
			return workAction{reason: "目标可能包含凭据、隐藏文件或项目执行配置"}
		}
	}
	if info != nil && !info.Mode().IsRegular() && !info.IsDir() {
		return workAction{reason: "目标不是普通文件或目录"}
	}
	var action workAction
	switch {
	case !inside:
		action.reason = "将访问工作区以外的文件或目录"
	case e.Name == "write" && info != nil:
		action.reason = "将覆盖已有文件"
	case e.Name == "edit" && !exactWorkEdits(real, info, edits):
		return workAction{reason: "无法确认所有修改都精确匹配文件原文"}
	default:
		return workAction{}
	}
	// A fuzzy edit cannot be preflighted outside the root without first
	// reading the unapproved file. Limit reuse to literal reads and writes.
	if info != nil && info.Mode().IsRegular() && (e.Name == "read" || e.Name == "write") {
		h := sha256.New()
		for _, field := range []string{root, e.Name, real} {
			io.WriteString(h, field)
			h.Write([]byte{0})
		}
		h.Write(e.Args)
		h.Sum(action.key[:0])
		action.file = info
	}
	return action
}

// Missing parents are valid for a new Pi write. Walk up to the nearest
// existing entry with Lstat so a dangling symlink never counts as a new file.
func workFileTarget(path string) (string, os.FileInfo, bool) {
	for current := path; ; current = filepath.Dir(current) {
		info, err := os.Lstat(current)
		if os.IsNotExist(err) && current != filepath.Dir(current) {
			continue
		}
		if err != nil {
			return "", nil, false
		}
		real, err := filepath.EvalSymlinks(current)
		if err != nil {
			return "", nil, false
		}
		if info.Mode()&os.ModeSymlink != 0 {
			info, err = os.Stat(real)
			if err != nil {
				return "", nil, false
			}
		}
		if current == path {
			return real, info, true
		}
		rel, err := filepath.Rel(current, path)
		return filepath.Join(real, rel), nil, err == nil && info.IsDir()
	}
}

func sensitiveWorkPath(path string) bool {
	for part := range strings.SplitSeq(strings.ToLower(filepath.ToSlash(path)), "/") {
		if part != "." && strings.HasPrefix(part, ".") {
			return true
		}
		switch part {
		case "agents.md", "claude.md", "mcp.json", "settings.json", "pi-work", "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "makefile", "pyproject.toml", "setup.py", "go.mod", "cargo.toml",
			"credentials", "credentials.json", "secrets", "secrets.json", "auth.json", "id_rsa", "id_ed25519", "authorized_keys":
			return true
		}
		switch filepath.Ext(part) {
		case ".pem", ".key", ".p12", ".pfx", ".keystore":
			return true
		}
	}
	return false
}

// Pi can fall back to fuzzy matching. Only the exact path is automatic.
// Bound the preflight read, not the size of files the SDK can edit.
func exactWorkEdits(path string, info os.FileInfo, raw json.RawMessage) bool {
	const maxScan = 16 << 20
	var edits []map[string]string
	if !info.Mode().IsRegular() || info.Size() > maxScan || json.Unmarshal(raw, &edits) != nil || len(edits) == 0 || info.Size()*int64(len(edits)) > 4*maxScan {
		return false
	}
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxScan+1))
	if err != nil || len(data) > maxScan || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return false
	}
	text := bytes.TrimPrefix(data, []byte("\ufeff"))
	if bytes.IndexByte(text, '\r') >= 0 {
		text = bytes.ReplaceAll(text, []byte("\r\n"), []byte("\n"))
		text = bytes.ReplaceAll(text, []byte("\r"), []byte("\n"))
	}
	for _, edit := range edits {
		old := strings.ReplaceAll(strings.ReplaceAll(edit["oldText"], "\r\n", "\n"), "\r", "\n")
		if _, ok := edit["newText"]; !ok || old == "" || bytes.Count(text, []byte(old)) != 1 {
			return false
		}
	}
	return true
}

const (
	maxWorkGrantSessions = 128
	maxWorkGrants        = 128
)

type workGrants struct {
	mu       sync.Mutex
	sessions map[string]*workSessionGrants
}

type workSessionGrants struct {
	documentID string
	lastUsed   time.Time // guarded by workGrants.mu
	mu         sync.Mutex
	files      map[[32]byte]os.FileInfo
}

// Deleting a session detaches its grant set. A late approval on an old run
// can never recreate the set or repopulate the new scope.
func (g *workGrants) session(sessionID, documentID string) *workSessionGrants {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.sessions == nil {
		g.sessions = make(map[string]*workSessionGrants)
	}
	entry := g.sessions[sessionID]
	if entry == nil || entry.documentID != documentID {
		if len(g.sessions) >= maxWorkGrantSessions {
			oldest := sessionID
			for id, candidate := range g.sessions {
				if g.sessions[oldest] == nil || candidate.lastUsed.Before(g.sessions[oldest].lastUsed) {
					oldest = id
				}
			}
			delete(g.sessions, oldest)
		}
		entry = &workSessionGrants{documentID: documentID, files: make(map[[32]byte]os.FileInfo)}
		g.sessions[sessionID] = entry
	}
	entry.lastUsed = time.Now()
	return entry
}

func (g *workSessionGrants) allows(key [32]byte, file os.FileInfo) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return os.SameFile(g.files[key], file)
}

func (g *workSessionGrants) remember(key [32]byte, file os.FileInfo) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(g.files) >= maxWorkGrants {
		clear(g.files)
	}
	g.files[key] = file
}

func (s *Server) clearWorkGrants(sessionID string) {
	g := &s.workGrants
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.sessions, sessionID)
}

func (s *Server) clearDocumentWorkGrants(documentID string) {
	g := &s.workGrants
	g.mu.Lock()
	defer g.mu.Unlock()
	for id, entry := range g.sessions {
		if entry.documentID == documentID {
			delete(g.sessions, id)
		}
	}
}
