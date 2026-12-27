package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestReaderHistoryDoesNotGainWorkPermissions(t *testing.T) {
	for _, tc := range []struct{ history, want string }{
		{"fresh", workDefault}, {"transcript", workReadOnly}, {"continuation", workReadOnly},
	} {
		t.Run(tc.history, func(t *testing.T) {
			s, _ := prepareConversationFixture(t)
			switch tc.history {
			case "transcript":
				if err := s.Store.saveMessage(Message{ID: "legacy", DocumentID: "doc", Role: "user", Content: "history"}); err != nil {
					t.Fatal(err)
				}
			case "continuation":
				if err := saveDocumentConversation(t.Context(), s.Store.DB, "doc", "api", documentConversation{ID: "state", ConnectionKey: "key", LastMessageID: "legacy"}); err != nil {
					t.Fatal(err)
				}
			}
			session := decodeBody[[]ChatSession](t, workspaceRequest(t, s, "GET", workspaceDocChatsPath, "", 200))[0]
			if session.WorkDirectory != "" || session.WorkPermission != tc.want || session.WorkExtensions {
				t.Fatal("unexpected initial permission", session)
			}
			path := workspaceDocChatsPath + "/" + session.ID
			workspaceRequest(t, s, "PATCH", path, `{"workPermission":"full-access","trustedDirectory":""}`, 409)
			workspaceRequest(t, s, "PATCH", path, `{"workExtensions":true}`, 409)
			folder := registerWorkspaceTest(t, s, t.TempDir())
			work := jsonText(map[string]string{"workspaceId": folder.ID})
			got := decodeBody[ChatSession](t, workspaceRequest(t, s, "PATCH", path, work, 200))
			if got.WorkDirectory != folder.Directory || got.WorkPermission != tc.want || got.WorkExtensions {
				t.Fatalf("expected %s without extensions: %+v", tc.want, got)
			}
		})
	}
}

func TestWorkTrustDoesNotFollowFoldersOrLegacyPermissions(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	first := registerWorkspaceTest(t, s, t.TempDir())
	second := registerWorkspaceTest(t, s, t.TempDir())
	for _, base := range []string{workspaceDocChatsPath, workspaceGlobalChatsPath} {
		session := createWorkspaceSessionTest(t, s, base, first.ID)
		path := base + "/" + session.ID
		check := func(want string, extensions bool) {
			t.Helper()
			reopened, err := OpenStore(s.Store.Root)
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.DB.Close()
			got, err := reopened.chatSession(session.DocumentID, session.ID)
			if err != nil || got.WorkPermission != want || got.WorkExtensions != extensions {
				t.Fatalf("%s after reopening: %+v, want %s with extensions=%v (%v)", base, got, want, extensions, err)
			}
		}
		check(workDefault, false)
		if _, err := s.Store.DB.Exec(`DELETE FROM chat_work_permissions WHERE session_id=?`, session.ID); err != nil {
			t.Fatal(err)
		}
		check(workReadOnly, false)
		patch := func(body map[string]any, status int) {
			t.Helper()
			workspaceRequest(t, s, "PATCH", path, jsonText(body), status)
		}
		patch(map[string]any{"workPermission": "workspace-native", "trustedDirectory": first.Directory}, 400)
		patch(map[string]any{"workPermission": workDefault}, 200)
		patch(map[string]any{"workExtensions": true, "trustedDirectory": first.Directory}, 409)
		patch(map[string]any{"workPermission": workFullAccess}, 409)
		patch(map[string]any{"workPermission": workFullAccess, "trustedDirectory": second.Directory}, 409)
		check(workDefault, false)
		grant := map[string]any{"workPermission": workFullAccess, "trustedDirectory": first.Directory}
		patch(grant, 200)
		patch(map[string]any{"workExtensions": true}, 409)
		patch(map[string]any{"workExtensions": true, "trustedDirectory": second.Directory}, 409)
		check(workFullAccess, false)
		enable := map[string]any{"workExtensions": true, "trustedDirectory": first.Directory}
		s.chatReservations = map[string]bool{session.ID: true}
		patch(enable, 409)
		delete(s.chatReservations, session.ID)
		patch(enable, 200)
		check(workFullAccess, true)
		runID := id()
		if _, err := s.Store.DB.Exec(`INSERT INTO chat_runs VALUES(?,?,'{"status":"failed","piCheckpoint":{"canContinue":true},"resumable":true}')`, runID, session.ID); err != nil {
			t.Fatal(err)
		}
		patch(map[string]any{"workExtensions": false}, 200)
		check(workFullAccess, false)
		var cleared bool
		if err := s.Store.DB.QueryRow(`SELECT json_type(body,'$.piCheckpoint') IS NULL AND json_type(body,'$.resumable') IS NULL FROM chat_runs WHERE id=?`, runID).Scan(&cleared); err != nil || !cleared {
			t.Fatal("disabling extensions kept a resumable checkpoint", err)
		}
		patch(enable, 200)
		patch(map[string]any{"workPermission": workDefault}, 200)
		check(workDefault, false)
		patch(grant, 200)
		check(workFullAccess, false)
		patch(enable, 200)
		for _, target := range []chatWorkspace{second, first} {
			patch(map[string]any{"workspaceId": target.ID}, 200)
			check(workReadOnly, false)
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
	const shell, cmd = "bash", "printf %s shell-ok > proof.txt"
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
			if !slices.Contains(names, "read") {
				t.Errorf("read-only session omitted scoped file reads: %v", names)
			}
			for _, name := range []string{shell, "powershell", "edit", "write", "codemode"} {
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
	workspaceRequest(t, s, "PATCH", path, `{"workPermission":"read-only"}`, 200)
	send(id(), "completed")
	work := jsonText(map[string]string{"workspaceId": folder.ID})
	workspaceRequest(t, s, "PATCH", path, jsonText(map[string]string{"workspaceId": folder.ID, "workPermission": workDefault}), 200)
	send(id(), "completed") // Default exposes the same tools but asks before risky use.
	workspaceRequest(t, s, "PATCH", path, jsonText(map[string]string{"workPermission": workFullAccess, "trustedDirectory": folder.Directory}), 200)
	question := id()
	failed := send(question, "failed")
	if step.Load() != 6 {
		t.Fatalf("expected the provider failure after all tools; got step %d", step.Load())
	}
	defaults, full := <-catalogs, <-catalogs
	if !slices.Equal(defaults, full) {
		t.Fatalf("different catalogs: %v and %v", defaults, full)
	}
	for _, required := range []string{shell, "read", "write", "edit", "library_import", "library_import_paper"} {
		if !slices.Contains(full, required) {
			t.Errorf("missing %s", required)
		}
	}
	if got, err := os.ReadFile(filepath.Join(folder.Directory, "proof.txt")); err != nil || string(got) != "shell-ok" {
		t.Errorf("shell working directory: %q, %v", got, err)
	}
	if got, err := os.ReadFile(external); err != nil || string(got) != "updated" {
		t.Errorf("external write: %q, %v", got, err)
	}
	other := registerWorkspaceTest(t, s, t.TempDir())
	workspaceRequest(t, s, "PATCH", path, jsonText(map[string]string{"workspaceId": other.ID}), 200)
	workspaceRequest(t, s, "POST", path+"/runs/"+failed.ID+"/continue", `{}`, 409)
	send(question, "completed")
	workspaceRequest(t, s, "PATCH", path, work, 200)
	send(id(), "completed")
	if step.Load() != 8 {
		t.Fatalf("expected a read-only retry and a turn after moving back, got %d calls", step.Load())
	}
}
