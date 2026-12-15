package workspaceshell

import (
	"os"
	"path/filepath"
	"testing"
)

// Keep raw Windows initialization errors confined to this fixed CI fixture.
func TestNativeAppContainerBootstrap(t *testing.T) {
	native(t)
	tmp := t.TempDir()
	profile, err := prepareContainer(tmp)
	if err != nil {
		t.Fatalf("prepare LPAC: %v", err)
	}
	defer func() {
		if err := profile.close(); err != nil {
			t.Error(err)
		}
	}()
	dir := filepath.Join(tmp, "work")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	var output capture
	// The environment must be usable by a real child, including redirected
	// profile storage. Do not print the user's profile path to CI.
	status, err := runContainer(t.Context(), profile.sid, dir, tmp,
		`if not defined LOCALAPPDATA exit /b 9 & echo isolated>"%TEMP%\neoread-proof" && type "%TEMP%\neoread-proof" >proof`, &output)
	if err != nil || status != 0 {
		t.Fatalf("LPAC bootstrap: exit=%d err=%v output=%q", status, err, output.data)
	}
	if data, err := os.ReadFile(filepath.Join(dir, "proof")); err != nil || string(data) != "isolated\r\n" {
		t.Fatalf("workspace copy: %q %v", data, err)
	}
}
