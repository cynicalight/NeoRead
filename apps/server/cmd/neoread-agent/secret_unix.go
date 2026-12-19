//go:build unix

package main

import (
	"context"
	"io"
	"os"

	"golang.org/x/sys/unix"
)

func hideInput(fd int) (func() error, error) {
	old, err := unix.IoctlGetTermios(fd, getMode)
	if err != nil {
		return nil, err
	}
	mode := *old
	mode.Lflag &^= unix.ECHO | unix.ECHONL
	mode.Lflag |= unix.ICANON | unix.ISIG
	mode.Iflag |= unix.ICRNL
	if err := unix.IoctlSetTermios(fd, setMode, &mode); err != nil {
		return nil, err
	}
	// Flush unfinished input so an interrupted secret cannot reach the shell.
	return func() error { return unix.IoctlSetTermios(fd, restoreMode, old) }, nil
}

type interruptibleInput struct {
	ctx context.Context
	fd  int
}

func (r interruptibleInput) Read(buf []byte) (int, error) {
	fds := []unix.PollFd{{Fd: int32(r.fd), Events: unix.POLLIN}}
	for r.ctx.Err() == nil {
		n, err := unix.Poll(fds, 50)
		if err == unix.EINTR || (err == nil && n == 0) {
			continue
		}
		if err != nil {
			return 0, err
		}
		n, err = unix.Read(r.fd, buf)
		if err == unix.EINTR || err == unix.EAGAIN {
			continue
		}
		if n == 0 && err == nil {
			return 0, io.EOF
		}
		if err != nil {
			return 0, err
		}
		return n, nil
	}
	return 0, r.ctx.Err()
}

func readInput(ctx context.Context, f *os.File, tty bool) ([]byte, error) {
	return readInputBytes(interruptibleInput{ctx, int(f.Fd())}, tty)
}
