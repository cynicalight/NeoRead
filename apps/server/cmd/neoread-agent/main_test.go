package main

import (
	"errors"
	"flag"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkbenchFlags(t *testing.T) {
	args := []string{"--provider", "api", "--model", "test", "--prompt", "input"}
	for _, flag := range []string{"", "--web-search", "--web-search=false"} {
		flags := append([]string{}, args...)
		if flag != "" {
			flags = append(flags, flag)
		}
		o, _, err := parse(flags)
		if err != nil {
			t.Fatal(err)
		}
		if flag == "" && o.WebSearch != nil || flag != "" && (o.WebSearch == nil || *o.WebSearch != (flag == "--web-search")) {
			t.Fatal("lost tri-state search option")
		}
	}
	if _, _, err := parse(append(args, "--search-key", "not-an-argument")); err == nil || strings.Contains(err.Error(), "not-an-argument") {
		t.Fatal("raw search key on argv")
	}
}

func TestAgentCLIFocusFlags(t *testing.T) {
	args := []string{"--model", "test", "--prompt", "here", "--workspace", t.TempDir()}
	o, _, err := parse(append(args, "--focus-document", "paper.pdf", "--page", "8", "--seed", "other.pdf"))
	if err != nil || o.FocusDocument != "paper.pdf" || o.Page != 8 || len(o.Documents) != 0 || len(o.Seeds) != 1 {
		t.Fatal("focus should not create an allowlist", err)
	}
	o, _, err = parse(append(args, "--library", "books", "--focus-document=book.epub", "--href", "text/chapter.xhtml#part"))
	if err != nil || o.Href != "text/chapter.xhtml#part" || o.Page != 0 {
		t.Fatal("EPUB chapter lost", err)
	}
	for _, bad := range [][]string{
		{"--page", "8"},
		{"--href", "chapter.xhtml"},
		{"--focus-document", ""},
		{"--focus-document", "a.pdf", "--focus-document", "b.pdf"},
		{"--focus-document", "a.pdf", "--page", "0"},
		{"--focus-document", "a.pdf", "--page", "-1"},
		{"--focus-document", "a.pdf", "--href", "chapter.xhtml"},
		{"--focus-document", "b.epub", "--page", "8"},
		{"--focus-document", "b.epub", "--href", "../outside"},
	} {
		if _, _, err := parse(append(args, bad...)); err == nil {
			t.Fatalf("invalid reading position accepted: %v", bad)
		}
	}
}

func TestPromptSequence(t *testing.T) {
	args := []string{"--model", "test", "--prompt", "first", "--attach", "note.txt", "--prompt"}
	for _, invalid := range []string{"", "  ", strings.Repeat("x", 16001)} {
		if _, _, err := parse(append(args, invalid)); err == nil {
			t.Fatal("invalid follow-up accepted before starting the session")
		}
	}
	last := strings.Repeat("x", 16000)
	o, _, err := parse(append(args, last))
	if err != nil || len(o.Prompts) != 2 || o.Prompts[0] != "first" || o.Prompts[1] != last {
		t.Fatal("lost prompt order or rejected the byte limit", err)
	}
	o, _, err = parse([]string{"--model", "test", "--attach", "note.txt"})
	if err != nil || len(o.Prompts) != 1 || o.Prompts[0] == "" {
		t.Fatal("attachment-only invocation needs a single question", err)
	}
}

func TestCLIWorkspaceScope(t *testing.T) {
	dir := t.TempDir()
	canonical, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	base := []string{"--provider", "api", "--model", "test", "--prompt", "q"}
	for _, bad := range [][]string{
		{"--permission", "full-access"},
		{"--permission", "workspace-write"},
		{"--focus-document", "paper.pdf"},
		{"--permission", "workspace-native", "--workspace", dir},
		{"--trust-extensions", "--workspace", dir},
		{"--permission", "workspace-write", "--trust-extensions", "--workspace", dir},
		{"--approval", "always"},
		{"--approval-answer", "yes"},
	} {
		if _, _, err := parse(append(base, bad...)); err == nil {
			t.Fatalf("unsafe or invalid flags accepted: %v", bad)
		}
	}
	for _, leaf := range []string{".", "new"} {
		o, _, err := parse(append(base, "--permission", "full-access", "--workspace", filepath.Join(dir, leaf), "--trust-extensions"))
		if err != nil || o.ConfirmWorkspace != filepath.Join(canonical, leaf) || !o.TrustExtensions {
			t.Fatal("extension trust not bound to the chosen workspace", err)
		}
	}
	o, _, err := parse(append(base, "--workspace", dir, "--approval", "each", "--approval-answer", "deny", "--approval-answer", "approve"))
	if err != nil || o.ConfirmWorkspace != "" || o.TrustExtensions || o.Permission != "default" || o.Approval != "each" || strings.Join(o.ApprovalAnswers, ",") != "deny,approve" {
		t.Fatal("incorrect default permissions or approval order", err)
	}
}

func TestAPITerminalOptions(t *testing.T) {
	o, viaPipe, err := parse([]string{"--provider", "api", "--model", "test", "--workspace", "./test-workspace", "--prompt", "a whole question", "--api-key-stdin"})
	if err != nil || !viaPipe || len(o.Prompts) != 1 || o.Prompts[0] != "a whole question" || !filepath.IsAbs(o.Workspace) || o.Permission != "default" || o.Approval != "default" || o.ConfirmWorkspace != "" || o.Library != "papers" {
		t.Fatal("unexpected API defaults")
	}
	for _, flags := range [][]string{{"--api-key", "must-not-be-echoed"}, {"--access-token=must-not-be-echoed"}, {"--prompt", "split", "argument"}} {
		if _, _, err = parse(append([]string{"--model", "test", "--prompt", "q"}, flags...)); err == nil || errors.Is(err, flag.ErrHelp) || strings.Contains(err.Error(), "must-not-be-echoed") {
			t.Fatal("raw credential or split argument accepted")
		}
	}
}
