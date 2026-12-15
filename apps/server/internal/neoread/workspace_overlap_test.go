package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func openTestWorkspace(t *testing.T, dir string) *os.Root {
	t.Helper()
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	root, err := openScopedWorkspace(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	return root
}

func TestWorkspaceShellOverlap(t *testing.T) {
	for _, tc := range []struct {
		name, active, other, file string
		conflict                  bool
	}{
		{"same root, separate handles", "project", "project", "note", true},
		{"parent running", "project", "project/a/b", "note", true},
		{"child running", "project/a/b", "project", "a/b/note", true},
		{"common prefix only", "project", "project-2", "note", false},
		{"siblings", "project/a", "project/b", "note", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			base := t.TempDir()
			active := openTestWorkspace(t, filepath.Join(base, tc.active))
			other := openTestWorkspace(t, filepath.Join(base, tc.other))
			chat := &chatInput{server: s, WorkDirectory: other.Name(), WorkPermission: workWorkspaceWrite}
			if err := other.WriteFile(tc.file, []byte("original"), 0600); err != nil {
				t.Fatal(err)
			}
			// Hold the exact lease a running command owns. No timing races
			// between starting a real subprocess and issuing the other writes.
			if !s.reserveShell(active) {
				t.Fatal("first reservation rejected")
			}
			if acquired := s.reserveShell(other); acquired == tc.conflict {
				t.Fatalf("second reservation accepted=%v", acquired)
			} else if acquired {
				s.releaseShell(other)
			}
			write := func(tool string, args map[string]string, blocked bool) {
				t.Helper()
				args["path"] = tc.file
				result, err := chat.callScopedWorkspaceTool(t.Context(), other, workWorkspaceWrite, tool, json.RawMessage(jsonText(args)), id())
				if err != nil || strings.Contains(jsonText(result), "工作区正在执行命令") != blocked {
					t.Fatalf("%s: %v %v", tool, result, err)
				}
			}
			write("workspace_edit", map[string]string{"oldText": "original", "newText": "edited"}, tc.conflict)
			check := func(want string) {
				t.Helper()
				if data, err := other.ReadFile(tc.file); err != nil || string(data) != want {
					t.Fatalf("wanted %q, got %q (%v)", want, data, err)
				}
			}
			if tc.conflict {
				check("original")
			} else {
				check("edited")
			}
			write("workspace_write", map[string]string{"content": "updated"}, tc.conflict)
			if tc.conflict {
				check("original")
			} else {
				check("updated")
			}
			s.releaseShell(active)
			write("workspace_write", map[string]string{"content": "released"}, false)
			check("released")
		})
	}
}

func TestWorkspaceShellReleasesOverlappingWrites(t *testing.T) {
	if os.Getenv("NEOREAD_TEST_SANDBOX") != "1" {
		t.Skip("requires native sandbox")
	}
	s := testServer(t)
	dir := t.TempDir()
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	created := request(t, s, "POST", "/api/chat-sessions", strings.NewReader(`{"provider":"api"}`))
	if created.Code != http.StatusCreated {
		t.Fatal(created.Body.String())
	}
	session := decodeBody[ChatSession](t, created.Body.Bytes())
	body := jsonText(map[string]string{"workDirectory": dir, "workPermission": workWorkspaceWrite})
	patched := request(t, s, "PATCH", "/api/chat-sessions/"+session.ID, strings.NewReader(body))
	if patched.Code != http.StatusOK {
		t.Fatal(patched.Body.String())
	}
	session = decodeBody[ChatSession](t, patched.Body.Bytes())
	root := openTestWorkspace(t, session.WorkDirectory)
	child := openTestWorkspace(t, filepath.Join(root.Name(), "nested"))
	chat := &chatInput{server: s, SessionID: session.ID, WorkDirectory: root.Name(), WorkPermission: workWorkspaceWrite}
	run := func(ctx context.Context, command string) error {
		t.Helper()
		_, err := chat.runWorkspaceShell(ctx, root, workWorkspaceWrite, json.RawMessage(jsonText(map[string]string{"command": command})))
		return err
	}
	checkReleased := func() {
		t.Helper()
		if !s.reserveShell(child) {
			t.Fatal("command retained the parent reservation")
		}
		defer s.releaseShell(child)
		if err := run(t.Context(), "echo wrong > nested/marker"); err == nil || !strings.Contains(err.Error(), "工作区正忙") {
			t.Fatal("overlapping command not rejected", err)
		}
		if _, err := child.Stat("marker"); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("rejected command wrote to child", err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := run(ctx, "echo wrong > nested/marker"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	checkReleased()
	if err := run(t.Context(), "exit 7"); err == nil || !strings.Contains(err.Error(), "执行失败") {
		t.Fatal("expected a command failure", err)
	}
	checkReleased()
	if err := run(t.Context(), shellWriteFixture("nested/marker", "done")); err != nil {
		t.Fatal(err)
	}
	if data, err := child.ReadFile("marker"); err != nil || strings.TrimSpace(string(data)) != "done" {
		t.Fatal("released command failed to write", string(data), err)
	}
}
