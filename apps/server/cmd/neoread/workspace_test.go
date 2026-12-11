package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fakeWorkspaceReader(t *testing.T) *[]string {
	t.Helper()
	calls := []string{}
	workspaces := []chatWorkspace{
		{ID: "ws-obsidian", Directory: "/vault/paper", Name: "Obsidian · paper", IsDefault: true},
		{ID: "ws-extra", Directory: "/tmp/project", Name: "project", IsDefault: false},
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret" {
			w.WriteHeader(401)
			return
		}
		calls = append(calls, r.Method+" "+r.URL.Path)
		reply := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/chat-workspaces":
			reply(workspaces)
		case r.Method == "POST" && r.URL.Path == "/api/chat-workspaces":
			var req struct {
				Directory string `json:"directory"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			ws := chatWorkspace{ID: "ws-new", Directory: req.Directory, Name: filepath.Base(req.Directory)}
			workspaces = append(workspaces, ws)
			reply(ws)
		case r.Method == "DELETE" && strings.HasPrefix(r.URL.Path, "/api/chat-workspaces/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/chat-workspaces/")
			if id == "missing" {
				w.WriteHeader(404)
				reply(map[string]string{"error": "工作区不存在"})
				return
			}
			reply(map[string]bool{"ok": true})
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(server.Close)
	dir := t.TempDir()
	data, _ := json.Marshal(discovery{URL: server.URL, Token: "secret", Version: "test"})
	if err := os.WriteFile(filepath.Join(dir, "server.json"), data, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_DATA", dir)
	return &calls
}

func TestWorkspaceCommand(t *testing.T) {
	calls := fakeWorkspaceReader(t)

	// Default action is list.
	out, err := runCLI(t, "workspace")
	if err != nil {
		t.Fatalf("workspace list: %v", err)
	}
	if !strings.Contains(out, "ws-obsidian") || !strings.Contains(out, "[默认]") || !strings.Contains(out, "/vault/paper") {
		t.Fatalf("unexpected workspace output: %s", out)
	}

	// JSON output for list.
	outJSON, err := runCLI(t, "workspace", "list", "--json")
	if err != nil {
		t.Fatalf("workspace list --json: %v", err)
	}
	var listed []chatWorkspace
	if err := json.Unmarshal([]byte(outJSON), &listed); err != nil || len(listed) != 2 || !listed[0].IsDefault {
		t.Fatalf("unexpected workspace list JSON: %s (%v)", outJSON, err)
	}

	// Add workspace (resolves absolute path).
	newDir := t.TempDir()
	addOut, err := runCLI(t, "workspace", "add", newDir, "--json")
	if err != nil {
		t.Fatalf("workspace add: %v", err)
	}
	var added chatWorkspace
	if err := json.Unmarshal([]byte(addOut), &added); err != nil || added.ID != "ws-new" || added.Directory != newDir {
		t.Fatalf("unexpected workspace add JSON: %s (%v)", addOut, err)
	}

	// Remove workspace.
	rmOut, err := runCLI(t, "workspace", "remove", "ws-extra")
	if err != nil || !strings.Contains(rmOut, "ws-extra") {
		t.Fatalf("workspace remove: %v %q", err, rmOut)
	}

	// Missing workspace returns error.
	if _, err := runCLI(t, "workspace", "remove", "missing"); err == nil {
		t.Fatal("expected error removing missing workspace")
	}

	// Usage errors return exit code 2.
	for _, args := range [][]string{
		{"workspace", "add"},
		{"workspace", "remove"},
		{"workspace", "unknown"},
	} {
		if _, err := runCLI(t, args...); exitCode(err) != 2 {
			t.Fatalf("args %v: got exit %d (%v), want 2", args, exitCode(err), err)
		}
	}

	if len(*calls) < 4 {
		t.Fatalf("expected >=4 API calls, got %v", *calls)
	}
}
