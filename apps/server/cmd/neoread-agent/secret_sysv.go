//go:build aix || linux || solaris

package main

import "golang.org/x/sys/unix"

const (
	getMode     = unix.TCGETS
	setMode     = unix.TCSETS
	restoreMode = unix.TCSETSF
)
