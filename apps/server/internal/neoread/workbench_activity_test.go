package neoread

import "testing"

func TestWorkbenchActivityLifecycle(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	first := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	second := createWorkspaceSessionTest(t, s, workspaceDocChatsPath, workspace.ID)
	const path = "/api/workbench/activity"
	list := func() []workbenchActivity {
		t.Helper()
		return decodeBody[[]workbenchActivity](t, workspaceRequest(t, s, "GET", path, "", 200))
	}
	insert := func(session, run, status string) {
		t.Helper()
		record := ChatRun{ID: run, SessionID: session, UserMessageID: "q-" + run, Status: status, StartedAt: now()}
		if _, err := s.Store.DB.Exec(`INSERT INTO chat_runs VALUES(?,?,?)`, run, session, jsonText(record)); err != nil {
			t.Fatal(err)
		}
	}
	settle := func(run, status string) {
		t.Helper()
		if _, err := s.Store.DB.Exec(`UPDATE chat_runs SET body=json_set(body,'$.status',?) WHERE id=?`, status, run); err != nil {
			t.Fatal(err)
		}
	}
	insert(first.ID, "old", "completed")
	insert(first.ID, "a", "running")
	insert(second.ID, "b", "running")
	workspaceRequest(t, s, "DELETE", path+"/a", "", 204)
	if got := list(); len(got) != 2 || got[0].Workspace != workspace.Name || got[1].Completed || got[1].QuestionID != "q-a" {
		t.Fatalf("running across workspaces: %+v", got)
	}
	settle("a", "completed")
	if got := list(); len(got) != 2 || got[0].Completed || !got[1].Completed {
		t.Fatalf("mixed: %+v", got)
	}
	settle("b", "completed")
	insert(first.ID, "c", "running")
	settle("c", "interrupted")
	settle("c", "running")
	settle("c", "completed")
	workspaceRequest(t, s, "DELETE", path+"/a", "", 204)
	if got := list(); len(got) != 2 || got[0].RunID != "c" || got[1].RunID != "b" || !got[0].Completed || !got[1].Completed {
		t.Fatalf("viewing one turn cleared another: %+v", got)
	}
	for _, status := range []string{"cancelled", "failed", "interrupted"} {
		insert(first.ID, status, "running")
		settle(status, status)
	}
	workspaceRequest(t, s, "DELETE", workspaceGlobalChatsPath+"/"+second.ID, "", 200)
	if got := list(); len(got) != 1 || got[0].RunID != "c" {
		t.Fatalf("unexpected deleted or unsuccessful task: %+v", got)
	}
	assertChatMigrationValue(t, s.Store.DB, `SELECT count(*) FROM workbench_activity WHERE run_id='b'`, "0")
	workspaceRequest(t, s, "DELETE", path+"/c", "", 204)
	if got := list(); len(got) != 0 {
		t.Fatalf("not idle: %+v", got)
	}
}
