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
	"testing"
	"unicode/utf8"
)

func TestWorkToolTraceGoRequestsAndReload(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("draft"), 0600); err != nil {
		t.Fatal(err)
	}
	root, err := openScopedWorkspace(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	var events []ToolActivity
	chat := &chatInput{
		server: s, DocumentID: "doc", SessionID: session.ID, WorkDirectory: dir, WebSearch: true,
		toolEvent: func(v ToolActivity) error { events = append(events, v); return nil },
		webTransport: fallbackOnlyTransport(func(*http.Request) (*http.Response, error) {
			return webJSON(200, `{"results":[{"title":"Reference","url":"https://example.com/references?token=forbidden-value","summary":"An example"}]}`), nil
		}),
	}
	editArgs := json.RawMessage(`{"path":"notes.txt","oldText":"draft","newText":"reviewed"}`)
	chat.WorkPermission = workWorkspaceWrite
	if _, err = chat.callScopedWorkspaceTool(t.Context(), root, false, "workspace_edit", editArgs, "run:edit"); err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(filepath.Join(dir, "notes.txt"))
	if err != nil || string(content) != "reviewed" {
		t.Fatal(string(content), err)
	}
	chat.WorkPermission = workReadOnly
	if _, err = chat.callScopedWorkspaceTool(t.Context(), root, false, "workspace_edit", editArgs, "run:blocked"); err != nil {
		t.Fatal(err)
	}
	if _, err = chat.callLibraryTool(t.Context(), "library_status", json.RawMessage(`{}`), "run:library"); err != nil {
		t.Fatal(err)
	}
	if _, err = chat.callWebToolID(t.Context(), APIConnection{URL: "https://api.deepseek.com/v1", Key: "secret-for-http"}, "web_search", json.RawMessage(`{"query":"references"}`), "run:web"); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	if _, err = chat.callScopedWorkspaceTool(ctx, root, false, "workspace_read", json.RawMessage(`{"path":"notes.txt"}`), "run:cancelled"); err != context.Canceled {
		t.Fatal(err)
	}
	if len(events) != 10 || events[0].ID != "run:edit" || events[0].Work.Result != "" || events[1].Work.Diff != "-draft\n+reviewed" {
		t.Fatal(jsonText(events))
	}
	if err = s.Store.saveChatAnswer(t.Context(), chat, "Reviewed.", ""); err != nil {
		t.Fatal(err)
	}
	history, err := s.Store.chatHistory("doc", session.ID)
	if err != nil || len(history) != 1 || len(history[0].Tools) != 5 {
		t.Fatal(jsonText(history), err)
	}
	tools := history[0].Tools
	if tools[1].Status != "failed" || !strings.Contains(tools[1].Detail, "仅可查看") || tools[2].Work.Result == "" || tools[4].Status != "cancelled" {
		t.Fatal(jsonText(tools))
	}
	web := tools[3].Work
	if web.Engine != "go" || !strings.Contains(web.Request, "references") || !strings.Contains(web.Result, "Reference") || strings.Contains(web.Result, "forbidden-value") {
		t.Fatal(jsonText(web))
	}
}

func TestWorkToolTracePrivacyAndCancellation(t *testing.T) {
	trace := &WorkToolTrace{Engine: "pi"}
	trace.Request = trace.jsonPreview(json.RawMessage(`{"command":"DEMO=do-not-copy echo ok","nested":{"apiKey":"secret-fixture","headers":{"Authorization":"Bearer also-hidden"}}}`))
	trace.Output = trace.preview("\x1b[31mBearer private-auth\x1b[0m\n" + strings.Repeat("稿", 4000))
	data := jsonText(trace)
	if !trace.Truncated || !utf8.ValidString(trace.Output) || len(trace.Output) > workTracePreviewBytes || !strings.Contains(data, "echo ok") {
		t.Fatal(data)
	}
	for _, secret := range []string{"do-not-copy", "secret-fixture", "also-hidden", "private-auth"} {
		if strings.Contains(data, secret) {
			t.Fatalf("trace retained a credential: %s", secret)
		}
	}
	chat := &chatInput{}
	if err := chat.recordTool(ToolActivity{ID: "one", Kind: "tool", Tool: "bash", Title: "bash", Status: "running", Work: trace}); err != nil {
		t.Fatal(err)
	}
	if err := chat.recordTool(ToolActivity{ID: "two", Kind: "tool", Tool: "read", Title: "read", Status: "completed", Work: &WorkToolTrace{Engine: "pi"}}); err != nil {
		t.Fatal(err)
	}
	chat.settleTools("cancelled")
	if err := chat.recordTool(ToolActivity{ID: "one", Title: "bash", Status: "running", Work: &WorkToolTrace{Engine: "pi", Output: "late"}}); err != nil {
		t.Fatal(err)
	}
	got := chat.toolSnapshot()
	if len(got) != 2 || got[0].Status != "cancelled" || got[0].Work.Output != trace.Output || got[1].Status != "completed" {
		t.Fatal(jsonText(got))
	}
}

func TestWorkToolTraceGoDocumentBridge(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var payload struct {
			Messages []toolCompletionMessage `json:"messages"`
		}
		if json.NewDecoder(r.Body).Decode(&payload) != nil {
			t.Error("invalid provider request")
			return
		}
		for _, message := range payload.Messages {
			if message.Role == "tool" {
				if !strings.Contains(jsonText(message.Content), "COBALT-19") {
					t.Error("reading result did not reach the model")
				}
				writeConversationReply(w, "COBALT-19 [S2].", "核对已返回的原文")
				return
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, `data: {"choices":[{"index":0,"delta":{"reasoning_content":"定位材料"},"finish_reason":null}]}`+"\n\n")
		fmt.Fprint(w, `data: {"choices":[{"index":0,"delta":{"content":"我先读取当前文档。"},"finish_reason":null}]}`+"\n\n")
		fmt.Fprint(w, `data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"read-1","type":"function","function":{"name":"read_passage","arguments":"{\"full\":true}"}}]},"finish_reason":"tool_calls"}]}`+"\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	session := createSessionTest(t, s)
	path := "/api/documents/doc/chat-sessions/" + session.ID
	update := jsonText(map[string]string{"mode": "work", "workDirectory": t.TempDir(), "workPermission": "read-only"})
	if res := request(t, s, "PATCH", path, strings.NewReader(update)); res.Code != http.StatusOK {
		t.Fatal(res.Code, res.Body.String())
	}
	run := awaitRunTest(t, s, startSessionTest(t, s, session, "Read the source."))
	if run.Status != "completed" {
		t.Fatal(run.Error, jsonText(run.Events))
	}
	messages, err := s.Store.chatHistory("doc", session.ID)
	if err != nil || len(messages) != 2 || len(messages[1].Tools) != 1 {
		t.Fatal(jsonText(messages), err)
	}
	read := messages[1].Tools[0]
	if read.ID != run.ID+":read-1" || read.Work == nil || read.Work.Engine != "go" || !strings.Contains(read.Work.Request, `"full":true`) || !strings.Contains(read.Work.Result, "COBALT-19") {
		t.Fatal(jsonText(read))
	}
	expected := []WorkTimelinePart{
		{Kind: "reasoning", Text: "定位材料"},
		{Kind: "commentary", Text: "我先读取当前文档。"},
		{Kind: "tool", ToolID: read.ID},
		{Kind: "reasoning", Text: "核对已返回的原文"},
	}
	if answer := messages[1]; jsonText(answer.WorkTimeline) != jsonText(expected) || strings.Contains(answer.Content, "我先读取") {
		t.Fatal(jsonText(answer))
	}
	// A message written before timelines existed can still be laid out from its saved events.
	messages[1].WorkTimeline = nil
	s.Store.restoreWorkTimelines(t.Context(), session.ID, messages)
	if got := messages[1].WorkTimeline; len(got) != 3 || got[0].Text != "定位材料" || got[1].ToolID != read.ID || got[2].Text != "核对已返回的原文" {
		t.Fatal(jsonText(got))
	}
}
