package neoread

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf8"
)

const workspaceFileLimit = 8 << 20

type workspaceOperation struct {
	Op      string `json:"op"`
	Path    string `json:"path"`
	Content []byte `json:"content,omitempty"`
}

// This is an internal filesystem transport, not a model tool. In particular,
// only ENOENT should make Pi try another spelling of a file name.
func runWorkspaceOperation(ctx context.Context, root *os.Root, permission string, args json.RawMessage) ([]any, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var op workspaceOperation
	var value any
	var err error
	switch {
	case root == nil || (permission != workReadOnly && permission != workWorkspaceWrite):
		err = fs.ErrPermission
	case strictToolArgumentsWithin(args, &op, base64.StdEncoding.EncodedLen(workspaceFileLimit)+(64<<10)) != nil:
		err = fs.ErrInvalid
	default:
		value, err = op.run(ctx, root, permission == workWorkspaceWrite)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	var result any = struct {
		Value any `json:"value"`
	}{value}
	if err != nil {
		code, message := "EIO", "无法访问工作区内的文件或目录"
		switch {
		case errors.Is(err, fs.ErrNotExist):
			code, message = "ENOENT", "工作区文件或目录不存在"
		case errors.Is(err, fs.ErrPermission):
			code, message = "EACCES", "工作区权限不允许此操作"
		case errors.Is(err, syscall.ENOTDIR):
			code, message = "ENOTDIR", "工作区路径不是目录"
		case errors.Is(err, syscall.EISDIR):
			code, message = "EISDIR", "工作区路径是目录"
		case errors.Is(err, syscall.EFBIG):
			code, message = "EFBIG", "工作区文件或目录过大（上限 8 MiB）"
		case errors.Is(err, fs.ErrInvalid):
			code, message = "EINVAL", "工作区操作、路径或文件格式无效"
		}
		result = map[string]string{"code": code, "message": message}
	}
	return []any{map[string]string{"type": "text", "text": jsonText(result)}}, nil
}

func (op workspaceOperation) run(ctx context.Context, root *os.Root, writable bool) (any, error) {
	path := filepath.FromSlash(op.Path)
	if !filepath.IsLocal(path) || filepath.Clean(path) != path || strings.IndexByte(path, 0) >= 0 {
		return nil, fs.ErrPermission
	}
	switch op.Op {
	case "stat":
		info, err := root.Stat(path)
		if err != nil {
			return nil, err
		}
		return info.IsDir(), nil
	case "list":
		return listWorkspaceEntries(ctx, root, path)
	case "read":
		return readWorkspaceFile(root, path)
	case "mkdir", "write":
		if !writable {
			return nil, fs.ErrPermission
		}
		if op.Op == "mkdir" {
			return nil, root.MkdirAll(path, 0700)
		}
		return nil, replaceWorkspaceText(ctx, root, path, op.Content)
	default:
		return nil, fs.ErrInvalid
	}
}

type workspaceEntry struct {
	Name      string `json:"name"`
	Directory bool   `json:"directory,omitempty"`
	Link      bool   `json:"link,omitempty"`
}

func listWorkspaceEntries(ctx context.Context, root *os.Root, path string) ([]workspaceEntry, error) {
	dir, err := root.OpenRoot(path)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	file, err := dir.Open(".")
	if err != nil {
		return nil, err
	}
	defer file.Close()
	entries := []workspaceEntry{}
	remaining := workspaceFileLimit
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		batch, err := file.ReadDir(256)
		if err == io.EOF {
			return entries, nil
		}
		if err != nil {
			return nil, err
		}
		for _, entry := range batch {
			// Bound the encoded directory response, including JSON escaping.
			remaining -= 48 + 6*len(entry.Name())
			if remaining < 0 {
				return nil, syscall.EFBIG
			}
			if utf8.ValidString(entry.Name()) {
				entries = append(entries, workspaceEntry{entry.Name(), entry.IsDir(), entry.Type()&fs.ModeSymlink != 0})
			}
		}
	}
}

func readWorkspaceFile(root *os.Root, path string) (any, error) {
	info, err := root.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, syscall.EISDIR
	}
	if !info.Mode().IsRegular() {
		return nil, fs.ErrPermission
	}
	file, err := root.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, fs.ErrPermission
	}
	if opened.Size() > workspaceFileLimit {
		return nil, syscall.EFBIG
	}
	data := make([]byte, opened.Size())
	if _, err := io.ReadFull(file, data); err != nil {
		return nil, err
	}
	// Sniff the bytes already read under os.Root, never reopen Pi's absolute
	// path for image detection. Only formats handled by Pi are attachments.
	mime := http.DetectContentType(data)
	switch mime {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp":
	default:
		if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			return nil, fs.ErrInvalid
		}
		mime = ""
	}
	return struct {
		Data []byte `json:"data"`
		Mime string `json:"mime,omitempty"`
	}{data, mime}, nil
}

func replaceWorkspaceText(ctx context.Context, root *os.Root, path string, content []byte) error {
	if len(content) > workspaceFileLimit {
		return syscall.EFBIG
	}
	if content == nil || !utf8.Valid(content) || bytes.IndexByte(content, 0) >= 0 {
		return fs.ErrInvalid
	}
	parent, err := root.OpenRoot(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer parent.Close()
	name := filepath.Base(path)
	mode := fs.FileMode(0600)
	info, err := parent.Lstat(name)
	if err == nil {
		if !info.Mode().IsRegular() {
			return fs.ErrPermission
		}
		mode = info.Mode().Perm()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	// Pin the parent and replace its entry, never write through a hard link
	// to another inode or follow a symlink in the destination position.
	temporary := ".neoread-work-" + id() + ".tmp"
	file, err := parent.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	if _, err = file.Write(content); err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = ctx.Err()
	}
	if err == nil {
		err = parent.Rename(temporary, name)
	}
	if err != nil {
		_ = parent.Remove(temporary)
	}
	return err
}
