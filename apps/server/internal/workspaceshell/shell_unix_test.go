//go:build darwin || linux

package workspaceshell

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestMissingSandboxDoesNotExecute(t *testing.T) {
	root, tmp := fixture(t)
	for _, executable := range []string{filepath.Join(tmp, "nonexistent"), "/usr/bin/false"} {
		cmd, err := sandboxCommand(t.Context(), root.Name(), t.TempDir(), `echo wrong > marker`)
		if err != nil {
			if runtime.GOOS == "linux" && os.Getenv("NEOREAD_TEST_SANDBOX") != "1" {
				return
			}
			t.Fatal(err)
		}
		for _, f := range cmd.ExtraFiles {
			defer f.Close()
		}
		cmd.Path = executable
		if _, err := runUnix(cmd, &capture{}); !errors.Is(err, ErrUnavailable) {
			t.Fatal("expected failed initialization", err)
		}
		if _, err := root.Stat("marker"); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("ran without sandbox", err)
		}
	}
}

func TestNativeScriptInput(t *testing.T) {
	native(t)
	root, library := fixture(t)
	const command = `cat
cat <<'END'
--bind /not-a-mount "$HOME" \literal
END
printf '%s' '第二行'`
	result, err := Run(t.Context(), root, library, command, 5*time.Second)
	if err != nil || result.ExitCode != 0 || result.Output != "--bind /not-a-mount \"$HOME\" \\literal\n第二行" {
		t.Fatalf("script or stdin changed: %+v %v", result, err)
	}

	// Closing the input before its terminator must not run a partial script.
	cmd, err := sandboxCommand(t.Context(), root.Name(), t.TempDir(), command)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range cmd.ExtraFiles {
		defer file.Close()
	}
	cmd.Stdin = strings.NewReader("echo incomplete > marker")
	if _, err := runUnix(cmd, &capture{}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("incomplete command accepted: %v", err)
	}
	if _, err := root.Stat("marker"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("executed partial script", err)
	}
}

func TestNativePython(t *testing.T) {
	native(t)
	root, library := fixture(t)
	code := `import pathlib, os, socket
pathlib.Path('中文.txt').write_text('hello')
print(pathlib.Path('中文.txt').read_text())
try:
    socket.socket().connect(('127.0.0.1', 1))
except OSError as e:
    assert e.errno in (1, 13), e
else:
    raise AssertionError('network allowed')
`
	if runtime.GOOS == "darwin" {
		code += `for f in (lambda: os.setpgid(0,0), os.setsid, lambda: os.posix_spawn('/bin/true',['true'],{},setpgroup=0)):
    try:
        f()
    except PermissionError:
        continue
    raise AssertionError('detachment allowed')
`
	}
	if err := root.WriteFile("script.py", []byte(code), 0600); err != nil {
		t.Fatal(err)
	}
	result, err := Run(t.Context(), root, library, `python3 script.py && cat 中文.txt`, 10*time.Second)
	if err != nil || result.ExitCode != 0 || strings.TrimSpace(result.Output) != "hello\nhello" {
		t.Fatalf("Python: %+v %v", result, err)
	}
}
