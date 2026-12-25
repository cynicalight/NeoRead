package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestTerminalStreamsDraftBeforeCompletion(t *testing.T) {
	var out strings.Builder
	cli := chatTerminal{out: &out}
	send := func(kind, data string) {
		t.Helper()
		if err := cli.Event(map[string]any{"event": kind, "data": json.RawMessage(data)}); err != nil {
			t.Fatal(err)
		}
	}
	send("draft", `{"reset":true}`)
	send("draft", `{"text":"正在查阅"}`)
	if out.String() != "Agent> 正在查阅" {
		t.Fatalf("draft not visible before any delta: %q", out.String())
	}
	send("draft", `{"reset":true,"keep":true}`)
	send("draft", `{"reset":true}`)
	send("draft", `{"text":"最"}`)
	send("draft", `{"text":"后回答"}`)
	send("delta", `{"text":"最后"}`)
	send("delta", `{"text":"回答。"}`)
	if err := cli.Event(map[string]any{"event": "done", "text": "最后回答。"}); err != nil {
		t.Fatal(err)
	}
	if got := out.String(); got != "Agent> 正在查阅\nAgent> 最后回答。\n" {
		t.Fatalf("commentary lost or answer repeated: %q", got)
	}
}

func TestTerminalReplacesOnlySupersededDraft(t *testing.T) {
	var out strings.Builder
	cli := chatTerminal{out: &out, tty: true}
	for _, e := range []map[string]any{
		{"event": "draft", "data": json.RawMessage(`{"text":"旧草稿\n第二行"}`)},
		{"event": "draft", "data": json.RawMessage(`{"reset":true}`)},
		{"event": "draft", "data": json.RawMessage(`{"text":"正文 [old]"}`)},
		{"event": "delta", "data": json.RawMessage(`{"text":"正文 "}`)},
		{"event": "delta", "data": json.RawMessage(`{"text":"[new]"}`)},
		{"event": "done", "text": "正文 [new]"},
	} {
		if err := cli.Event(e); err != nil {
			t.Fatal(err)
		}
	}
	blocks := strings.Split(out.String(), "\x1b8\x1b[J")
	if len(blocks) != 3 || !strings.HasSuffix(blocks[2], "Agent> 正文 [new]\n") {
		t.Fatalf("wrong replacement: %q", out.String())
	}
}

func TestTerminalDoesNotLoseInterruptedOutput(t *testing.T) {
	var out strings.Builder
	cli := chatTerminal{out: &out}
	for _, e := range []map[string]any{
		{"event": "draft", "data": json.RawMessage(`{"text":"partial\u001b"}`)},
		{"event": "error", "error": "interrupted"},
		{"event": "started"},
		{"event": "delta", "data": json.RawMessage(`{"text":"next"}`)},
		{"event": "done", "text": "next"},
	} {
		if err := cli.Event(e); err != nil {
			t.Fatal(err)
		}
	}
	if !strings.HasPrefix(out.String(), "Agent> partial") || strings.Contains(out.String(), "\x1b") || strings.Count(out.String(), "next") != 1 {
		t.Fatalf("lost partial answer, unsafe control text or duplicate: %q", out.String())
	}
}
