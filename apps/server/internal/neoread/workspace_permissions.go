package neoread

import (
	"errors"
	"os"
)

const (
	workReadOnly       = "read-only"
	workWorkspaceWrite = "workspace-write"
	workDefault        = "default"
	workFullAccess     = "full-access"
)

func grantsNativeTools(permission string) bool {
	return permission == workFullAccess || permission == workDefault
}

func validWorkPermission(permission string) bool {
	return permission == workReadOnly || permission == workWorkspaceWrite || grantsNativeTools(permission)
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
