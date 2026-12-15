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
		return runScopedWorkspaceTool(t.Context(), root, permission, tool, json.RawMessage(args))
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
	if out := request(t, s, "PATCH", path, strings.NewReader(jsonText(map[string]string{"mode": "work", "workDirectory": workspace}))); out.Code != http.StatusOK {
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

func TestPiPaperImportFallbackTracksActiveTools(t *testing.T) {
	piTestRuntime(t)
	home := localSkillTestHome(t)
	writeLocalSkillTestFile(t, filepath.Join(home, ".agents", "skills", "paper-acquisition", skillFilename), "---\nname: paper-acquisition\ndescription: USER_OVERRIDE\n---\nDO_NOT_AUTOLOAD")
	for _, tc := range []struct {
		name, permission, hide string
		web, wantDownload      bool
	}{
		{"full", workFullAccess, "", true, true},
		{"read only after full", workReadOnly, "", true, false},
		{"workspace write", workWorkspaceWrite, "", true, false},
		{"no workspace", "", "", false, false},
		{"shell disabled", workFullAccess, "bash powershell", true, false},
		{"local import disabled", workFullAccess, "library_import", false, false},
		{"full without search", workFullAccess, "", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			chat := &chatInput{server: s, SessionID: id(), WorkPermission: tc.permission, WebSearch: tc.web, Question: "Import a paper"}
			if tc.permission != "" {
				chat.WorkDirectory = t.TempDir()
			}
			if tc.hide != "" {
				dir := filepath.Join(chat.WorkDirectory, ".pi", "extensions")
				if err := os.MkdirAll(dir, 0700); err != nil {
					t.Fatal(err)
				}
				code := `export default (pi) => {
  const hidden = ` + jsonText(strings.Fields(tc.hide)) + `;
  pi.on("session_start", () => pi.setActiveTools(pi.getActiveTools().filter(name => !hidden.includes(name))));
};`
				if err := os.WriteFile(filepath.Join(dir, "scope.ts"), []byte(code), 0600); err != nil {
					t.Fatal(err)
				}
			}
			scholarFixture(t, s)
			calls := 0
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var payload struct {
					Messages []toolCompletionMessage
					Tools    []struct {
						Function struct{ Name, Description string }
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					t.Error(err)
				}
				tools := map[string]string{}
				for _, tool := range payload.Tools {
					tools[tool.Function.Name] = tool.Function.Description
				}
				calls++
				messages := jsonText(payload.Messages)
				if strings.Contains(messages, "USER_OVERRIDE") || strings.Contains(messages, "DO_NOT_AUTOLOAD") {
					t.Error("automatic acquisition selected the same-name user skill")
				}
				if calls == 1 {
					if tools["library_paper_guide"] == "" || !strings.Contains(tools["library_import_paper"], "library_paper_guide") || strings.Contains(messages, "/abs/") || strings.Contains(jsonText(payload.Tools), "512 MiB") {
						t.Error("missing guide entry or workflow loaded before invocation")
					}
					if tc.permission == workWorkspaceWrite {
						writeToolReply(w, "library_paper_guide", "{}")
						return
					}
					writeToolReply(w, "library_import_paper", jsonText(map[string]string{"ref": s.scholar.Crossref + "missing"}))
					return
				}
				if strings.Count(messages, "/abs/") != 1 || !strings.Contains(messages, "机构库") || !strings.Contains(messages, "existing") {
					t.Errorf("expected one workflow after host receipt: %s", messages)
				}
				if tc.permission == workWorkspaceWrite && calls == 2 {
					writeToolReply(w, "library_import_paper", jsonText(map[string]string{"ref": s.scholar.Crossref + "missing"}))
					return
				}
				if !strings.Contains(messages, "resolve_paper") || strings.Contains(messages, "本轮可用的联网工具：web_search、web_fetch") != tc.web {
					t.Error("retrieval failure or authorized web guidance missing")
				}
				hasShell := tools["bash"] != "" || tools["powershell"] != ""
				write := tc.permission == workWorkspaceWrite
				if (tools["workspace_curl"] != "") != write || strings.Contains(messages, "调用 workspace_curl") != write || write && (hasShell || tools["library_import"] == "") {
					t.Error("wrong controlled download tools or permission-specific skill")
				}
				if (hasShell && tools["library_import"] != "") != tc.wantDownload || strings.Contains(messages, "curl.exe") != tc.wantDownload {
					t.Errorf("download guidance disagrees with active tools: shell=%t local=%t", hasShell, tools["library_import"] != "")
				}
				if tc.permission == workReadOnly && calls == 2 {
					writeToolReply(w, "bash", `{"command":"touch forbidden"}`)
					return
				}
				if tc.permission == workReadOnly || tc.permission == workWorkspaceWrite {
					if calls == 3 {
						writeToolReply(w, "library_import_paper", `{"ref":"1706.03762"}`)
						return
					}
					if !strings.Contains(messages, "imported") || !strings.Contains(messages, "Attention Is All You Need") {
						t.Error("alternative was not imported")
					}
				}
				writeConversationReply(w, "inspected", "")
			}))
			defer upstream.Close()
			chat.WebAPI = APIConnection{URL: upstream.URL, Key: "fixture"}
			result, err := streamPiChat(t.Context(), chat.WebAPI, completionRequest{Model: "test", Tools: true}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
			if err != nil || result.Text != "inspected" {
				t.Fatal(result.Text, err)
			}
			if tc.permission == workReadOnly || tc.permission == workWorkspaceWrite {
				docs, err := s.Store.Documents()
				if err != nil || len(docs) != 1 || docs[0].Library != "papers" || calls != 4 {
					t.Fatalf("restricted fallback: calls=%d docs=%d err=%v", calls, len(docs), err)
				}
				if _, err := os.Stat(filepath.Join(chat.WorkDirectory, "forbidden")); !os.IsNotExist(err) {
					t.Fatal("restricted workspace ran a shell command")
				}
			}
		})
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
		for _, name := range []string{"workspace_write", "workspace_edit", "workspace_curl", "bash", "powershell", "codemode", "library_import", "library_import_paper", "library_paper_guide"} {
			if present[name] {
				t.Errorf("read-only Work exposed %s", name)
			}
		}
		writeConversationReply(w, "read-only ready", "")
	}))
	defer upstream.Close()

	result, err := streamPiChat(t.Context(), APIConnection{URL: upstream.URL, Key: "test"}, completionRequest{Model: "test", Tools: true}, AIInput{
		Prompt: "Inspect this workspace",
		Chat:   &chatInput{server: s, SessionID: session.ID, DocumentID: "doc", Question: "Inspect this workspace", WorkDirectory: t.TempDir(), WorkPermission: workReadOnly},
	}, nil)
	if err != nil || result.Text != "read-only ready" {
		t.Fatal(result, err)
	}
}
