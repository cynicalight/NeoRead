//go:build unix

package neoread

import (
	"os"
	"syscall"
)

func singleWorkspaceLink(_ *os.File, info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Nlink == 1
}

func systemCurl() string {
	for _, path := range []string{"/usr/bin/curl", "/bin/curl"} {
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0 {
			return path
		}
	}
	return ""
}
