package neoread

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

func singleWorkspaceLink(file *os.File, _ os.FileInfo) bool {
	var info windows.ByHandleFileInformation
	return windows.GetFileInformationByHandle(windows.Handle(file.Fd()), &info) == nil && info.NumberOfLinks == 1
}

func systemCurl() string {
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return ""
	}
	path := filepath.Join(dir, "curl.exe")
	if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
		return ""
	}
	return path
}
