package neoread

import (
	"os"
	"path/filepath"
	"unicode/utf16"

	"golang.org/x/sys/windows"
)

func layoutInstallInfo(exe string) layoutInstall {
	// Match electron-builder's NSIS defaults, including redirected user folders.
	user, err := windows.KnownFolderPath(windows.FOLDERID_UserProgramFiles, windows.KF_FLAG_DONT_VERIFY)
	if err != nil && os.Getenv("LOCALAPPDATA") != "" {
		user = filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs")
	}
	programs, _ := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, windows.KF_FLAG_DONT_VERIFY)
	dir := filepath.Dir(exe)
	return layoutInstall{
		location: layoutInstallLocation(exe, user, programs),
		drive:    layoutDriveType(dir),
		length:   len(utf16.Encode([]rune(dir))),
	}
}

func layoutDriveType(dir string) string {
	path, err := windows.UTF16FromString(dir)
	if err != nil {
		return "unknown"
	}
	// Resolve the containing volume, including volumes mounted under a directory.
	root := make([]uint16, len(path)+4)
	if windows.GetVolumePathName(&path[0], &root[0], uint32(len(root))) != nil {
		return "unknown"
	}
	switch windows.GetDriveType(&root[0]) {
	case windows.DRIVE_FIXED:
		return "fixed"
	case windows.DRIVE_REMOVABLE:
		return "removable"
	case windows.DRIVE_REMOTE:
		return "network"
	case windows.DRIVE_CDROM:
		return "optical"
	case windows.DRIVE_RAMDISK:
		return "ramdisk"
	default:
		return "unknown"
	}
}
