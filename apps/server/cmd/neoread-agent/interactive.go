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
	tty       bool
	visible   strings.Builder
	confirmed int
}

func newChatTerminal(model string) *chatTerminal {
	rw := struct {
		io.Reader
		io.Writer
	}{os.Stdin, os.Stderr}
	return &chatTerminal{editor: term.NewTerminal(rw, "You> "), model: model, out: os.Stdout, tty: term.IsTerminal(int(os.Stdout.Fd()))}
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

func (t *chatTerminal) appendText(text string) error {
	if text == "" {
		return nil
	}
	if t.visible.Len() == 0 {
		prefix := "Agent> "
		if t.tty {
			// Save the block origin; counting newlines misses wrapped and wide text.
			prefix = "\x1b7" + prefix
		}
		if _, err := io.WriteString(t.out, prefix); err != nil {
			return err
		}
	}
	t.visible.WriteString(text)
	_, err := io.WriteString(t.out, text)
	return err
}

// Tool commentary remains on its own line. A superseded draft must not
// become part of the next answer, even when stdout is an append-only file.
func (t *chatTerminal) resetDraft(keep bool) error {
	if t.visible.Len() == 0 {
		return nil
	}
	separator := "\n"
	if !keep {
		separator = "\n[草稿已撤回]\n"
		if t.tty {
			separator = "\x1b8\x1b[J"
		}
	}
	t.visible.Reset()
	t.confirmed = 0
	_, err := io.WriteString(t.out, separator)
	return err
}

// Pi previews text as draft, then commits it again as one or more deltas.
// Consume the matching prefix across frame boundaries without printing it twice.
func (t *chatTerminal) commitText(text string) error {
	preview := t.visible.String()[t.confirmed:]
	n := min(len(preview), len(text))
	if preview[:n] != text[:n] {
		// The final answer may contain normalized citations.
		prefix := t.visible.String()[:t.confirmed]
		if err := t.resetDraft(false); err != nil {
			return err
		}
		if err := t.appendText(prefix); err != nil {
			return err
		}
		t.confirmed = len(prefix)
		n = 0
	}
	t.confirmed += len(text)
	return t.appendText(text[n:])
}

func (t *chatTerminal) Event(e map[string]any) error {
	switch e["event"] {
	case "started":
		t.visible.Reset()
		t.confirmed = 0
	case "tool":
		if e["status"] == "running" {
			fmt.Fprintf(os.Stderr, "工具 · %s\n", terminalText(fmt.Sprint(e["name"])))
		}
	case "draft", "delta":
		var frame struct {
			Text        string
			Reset, Keep bool
		}
		if err := json.Unmarshal(e["data"].(json.RawMessage), &frame); err != nil {
			return err
		}
		if e["event"] == "delta" {
			return t.commitText(terminalText(frame.Text))
		}
		if frame.Reset {
			if err := t.resetDraft(frame.Keep); err != nil {
				return err
			}
		}
		return t.appendText(terminalText(frame.Text))
	case "done":
		final := terminalText(e["text"].(string))
		if !strings.HasPrefix(final, t.visible.String()) {
			if err := t.resetDraft(false); err != nil {
				return err
			}
		}
		if err := t.appendText(final[t.visible.Len():]); err != nil {
			return err
		}
		if err := t.resetDraft(true); err != nil {
			return err
		}
		if u, _ := e["tokens"].(*neoread.TokenCounts); u != nil {
			rate := "未报告"
			if hit, _ := e["cacheHitRate"].(*float64); hit != nil {
				rate = fmt.Sprintf("%.1f%%", *hit*100)
			}
			fmt.Fprintf(os.Stderr, "输入 %d · 输出 %d · 缓存命中 %s\n", u.InputTokens, u.OutputTokens, rate)
		}
	case "error":
		if err := t.resetDraft(true); err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr, "本轮失败："+terminalText(fmt.Sprint(e["error"])))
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
