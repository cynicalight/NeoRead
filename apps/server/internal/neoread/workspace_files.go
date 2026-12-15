package neoread

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

func workspaceRelativePath(root *os.Root, path string) (string, error) {
	if filepath.IsAbs(path) {
		var err error
		path, err = filepath.Rel(root.Name(), path)
		if err != nil {
			return "", err
		}
	}
	if !filepath.IsLocal(path) || strings.Contains(path, ":") || strings.ContainsRune(path, 0) {
		return "", errors.New("文件必须在工作区内")
	}
	return filepath.Clean(path), nil
}

func sameWorkspaceFile(root *os.Root, path string, file *os.File) bool {
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() {
		return false
	}
	current, err := root.Lstat(path)
	return err == nil && current.Mode().IsRegular() && os.SameFile(opened, current)
}

// Resolve with the run's pinned root and consume only the checked descriptor.
// Reject symlinks, special files, multiple hard links and replacement on open.
func openWorkspaceFile(root *os.Root, path string) (*os.File, error) {
	failure := errors.New("只能打开工作区内无链接的普通文件")
	if !filepath.IsLocal(path) || strings.Contains(path, ":") {
		return nil, failure
	}
	for parent := filepath.Dir(path); parent != "."; parent = filepath.Dir(parent) {
		info, err := root.Lstat(parent)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, failure
		}
	}
	info, err := root.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, failure
	}
	file, err := root.OpenFile(path, os.O_RDONLY|skillReadFlags, 0)
	if err != nil {
		return nil, failure
	}
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) || !singleWorkspaceLink(file, opened) || !sameWorkspaceFile(root, path, file) {
		file.Close()
		return nil, failure
	}
	return file, nil
}
