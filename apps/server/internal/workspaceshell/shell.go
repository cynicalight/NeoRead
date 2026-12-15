// Package workspaceshell runs one confined command. Only the host chooses roots,
// runtime, environment and backend; there is deliberately no local-shell fallback.
package workspaceshell

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"neoread.local/server/internal/runtimeenv"
)

const outputLimit = 48 << 10

var (
	ErrUnavailable = errors.New("系统沙箱不可用或初始化失败，未切换到普通 Shell；仍可使用工作区文件工具")
	ErrWorkspace   = errors.New("工作区已变化、与受保护目录重叠或含不支持的链接、挂载或特殊文件，无法安全运行命令")
)

type Result struct {
	ExitCode  int    `json:"exitCode"`
	Output    string `json:"output"`
	Truncated bool   `json:"truncated,omitempty"`
}

type capture struct {
	data      []byte
	truncated bool
}

func (c *capture) Write(p []byte) (int, error) {
	n := min(len(p), outputLimit-len(c.data))
	c.data = append(c.data, p[:n]...)
	c.truncated = c.truncated || n != len(p)
	return len(p), nil
}

// Policy is resolved per invocation. Network access is independent of the
// file permission. Full access stays on Pi's native process path.
type Policy struct {
	WorkspaceWrite bool
	proxies        []string
}

func (policy Policy) Run(ctx context.Context, root *os.Root, library, command string, timeout time.Duration) (Result, error) {
	if root == nil || library == "" || strings.TrimSpace(command) == "" || strings.ContainsRune(command, 0) || timeout <= 0 || timeout > 2*time.Minute {
		return Result{}, errors.New("沙箱命令参数无效")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	workspace, err := CheckRoot(root, library)
	if err != nil {
		return Result{}, err
	}
	policy.proxies, err = runtimeenv.SandboxProxyEnv(ctx)
	if err != nil {
		return Result{}, err
	}
	tmp, err := os.MkdirTemp("", "neoread-shell-")
	if err != nil {
		return Result{}, ErrUnavailable
	}
	defer os.RemoveAll(tmp)
	scratch, err := filepath.EvalSymlinks(tmp)
	if err != nil || contains(workspace, scratch) || contains(scratch, workspace) {
		return Result{}, ErrWorkspace
	}
	var output capture
	code, err := policy.execute(ctx, root, workspace, scratch, command, &output)
	if ctx.Err() != nil {
		return Result{}, ctx.Err()
	}
	if err != nil {
		return Result{}, err
	}
	return Result{code, output.text(), output.truncated}, nil
}

func (c *capture) text() string {
	data := c.data
	if c.truncated {
		data = completePrefix(data)
	}
	return strings.ToValidUTF8(string(data), "�")
}

// Don't turn a character split by the output bound into a replacement rune.
func completePrefix(data []byte) []byte {
	for i := len(data) - 1; i >= 0 && i >= len(data)-utf8.UTFMax; i-- {
		if utf8.RuneStart(data[i]) {
			if !utf8.FullRune(data[i:]) {
				return data[:i]
			}
			break
		}
	}
	return data
}

// CheckRoot is the common admission policy for scoped file tools and shells.
// A workspace must not expose the library, the entire home or shared temp.
func CheckRoot(root *os.Root, library string) (string, error) {
	if root == nil || library == "" {
		return "", ErrWorkspace
	}
	workspace, ok := canonicalRoot(root)
	if !ok {
		return "", ErrWorkspace
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", ErrWorkspace
	}
	library, err = filepath.Abs(library)
	if err != nil {
		return "", ErrWorkspace
	}
	for _, path := range []string{library, home, os.TempDir()} {
		canonical, err := filepath.EvalSymlinks(path)
		if err != nil || contains(workspace, canonical) || (path == library && contains(canonical, workspace)) {
			return "", ErrWorkspace
		}
	}
	return workspace, nil
}

func canonicalRoot(root *os.Root) (string, bool) {
	path, err := filepath.EvalSymlinks(root.Name())
	return path, err == nil && filepath.IsAbs(path) && sameRoot(root, path)
}

// RootsOverlap checks both ancestor chains by directory identity. A moved or
// inaccessible root cannot safely be treated as independent of an active writer.
func RootsOverlap(a, b *os.Root) bool {
	left, ok := canonicalRoot(a)
	if !ok {
		return true
	}
	right, ok := canonicalRoot(b)
	return !ok || contains(left, right) || contains(right, left)
}

func sameRoot(root *os.Root, path string) bool {
	pinned, err := root.Stat(".")
	info, e := os.Lstat(path)
	return err == nil && e == nil && info.IsDir() && os.SameFile(pinned, info)
}

// Compare identities, not path case or Unicode spelling. Fail closed if any
// ancestor cannot be checked, including an unavailable library volume.
func contains(parent, child string) bool {
	ancestor, err := os.Stat(parent)
	if err != nil || !ancestor.IsDir() {
		return true
	}
	for {
		info, err := os.Stat(child)
		if err != nil || os.SameFile(ancestor, info) {
			return true
		}
		if child == filepath.Dir(child) {
			return false
		}
		child = filepath.Dir(child)
	}
}

func walk(ctx context.Context, root *os.Root, visit func(string, fs.FileInfo) error) error {
	return fs.WalkDir(root.FS(), ".", func(path string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			return ErrWorkspace
		}
		if path == "." {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return ErrWorkspace
		}
		return visit(filepath.FromSlash(path), info)
	})
}
