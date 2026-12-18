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
func TestAPITerminalOptions(t *testing.T) {
	o, viaPipe, err := parse([]string{"--provider", "api", "--model", "test", "--workspace", "./test-workspace", "--prompt", "a whole question", "--api-key-stdin"})
	if err != nil || !viaPipe || o.Prompt != "a whole question" || !filepath.IsAbs(o.Workspace) || o.Permission != "read-only" || o.ConfirmWorkspace != "" || o.Library != "papers" {
		t.Fatal("unexpected API defaults")
	}
	for _, flags := range [][]string{{"--api-key", "must-not-be-echoed"}, {"--access-token=must-not-be-echoed"}, {"--prompt", "split", "argument"}} {
		if _, _, err = parse(append([]string{"--model", "test", "--prompt", "q"}, flags...)); err == nil || errors.Is(err, flag.ErrHelp) || strings.Contains(err.Error(), "must-not-be-echoed") {
			t.Fatal("raw credential or split argument accepted")
		}
	}
}
