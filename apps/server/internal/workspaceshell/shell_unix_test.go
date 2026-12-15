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
