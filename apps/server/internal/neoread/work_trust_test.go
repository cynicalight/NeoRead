package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestWorkTrustDoesNotFollowFoldersOrLegacyPermissions(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	first := registerWorkspaceTest(t, s, t.TempDir())
	second := registerWorkspaceTest(t, s, t.TempDir())
	for _, base := range []string{workspaceDocChatsPath, workspaceGlobalChatsPath} {
		session := createWorkspaceSessionTest(t, s, base, first.ID)
		path := base + "/" + session.ID
		check := func(want string) {
			t.Helper()
			reopened, err := OpenStore(s.Store.Root)
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.DB.Close()
			got, err := reopened.chatSession(session.DocumentID, session.ID)
			if err != nil || got.WorkPermission != want {
				t.Fatalf("%s after reopening: %+v, want %s (%v)", base, got, want, err)
			}
		}
		check(workReadOnly)
		if _, err := s.Store.DB.Exec(`DELETE FROM chat_work_permissions WHERE session_id=?`, session.ID); err != nil {
			t.Fatal(err)
		}
		check(workReadOnly)
		for _, legacy := range []string{workFullAccess, workWorkspaceWrite} {
			if _, err := s.Store.DB.Exec(`INSERT OR REPLACE INTO chat_work_permissions(permission,session_id) VALUES(?,?)`, legacy, session.ID); err != nil {
				t.Fatal(err)
			}
			if legacy == workFullAccess {
				check(workReadOnly)
			} else {
				check(workWorkspaceWrite)
			}
		}
		for _, grant := range []string{workNative, workFullAccess} {
			patch := map[string]string{"workPermission": grant}
			workspaceRequest(t, s, "PATCH", path, jsonText(patch), 409)
			patch["trustedDirectory"] = second.Directory
			workspaceRequest(t, s, "PATCH", path, jsonText(patch), 409)
			patch["trustedDirectory"] = first.Directory
			workspaceRequest(t, s, "PATCH", path, jsonText(patch), 200)
			check(grant)
			for _, target := range []chatWorkspace{second, first} {
				move := map[string]string{"workspaceId": target.ID}
				if session.DocumentID != "" {
					move["mode"] = "work"
				}
				workspaceRequest(t, s, "PATCH", path, jsonText(move), 200)
				check(workReadOnly)
			}
		}
	}
}

func TestWorkTrustPiCatalogAndChatRoundTrip(t *testing.T) {
	piTestRuntime(t)
	localSkillTestHome(t)
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	path := workspaceDocChatsPath + "/" + session.ID
	folder := registerWorkspaceTest(t, s, t.TempDir())
	external := filepath.Join(t.TempDir(), "sample.txt")
	if err := os.WriteFile(external, []byte("external-data"), 0600); err != nil {
		t.Fatal(err)
	}
	shell, cmd := "bash", "printf %s shell-ok > proof.txt"
	if runtime.GOOS == "windows" {
		shell, cmd = "powershell", "Set-Content -NoNewline -Encoding ascii -Path proof.txt -Value shell-ok"
	}
	var step atomic.Int32
	catalogs := make(chan []string, 2)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var input struct {
			Messages []toolCompletionMessage
			Tools    []struct{ Function struct{ Name string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Error(err)
			return
		}
		names := make([]string, 0, len(input.Tools))
		for _, tool := range input.Tools {
			names = append(names, tool.Function.Name)
		}
		slices.Sort(names)
		switch step.Add(1) {
		case 2, 3:
			catalogs <- names
			if step.Load() == 3 {
				writeToolReply(w, shell, jsonText(map[string]string{"command": cmd}))
				return
			}
		case 4:
			writeToolReply(w, "read", jsonText(map[string]string{"path": external}))
			return
		case 5:
			last := input.Messages[len(input.Messages)-1]
			if last.Role != "tool" || !strings.Contains(jsonText(last.Content), "external-data") {
				t.Error("native read missed the test file outside Work")
			}
			writeToolReply(w, "write", jsonText(map[string]string{"path": external, "content": "updated"}))
			return
		case 6:
			http.Error(w, "declined", http.StatusBadRequest)
			return
		default:
			for _, name := range []string{shell, "read", "edit", "write", "codemode"} {
				if slices.Contains(names, name) {
					t.Errorf("unexpected %s without native permission", name)
				}
			}
		}
		writeConversationReply(w, "ok", "")
	}))
	defer model.Close()
	configureDocumentAPI(t, s, model.URL)
	send := func(questionID, want string) chatRunRecord {
		t.Helper()
		body := jsonText(map[string]string{"userMessageId": questionID, "prompt": "Check sample files", "context": "", "provider": "api"})
		response := workspaceRequest(t, s, "POST", path+"/chat", body, 202)
		record := awaitRunTest(t, s, decodeBody[ChatRun](t, response))
		if record.Status != want {
			t.Fatalf("step %d: %s %s, expected %s", step.Load(), record.Status, record.Error, want)
		}
		return record
	}
	send(id(), "completed") // Chat has no folder or native tools.
	workspaceRequest(t, s, "PATCH", path, `{"workPermission":"workspace-native"}`, 400)
	work := jsonText(map[string]string{"mode": "work", "workspaceId": folder.ID})
	workspaceRequest(t, s, "PATCH", path, work, 200)
	grant := func(mode string) {
		t.Helper()
		workspaceRequest(t, s, "PATCH", path, jsonText(map[string]string{"workPermission": mode, "trustedDirectory": folder.Directory}), 200)
	}
	grant(workFullAccess)
	send(id(), "completed")
	grant(workNative)
	question := id()
	failed := send(question, "failed")
	if step.Load() != 6 {
		t.Fatalf("expected the provider failure after all tools; got step %d", step.Load())
	}
	full, native := <-catalogs, <-catalogs
	if !slices.Equal(full, native) {
		t.Fatalf("different catalogs: %v and %v", full, native)
	}
	for _, required := range []string{shell, "read", "write", "edit", "library_import", "library_import_paper"} {
		if !slices.Contains(native, required) {
			t.Errorf("missing %s", required)
		}
	}
	if got, err := os.ReadFile(filepath.Join(folder.Directory, "proof.txt")); err != nil || string(got) != "shell-ok" {
		t.Errorf("shell working directory: %q, %v", got, err)
	}
	if got, err := os.ReadFile(external); err != nil || string(got) != "updated" {
		t.Errorf("external write: %q, %v", got, err)
	}
	workspaceRequest(t, s, "PATCH", path, `{"mode":"chat"}`, 200)
	workspaceRequest(t, s, "POST", path+"/runs/"+failed.ID+"/continue", `{}`, 409)
	send(question, "completed")
	workspaceRequest(t, s, "PATCH", path, work, 200)
	send(id(), "completed")
	if step.Load() != 8 {
		t.Fatalf("expected a Chat retry and read-only Work turn, got %d calls", step.Load())
	}
}
