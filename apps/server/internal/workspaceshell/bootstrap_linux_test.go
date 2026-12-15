package workspaceshell

import (
	"os"
	"testing"
)

// Distinguish an unsupported runner or a mount failure from a failed command.
// Only this fixed test invocation may report raw launcher diagnostics.
func TestNativeBubblewrapBootstrap(t *testing.T) {
	native(t)
	root, tmp := fixture(t)
	cmd, err := writable.sandboxCommand(t.Context(), root.Name(), tmp, `set -e; test "$PWD" = /work; test "$HOME" = /tmp; echo isolated > /work/proof; test ! -e /home; test ! -w /usr/bin`)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range cmd.ExtraFiles {
		defer file.Close()
	}
	if raw, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("bubblewrap bootstrap: %v: %s", err, raw)
	}
	if data, err := os.ReadFile(root.Name() + "/proof"); err != nil || string(data) != "isolated\n" {
		t.Fatalf("workspace mount: %q %v", data, err)
	}
}
