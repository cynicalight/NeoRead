package neoread

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestWorkbenchFolderToolsRequireApproval(t *testing.T) {
	piTestRuntime(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	s := testServer(t)
	if _, err := s.Store.DB.Exec(`INSERT INTO settings(key,value) VALUES('preferences:library','{"papers":{"categories":["Research","Research/Methods","empty"]}}');
		INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,folders) VALUES('doc','pdf','Example paper','',0,'t','t','papers','["Research/Methods"]')`); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		body := string(raw)
		switch calls.Add(1) {
		case 1:
			if !strings.Contains(body, `"name":"library_folders"`) || !strings.Contains(body, `"name":"library_plan_folder_changes"`) || !strings.Contains(body, `"name":"library_plan_deletions"`) {
				t.Error("folder tools were not offered to the interactive Workbench")
			}
			writeToolReply(w, libraryFoldersToolName, `{"library":"papers"}`)
		case 2:
			if !strings.Contains(body, `\"path\":\"empty\"`) || !strings.Contains(body, `\"documentCount\":0`) {
				t.Error("the Agent did not receive the empty folder")
			}
			writeToolReply(w, libraryFolderPlanToolName, `{"library":"papers","create":["superseded"]}`)
		case 3:
			writeToolReply(w, libraryFolderPlanToolName, `{"library":"papers","create":["biology"],"assignments":[{"documentId":"doc","to":"biology"}]}`)
		case 4:
			if !strings.Contains(body, "pending_approval") {
				t.Error("the Agent did not receive the pending approval result")
			}
			writeAPIReply(w, "目录方案等待确认。")
		default:
			t.Error("unexpected model call")
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer provider.Close()
	configureDocumentAPI(t, s, provider.URL)
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	thread := workspaceGlobalChatsPath + "/" + session.ID
	run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", thread+"/chat", `{"provider":"api","prompt":"新建 biology 并归入这篇论文","context":"","libraries":["papers"],"webSearch":false}`, 202))
	if result := awaitRunTest(t, s, run); result.Status != "completed" {
		t.Fatalf("directory plan did not complete: %+v", result.ChatRun)
	}
	history := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", thread+"/messages", "", 200))
	if len(history) != 2 {
		t.Fatalf("expected question and answer, got %d messages", len(history))
	}
	answer := history[1]
	plan := answer.WorkbenchFolderPlan
	if plan == nil || !slices.Equal(plan.Create, []string{"biology"}) || len(plan.Assignments) != 1 || plan.AppliedAt != "" {
		t.Fatalf("did not save the latest pending plan: %+v", plan)
	}
	assertFolders := func(want ...string) {
		t.Helper()
		d, err := s.Store.Document("doc")
		if err != nil || !slices.Equal(d.Folders, want) {
			t.Fatalf("folders = %v, error = %v, want %v", d.Folders, err, want)
		}
	}
	assertFolders("Research/Methods")
	folders, err := s.Store.listLibraryFolders(t.Context(), "papers", nil)
	if err != nil || slices.ContainsFunc(folders, func(f libraryFolderSummary) bool { return f.Path == "biology" || f.Path == "superseded" }) {
		t.Fatalf("staging wrote to the catalog: %v %v", folders, err)
	}
	fork := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", thread+"/fork", "", 201))
	forkPath := workspaceGlobalChatsPath + "/" + fork.ID
	forked := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", forkPath+"/messages", "", 200))
	if len(forked) != 2 || forked[1].WorkbenchFolderPlan != nil {
		t.Fatal("an executable plan was copied to a fork")
	}
	workspaceRequest(t, s, "POST", forkPath+"/messages/"+forked[1].ID+"/folder-plan/apply", "", 404)
	apply := thread + "/messages/" + answer.ID + "/folder-plan/apply"
	applied := decodeBody[libraryFolderPlan](t, workspaceRequest(t, s, "POST", apply, "", 200))
	if applied.AppliedAt == "" {
		t.Fatal("approval did not mark the plan as applied")
	}
	assertFolders("Research/Methods", "biology")
	updated := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", thread+"/messages", "", 200))
	if len(updated) != 2 || updated[1].WorkbenchFolderPlan == nil || updated[1].WorkbenchFolderPlan.AppliedAt != applied.AppliedAt {
		t.Fatal("reopening the transcript did not restore the applied plan")
	}
}

func TestLibraryFolderToolsEnforceRunScope(t *testing.T) {
	s := testServer(t)
	call := func(chat *chatInput, tool, args, reason string) {
		t.Helper()
		wire, err := chat.callLibraryTool(t.Context(), tool, json.RawMessage(args), id())
		if err != nil || !strings.Contains(string(wire), `"error":"`+reason+`"`) || chat.folderPlan != nil {
			t.Fatalf("disallowed folder action returned %s (%v)", wire, err)
		}
	}
	const plan = `{"library":"papers","create":["biology"]}`
	call(&chatInput{server: s, SessionID: "document", AutomationSession: true, DocumentID: "doc"}, libraryFolderPlanToolName, plan, "tool_not_allowed")
	call(&chatInput{server: s, SessionID: "automation", AutomationID: "job"}, libraryFolderPlanToolName, plan, "tool_not_allowed")
	chat := &chatInput{server: s, SessionID: "books", Libraries: []string{"books"}}
	call(chat, libraryFolderPlanToolName, plan, "library_outside_scope")
	call(chat, libraryFoldersToolName, `{"library":"papers"}`, "library_outside_scope")
	const deletion = `{"library":"papers","deleteFolders":["biology"]}`
	call(&chatInput{server: s, SessionID: "document", AutomationSession: true, DocumentID: "doc"}, libraryDeletionPlanToolName, deletion, "tool_not_allowed")
	call(&chatInput{server: s, SessionID: "automation", AutomationID: "job"}, libraryDeletionPlanToolName, deletion, "tool_not_allowed")
	call(chat, libraryDeletionPlanToolName, deletion, "library_outside_scope")
	manual := &chatInput{server: s, SessionID: "global"}
	wire, err := manual.callLibraryTool(t.Context(), libraryDeletionPlanToolName,
		json.RawMessage(`{"library":"papers","deleteFolders":["biology"],"trashPaperIds":["doc"]}`), id())
	if err != nil || !strings.Contains(string(wire), `"reasonCode":"invalid_deletion_plan"`) || manual.folderPlan != nil {
		t.Fatalf("mixed deletion action returned %s (%v)", wire, err)
	}
}
