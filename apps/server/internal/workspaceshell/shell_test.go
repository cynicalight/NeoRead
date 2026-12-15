package workspaceshell

import (
	"context"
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

func fixture(t *testing.T) (*os.Root, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "工作 space (1)")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	return root, t.TempDir()
}

func native(t *testing.T) {
	t.Helper()
	if os.Getenv("NEOREAD_TEST_SANDBOX") != "1" {
		t.Skip("set NEOREAD_TEST_SANDBOX=1 on a host with the native backend")
	}
}

func script(bash, cmd string) string {
	if runtime.GOOS == "windows" {
		return cmd
	}
	return bash
}

func TestProtectedWorkspace(t *testing.T) {
	root, library := fixture(t)
	if err := root.Mkdir("library", 0700); err != nil {
		t.Fatal(err)
	}
	for _, protected := range []string{root.Name(), filepath.Join(root.Name(), "library"), filepath.Dir(root.Name())} {
		if _, err := Run(t.Context(), root, protected, "echo wrong > marker", time.Second); !errors.Is(err, ErrWorkspace) {
			t.Fatalf("library overlap: %v", err)
		}
	}
	if _, err := Run(t.Context(), root, library, "echo wrong > marker", 3*time.Minute); err == nil {
		t.Fatal("accepted excessive timeout")
	}
	if _, err := root.Stat("marker"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("ran command", err)
	}
}

func TestNativeShell(t *testing.T) {
	native(t)
	root, library := fixture(t)
	t.Setenv("NEOREAD_TEST_PARENT", "parent-only")
	t.Setenv("HTTPS_PROXY", "parent-only")
	if err := root.WriteFile("in.txt", []byte("hello"), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := script(`set -e; test -z "$NEOREAD_TEST_PARENT$HTTPS_PROXY"; echo temp > "$TMPDIR/tmpfile"; cat in.txt | tr a-z A-Z > out.txt; cat out.txt`, `if defined NEOREAD_TEST_PARENT exit /b 8
if defined HTTPS_PROXY exit /b 9
echo temp>"%TEMP%\tmpfile"
type in.txt > out.txt
type out.txt`)
	if runtime.GOOS == "windows" {
		cmd = strings.ReplaceAll(cmd, "\n", " & ")
	}
	result, err := Run(t.Context(), root, library, cmd, 10*time.Second)
	got, readErr := root.ReadFile("out.txt")
	want := script("HELLO", "hello")
	if err != nil || result.ExitCode != 0 || strings.TrimSpace(result.Output) != want || readErr != nil || string(got) != want {
		t.Fatalf("script: %+v %v, file %q %v", result, err, got, readErr)
	}
	result, err = Run(t.Context(), root, library, script(`printf failure >&2; exit 7`, `echo failure 1>&2 & exit /b 7`), 10*time.Second)
	if err != nil || result.ExitCode != 7 || strings.TrimSpace(result.Output) != "failure" {
		t.Fatalf("exit status: %+v %v", result, err)
	}
	result, err = Run(t.Context(), root, library, script(`head -c 100000 /dev/zero | tr '\0' x`, `for /L %i in (1,1,5000) do @echo 12345678901234567890`), 10*time.Second)
	if err != nil || result.ExitCode != 0 || !result.Truncated || len(result.Output) != outputLimit {
		t.Fatalf("bounded output: %d %d %v", result.ExitCode, len(result.Output), err)
	}
}

func TestNativeBoundaries(t *testing.T) {
	native(t)
	root, library := fixture(t)
	other, _ := fixture(t)
	for _, dir := range []string{library, other.Name()} {
		path := filepath.Join(dir, "private.txt")
		if err := os.WriteFile(path, []byte("outside-sample"), 0600); err != nil {
			t.Fatal(err)
		}
		for _, cmd := range []string{script(`cat "`+path+`"`, `type "`+path+`"`), `echo changed > "` + path + `"`} {
			result, err := Run(t.Context(), root, library, cmd, 5*time.Second)
			if err != nil || result.ExitCode == 0 || strings.Contains(result.Output, "outside-sample") {
				t.Fatalf("boundary: %+v %v", result, err)
			}
		}
		if content, err := os.ReadFile(path); err != nil || string(content) != "outside-sample" {
			t.Fatal("changed outside", err)
		}
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	url := "http://" + listener.Addr().String() + "/"
	result, err := Run(t.Context(), root, library, `curl --version`, 5*time.Second)
	if err != nil || result.ExitCode != 0 || !strings.Contains(result.Output, "curl ") {
		t.Fatalf("curl unavailable: %+v %v", result, err)
	}
	result, err = Run(t.Context(), root, library, `curl -q --max-time 1 `+url, 5*time.Second)
	if err != nil || result.ExitCode == 0 {
		t.Fatalf("loopback: %+v %v", result, err)
	}
	_ = listener.(*net.TCPListener).SetDeadline(time.Now().Add(50 * time.Millisecond))
	if conn, err := listener.Accept(); err == nil {
		conn.Close()
		t.Fatal("loopback reached listener")
	}
	if runtime.GOOS != "windows" {
		if err := os.Symlink(filepath.Join(library, "private.txt"), filepath.Join(root.Name(), "link")); err != nil {
			t.Fatal(err)
		}
		result, err = Run(t.Context(), root, library, `cat link`, 5*time.Second)
		if err != nil || result.ExitCode == 0 || strings.Contains(result.Output, "outside-sample") {
			t.Fatalf("symlink: %+v %v", result, err)
		}
	}
	if err := os.Link(filepath.Join(library, "private.txt"), filepath.Join(root.Name(), "hard")); err != nil {
		t.Fatal(err)
	}
	if _, err := Run(t.Context(), root, library, "echo wrong > marker", 5*time.Second); !errors.Is(err, ErrWorkspace) {
		t.Fatalf("hard link: %v", err)
	}
	if _, err := root.Stat("marker"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("unsafe command ran", err)
	}
}

func TestNativeConcurrentSessions(t *testing.T) {
	native(t)
	a, library := fixture(t)
	b, _ := fixture(t)
	done := make(chan error, 2)
	for i, root := range []*os.Root{a, b} {
		go func() {
			cmd := fmt.Sprintf(script(`echo %d > "$TMPDIR/shared"; sleep 0.1; cat "$TMPDIR/shared" > output`, `echo %d >"%%TEMP%%\shared" & type "%%TEMP%%\shared" > output`), i+10)
			result, err := Run(t.Context(), root, library, cmd, 10*time.Second)
			got, readErr := root.ReadFile("output")
			if err != nil || result.ExitCode != 0 || readErr != nil || strings.TrimSpace(string(got)) != fmt.Sprint(i+10) {
				err = fmt.Errorf("session %d: %+v %v file=%q %v", i, result, err, got, readErr)
			}
			done <- err
		}()
	}
	for range 2 {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
}

func TestNativeCancellation(t *testing.T) {
	native(t)
	root, library := fixture(t)
	cmd := script(`(sleep 0.8; echo wrong > late) & wait`, `cmd /d /c "for /L %i in (1,1,2147483647) do @rem wait"`)
	for _, cancel := range []bool{false, true} {
		ctx, stop := context.WithCancel(t.Context())
		timeout, expected := 300*time.Millisecond, context.DeadlineExceeded
		if cancel {
			time.AfterFunc(timeout, stop)
			timeout, expected = 10*time.Second, context.Canceled
		}
		_, err := Run(ctx, root, library, cmd, timeout)
		stop()
		if !errors.Is(err, expected) {
			t.Fatalf("stopping: got %v, want %v", err, expected)
		}
	}
	if runtime.GOOS != "windows" {
		result, err := Run(t.Context(), root, library, `(sleep 0.4; echo wrong > late) & echo done`, 3*time.Second)
		if err != nil || result.ExitCode != 0 || strings.TrimSpace(result.Output) != "done" {
			t.Fatalf("background: %+v %v", result, err)
		}
		time.Sleep(900 * time.Millisecond)
		if _, err := root.Stat("late"); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("descendant survived", err)
		}
	}
}
