package neoread

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestWorkbenchSessionSidebarMetadata(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	const global = "/api/chat-sessions"
	const document = "/api/documents/doc/chat-sessions"
	send := func(method, path, body string, status int) []byte {
		t.Helper()
		out := request(t, s, method, path, strings.NewReader(body))
		if out.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, out.Code, status, out.Body)
		}
		return out.Body.Bytes()
	}
	session := decodeBody[ChatSession](t, send("POST", global, `{"provider":"api"}`, 201))
	path := global + "/" + session.ID
	doc := createSessionTest(t, s)
	docPath := document + "/" + doc.ID
	var count int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM chat_session_sidebar").Scan(&count); err != nil || count != 0 || session.Pinned || session.Archived {
		t.Fatal(session, count, err)
	}
	const messageID = "sidebar-test-message"
	question := Message{ID: messageID, SessionID: session.ID, Role: "user", Content: "保留这段对话", CreatedAt: now()}
	if _, err := s.Store.DB.Exec("INSERT INTO messages(id,document_id,body,created_at) VALUES(?,NULL,?,?)", question.ID, jsonText(question), question.CreatedAt); err != nil {
		t.Fatal(err)
	}
	run := chatRunRecord{ChatRun: ChatRun{ID: "sidebar-test-run", SessionID: session.ID, UserMessageID: messageID, Provider: session.Provider, Status: "running"}, Checkpoint: &piCheckpoint{CanContinue: true}}
	if _, err := s.Store.DB.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", run.ID, session.ID, jsonText(run)); err != nil {
		t.Fatal(err)
	}
	active := &chatRun{record: run}
	s.chatRuns = map[string]*chatRun{session.ID: active}
	defer delete(s.chatRuns, session.ID)

	patch := func(body string, pinned, archived bool) {
		t.Helper()
		saved := decodeBody[ChatSession](t, send("PATCH", path, body, 200))
		if saved.Pinned != pinned || saved.Archived != archived || saved.UpdatedAt != session.UpdatedAt ||
			saved.WorkPermission != session.WorkPermission || saved.WorkDirectory != session.WorkDirectory || saved.Provider != session.Provider {
			t.Fatalf("unexpected metadata update: %+v (previous %+v)", saved, session)
		}
	}
	patch(`{"pinned":true,"archived":true}`, true, true)
	send("PATCH", path, `{"archived":false,"workPermission":"full-access"}`, 409)
	send("PATCH", path, `{"pinned":false,"workspaceId":"missing"}`, 409)
	list := decodeBody[[]ChatSession](t, send("GET", global, "", 200))
	if len(list) != 1 || !list[0].Pinned || !list[0].Archived || list[0].UpdatedAt != session.UpdatedAt ||
		list[0].LatestRun == nil || list[0].LatestRun.ID != run.ID || list[0].LatestRun.Status != "running" {
		t.Fatalf("unexpected listed session: %+v", list)
	}
	patch(`{"archived":false}`, true, false)
	restored, err := s.Store.chatSession("", session.ID)
	if err != nil || restored.Archived || !restored.Pinned {
		t.Fatalf("restoring an archived session did not persist: %+v, %v", restored, err)
	}
	patch(`{"archived":true}`, true, true)
	patch(`{"pinned":false}`, false, true)
	var pinned, archived bool
	if err := s.Store.DB.QueryRow("SELECT pinned,archived FROM chat_session_sidebar WHERE session_id=?", session.ID).Scan(&pinned, &archived); err != nil || pinned || !archived {
		t.Fatal(pinned, archived, err)
	}
	if s.chatRuns[session.ID] != active {
		t.Fatal("metadata update replaced the active run")
	}
	record, err := s.Store.readChatRun(session.ID, run.ID)
	if err != nil || record.Status != "running" || record.Checkpoint == nil || !record.Checkpoint.CanContinue {
		t.Fatal(record, err)
	}
	if got := decodeBody[[]Message](t, send("GET", path+"/messages", "", 200)); len(got) != 1 || got[0].ID != messageID || got[0].Content != question.Content {
		t.Fatalf("archiving changed the transcript: %+v", got)
	}

	send("PATCH", docPath, `{"pinned":true,"archived":true}`, 400)
	send("PATCH", global+"/"+doc.ID, `{"pinned":true}`, 404)
	send("PATCH", document+"/"+session.ID, `{"title":"文档会话"}`, 404)
	send("PATCH", docPath, `{"title":"文档会话"}`, 200)
	renamed := false
	for _, listed := range decodeBody[[]map[string]any](t, send("GET", document, "", 200)) {
		if _, ok := listed["pinned"]; ok {
			t.Fatalf("document session exposes sidebar flags: %+v", listed)
		}
		if _, ok := listed["archived"]; ok {
			t.Fatalf("document session exposes sidebar flags: %+v", listed)
		}
		if listed["id"] == doc.ID {
			renamed = listed["title"] == "文档会话"
		}
	}
	if !renamed {
		t.Fatal("document rename did not persist")
	}
	delete(s.chatRuns, session.ID)
	send("PATCH", path, `{"title":"重命名","pinned":true}`, 200)
	saved, err := s.Store.chatSession("", session.ID)
	if err != nil || saved.Title != "重命名" || !saved.Pinned || !saved.Archived {
		t.Fatalf("mixed session and metadata update did not persist: %+v, %v", saved, err)
	}
	send("DELETE", path, "", 405)
	if got := decodeBody[[]Message](t, send("GET", path+"/messages", "", 200)); len(got) != 1 || got[0].ID != messageID || got[0].Content != question.Content {
		t.Fatalf("unsupported deletion changed the transcript: %+v", got)
	}
}

func TestWorkbenchChatSessionsShareManagedRuntime(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	var calls, probes atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		if strings.Contains(string(raw), "Call neoread_probe once") {
			var payload struct {
				Messages []toolCompletionMessage `json:"messages"`
			}
			if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Messages) == 0 {
				t.Errorf("invalid tool probe request: %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			last := payload.Messages[len(payload.Messages)-1]
			if nonce, ok := last.Content.(string); last.Role == "tool" && ok {
				writeConversationReply(w, nonce, "")
				return
			}
			probes.Add(1)
			writeToolReply(w, "neoread_probe", `{}`)
			return
		}
		if strings.Contains(string(raw), `"name":"web_search"`) || strings.Contains(string(raw), `"name":"web_fetch"`) {
			t.Error("web tools were offered while web search was disabled")
		}
		switch calls.Add(1) {
		case 1:
			if !strings.Contains(string(raw), `"library_status"`) || strings.Contains(string(raw), `"read_passage"`) {
				t.Error("workbench must offer library tools without current-document tools")
			}
			writeToolReply(w, "library_status", `{}`)
		case 2:
			writeAPIReply(w, "书库回答")
		case 3:
			writeToolReply(w, "workspace_read", `{"path":"note.txt"}`)
		case 4:
			if !strings.Contains(string(raw), "workspace proof") {
				t.Error("model did not receive the actual workspace tool result")
			}
			writeAPIReply(w, "工作区回答")
		default:
			t.Error("unexpected extra model call")
			writeAPIReply(w, "unexpected")
		}
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	config := s.aiConfig()
	capability := config.Capabilities["api:test"]
	capability.Tools = ""
	capability.ToolSchemaVersion = ""
	config.Capabilities["api:test"] = capability
	if err := s.writeAIConfig(config); err != nil {
		t.Fatal(err)
	}
	const collection = "/api/chat-sessions"
	read := func(method, path, body string, status int, target any) string {
		t.Helper()
		out := request(t, s, method, path, strings.NewReader(body))
		if out.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, out.Code, status, out.Body)
		}
		if target != nil {
			if err := json.Unmarshal(out.Body.Bytes(), target); err != nil {
				t.Fatal(err)
			}
		}
		return out.Body.String()
	}
	var sessions []ChatSession
	read("GET", collection, "", 200, &sessions)
	if len(sessions) != 0 {
		t.Fatal("global listing unexpectedly seeded a session")
	}
	var session ChatSession
	read("POST", collection, `{"provider":"api"}`, 201, &session)
	if session.DocumentID != "" || session.WorkPermission != workWorkspaceWrite {
		t.Fatalf("unexpected global session: %+v", session)
	}
	path := collection + "/" + session.ID
	read("GET", "/api/documents/doc/chat-sessions/"+session.ID+"/messages", "", 404, nil)
	start := func(prompt string) ChatRun {
		t.Helper()
		var run ChatRun
		read("POST", path+"/chat", jsonText(map[string]any{"provider": "api", "prompt": prompt, "context": "", "libraries": []string{"papers"}, "webSearch": false}), 202, &run)
		return run
	}
	read("POST", path+"/chat", `{"provider":"api","prompt":"bad","context":"","readingLocation":{"type":"pdf","page":1}}`, 400, nil)
	read("POST", path+"/chat", `{"provider":"api","prompt":"bad","context":"","libraries":[]}`, 400, nil)
	first := start("全库提问")
	if got := read("GET", path+"/runs/"+first.ID+"/events", "", 200, nil); !strings.Contains(got, "event: done") || !strings.Contains(got, "书库回答") {
		t.Fatalf("global Chat did not complete: %s", got)
	}
	directory := t.TempDir()
	if err := os.WriteFile(filepath.Join(directory, "note.txt"), []byte("workspace proof"), 0600); err != nil {
		t.Fatal(err)
	}
	read("PATCH", path, jsonText(map[string]string{"workDirectory": directory, "workPermission": workReadOnly}), 200, nil)
	second := start("列出工作区内容")
	if got := read("GET", path+"/runs/"+second.ID+"/events", "", 200, nil); !strings.Contains(got, "event: done") || !strings.Contains(got, "工作区回答") {
		t.Fatalf("global Work did not complete: %s", got)
	}
	if got := probes.Load(); got != 1 {
		t.Fatalf("expected one tool probe across both requests, got %d", got)
	}
	var messages []Message
	read("GET", path+"/messages", "", 200, &messages)
	if len(messages) != 4 || messages[0].DocumentID != "" || len(messages[0].Libraries) != 1 || messages[0].Libraries[0] != "papers" || messages[3].Content != "工作区回答" || len(messages[3].WorkTimeline) == 0 {
		t.Fatalf("unexpected transcript: %+v", messages)
	}
	var ownedMessages int
	if err := s.Store.DB.QueryRow(`SELECT count(*) FROM messages WHERE document_id IS NULL`).Scan(&ownedMessages); err != nil || ownedMessages != 4 {
		t.Fatal(ownedMessages, err)
	}
	read("PATCH", path, `{"archived":true}`, 200, nil)
	messages = nil
	read("GET", path+"/messages", "", 200, &messages)
	if len(messages) != 4 || messages[3].Content != "工作区回答" {
		t.Fatalf("archiving changed the transcript: %+v", messages)
	}
}

func TestWorkbenchChatRevisesStandaloneReportBeforeApproval(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	const firstTitle = "阅读证据调研"
	const finding = "Preliminary evidence supports two alternatives."
	firstDraft := "## Findings\n\n" + finding + strings.Repeat("\n\nThe sources describe alternative methods and their evidence.", 700)
	revisedDraft := firstDraft + "\n\n## Limitations\n\nThere are no annual observations."
	const deliveryTitle = "正式阅读报告"
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		switch calls.Add(1) {
		case 1:
			writeToolReply(w, workbenchArtifactToolName, jsonText(map[string]string{"title": firstTitle, "markdown": firstDraft}))
		case 2:
			if !strings.Contains(string(raw), "requiresUserReview") {
				t.Error("model was not told that the report is awaiting user review")
			}
			writeAPIReply(w, "要保存这份报告，还是继续修改？")
		case 3:
			if !strings.Contains(string(raw), finding) {
				t.Error("model received the chat summary but not the text being revised")
			}
			writeToolReply(w, workbenchArtifactToolName, jsonText(map[string]string{"title": firstTitle, "markdown": revisedDraft}))
		case 4:
			writeAPIReply(w, "已补充局限，请查看修订稿。")
		case 5:
			writeToolReply(w, workbenchArtifactToolName, jsonText(map[string]any{"title": deliveryTitle, "markdown": revisedDraft, "publish": true}))
		case 6:
			if !strings.Contains(string(raw), "publishesOnCompletion") {
				t.Error("model was not told that the report will save on completion")
			}
			var count int
			if err := s.Store.DB.QueryRow("SELECT count(*) FROM workbench_artifacts").Scan(&count); err != nil || count != 1 {
				t.Errorf("report became visible before the turn completed: %d, %v", count, err)
			}
			writeAPIReply(w, "已提交正式报告。")
		default:
			t.Error("unexpected extra model call")
			writeAPIReply(w, "unexpected")
		}
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	thread := workspaceGlobalChatsPath + "/" + session.ID
	for _, query := range []string{"调研阅读证据", "补写局限"} {
		payload := jsonText(map[string]string{"provider": "api", "prompt": query, "context": ""})
		run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", thread+"/chat", payload, 202))
		finished := awaitRunTest(t, s, run)
		if finished.Status != "completed" {
			t.Fatalf("chat failed: %+v", finished.ChatRun)
		}
	}
	messages := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", thread+"/messages", "", 200))
	if len(messages) != 4 || messages[1].Content == firstDraft ||
		messages[1].WorkbenchReportDraft == nil || messages[1].WorkbenchReportDraft.Content != firstDraft ||
		messages[3].WorkbenchReportDraft == nil || messages[3].WorkbenchReportDraft.Title != firstTitle ||
		messages[3].WorkbenchReportDraft.Content != revisedDraft {
		t.Fatalf("stored dialogue did not distinguish report revisions from its chat answers: %+v", messages)
	}
	if outputs := decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200)); len(outputs) != 0 {
		t.Fatalf("unapproved drafts leaked into the catalog: %+v", outputs)
	}
	payload := jsonText(map[string]string{"sessionId": session.ID, "messageId": messages[3].ID})
	published := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "POST", workbenchArtifactTestPath, payload, 200))
	if published.Content != revisedDraft {
		t.Fatalf("reviewed report changed during publication: got %d bytes, want %d", len(published.Content), len(revisedDraft))
	}

	run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", thread+"/chat", `{"provider":"api","prompt":"另交付正式报告","context":""}`, 202))
	if finished := awaitRunTest(t, s, run); finished.Status != "completed" {
		t.Fatalf("formal report turn failed: %+v", finished.ChatRun)
	}
	messages = decodeBody[[]Message](t, workspaceRequest(t, s, "GET", thread+"/messages", "", 200))
	if len(messages) != 6 || messages[5].WorkbenchReportDraft == nil || !messages[5].WorkbenchReportDraft.Published {
		t.Fatal("completed report must record publication in the conversation")
	}
	outputs := decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200))
	if len(outputs) != 2 {
		t.Fatalf("expected a new published report without replacing the approved one: %+v", outputs)
	}
	var automatic workbenchArtifact
	for _, output := range outputs {
		if output.MessageID == messages[5].ID {
			automatic = output
		}
	}
	if automatic.ID == "" || automatic.ID == published.ID || automatic.Source != "agent" || automatic.Title != deliveryTitle {
		t.Fatalf("unexpected automatic report: %+v", automatic)
	}
	detail := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath+"/"+automatic.ID, "", 200))
	if detail.Content != revisedDraft {
		t.Fatalf("published the chat response instead of the report: got %d bytes, want %d", len(detail.Content), len(revisedDraft))
	}
}

func TestWorkbenchChatShutdownRemainsAnInterruption(t *testing.T) {
	s := testServer(t)
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	run := &chatRun{
		record: chatRunRecord{
			ChatRun:    ChatRun{ID: id(), SessionID: session.ID, Status: "running"},
			Checkpoint: &piCheckpoint{CanContinue: true},
		},
		changed: make(chan struct{}),
		done:    make(chan struct{}),
	}
	if _, err := s.Store.DB.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", run.record.ID, session.ID, jsonText(run.record)); err != nil {
		t.Fatal(err)
	}
	s.finishChatRun(ctx, run)
	saved, err := s.Store.latestChatRun(session.ID)
	if err != nil || saved.Status != "interrupted" || !saved.Resumable {
		t.Fatalf("shutdown must keep the recovery option, got %+v (%v)", saved, err)
	}
}
