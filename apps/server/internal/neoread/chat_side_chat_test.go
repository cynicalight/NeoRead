package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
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
