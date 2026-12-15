package workspaceshell

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"syscall"

	"golang.org/x/sys/windows"
)

// The user directory never receives an AppContainer ACE. Import only regular
// files (not junctions, alternate streams, hard links or reparse points).
type entry struct {
	dir    bool
	digest [sha256.Size]byte
}

var errSync = errors.New("工作区发生并发更改、超出副本限制或无法同步，请检查工作区文件")

func snapshot(ctx context.Context, source, dest *os.Root) (map[string]entry, error) {
	files := make(map[string]entry)
	remaining := int64(512 << 20)
	err := walk(ctx, source, func(name string, info fs.FileInfo) error {
		if !filepath.IsLocal(name) || info.Sys().(*syscall.Win32FileAttributeData).FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return ErrWorkspace
		}
		if len(files) >= 20000 || info.Size() > remaining {
			return errSync
		}
		if info.IsDir() {
			files[name] = entry{dir: true}
			if dest != nil && dest.Mkdir(name, 0700) != nil {
				return errSync
			}
			return nil
		}
		if !info.Mode().IsRegular() {
			return ErrWorkspace
		}
		f, err := OpenRegular(source, name)
		if err != nil {
			return err
		}
		defer f.Close()
		h := sha256.New()
		var writer io.Writer = h
		var target *os.File
		if dest != nil {
			target, err = dest.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				return errSync
			}
			writer = io.MultiWriter(h, target)
		}
		n, err := io.Copy(writer, io.LimitReader(f, remaining+1))
		if target != nil && target.Close() != nil || err != nil || n != info.Size() {
			return errSync
		}
		remaining -= n
		files[name] = entry{digest: [sha256.Size]byte(h.Sum(nil))}
		return nil
	})
	return files, err
}

func OpenRegular(root *os.Root, name string) (*os.File, error) {
	f, err := root.Open(name)
	if err != nil {
		return nil, ErrWorkspace
	}
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &info) != nil || info.NumberOfLinks != 1 || info.FileAttributes&(windows.FILE_ATTRIBUTE_REPARSE_POINT|windows.FILE_ATTRIBUTE_DIRECTORY) != 0 {
		f.Close()
		return nil, ErrWorkspace
	}
	return f, nil
}

func publish(ctx context.Context, root, stage *os.Root, before map[string]entry) error {
	after, err := snapshot(ctx, stage, nil)
	if err != nil || maps.Equal(before, after) {
		return err
	}
	current, err := snapshot(ctx, root, nil)
	if err != nil || !maps.Equal(before, current) {
		return errSync
	}
	// Do not implement a file/directory type change by recursively deleting
	// user data. Remove only entries that belonged to the original snapshot.
	for name, item := range after {
		if old, ok := before[name]; ok {
			if old.dir != item.dir {
				return errSync
			}
		} else if _, err := root.Lstat(name); !errors.Is(err, os.ErrNotExist) {
			// Case-only renames and short-name aliases would otherwise
			// overwrite an existing file before the deletion pass.
			return errSync
		}
	}
	for _, name := range slices.Sorted(maps.Keys(after)) {
		item := after[name]
		if old, ok := before[name]; ok && old == item {
			continue
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if item.dir {
			err = root.Mkdir(name, 0700)
		} else {
			err = publishFile(root, stage, name)
		}
		if err != nil {
			return errSync
		}
	}
	for _, name := range slices.Backward(slices.Sorted(maps.Keys(before))) {
		if _, ok := after[name]; !ok && (ctx.Err() != nil || root.Remove(name) != nil) {
			return errSync
		}
	}
	return nil
}

func publishFile(root, stage *os.Root, name string) error {
	f, err := OpenRegular(stage, name)
	if err != nil {
		return err
	}
	defer f.Close()
	tmp := filepath.Join(filepath.Dir(name), ".neoread-"+rand.Text())
	out, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	_, err = io.Copy(out, f)
	if out.Close() != nil || err != nil {
		return errSync
	}
	return root.Rename(tmp, name)
}
