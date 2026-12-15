package workspaceshell

import (
	"bytes"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestWindowsMixedCommandOutput(t *testing.T) {
	var c capture
	for _, fragment := range []string{"笔记.txt\r\n\xd6", "\xd0\xce\xc4\xb4\xed\xce\xf3\r\n", "外部 UTF-8\n"} {
		_, _ = c.Write([]byte(fragment))
	}
	c.decodeWindows(936)
	if got := c.text(); got != "笔记.txt\r\n中文错误\r\n外部 UTF-8\n" || c.truncated {
		t.Fatal(got, c.truncated)
	}
	// Raw input is within the cap, but converting legacy output expands it.
	c = capture{data: bytes.Repeat([]byte{0xd6, 0xd0}, outputLimit/2)}
	c.decodeWindows(936)
	if !c.truncated || c.text() != strings.Repeat("中", outputLimit/3) || !utf8.Valid(c.data) {
		t.Fatal("invalid expanded output boundary", len(c.data), c.truncated)
	}
	c = capture{data: []byte{0xd6, 0xd0, 0xce}, truncated: true}
	c.decodeWindows(936)
	if c.text() != "中" || !c.truncated {
		t.Fatal("partial DBCS character", c.text())
	}
}

func TestNativeWindowsUnicode(t *testing.T) {
	native(t)
	root, library := fixture(t)
	if err := root.WriteFile("论文.txt", []byte("资料"), 0600); err != nil {
		t.Fatal(err)
	}
	const command = `(Get-ChildItem -Name *.txt); [Console]::Error.WriteLine('中文错误'); cmd.exe /d /c dir /b *.txt; [Console]::WriteLine('UTF-8 资料')`
	result, err := (Policy{}).Run(t.Context(), root, library, command, 15*time.Second)
	if err != nil || result.ExitCode != 0 || strings.Count(result.Output, "论文.txt") != 2 || !strings.Contains(result.Output, "中文错误") || !strings.Contains(result.Output, "UTF-8 资料") || strings.Contains(result.Output, "�") {
		t.Fatalf("Unicode filename, external command or stderr: %+v %v", result, err)
	}
}
