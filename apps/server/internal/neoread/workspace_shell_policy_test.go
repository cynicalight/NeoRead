package neoread

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func shellWriteFixture(path, value string) string {
	if runtime.GOOS == "windows" {
		return fmt.Sprintf(`Set-Content -Encoding Ascii -LiteralPath '%s' -Value '%s'`, path, value)
	}
	return fmt.Sprintf(`echo '%s' > '%s'`, value, path)
}

func TestWorkspaceShellPolicies(t *testing.T) {
	if os.Getenv("NEOREAD_TEST_SANDBOX") != "1" {
		t.Skip("requires native sandbox")
	}
	piTestRuntime(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	s := testServer(t)
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "host.txt")
	if err := os.WriteFile(filepath.Join(dir, "note.txt"), []byte("workspace-sample"), 0600); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "network-sample") }))
	defer server.Close()
	for _, mode := range []string{workReadOnly, workWorkspaceWrite, workFullAccess, "automation"} {
		t.Run(mode, func(t *testing.T) {
			permission := mode
			if mode == "automation" {
				permission = workReadOnly
			}
			created := request(t, s, "POST", "/api/chat-sessions", strings.NewReader(`{"provider":"api"}`))
			if created.Code != 201 {
				t.Fatal(created.Code, created.Body.String())
			}
			session := decodeBody[ChatSession](t, created.Body.Bytes())
			patch := request(t, s, "PATCH", "/api/chat-sessions/"+session.ID, strings.NewReader(jsonText(map[string]string{"workPermission": permission, "workDirectory": dir})))
			if patch.Code != 200 {
				t.Fatal(patch.Code, patch.Body.String())
			}
			saved := decodeBody[ChatSession](t, patch.Body.Bytes())
			chat := &chatInput{server: s, SessionID: saved.ID, WorkDirectory: saved.WorkDirectory, WorkPermission: saved.WorkPermission, Question: "Run the requested fixture"}
			if mode == "automation" {
				chat.AutomationID = "job"
			}
			calls := 0
			model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var payload struct {
					Tools    []struct{ Function struct{ Name string } }
					Messages []json.RawMessage
				}
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Error(err)
					return
				}
				present := map[string]bool{}
				for _, tool := range payload.Tools {
					present[tool.Function.Name] = true
				}
				native := present["bash"] || present["powershell"]
				if native != (mode == workFullAccess) || present["workspace_shell"] != (mode == workWorkspaceWrite || mode == workReadOnly) || present["workspace_write"] != (mode == workWorkspaceWrite) {
					t.Errorf("wrong permissions: %v", present)
				}
				calls++
				if mode != "automation" && calls == 1 {
					tool, command := "workspace_shell", "cat note.txt"
					if mode == workWorkspaceWrite {
						command = shellWriteFixture("created.txt", "workspace-sample") + "; cat created.txt"
					}
					if mode == workFullAccess {
						tool = "bash"
						curl := "curl"
						if runtime.GOOS == "windows" {
							tool = "powershell"
							curl = "curl.exe"
						}
						command = shellWriteFixture(outside, "host-sample") + "; " + curl + " -qfsS --max-time 5 --noproxy '*' " + server.URL
					}
					writeToolReply(w, tool, jsonText(map[string]string{"command": command}))
					return
				}
				if mode != "automation" {
					want := "workspace-sample"
					if mode == workFullAccess {
						want = "network-sample"
					}
					if !strings.Contains(string(payload.Messages[len(payload.Messages)-1]), want) {
						t.Error("missing live tool output", string(payload.Messages[len(payload.Messages)-1]))
					}
				}
				writeConversationReply(w, "ready", "")
			}))
			defer model.Close()
			result, err := streamPiChat(t.Context(), APIConnection{URL: model.URL, Key: "fixture"}, completionRequest{Model: "test", Tools: true}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
			if err != nil || result.Text != "ready" {
				t.Fatal(result, err)
			}
			if mode == workFullAccess {
				if data, err := os.ReadFile(outside); err != nil || strings.TrimSpace(string(data)) != "host-sample" {
					t.Fatal("full access failed", err)
				}
			}
		})
	}
}
