//go:build !windows

package neoread

import "syscall"

func piProcessAlive(pid int) bool { return syscall.Kill(pid, 0) == nil }
