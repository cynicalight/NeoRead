package neoread

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestForkWorkbenchChatSessionCopiesCompletedPrefix(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	source := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	path := workspaceGlobalChatsPath + "/" + source.ID
	title := strings.Repeat("会", 80)
	source = decodeBody[ChatSession](t, workspaceRequest(t, s, "PATCH", path,
		jsonText(map[string]any{"title": title, "workPermission": workWorkspaceWrite, "pinned": true, "archived": true}), 200))
	prefix := []Message{
		{ID: "question-1", Role: "user", Content: "先问", Context: "上下文", Libraries: []string{"library"}, WebSearch: true},
		{ID: "answer-1", Role: "assistant", Content: "先答", Reasoning: "推理", WebSources: []WebSource{{ID: "source", Title: "来源", URL: "https://example.org"}}},
		{ID: "question-2", Role: "user", Content: "再问", Attachments: []ImageAttachment{{ID: "figure", Page: 2, Label: "图二"}}},
		{ID: "answer-2", Role: "assistant", Content: "再答", Tools: []ToolActivity{{ID: "tool", Status: "completed"}},
			WorkTimeline:         []WorkTimelinePart{{Kind: "tool", ToolID: "tool"}},
			WorkbenchReportDraft: &workbenchReportDraft{Title: "总结", Content: "报告草稿", Published: true}},
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := s.Store.DB.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	for i := range prefix {
		m := &prefix[i]
		m.SessionID = source.ID
		// Equal timestamps cannot be used to order or cut the transcript.
		m.CreatedAt = "2026-01-01T00:00:00Z"
		var body any = *m
		if m.Role == "assistant" {
			body = workbenchArtifactMessage{Message: *m, Origin: &workbenchArtifactOrigin{AutomationID: "job", ChatRunID: "source-run"}}
		}
		exec(`INSERT INTO messages VALUES(?,NULL,?,?)`, m.ID, jsonText(body), m.CreatedAt)
	}
	pending := Message{ID: "pending", SessionID: source.ID, Role: "user", Content: "还没回答"}
	if err := s.Store.saveMessage(pending); err != nil {
		t.Fatal(err)
	}
	// A later answer from a different session cannot move the boundary.
	other := createWorkspaceSessionTest(t, s, workspaceDocChatsPath, workspace.ID)
	foreign := Message{ID: "foreign", DocumentID: "doc", SessionID: other.ID, Role: "assistant", Content: "别的会话"}
	if err := s.Store.saveMessage(foreign); err != nil {
		t.Fatal(err)
	}
	run := chatRunRecord{ChatRun: ChatRun{ID: "source-run", SessionID: source.ID, Status: "running", UserMessageID: pending.ID}, Checkpoint: &piCheckpoint{CanContinue: true}}
	exec(`INSERT INTO chat_runs VALUES(?,?,?)`, run.ID, source.ID, jsonText(run))
	s.chatRuns = map[string]*chatRun{source.ID: {record: run}}
	exec(`INSERT INTO chat_session_conversations VALUES(?,?,'{}')`, source.ID, source.Provider)
	exec(`INSERT INTO workbench_artifacts VALUES('artifact',?,'answer-2','now',1,'{}','内容','[]','','','')`, source.ID)
	exec(`INSERT INTO workbench_automations(id,body,status,session_id,created_at,updated_at) VALUES('job','{}','paused',?,'now','now')`, source.ID)
	exec(`INSERT INTO workbench_automation_runs(id,automation_id,session_id,status,trigger,scheduled_at) VALUES('job-run','job',?,'completed','manual','now')`, source.ID)

	fork := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", path+"/fork", "", 201))
	if fork.ID == "" || fork.ID == source.ID || fork.DocumentID != "" || fork.Title != strings.Repeat("会", 76)+"（分叉）" ||
		fork.Provider != source.Provider || fork.WorkDirectory != workspace.Directory || fork.WorkPermission != workWorkspaceWrite ||
		fork.Pinned || fork.Archived || fork.Automation || !fork.HasMessages || fork.LatestRun != nil {
		t.Fatalf("unexpected fork metadata: %+v", fork)
	}
	if saved, err := s.Store.chatSession("", fork.ID); err != nil || !reflect.DeepEqual(saved, fork) {
		t.Fatal(saved, err)
	}
	forkPath := workspaceGlobalChatsPath + "/" + fork.ID
	getMessages := func(path string) []Message {
		t.Helper()
		return decodeBody[[]Message](t, workspaceRequest(t, s, "GET", path+"/messages", "", 200))
	}
	copied := getMessages(forkPath)
	if len(copied) != len(prefix) {
		t.Fatalf("fork contains the wrong turn prefix: %+v", copied)
	}
	seen := map[string]bool{pending.ID: true, foreign.ID: true}
	for _, m := range prefix {
		seen[m.ID] = true
	}
	for i, m := range copied {
		if m.ID == "" || seen[m.ID] || m.SessionID != fork.ID {
			t.Fatalf("copied message did not get independent identity: %+v", m)
		}
		seen[m.ID] = true
		want := prefix[i]
		want.ID, want.SessionID = m.ID, fork.ID
		if want.WorkbenchReportDraft != nil {
			draft := *want.WorkbenchReportDraft
			draft.Published = false
			want.WorkbenchReportDraft = &draft
		}
		if !reflect.DeepEqual(m, want) {
			t.Fatalf("message %d differs: got %+v, want %+v", i, m, want)
		}
	}
	var inherited int
	if err := s.Store.DB.QueryRow(`SELECT
		(SELECT count(*) FROM chat_runs WHERE session_id=?1) +
		(SELECT count(*) FROM chat_session_conversations WHERE session_id=?1) +
		(SELECT count(*) FROM workbench_artifacts WHERE session_id=?1) +
		(SELECT count(*) FROM workbench_automations WHERE session_id=?1) +
		(SELECT count(*) FROM workbench_automation_runs WHERE session_id=?1) +
		(SELECT count(*) FROM messages WHERE document_id IS NULL AND json_extract(body,'$.sessionId')=?1
			AND (id<>json_extract(body,'$.id') OR json_type(body,'$.artifactOrigin') IS NOT NULL))`, fork.ID).Scan(&inherited); err != nil || inherited != 0 {
		t.Fatalf("fork retained source execution or provenance: count=%d, err=%v", inherited, err)
	}
	source.Automation = true
	source.HasMessages = true
	if saved, err := s.Store.chatSession("", source.ID); err != nil || !reflect.DeepEqual(saved, source) {
		t.Fatal("fork changed source metadata", saved, err)
	}
	if got := getMessages(path); len(got) != len(prefix)+1 || !reflect.DeepEqual(got[:len(prefix)], prefix) ||
		got[len(prefix)].ID != pending.ID || got[len(prefix)].ChatRun == nil || got[len(prefix)].ChatRun.ID != run.ID {
		t.Fatalf("fork changed source history: %+v", got)
	}
	delete(s.chatRuns, source.ID)
	workspaceRequest(t, s, "PATCH", path, `{"archived":false}`, 200)
	if got := getMessages(forkPath); !reflect.DeepEqual(got, copied) {
		t.Fatalf("fork history depends on the source: %+v", got)
	}
}

func TestForkWorkbenchChatSessionReplaysAppliedSteering(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	source := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	saveMessage := func(role, content string) string {
		t.Helper()
		m := Message{ID: id(), SessionID: source.ID, Role: role, Content: content}
		if err := s.Store.saveMessage(m); err != nil {
			t.Fatal(err)
		}
		return m.ID
	}
	saveRun := func(userID, status string, instructions ...chatRunInstruction) {
		t.Helper()
		run := chatRunRecord{ChatRun: ChatRun{ID: id(), SessionID: source.ID, UserMessageID: userID, Provider: "api", Status: status, Instructions: instructions},
			Checkpoint: &piCheckpoint{CanContinue: true}}
		if _, err := s.Store.DB.Exec(`INSERT INTO chat_runs VALUES(?,?,?)`, run.ID, source.ID, jsonText(run)); err != nil {
			t.Fatal(err)
		}
	}
	instruction := func(text, status string) chatRunInstruction {
		return chatRunInstruction{ID: id(), Text: text, Status: status}
	}
	first := saveMessage("user", "EARLIER QUESTION")
	saveRun(first, "cancelled", instruction("SUPERSEDED WITH NO APPLIED REPLACEMENT", instructionApplied))
	saveRun(first, "completed")
	saveMessage("assistant", "EARLIER ANSWER")
	question := saveMessage("user", "STEERED QUESTION")
	saveRun(question, "cancelled", instruction("SUPERSEDED WITH APPLIED REPLACEMENT", instructionApplied))
	applied := []chatRunInstruction{
		{ID: strings.Repeat("b", 32), Text: "FIRST APPLIED STEERING", Status: instructionApplied, CreatedAt: "2026-01-01T00:00:00Z"},
		{ID: strings.Repeat("a", 32), Text: "SECOND APPLIED STEERING", Status: instructionApplied},
	}
	saveRun(question, "completed", applied[0], instruction("QUEUED STEERING", instructionQueued),
		applied[1], instruction("REJECTED STEERING", instructionNotApplied))
	saveMessage("assistant", "STEERED ANSWER")
	pending := saveMessage("user", "PENDING QUESTION")
	saveRun(pending, "running", instruction("APPLIED AFTER THE FORK BOUNDARY", instructionApplied))

	forkFrom := func(sessionID string) string {
		t.Helper()
		fork := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", workspaceGlobalChatsPath+"/"+sessionID+"/fork", "", 201))
		path := workspaceGlobalChatsPath + "/" + fork.ID
		history := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", path+"/messages", "", 200))
		if len(history) != 4 {
			t.Fatalf("unexpected fork history: %+v", history)
		}
		for i, m := range history {
			var want []chatRunInstruction
			if i == 2 {
				want = applied
			}
			if m.ChatRun != nil || !reflect.DeepEqual(m.AppliedInstructions, want) {
				t.Fatalf("message %d: run=%+v, instructions=%+v, want %+v", i, m.ChatRun, m.AppliedInstructions, want)
			}
		}
		var runs int
		if err := s.Store.DB.QueryRow(`SELECT count(*) FROM chat_runs WHERE session_id=?`, fork.ID).Scan(&runs); err != nil || runs != 0 {
			t.Fatalf("fork contains run records: count=%d, err=%v", runs, err)
		}
		return fork.ID
	}
	repeated := forkFrom(forkFrom(source.ID))

	upstream, calls := fakeAPI(t, func(int, apiCall) string { return "FOLLOW-UP ANSWER" })
	const model = "plain"
	config := AIConfig{Primary: "api", API: APIConnection{URL: upstream.URL + "/v1", Key: "sk-test"},
		Models: map[string]string{"api": model}, APIModels: []string{model}}
	passModels(&config, map[string]bool{model: false})
	key := apiCapabilityKey(model)
	capability := config.Capabilities[key]
	capability.Tools, capability.ToolSchemaVersion = "passed", documentToolSchemaVersion
	config.Capabilities[key] = capability
	if err := s.writeAIConfig(config); err != nil {
		t.Fatal(err)
	}
	run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", workspaceGlobalChatsPath+"/"+repeated+"/chat",
		`{"provider":"api","prompt":"FOLLOW-UP QUESTION","context":""}`, 202))
	if finished := awaitRunTest(t, s, run); finished.Status != "completed" {
		t.Fatalf("follow-up failed: %+v", finished.ChatRun)
	}
	requests := calls()
	if len(requests) != 1 {
		t.Fatalf("expected one model request, got %d", len(requests))
	}
	transcript := jsonText(requests[0].Messages)
	previous := -1
	for _, marker := range []string{"EARLIER QUESTION", "EARLIER ANSWER", "STEERED QUESTION", applied[0].Text, applied[1].Text, "STEERED ANSWER", "FOLLOW-UP QUESTION"} {
		at := strings.Index(transcript, marker)
		if at <= previous || strings.Count(transcript, marker) != 1 {
			t.Fatalf("model input lost, repeated or reordered %q: %s", marker, transcript)
		}
		previous = at
	}
	for _, marker := range []string{"SUPERSEDED", "QUEUED STEERING", "REJECTED STEERING", "PENDING QUESTION", "APPLIED AFTER THE FORK BOUNDARY"} {
		if strings.Contains(transcript, marker) {
			t.Errorf("model input inherited %q", marker)
		}
	}
}

func TestForkWorkbenchChatSessionDoesNotInheritTrust(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	source := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	path := workspaceGlobalChatsPath + "/" + source.ID
	if err := s.Store.saveMessage(Message{ID: "answer", SessionID: source.ID, Role: "assistant", Content: "回答"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec(`DELETE FROM chat_work_permissions WHERE session_id=?`, source.ID); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ mode, want string }{{"", workReadOnly}, {workDefault, workDefault}, {workFullAccess, workReadOnly}} {
		if tc.mode != "" {
			workspaceRequest(t, s, "PATCH", path, jsonText(map[string]any{
				"workPermission": tc.mode, "trustedDirectory": workspace.Directory, "workExtensions": tc.mode == workFullAccess,
			}), 200)
		}
		fork := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", path+"/fork", "", 201))
		if fork.WorkPermission != tc.want || fork.WorkExtensions || fork.WorkDirectory != workspace.Directory {
			t.Fatalf("fork must keep the directory without inherited grants: %+v", fork)
		}
		if saved, err := s.Store.chatSession("", fork.ID); err != nil || !reflect.DeepEqual(saved, fork) {
			t.Fatalf("unexpected saved fork: %+v, %v", saved, err)
		}
	}
}

func TestForkChatSessionCopiesOnlyCompletedAssociations(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at)
		VALUES('later','epub','later','',0,'c','u'),('scope','epub','scope','',0,'c','u'),('removed','epub','removed','',0,'c','u')`); err != nil {
		t.Fatal(err)
	}
	global := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	doc := createSessionTest(t, s)
	refs := []byte(`[{"sourceId":"S1","contentHash":"same"}]`)
	for _, m := range []Message{
		{ID: "pending", SessionID: global.ID, Role: "user", Content: "待回答"},
		{ID: "doc-question", SessionID: doc.ID, DocumentID: "doc", Role: "user", Content: "文档提问"},
		{ID: "doc-answer", SessionID: doc.ID, DocumentID: "doc", Role: "assistant", Content: "文档回答", References: refs},
		{ID: "scope-question", SessionID: doc.ID, DocumentIDs: []string{"scope", "removed"}, Role: "user"},
		{ID: "scope-answer", SessionID: doc.ID, Role: "assistant"},
		{ID: "later-question", SessionID: doc.ID, DocumentID: "later", Role: "user"},
	} {
		if err := s.Store.saveMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Store.DB.Exec(`DELETE FROM documents WHERE id='removed';
		INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at)
		VALUES('removed','epub','reimported','',0,'c','u')`); err != nil {
		t.Fatal(err)
	}
	s.chatRuns = map[string]*chatRun{global.ID: {record: chatRunRecord{ChatRun: ChatRun{Status: "running"}}}}
	sessions := func() []ChatSession {
		return decodeBody[[]ChatSession](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath, "", 200))
	}
	before := sessions()
	workspaceRequest(t, s, "POST", workspaceGlobalChatsPath+"/"+global.ID+"/fork", "", 409)
	workspaceRequest(t, s, "POST", workspaceGlobalChatsPath+"/missing/fork", "", 404)
	workspaceRequest(t, s, "POST", workspaceDocChatsPath+"/"+doc.ID+"/fork", "", 404)
	if got := sessions(); !reflect.DeepEqual(got, before) {
		t.Fatalf("a rejected fork changed the pool: %+v", got)
	}
	fork := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", workspaceGlobalChatsPath+"/"+doc.ID+"/fork", "", 201))
	if fork.DocumentID != "doc" || fork.ID == doc.ID || !slices.Equal(fork.RelatedDocumentIDs, []string{"doc", "scope"}) {
		t.Fatal("fork inherited a pending focus or lost historical associations", fork)
	}
	workspaceRequest(t, s, "DELETE", workspaceGlobalChatsPath+"/"+doc.ID, "", 200)
	messages := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", workspaceDocChatsPath+"/"+fork.ID+"/messages", "", 200))
	if len(messages) != 4 || messages[1].DocumentID != "doc" || string(messages[1].References) != string(refs) ||
		messages[2].DocumentID != "" || !slices.Equal(messages[2].DocumentIDs, []string{"scope", "removed"}) {
		t.Fatal("copied transcript lost focus, reference or scope", messages)
	}
}

func TestForkWorkbenchChatSessionRollsBackAndHonorsCancellation(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	source := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	for _, m := range []Message{
		{ID: "asked", SessionID: source.ID, Role: "user", Content: "问题"},
		{ID: "answered", SessionID: source.ID, Role: "assistant", Content: "回答"},
	} {
		if err := s.Store.saveMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	assertUnchanged := func() {
		t.Helper()
		var sessions, permissions, workspaces, messages int
		err := s.Store.DB.QueryRow(`SELECT (SELECT count(*) FROM chat_sessions), (SELECT count(*) FROM chat_work_permissions),
			(SELECT count(*) FROM chat_workspaces), (SELECT count(*) FROM messages)`).Scan(&sessions, &permissions, &workspaces, &messages)
		if err != nil || sessions != 1 || permissions != 1 || workspaces != 1 || messages != 2 {
			t.Fatalf("fork did not roll back: sessions=%d permissions=%d workspaces=%d messages=%d, err=%v", sessions, permissions, workspaces, messages, err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.Store.forkChatSession(ctx, source.ID); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled fork: %v", err)
	}
	assertUnchanged()

	// Fail on the second copied message, after inserting the session, bindings,
	// and first message. FAIL leaves the partial statement for rollback to undo.
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER reject_fork_answer BEFORE INSERT ON messages
		WHEN json_extract(NEW.body,'$.role')='assistant' BEGIN SELECT RAISE(FAIL,'fork failure'); END`); err != nil {
		t.Fatal(err)
	}
	workspaceRequest(t, s, "POST", workspaceGlobalChatsPath+"/"+source.ID+"/fork", "", 500)
	assertUnchanged()
}
