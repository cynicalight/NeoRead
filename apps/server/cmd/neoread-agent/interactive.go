package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"unicode"

	"golang.org/x/term"
	"neoread.local/server/internal/neoread"
)

// Keep the editor and its in-memory history across turns. Only enter raw
// mode while editing a question, never during a model call or approval.
type chatTerminal struct {
	editor    *term.Terminal
	model     string
	out       io.Writer
	streaming bool
}

func newChatTerminal(model string) *chatTerminal {
	rw := struct {
		io.Reader
		io.Writer
	}{os.Stdin, os.Stderr}
	return &chatTerminal{editor: term.NewTerminal(rw, "You> "), model: model, out: os.Stdout}
}

func (t *chatTerminal) Prompt(ctx context.Context) (prompt string, err error) {
	if !promptLock.TryLock() {
		return "", errors.New("上一次审批输入已超时，已停止会话以避免误读输入")
	}
	defer promptLock.Unlock()
	if t.model != "" {
		fmt.Fprintf(os.Stderr, "NeoRead · %s  |  回车发送，/exit 退出\n", terminalText(t.model))
		t.model = ""
	}
	fd := int(os.Stdin.Fd())
	state, err := term.MakeRaw(fd)
	if err != nil {
		return "", err
	}
	defer func() {
		if term.Restore(fd, state) != nil {
			prompt, err = "", errors.New("无法恢复终端状态")
		}
	}()
	if width, height, err := term.GetSize(fd); err == nil && width > 0 && height > 0 {
		_ = t.editor.SetSize(width, height)
	}
	for {
		type result struct {
			line string
			err  error
		}
		read := make(chan result, 1)
		go func() {
			line, err := t.editor.ReadLine()
			read <- result{strings.TrimSpace(line), err}
		}()
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case r := <-read:
			if errors.Is(r.err, io.EOF) || r.line == "/exit" || r.line == "/quit" {
				fmt.Fprint(os.Stderr, "\r\n")
				return "", io.EOF
			}
			if r.err != nil || r.line != "" {
				return r.line, r.err
			}
		}
	}
}

// Model and tool strings must not execute terminal control sequences.
func terminalText(s string) string {
	return strings.Map(func(r rune) rune {
		if r != '\n' && r != '\t' && unicode.IsControl(r) {
			return -1
		}
		return r
	}, s)
}

func (t *chatTerminal) Event(e map[string]any) error {
	switch e["event"] {
	case "started":
		t.streaming = false
	case "tool":
		if e["status"] == "running" {
			fmt.Fprintf(os.Stderr, "工具 · %s\n", terminalText(fmt.Sprint(e["name"])))
		}
	case "delta":
		var delta struct{ Text string }
		if err := json.Unmarshal(e["data"].(json.RawMessage), &delta); err != nil {
			return err
		}
		if delta.Text != "" {
			if !t.streaming {
				fmt.Fprint(t.out, "Agent> ")
				t.streaming = true
			}
			_, err := io.WriteString(t.out, terminalText(delta.Text))
			return err
		}
	case "done":
		if !t.streaming {
			fmt.Fprint(t.out, "Agent> ", terminalText(e["text"].(string)))
		}
		fmt.Fprintln(t.out)
		if u, _ := e["tokens"].(*neoread.TokenCounts); u != nil {
			rate := "未报告"
			if hit, _ := e["cacheHitRate"].(*float64); hit != nil {
				rate = fmt.Sprintf("%.1f%%", *hit*100)
			}
			fmt.Fprintf(os.Stderr, "输入 %d · 输出 %d · 缓存命中 %s\n", u.InputTokens, u.OutputTokens, rate)
		}
	case "error":
		fmt.Fprintln(os.Stderr, "\n本轮失败："+terminalText(fmt.Sprint(e["error"])))
	}
	return nil
}

// A pipe stays open for RPC. Consume only the requested key lines from
// the same reader as the command decoder, retaining any buffered commands.
func readAgentKeys(ctx context.Context, model, search, rpc bool) (string, string, error) {
	if !rpc || term.IsTerminal(int(os.Stdin.Fd())) || !model && !search {
		return readKeys(ctx, model, search)
	}
	keys := make(chan [2]string, 1)
	go func() {
		var values [2]string
		for i, enabled := range []bool{model, search} {
			if !enabled {
				continue
			}
			line, err := input.ReadSlice('\n')
			key := strings.TrimSpace(string(line))
			clear(line)
			if err != nil || key == "" || len(key) > 8192 || strings.ContainsRune(key, '\r') {
				close(keys)
				return
			}
			values[i] = key
		}
		keys <- values
	}()
	select {
	case <-ctx.Done():
		return "", "", ctx.Err()
	case pair, ok := <-keys:
		if !ok {
			return "", "", errors.New("请在 RPC 命令之前逐行提供所需的密钥")
		}
		return pair[0], pair[1], nil
	}
}
