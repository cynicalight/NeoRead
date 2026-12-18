package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"golang.org/x/term"
)

// Only the CLI's owning goroutine changes and restores terminal state. Disable
// echo before displaying the prompt, even if cancellation races the first read.
func readSecret(ctx context.Context, prompt string) (value string, err error) {
	fd := int(os.Stdin.Fd())
	tty := term.IsTerminal(fd)
	if ctx.Err() != nil {
		return "", errors.New("已取消输入")
	}
	if tty {
		restore, hideErr := hideInput(fd)
		if hideErr != nil {
			return "", errors.New("无法隐藏输入")
		}
		defer func() {
			if restore() != nil {
				value, err = "", errors.New("无法恢复终端状态")
			}
			fmt.Fprintln(os.Stderr)
		}()
		fmt.Fprint(os.Stderr, prompt)
	}
	raw, err := readInput(ctx, os.Stdin, tty)
	if err != nil || ctx.Err() != nil {
		return "", errors.New("已取消输入")
	}
	return strings.TrimSpace(string(raw)), nil
}

// One canonical line on a terminal; a bounded stream through EOF on a pipe.
func readInputBytes(r io.Reader, tty bool) ([]byte, error) {
	if !tty {
		return io.ReadAll(io.LimitReader(r, 2*8192+5))
	}
	var line [8195]byte // 8192 bytes plus CRLF and one overflow byte
	n, err := r.Read(line[:])
	if err != nil || n == 0 || line[n-1] != '\n' {
		return nil, io.ErrUnexpectedEOF
	}
	return line[:n], nil
}

func readKeys(ctx context.Context, model, search bool) (string, string, error) {
	var first, second string
	var err error
	if model && search && !term.IsTerminal(int(os.Stdin.Fd())) {
		data, e := readInput(ctx, os.Stdin, false)
		if e != nil || ctx.Err() != nil {
			return "", "", errors.New("已取消输入")
		}
		a, b, ok := strings.Cut(strings.TrimSuffix(string(data), "\n"), "\n")
		if !ok {
			return "", "", errors.New("请依次提供模型和搜索密钥，每行一个")
		}
		first, second = strings.TrimSuffix(a, "\r"), strings.TrimSuffix(b, "\r")
	} else {
		if model {
			first, err = readSecret(ctx, "API 密钥：")
		}
		if err == nil && search {
			second, err = readSecret(ctx, "搜索密钥：")
		}
		if err != nil {
			return "", "", err
		}
	}
	valid := func(v string) bool {
		return strings.TrimSpace(v) != "" && len(v) <= 8192 && !strings.ContainsAny(v, "\r\n")
	}
	if model && !valid(first) || search && !valid(second) {
		return "", "", errors.New("请为每项服务提供单个有效密钥")
	}
	return strings.TrimSpace(first), strings.TrimSpace(second), nil
}
