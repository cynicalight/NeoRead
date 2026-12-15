//go:build darwin || linux

package workspaceshell

import (
	"errors"
	"fmt"
	"net"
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
		cmd, err := writable.sandboxCommand(t.Context(), root.Name(), t.TempDir(), `echo wrong > marker`)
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
	result, err := writable.Run(t.Context(), root, library, command, 5*time.Second)
	if err != nil || result.ExitCode != 0 || result.Output != "--bind /not-a-mount \"$HOME\" \\literal\n第二行" {
		t.Fatalf("script or stdin changed: %+v %v", result, err)
	}

	// Closing the input before its terminator must not run a partial script.
	cmd, err := writable.sandboxCommand(t.Context(), root.Name(), t.TempDir(), command)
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

// DNS needs local IPC on macOS, but that exception must not allow a shell
// to reach unrelated host services. Use an existing socket, not a missing one.
func TestNativeResolverIsolation(t *testing.T) {
	native(t)
	root, library := fixture(t)
	dir, err := os.MkdirTemp("", "ipc-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "s")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	command := fmt.Sprintf(`python3 -c 'import socket,sys
try:
    socket.socket(socket.AF_UNIX).connect(sys.argv[1])
except (PermissionError,FileNotFoundError):
    print("isolated")
else:
    raise AssertionError("host socket accessible")' %q`, path)
	result, err := (Policy{}).Run(t.Context(), root, library, command, 10*time.Second)
	if err != nil || result.ExitCode != 0 || strings.TrimSpace(result.Output) != "isolated" {
		t.Fatalf("host IPC: %+v %v", result, err)
	}
}

func TestNativePython(t *testing.T) {
	native(t)
	root, library := fixture(t)
	code := `import pathlib, os, socket
pathlib.Path('中文.txt').write_text('hello')
print(pathlib.Path('中文.txt').read_text())
with socket.socket() as client:
    assert client.family == socket.AF_INET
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
	result, err := writable.Run(t.Context(), root, library, `python3 script.py && cat 中文.txt`, 10*time.Second)
	if err != nil || result.ExitCode != 0 || strings.TrimSpace(result.Output) != "hello\nhello" {
		t.Fatalf("Python: %+v %v", result, err)
	}
}
