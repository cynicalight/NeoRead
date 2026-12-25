package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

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
		if !present["read"] || !present["library_read"] {
			t.Error("read-only Work omitted reading tools")
		}
		for _, name := range []string{"write", "edit", "bash", "powershell", "codemode", "library_import", "library_import_paper"} {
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
