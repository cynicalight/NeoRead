package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSideChatInheritsMainContextAndSupportsMultiTurnWithoutPersisting(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)

	mainMessages := []Message{
		{ID: "m-u1", SessionID: session.ID, Role: "user", Content: "请总结这篇论文的核心方法"},
		{ID: "m-a1", SessionID: session.ID, Role: "assistant", Content: "核心方法是多头自注意力与残差层归一化（LayerNorm）。"},
		{ID: "m-u2-pending", SessionID: session.ID, Role: "user", Content: "这条未完成提问不应混入支线"},
	}
	for _, m := range mainMessages {
		if err := s.Store.saveMessage(m); err != nil {
			t.Fatal(err)
		}
	}

	var mu sync.Mutex
	var capturedPayloads []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, http.StatusOK, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var payload struct {
			Messages []json.RawMessage `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			return
		}
		mu.Lock()
		capturedPayloads = append(capturedPayloads, jsonText(payload.Messages))
		turn := len(capturedPayloads)
		mu.Unlock()
		if turn == 1 {
			writeConversationReply(w, "LayerNorm 对每个 token 的特征维度做均值方差归一化。", "")
			return
		}
		writeConversationReply(w, "和 BatchNorm 相比，它不依赖 batch 大小，适合变长序列。", "")
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)

	callSideChat := func(body map[string]any, wantStatus int) *httptest.ResponseRecorder {
		t.Helper()
		rec := request(t, s, http.MethodPost, "/api/chat-sessions/"+session.ID+"/side-chat", strings.NewReader(jsonText(body)))
		if rec.Code != wantStatus {
			t.Fatalf("status=%d, want %d: %s", rec.Code, wantStatus, rec.Body.String())
		}
		return rec
	}

	// Turn 1: inherits main completed history (excluding trailing unanswered user message).
	rec1 := callSideChat(map[string]any{
		"provider": "api",
		"prompt":   "什么是 LayerNorm？",
	}, http.StatusOK)
	if !strings.Contains(rec1.Body.String(), "LayerNorm 对每个 token 的特征维度做均值方差归一化") ||
		!strings.Contains(rec1.Body.String(), "event: done") {
		t.Fatalf("unexpected turn 1 SSE output: %s", rec1.Body.String())
	}

	// Turn 2: inherits both main history and turn 1 side-chat exchange.
	rec2 := callSideChat(map[string]any{
		"provider": "api",
		"prompt":   "那它和 BatchNorm 有什么区别？",
		"history": []map[string]string{
			{"role": "user", "content": "什么是 LayerNorm？"},
			{"role": "assistant", "content": "LayerNorm 对每个 token 的特征维度做均值方差归一化。"},
		},
	}, http.StatusOK)
	if !strings.Contains(rec2.Body.String(), "不依赖 batch 大小") ||
		!strings.Contains(rec2.Body.String(), "event: done") {
		t.Fatalf("unexpected turn 2 SSE output: %s", rec2.Body.String())
	}

	mu.Lock()
	defer mu.Unlock()
	if len(capturedPayloads) != 2 {
		t.Fatalf("expected 2 model calls, got %d", len(capturedPayloads))
	}
	if !strings.Contains(capturedPayloads[0], "多头自注意力与残差层归一化") {
		t.Fatalf("turn 1 did not inherit main assistant reply: %s", capturedPayloads[0])
	}
	if strings.Contains(capturedPayloads[0], "这条未完成提问不应混入支线") {
		t.Fatalf("turn 1 leaked trailing unanswered main user message: %s", capturedPayloads[0])
	}
	if !strings.Contains(capturedPayloads[1], "多头自注意力与残差层归一化") ||
		!strings.Contains(capturedPayloads[1], "什么是 LayerNorm？") ||
		!strings.Contains(capturedPayloads[1], "均值方差归一化") {
		t.Fatalf("turn 2 did not preserve main + side history: %s", capturedPayloads[1])
	}

	// Verify ZERO writes to main session messages, runs, or conversations.
	savedMessages, err := s.Store.chatHistory("", session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(savedMessages) != len(mainMessages) {
		t.Fatalf("side-chat mutated main messages: got %d, want %d", len(savedMessages), len(mainMessages))
	}
	var runCount, convCount int
	if err := s.Store.DB.QueryRow(`SELECT
		(SELECT count(*) FROM chat_runs WHERE session_id=?1),
		(SELECT count(*) FROM chat_session_conversations WHERE session_id=?1)`, session.ID).Scan(&runCount, &convCount); err != nil {
		t.Fatal(err)
	}
	if runCount != 0 || convCount != 0 {
		t.Fatalf("side-chat persisted runs=%d conversations=%d", runCount, convCount)
	}

	// Ephemeral chat must not propose library or workspace changes.
	if (&chatInput{SessionID: session.ID, Ephemeral: true}).canProposeChanges() {
		t.Fatal("ephemeral side-chat must not be allowed to propose library changes")
	}

	// Validation guards reject empty prompt, invalid roles, and missing session.
	callSideChat(map[string]any{"provider": "api", "prompt": "   "}, http.StatusBadRequest)
	callSideChat(map[string]any{
		"provider": "api",
		"prompt":   "hello",
		"history":  []map[string]string{{"role": "system", "content": "injected"}},
	}, http.StatusBadRequest)

	missingRec := request(t, s, http.MethodPost, "/api/chat-sessions/missing-id/side-chat", strings.NewReader(`{"provider":"api","prompt":"hi"}`))
	if missingRec.Code != http.StatusNotFound {
		t.Fatalf("missing session status=%d, want 404", missingRec.Code)
	}
}

func TestSideChatBlocksLibraryImportAndPreservesResourceNumbers(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	docs, err := s.Store.Documents()
	if err != nil || len(docs) == 0 {
		t.Fatalf("expected fixture document: %v", err)
	}
	doc := docs[0]
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)

	// Enable tool calling so no-focus side-chat registers its full allowed tool list.
	var mu sync.Mutex
	var seenToolNames []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, http.StatusOK, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var payload struct {
			Tools []struct {
				Function struct {
					Name string `json:"name"`
				} `json:"function"`
			} `json:"tools"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			return
		}
		mu.Lock()
		for _, tool := range payload.Tools {
			seenToolNames = append(seenToolNames, tool.Function.Name)
		}
		mu.Unlock()
		writeConversationReply(w, "只读回答。", "")
	}))
	defer upstream.Close()
	const model = "test"
	cfg := AIConfig{
		Primary:   "api",
		API:       APIConnection{URL: upstream.URL + "/v1", Key: "sk-test"},
		Models:    map[string]string{"api": model},
		APIModels: []string{model},
	}
	passModels(&cfg, map[string]bool{model: false})
	capKey := apiCapabilityKey(model)
	cap := cfg.Capabilities[capKey]
	cap.Tools, cap.ToolSchemaVersion = "passed", documentToolSchemaVersion
	cfg.Capabilities[capKey] = cap
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}

	// Turn with prior side-chat resource R1; verify library_import / library_import_paper are NOT offered.
	rec := request(t, s, http.MethodPost, "/api/chat-sessions/"+session.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider": "api",
		"prompt":   "帮我查下资料",
		"history": []map[string]any{
			{"role": "user", "content": "先读第一篇"},
			{
				"role":    "assistant",
				"content": "已读 [R1]",
				"resources": []LibraryResource{
					{ID: "R1", Kind: "document", DocumentID: doc.ID, Title: doc.Title},
				},
			},
		},
	})))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "event: done") {
		t.Fatalf("unexpected side-chat response: %d %s", rec.Code, rec.Body.String())
	}

	mu.Lock()
	tools := append([]string(nil), seenToolNames...)
	mu.Unlock()
	if len(tools) == 0 {
		t.Fatal("expected read-only library tools to be registered for tool-capable model")
	}
	for _, name := range tools {
		if name == "library_import" || name == "library_import_paper" || name == libraryFolderPlanTool.Name || name == libraryDeletionPlanTool.Name || name == workbenchArtifactToolName {
			t.Fatalf("ephemeral side-chat must not expose mutating tool %q (all=%v)", name, tools)
		}
	}

	// Execution-time guard: ephemeral chat rejects library_import_paper and library_import directly.
	ephemeralChat := &chatInput{server: s, SessionID: session.ID, Ephemeral: true}
	if ephemeralChat.allowsLibraryImport("library_import_paper") || ephemeralChat.allowsLibraryImport("library_import") {
		t.Fatal("allowsLibraryImport must return false for ephemeral side-chat")
	}
	for _, toolName := range []string{"library_import_paper", "library_import"} {
		if _, err := ephemeralChat.runLibraryTool(context.Background(), toolName, json.RawMessage(`{"ref":"https://example.invalid/paper.pdf"}`), &libraryToolReport{}); err == nil {
			t.Fatalf("expected ephemeral side-chat to reject %s execution", toolName)
		}
	}

	// Cross-turn resource numbering: replayed turn resources keep R1 and allocate R2 to a new resource.
	r1 := LibraryResource{ID: "R1", Kind: "document", DocumentID: doc.ID, Title: doc.Title}
	r2 := LibraryResource{Kind: "document", DocumentID: "doc-other", Title: "Other Paper"}
	replayChat := &chatInput{
		SessionID: session.ID,
		Ephemeral: true,
		History: []Message{
			{ID: "side-1", Role: "user", Content: "q1"},
			{ID: "side-2", Role: "assistant", Content: "a1 [R1]", Tools: []ToolActivity{{Resources: []LibraryResource{r1}}}},
		},
	}
	assigned := replayChat.registerLibraryResources([]LibraryResource{
		{Kind: "document", DocumentID: doc.ID, Title: doc.Title},
		r2,
	})
	if len(assigned) != 2 || assigned[0].ID != "R1" || assigned[1].ID != "R2" {
		t.Fatalf("expected [R1, R2] across side-chat turns, got %+v", assigned)
	}

	// Validation: resources on a user turn or with invalid ID must return 400.
	badUserRes := request(t, s, http.MethodPost, "/api/chat-sessions/"+session.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider": "api",
		"prompt":   "hi",
		"history": []map[string]any{
			{"role": "user", "content": "q", "resources": []LibraryResource{r1}},
		},
	})))
	if badUserRes.Code != http.StatusBadRequest {
		t.Fatalf("user-turn resources status=%d, want 400", badUserRes.Code)
	}
	badIDRes := request(t, s, http.MethodPost, "/api/chat-sessions/"+session.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider": "api",
		"prompt":   "hi",
		"history": []map[string]any{
			{"role": "user", "content": "q"},
			{"role": "assistant", "content": "a", "resources": []LibraryResource{{ID: "bad", Kind: "document", DocumentID: doc.ID}}},
		},
	})))
	if badIDRes.Code != http.StatusBadRequest {
		t.Fatalf("invalid resource id status=%d, want 400", badIDRes.Code)
	}

	// Degraded focus: when a session's origin document was moved to Trash, omitting focusedDocumentId
	// succeeds (global context), while passing it explicitly returns 404.
	docSessRec := request(t, s, http.MethodPost, "/api/documents/"+doc.ID+"/chat-sessions", strings.NewReader(`{"provider":"api"}`))
	if docSessRec.Code != http.StatusCreated {
		t.Fatalf("create doc session status=%d: %s", docSessRec.Code, docSessRec.Body.String())
	}
	docSession := decodeBody[ChatSession](t, docSessRec.Body.Bytes())
	if _, err := s.Store.DB.Exec(`UPDATE documents SET deleted_at='2026-12-28T00:00:00Z' WHERE id=?`, doc.ID); err != nil {
		t.Fatal(err)
	}
	degraded := request(t, s, http.MethodPost, "/api/chat-sessions/"+docSession.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider": "api",
		"prompt":   "来源文档被删后还能继续问吗？",
	})))
	if degraded.Code != http.StatusOK || !strings.Contains(degraded.Body.String(), "event: done") {
		t.Fatalf("omitting focusedDocumentId on trashed-origin session should degrade cleanly, got %d %s", degraded.Code, degraded.Body.String())
	}
	explicitTrashed := request(t, s, http.MethodPost, "/api/chat-sessions/"+docSession.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider":          "api",
		"prompt":            "显式传入已删文档",
		"focusedDocumentId": doc.ID,
	})))
	if explicitTrashed.Code != http.StatusNotFound {
		t.Fatalf("explicit trashed focusedDocumentId status=%d, want 404", explicitTrashed.Code)
	}
}

func TestSideChatStreamsFocusedDocumentSourcesWithoutPersisting(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	docs, err := s.Store.Documents()
	if err != nil || len(docs) == 0 {
		t.Fatalf("expected fixture document: %v", err)
	}
	doc := docs[0]
	docSessRec := request(t, s, http.MethodPost, "/api/documents/"+doc.ID+"/chat-sessions", strings.NewReader(`{"provider":"api"}`))
	if docSessRec.Code != http.StatusCreated {
		t.Fatalf("create doc session status=%d: %s", docSessRec.Code, docSessRec.Body.String())
	}
	session := decodeBody[ChatSession](t, docSessRec.Body.Bytes())

	var calls int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, http.StatusOK, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		calls++
		if calls == 1 {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, `data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"read-1","type":"function","function":{"name":"read_passage","arguments":"{\"full\":true}"}}]},"finish_reason":"tool_calls"}]}`+"\n\ndata: [DONE]\n\n")
			return
		}
		writeConversationReply(w, "根据原文 [S1] 得出结论。", "")
	}))
	defer upstream.Close()
	const model = "test"
	cfg := AIConfig{
		Primary:   "api",
		API:       APIConnection{URL: upstream.URL + "/v1", Key: "sk-test"},
		Models:    map[string]string{"api": model},
		APIModels: []string{model},
	}
	passModels(&cfg, map[string]bool{model: false})
	capKey := apiCapabilityKey(model)
	cap := cfg.Capabilities[capKey]
	cap.Tools, cap.ToolSchemaVersion = "passed", documentToolSchemaVersion
	cfg.Capabilities[capKey] = cap
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}

	rec := request(t, s, http.MethodPost, "/api/chat-sessions/"+session.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider":          "api",
		"prompt":            "请结合原文回答并给出引用",
		"focusedDocumentId": doc.ID,
	})))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, "event: sources\n") || !strings.Contains(body, `"sourceId":"S1"`) || !strings.Contains(body, `"location":`) {
		t.Fatalf("focused side-chat did not stream navigable sources: %s", body)
	}
	if !strings.Contains(body, "event: done\n") {
		t.Fatalf("expected done frame: %s", body)
	}

	savedMsgs, err := s.Store.chatHistory("", session.ID)
	if err != nil {
		t.Fatal(err)
	}
	var runCount, agentRunCount, usageCovCount, convCount int
	if err := s.Store.DB.QueryRow(`SELECT
		(SELECT count(*) FROM chat_runs WHERE session_id=?1),
		(SELECT count(*) FROM chat_agent_runs WHERE document_id=?2),
		(SELECT count(*) FROM chat_usage_coverage WHERE document_id=?2),
		(SELECT count(*) FROM chat_session_conversations WHERE session_id=?1)`,
		session.ID, doc.ID,
	).Scan(&runCount, &agentRunCount, &usageCovCount, &convCount); err != nil {
		t.Fatal(err)
	}
	if len(savedMsgs) != 0 || runCount != 0 || agentRunCount != 0 || usageCovCount != 0 || convCount != 0 {
		t.Fatalf("ephemeral focused side-chat mutated DB: messages=%d runs=%d agentRuns=%d usageCov=%d conv=%d",
			len(savedMsgs), runCount, agentRunCount, usageCovCount, convCount)
	}
}

func TestSideChatIsolatesResidentPiThreadFromActiveMainTurn(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)

	root := s.Store.Root
	if err := os.MkdirAll(filepath.Join(root, "ai-work"), 0700); err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(root, "resident-sidechat.mjs")
	logPath := filepath.Join(root, "turns.jsonl")
	// Mirror apps/agent/src/main.ts: reject duplicate active threadId as "busy".
	if err := os.WriteFile(worker, []byte(piFixture+`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const logPath = `+jsonText(logPath)+`;
const lines = createInterface({ input: process.stdin });
const active = new Map();
let mainRoute = null;

function finish(targetRoute, text, seq) {
  const payload = { ...targetRoute, text, entries: [], seq, itemId: 'end-' + targetRoute.attemptId };
  process.stdout.write(JSON.stringify({ id: targetRoute.attemptId, result: payload }) + '\n');
}

onRPC(lines, (f) => {
  const { threadId, turnId, input, history } = f.params;
  const r = { threadId, turnId, attemptId: f.id, runId: input.runId };
  appendFileSync(logPath, JSON.stringify({ prompt: input.prompt, threadId, hasHistory: !!history }) + '\n');
  if (active.has(threadId)) {
    const errPayload = { ...r, code: 'busy', message: 'thread busy', seq: 1, itemId: 'err-' + r.attemptId };
    process.stdout.write(JSON.stringify({ id: r.attemptId, error: { code: 'failed', ...errPayload } }) + '\n');
    return;
  }
  active.set(threadId, r);
  if (input.prompt.includes('MAIN_SLOW')) {
    mainRoute = r;
    process.stdout.write(JSON.stringify({
      method: 'item/text/delta',
      params: { ...r, text: 'MAIN_RUNNING', seq: 1, itemId: 'act-' + r.attemptId },
    }) + '\n');
    return;
  }
  // Ephemeral side-chat completes while MAIN_SLOW is still active, then releases MAIN_SLOW.
  active.delete(threadId);
  finish(r, 'SIDE_OK', 1);
  if (mainRoute) {
    active.delete(mainRoute.threadId);
    finish(mainRoute, 'MAIN_OK', 2);
    mainRoute = null;
  }
});
`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_AGENT", worker)
	s.StartPiWorker(t.Context())
	t.Cleanup(s.piWorker.close)
	awaitResidentPi(t, &s.piWorker, nil)

	const model = "test"
	cfg := AIConfig{
		Primary:   "api",
		API:       APIConnection{URL: "http://127.0.0.1:1/v1", Key: "sk-test"},
		Models:    map[string]string{"api": model},
		APIModels: []string{model},
	}
	passModels(&cfg, map[string]bool{model: false})
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}

	mainStarted := make(chan struct{}, 1)
	mainDone := make(chan error, 1)
	go func() {
		_, err := streamPiChat(t.Context(), cfg.API, completionRequest{Model: model}, AIInput{
			Prompt: "MAIN_SLOW",
			Chat:   &chatInput{server: s, SessionID: session.ID, Question: "MAIN_SLOW"},
		}, func(e ProviderEvent) error {
			if e.Draft != "" {
				select {
				case mainStarted <- struct{}{}:
				default:
				}
			}
			return nil
		})
		mainDone <- err
	}()

	select {
	case <-mainStarted:
	case err := <-mainDone:
		t.Fatalf("main turn ended before starting: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for main turn on resident worker")
	}

	sideRec := request(t, s, http.MethodPost, "/api/chat-sessions/"+session.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider": "api",
		"prompt":   "SIDE_FAST",
	})))
	if sideRec.Code != http.StatusOK || !strings.Contains(sideRec.Body.String(), "SIDE_OK") || !strings.Contains(sideRec.Body.String(), "event: done") {
		t.Fatalf("concurrent side-chat failed against active main turn: status=%d body=%s", sideRec.Code, sideRec.Body.String())
	}

	select {
	case err := <-mainDone:
		if err != nil {
			t.Fatalf("main turn failed after concurrent side-chat: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for main turn to finish")
	}

	raw, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	var mainEntry, sideEntry struct {
		Prompt     string `json:"prompt"`
		ThreadID   string `json:"threadId"`
		HasHistory bool   `json:"hasHistory"`
	}
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		var entry struct {
			Prompt     string `json:"prompt"`
			ThreadID   string `json:"threadId"`
			HasHistory bool   `json:"hasHistory"`
		}
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(entry.Prompt, "MAIN_SLOW") {
			mainEntry = entry
		} else {
			sideEntry = entry
		}
	}
	if mainEntry.ThreadID != session.ID {
		t.Fatalf("main turn threadId=%q, want %q", mainEntry.ThreadID, session.ID)
	}
	if sideEntry.ThreadID == "" || sideEntry.ThreadID == session.ID {
		t.Fatalf("side-chat reused parent session threadId=%q (parent=%q)", sideEntry.ThreadID, session.ID)
	}
	if sideEntry.HasHistory {
		t.Fatal("ephemeral side-chat must not attach resident worker history cache")
	}
}

func TestSideChatPinsForkBaseMessageAndValidatesEphemeralSources(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	docs, err := s.Store.Documents()
	if err != nil || len(docs) == 0 {
		t.Fatalf("expected fixture document: %v", err)
	}
	doc := docs[0]
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)

	r1 := LibraryResource{ID: "R1", Kind: "document", DocumentID: doc.ID, Title: doc.Title}
	mainR2 := LibraryResource{ID: "R2", Kind: "document", DocumentID: "doc-main-later", Title: "Main Later Paper"}
	sideR2 := LibraryResource{ID: "R2", Kind: "document", DocumentID: "doc-side-later", Title: "Side Later Paper"}

	// Parent history BEFORE fork has m-u1 / m-a1 with R1.
	// A concurrent main turn later commits m-u2 / m-a2 with its own R2.
	for _, m := range []Message{
		{ID: "m-u1", SessionID: session.ID, Role: "user", Content: "第一轮主线"},
		{ID: "m-a1", SessionID: session.ID, Role: "assistant", Content: "读了 [R1]", Tools: []ToolActivity{{ID: "t1", Resources: []LibraryResource{r1}}}},
		{ID: "m-u2", SessionID: session.ID, Role: "user", Content: "并发主线新问题"},
		{ID: "m-a2", SessionID: session.ID, Role: "assistant", Content: "主线并发读了 [R2] MAIN_CONCURRENT_MARKER", Tools: []ToolActivity{{ID: "t2", Resources: []LibraryResource{mainR2}}}},
	} {
		if err := s.Store.saveMessage(m); err != nil {
			t.Fatal(err)
		}
	}

	var mu sync.Mutex
	var captured string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, http.StatusOK, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var payload struct {
			Messages []json.RawMessage `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			return
		}
		mu.Lock()
		captured = jsonText(payload.Messages)
		mu.Unlock()
		writeConversationReply(w, "基于 [R1] 和 [R2] 作答。", "")
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)

	// Side-chat pins baseMessageId to m-a1 while carrying side-chat's own R2.
	rec := request(t, s, http.MethodPost, "/api/chat-sessions/"+session.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider":      "api",
		"prompt":        "继续对比 [R2]",
		"baseMessageId": "m-a1",
		"history": []map[string]any{
			{"role": "user", "content": "支线第一轮"},
			{"role": "assistant", "content": "支线读了 [R2]", "resources": []LibraryResource{sideR2}},
		},
	})))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "event: done") {
		t.Fatalf("pinned side-chat failed: %d %s", rec.Code, rec.Body.String())
	}
	mu.Lock()
	gotPayload := captured
	mu.Unlock()
	if !strings.Contains(gotPayload, "第一轮主线") {
		t.Fatalf("pinned side-chat missed pre-fork parent context: %s", gotPayload)
	}
	if strings.Contains(gotPayload, "MAIN_CONCURRENT_MARKER") {
		t.Fatalf("pinned side-chat leaked post-fork concurrent main turn: %s", gotPayload)
	}

	// Stateless ephemeral source validation: valid corpus passage returns 200 + location,
	// stale revision or mismatched hash returns 409, and deleted doc returns 404.
	corpus, err := s.documentCorpus(t.Context(), doc.ID, nil)
	if err != nil || len(corpus.Passages) == 0 {
		t.Fatalf("expected corpus passages: %v", err)
	}
	p := corpus.Passages[0]
	okRec := request(t, s, http.MethodPost, "/api/documents/"+doc.ID+"/sources/validate", strings.NewReader(jsonText(map[string]any{
		"sourceId":       "S1",
		"blockId":        p.ID,
		"corpusRevision": corpus.Revision,
		"contentHash":    sourceKey(p.Text),
		"text":           p.Text,
	})))
	if okRec.Code != http.StatusOK || !strings.Contains(okRec.Body.String(), `"valid":true`) || !strings.Contains(okRec.Body.String(), `"location":`) {
		t.Fatalf("expected valid ephemeral source 200, got %d %s", okRec.Code, okRec.Body.String())
	}

	staleRev := request(t, s, http.MethodPost, "/api/documents/"+doc.ID+"/sources/validate", strings.NewReader(jsonText(map[string]any{
		"sourceId":       "S1",
		"blockId":        p.ID,
		"corpusRevision": "old-rev",
		"contentHash":    sourceKey(p.Text),
		"text":           p.Text,
	})))
	if staleRev.Code != http.StatusConflict {
		t.Fatalf("stale revision status=%d, want 409: %s", staleRev.Code, staleRev.Body.String())
	}

	staleHash := request(t, s, http.MethodPost, "/api/documents/"+doc.ID+"/sources/validate", strings.NewReader(jsonText(map[string]any{
		"sourceId":       "S1",
		"blockId":        p.ID,
		"corpusRevision": corpus.Revision,
		"contentHash":    "wrong-hash",
		"text":           p.Text,
	})))
	if staleHash.Code != http.StatusConflict {
		t.Fatalf("stale hash status=%d, want 409: %s", staleHash.Code, staleHash.Body.String())
	}

	if _, err := s.Store.DB.Exec(`UPDATE documents SET deleted_at='2026-12-28T00:00:00Z' WHERE id=?`, doc.ID); err != nil {
		t.Fatal(err)
	}
	deletedDoc := request(t, s, http.MethodPost, "/api/documents/"+doc.ID+"/sources/validate", strings.NewReader(jsonText(map[string]any{
		"sourceId":       "S1",
		"blockId":        p.ID,
		"corpusRevision": corpus.Revision,
		"contentHash":    sourceKey(p.Text),
		"text":           p.Text,
	})))
	if deletedDoc.Code != http.StatusNotFound {
		t.Fatalf("deleted document validate status=%d, want 404: %s", deletedDoc.Code, deletedDoc.Body.String())
	}

	// Resource ID floor: when prior turn truncated >200 resources, maxResourceNumber reserves
	// the upper bound so new resources allocate R251 instead of colliding with R201.
	floored := &chatInput{
		SessionID:          session.ID,
		Ephemeral:          true,
		libraryResourceIDs: libraryResourceIDs{max: 250},
		History: []Message{
			{ID: "side-1", Role: "user", Content: "q1"},
			{ID: "side-2", Role: "assistant", Content: "a1", Tools: []ToolActivity{{Resources: []LibraryResource{r1}}}},
		},
	}
	assigned := floored.registerLibraryResources([]LibraryResource{
		{Kind: "document", DocumentID: doc.ID, Title: doc.Title},
		{Kind: "document", DocumentID: "doc-new-after-truncation", Title: "New After Truncation"},
	})
	if len(assigned) != 2 || assigned[0].ID != "R1" || assigned[1].ID != "R251" {
		t.Fatalf("expected [R1, R251] with floor=250, got %+v", assigned)
	}

	// Invalid negative maxResourceNumber must be rejected with 400.
	badMax := request(t, s, http.MethodPost, "/api/chat-sessions/"+session.ID+"/side-chat", strings.NewReader(jsonText(map[string]any{
		"provider":          "api",
		"prompt":            "hi",
		"maxResourceNumber": -1,
	})))
	if badMax.Code != http.StatusBadRequest {
		t.Fatalf("negative maxResourceNumber status=%d, want 400", badMax.Code)
	}
}
