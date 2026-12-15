package neoread

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestScopedToolsRefuseLibrary(t *testing.T) {
	s := testServer(t)
	root, err := openScopedWorkspace(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	chat := &chatInput{server: s, WorkDirectory: s.Store.Root, WorkPermission: workWorkspaceWrite}
	result, err := chat.callScopedWorkspaceTool(t.Context(), root, workWorkspaceWrite, "workspace_write", json.RawMessage(`{"path":"forbidden","content":"wrong"}`), "blocked")
	if err != nil || !strings.Contains(jsonText(result), "受保护目录") {
		t.Fatal(result, err)
	}
	if _, err := root.Stat("forbidden"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("wrote into library", err)
	}
}

func TestWorkspaceShellBridge(t *testing.T) {
	if os.Getenv("NEOREAD_TEST_SANDBOX") != "1" {
		t.Skip("requires native sandbox")
	}
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	patch := func(dir, permission string) ChatSession {
		t.Helper()
		body := jsonText(map[string]string{"mode": "work", "workDirectory": dir, "workPermission": permission})
		out := request(t, s, "PATCH", "/api/documents/doc/chat-sessions/"+session.ID, strings.NewReader(body))
		var saved ChatSession
		if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &saved) != nil {
			t.Fatal(out.Code, out.Body.String())
		}
		return saved
	}
	saved := patch(t.TempDir(), workWorkspaceWrite)
	chat := &chatInput{server: s, SessionID: session.ID, DocumentID: "doc", Question: "Run the requested script", WorkDirectory: saved.WorkDirectory, WorkPermission: saved.WorkPermission}
	root, err := openScopedWorkspace(saved.WorkDirectory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Tools    []struct{ Function struct{ Name string } }
			Messages []json.RawMessage
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			return
		}
		present := make(map[string]bool)
		for _, tool := range payload.Tools {
			present[tool.Function.Name] = true
		}
		if !present["workspace_shell"] || !present["workspace_read"] || !present["workspace_write"] || present["bash"] || present["powershell"] || present["codemode"] {
			t.Errorf("unexpected catalog: %v", present)
		}
		calls++
		if calls == 1 {
			writeToolReply(w, "workspace_shell", jsonText(map[string]string{"command": shellWriteFixture("result.txt", "saved") + "; echo sandbox-ok"}))
			return
		}
		last := string(payload.Messages[len(payload.Messages)-1])
		if !strings.Contains(last, "sandbox-ok") || !strings.Contains(last, "exitCode") {
			t.Errorf("missing tool result: %s", last)
		}
		writeConversationReply(w, "ready", "")
	}))
	defer upstream.Close()
	result, err := streamPiChat(t.Context(), APIConnection{URL: upstream.URL, Key: "test"}, completionRequest{Model: "test", Tools: true}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	content, readErr := root.ReadFile("result.txt")
	if err != nil || result.Text != "ready" || calls != 2 || readErr != nil || strings.TrimSpace(string(content)) != "saved" {
		t.Fatalf("bridge: %v %v calls=%d content=%q %v", result, err, calls, content, readErr)
	}
	refuse := func(args string) {
		t.Helper()
		if _, err := chat.runWorkspaceShell(t.Context(), root, workWorkspaceWrite, json.RawMessage(args)); err == nil {
			t.Fatal("unexpected permission")
		}
		if _, err := root.Stat("forbidden"); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("command executed", err)
		}
	}
	const command = `{"command":"echo wrong > forbidden"}`
	refuse(`{"command":"echo wrong > forbidden","cwd":".."}`)
	refuse(`{"command":"echo wrong > forbidden","timeout":121}`)
	chat.AutomationID = "automation"
	refuse(command)
	chat.AutomationID = ""
	patch(saved.WorkDirectory, workReadOnly)
	refuse(command)
	patch(t.TempDir(), workWorkspaceWrite)
	refuse(command)
}
