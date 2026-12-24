package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkPermissionFileBoundary(t *testing.T) {
	directory := t.TempDir()
	root, err := openScopedWorkspace(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	run := func(permission, tool, args string) (any, error) {
		chat := &chatInput{WorkPermission: permission}
		return chat.runScopedWorkspaceTool(t.Context(), root, false, tool, json.RawMessage(args))
	}
	if _, err := run(workReadOnly, "workspace_write", `{"path":"refused.txt","content":"blocked"}`); err == nil {
		t.Fatal("read-only permission accepted a write")
	}
	if _, err := os.Stat(filepath.Join(directory, "refused.txt")); !os.IsNotExist(err) {
		t.Fatal("read-only tool touched a file", err)
	}
	if _, err := run(workWorkspaceWrite, "workspace_write", `{"path":"notes/résumé.txt","content":"先读原文"}`); err != nil {
		t.Fatal(err)
	}
	if _, err := run(workWorkspaceWrite, "workspace_edit", `{"path":"notes/résumé.txt","oldText":"原文","newText":"论文"}`); err != nil {
		t.Fatal(err)
	}
	out, err := run(workReadOnly, "workspace_read", `{"path":"notes/résumé.txt"}`)
	if err != nil || out.(map[string]any)["content"] != "先读论文" {
		t.Fatal(out, err)
	}
	if _, err := run(workWorkspaceWrite, "workspace_write", `{"path":"../escape.txt","content":"blocked"}`); err == nil {
		t.Fatal("workspace write accepted traversal")
	}

	outside := filepath.Join(t.TempDir(), "original.txt")
	if err := os.WriteFile(outside, []byte("outside"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Run("symlink", func(t *testing.T) {
		if err := os.Symlink(filepath.Dir(outside), filepath.Join(directory, "redirected")); err != nil {
			t.Skipf("cannot create a directory symlink: %v", err)
		}
		if _, err := run(workReadOnly, "workspace_read", `{"path":"redirected/original.txt"}`); err == nil {
			t.Fatal("read escaped through a symlink")
		}
		if _, err := run(workWorkspaceWrite, "workspace_write", `{"path":"redirected/original.txt","content":"changed"}`); err == nil {
			t.Fatal("write escaped through a symlink")
		}
	})
	t.Run("hardlink", func(t *testing.T) {
		if err := os.Link(outside, filepath.Join(directory, "local.txt")); err != nil {
			t.Skipf("cannot create a hard link: %v", err)
		}
		if _, err := run(workWorkspaceWrite, "workspace_write", `{"path":"local.txt","content":"local"}`); err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(outside)
		if err != nil || string(data) != "outside" {
			t.Fatal("write changed an inode outside the workspace", err)
		}
	})
}

func TestWorkPermissionPersistsAndInvalidatesRun(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	path := "/api/documents/doc/chat-sessions/" + session.ID
	workspace := t.TempDir()
	if out := request(t, s, "PATCH", path, strings.NewReader(jsonText(map[string]string{"mode": "work", "workDirectory": workspace, "workPermission": workWorkspaceWrite}))); out.Code != http.StatusOK {
		t.Fatal(out.Code, out.Body.String())
	}
	run := chatRunRecord{ChatRun: ChatRun{ID: "work-run", SessionID: session.ID, Status: "failed"}, Checkpoint: &piCheckpoint{CanContinue: true}}
	if _, err := s.Store.DB.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", run.ID, session.ID, jsonText(run)); err != nil {
		t.Fatal(err)
	}
	if out := request(t, s, "PATCH", path, strings.NewReader(`{"workPermission":"read-only"}`)); out.Code != http.StatusOK {
		t.Fatal(out.Code, out.Body.String())
	}
	saved, err := s.Store.chatSession("doc", session.ID)
	workspace, resolveErr := filepath.EvalSymlinks(workspace)
	if err != nil || resolveErr != nil || saved.WorkDirectory != workspace || saved.WorkPermission != workReadOnly {
		t.Fatal(saved, err, resolveErr)
	}
	latest, err := s.Store.latestChatRun(session.ID)
	if err != nil || latest.Resumable {
		t.Fatal(latest, err)
	}
	for _, body := range []string{`{"mode":"chat"}`, jsonText(map[string]string{"mode": "work", "workDirectory": workspace})} {
		if out := request(t, s, "PATCH", path, strings.NewReader(body)); out.Code != http.StatusOK {
			t.Fatal(out.Code, out.Body.String())
		}
	}
	saved, err = s.Store.chatSession("doc", session.ID)
	if err != nil || saved.WorkPermission != workReadOnly {
		t.Fatal(saved, err)
	}
}

func TestReadOnlyWorkAdvertisesOnlyScopedFileTools(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Tools []struct {
				Function struct{ Name string }
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		present := map[string]bool{}
		for _, tool := range payload.Tools {
			present[tool.Function.Name] = true
		}
		if !present["workspace_read"] || !present["library_read"] {
			t.Error("read-only Work omitted reading tools")
		}
		for _, name := range []string{"workspace_write", "workspace_edit", "bash", "powershell", "codemode", "library_import", "library_import_paper"} {
			if present[name] {
				t.Errorf("read-only Work exposed %s", name)
			}
		}
		writeConversationReply(w, "read-only ready", "")
	}))
	defer upstream.Close()

	chat := &chatInput{server: s, SessionID: session.ID, DocumentID: "doc", Question: "Inspect this workspace", WorkDirectory: t.TempDir()}
	generate := func() (GenerateResult, error) {
		return streamPiChat(t.Context(), APIConnection{URL: upstream.URL, Key: "test"}, completionRequest{Model: "test", Tools: true}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	}
	if _, err := generate(); err == nil || errorKind(err) != ErrorConfiguration {
		t.Fatalf("Work without a permission was not rejected: %v", err)
	}
	chat.WorkPermission = workReadOnly
	result, err := generate()
	if err != nil || result.Text != "read-only ready" {
		t.Fatal(result, err)
	}
}
