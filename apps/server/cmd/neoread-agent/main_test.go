package main

import (
	"errors"
	"flag"
	"path/filepath"
	"strings"
	"testing"
)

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
