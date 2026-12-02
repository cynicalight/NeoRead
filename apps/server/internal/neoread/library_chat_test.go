package neoread

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const librarySessionsPath = "/api/library/chat-sessions"

func createLibraryTest(t *testing.T, s *Server, body string) LibraryChatSession {
	t.Helper()
	out := request(t, s, "POST", librarySessionsPath, strings.NewReader(body))
	var v LibraryChatSession
	if out.Code != 201 || json.Unmarshal(out.Body.Bytes(), &v) != nil {
		t.Fatal(out.Code, out.Body.String())
	}
	return v
}
func TestLibraryChatSessionCRUDAndRecovery(t *testing.T) {
	s, _, _ := libraryFixture(t)
	req := httptest.NewRequest("GET", librarySessionsPath, nil)
	out := httptest.NewRecorder()
	s.Handler().ServeHTTP(out, req)
	if out.Code == 200 {
		t.Fatal("unauthenticated session listing")
	}
	older := createLibraryTest(t, s, `{"title":"Original","scope":{"mode":"filtered","folder":"Research","label":"Research"}}`)
	other := createLibraryTest(t, s, `{}`)
	userDataExec(t, s, `UPDATE documents SET folders='["Renamed"]'`)
	list := func() []LibraryChatSession {
		t.Helper()
		out := request(t, s, "GET", librarySessionsPath, nil)
		var sessions []LibraryChatSession
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &sessions) != nil || len(sessions) != 2 {
			t.Fatal(out.Body.String())
		}
		return sessions
	}
	if got := list(); got[0].ID != other.ID || got[1].ID != older.ID {
		t.Fatal(got)
	}
	path := librarySessionsPath + "/" + older.ID
	patch := request(t, s, "PATCH", path, strings.NewReader(`{"title":"Renamed session","scope":{"mode":"custom","documentIds":["pdf-one"]}}`))
	if patch.Code != 200 {
		t.Fatal(patch.Body.String())
	}
	if got := list(); got[0].ID != older.ID || got[0].Title != "Renamed session" || got[0].Scope.DocumentIDs[0] != "pdf-one" {
		t.Fatal(got)
	}
	if out := request(t, s, "PATCH", path, strings.NewReader(`{"scope":{"mode":"label"}}`)); out.Code != 400 {
		t.Fatal(out.Code)
	}
	user := Message{ID: id(), Role: "user", SessionID: older.ID}
	run := chatRunRecord{ChatRun: ChatRun{ID: id(), SessionID: older.ID, UserMessageID: user.ID, Status: "running"}}
	userDataExec(t, s, "INSERT INTO library_chat_messages VALUES(?,?,?,?)", user.ID, older.ID, jsonText(user), now())
	userDataExec(t, s, "INSERT INTO library_chat_runs VALUES(?,?,?)", run.ID, older.ID, jsonText(run))
	userDataExec(t, s, "INSERT INTO library_chat_conversations VALUES(?,?,?)", older.ID, "connection", "{}")
	reopened, err := OpenStore(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.DB.Close()
	latest := list()[0].LatestRun
	if latest == nil || latest.Status != "interrupted" {
		t.Fatal(latest)
	}
	replay := request(t, s, "GET", "/api/library/chat-runs/"+run.ID+"/stream", nil)
	if !strings.Contains(replay.Body.String(), "event: error") {
		t.Fatal(replay.Body.String())
	}
	if out := request(t, s, "DELETE", path, nil); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	for _, table := range []string{"library_chat_messages", "library_chat_runs", "library_chat_conversations"} {
		var n int
		if err := s.Store.DB.QueryRow("SELECT count(*) FROM "+table+" WHERE session_id=?", older.ID).Scan(&n); err != nil || n != 0 {
			t.Fatal(table, n, err)
		}
	}
}

func TestLibraryChatDraftIdentityAndConditionalDiscard(t *testing.T) {
	s, _, _ := libraryFixture(t)
	sessionID, token := id(), id()
	payload := func(token string) string { return jsonText(map[string]string{"id": sessionID, "creationToken": token}) }
	session := createLibraryTest(t, s, payload(token))
	if session.ID != sessionID {
		t.Fatal(session)
	}
	if out := request(t, s, "POST", librarySessionsPath, strings.NewReader(payload(id()))); out.Code != 409 {
		t.Fatal(out.Code)
	}
	path := librarySessionsPath + "/" + sessionID
	discard := func(key string) int {
		r := httptest.NewRequest("DELETE", "http://127.0.0.1:17840"+path, nil)
		r.Header.Set("Authorization", "Bearer "+s.Token)
		r.Header.Set("X-NeoRead-Discard-Creation", key)
		out := httptest.NewRecorder()
		s.Handler().ServeHTTP(out, r)
		return out.Code
	}
	if status := discard(id()); status != 409 {
		t.Fatal(status)
	}
	if status := discard(token); status != 200 {
		t.Fatal(status)
	}
	session = createLibraryTest(t, s, payload(token))
	userDataExec(t, s, "INSERT INTO library_chat_messages VALUES(?,?,?,?)", id(), session.ID, "{}", now())
	if status := discard(token); status != 409 {
		t.Fatal(status)
	}
	if out := request(t, s, "POST", path+"/chat", strings.NewReader(`{"userMessageId":"not-an-id","question":"Hello"}`)); out.Code != 400 {
		t.Fatal(out.Code)
	}
}

func TestLibraryProposalOwnership(t *testing.T) {
	s, r := userDataFixture(t)
	session := createLibraryTest(t, s, "{}")
	for _, action := range []string{"apply", "dismiss"} {
		p := previewProposal(t, r, "propose_note_update", `{"content":"library review"}`)
		m := Message{ID: id(), Role: "assistant", SessionID: session.ID, Proposals: []ActionProposal{p}}
		userDataExec(t, s, "INSERT INTO library_chat_messages VALUES(?,?,?,?)", m.ID, session.ID, jsonText(m), now())
		out := request(t, s, "POST", "/api/chat/proposals/"+p.ID+"/"+action, strings.NewReader("{}"))
		if out.Code != 200 {
			t.Fatal(out.Code, out.Body.String())
		}
		history, err := s.Store.libraryHistory(t.Context(), session.ID)
		if err != nil || history[len(history)-1].Proposals[0].Status == proposalPending {
			t.Fatal(history, err)
		}
	}
	if out := request(t, s, "DELETE", librarySessionsPath+"/"+session.ID, nil); out.Code != 200 {
		t.Fatal(out.Code)
	}
	var n int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM chat_proposals WHERE library_message_id IS NOT NULL").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}

func TestLibraryQuestionAnswerBinding(t *testing.T) {
	s, _, _ := libraryFixture(t)
	session := createLibraryTest(t, s, "{}")
	r := discoveryContext(t, s, session.Scope)
	a := Annotation{ID: "q", DocumentID: "doc", Kind: "question", Note: "A question", Location: json.RawMessage(`{"type":"epub","href":"a.xhtml"}`)}
	userDataExec(t, s, "INSERT INTO annotations VALUES(?,?,?)", a.ID, a.DocumentID, jsonText(a))
	p := previewProposal(t, r, "propose_annotation", `{"action":"answer_question","documentId":"doc","annotationId":"q"}`)
	m := Message{ID: id(), SessionID: session.ID, Role: "assistant", Content: "Bound library answer", Proposals: []ActionProposal{p}, LibraryScopeKey: "internal"}
	userDataExec(t, s, "INSERT INTO library_chat_messages VALUES(?,?,?,?)", m.ID, session.ID, jsonText(m), now())
	path := "/api/documents/doc/annotations/q/answer"
	if out := request(t, s, "GET", path, nil); out.Code != 404 {
		t.Fatal("unconfirmed answer available", out.Code)
	}
	out := request(t, s, "POST", "/api/chat/proposals/"+p.ID+"/apply", strings.NewReader("{}"))
	if out.Code != 200 || !strings.Contains(out.Body.String(), m.ID) {
		t.Fatal(out.Code, out.Body.String())
	}
	out = request(t, s, "GET", path, nil)
	var linked Message
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &linked) != nil || linked.ID != m.ID || linked.Content != m.Content || linked.LibraryScopeKey != "" {
		t.Fatal("bound library answer unavailable", out.Code, out.Body.String())
	}
	for _, wrong := range []string{"/api/documents/pdf-one/annotations/q/answer", "/api/documents/doc/annotations/unknown/answer"} {
		if out := request(t, s, "GET", wrong, nil); out.Code != 404 {
			t.Fatal(wrong, out.Code)
		}
	}
	if out := request(t, s, "DELETE", librarySessionsPath+"/"+session.ID, nil); out.Code != 200 {
		t.Fatal(out.Code)
	}
	question, err := readQuestion(t.Context(), s.Store.DB, "doc", "q")
	if err != nil || question.AnswerID != "" || question.Note != a.Note {
		t.Fatal("session deletion left a dangling link", question, err)
	}
	if out := request(t, s, "GET", path, nil); out.Code != 404 {
		t.Fatal("deleted answer still accessible", out.Code)
	}
}

func TestLibraryChatSSEUsageMentionsReplayAndStop(t *testing.T) {
	piTestRuntime(t)
	s, _, pdf := libraryFixture(t)
	key := pdf.DocumentID + "-" + pdf.Passages[0].ID
	var calls atomic.Int32
	started := make(chan struct{})
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if continueTestModels(w, r) {
			return
		}
		var payload struct {
			Messages []toolCompletionMessage
			Tools    []any
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil || json.Unmarshal(raw, &payload) != nil {
			t.Error("bad provider request")
			return
		}
		switch calls.Add(1) {
		case 1:
			if len(payload.Tools) == 0 {
				t.Error("no library tools")
			}
			var user, system string
			for _, m := range payload.Messages {
				if m.Role == "user" {
					user = jsonText(m.Content)
				} else if m.Role == "system" || m.Role == "developer" {
					system = jsonText(m.Content)
				}
			}
			if !strings.Contains(user, "mention-pdf") || strings.Contains(system, "mention-pdf") {
				t.Error("mention outside user turn")
			}
			writeToolReply(w, "search_document", `{"query":"spectral","documentId":"pdf-one"}`)
		case 2:
			if !strings.Contains(jsonText(payload.Messages), key) {
				t.Error("mentioned paper was not retrieved")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			data := map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]string{"content": "Result [" + key + "]"}, "finish_reason": "stop"}}, "usage": map[string]int{"prompt_tokens": 9, "completion_tokens": 2, "total_tokens": 11}}
			fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", jsonText(data))
		case 3:
			if strings.Contains(string(raw), "spectral adaptation") || strings.Contains(string(raw), "mention-pdf") || strings.Contains(string(raw), key) {
				t.Error("a previous turn's mentioned paper reached the provider")
			}
			close(started)
			select {
			case <-release:
			case <-r.Context().Done():
			}
		default:
			writeAPIReply(w, "retried answer")
		}
	}))
	defer upstream.Close()
	defer close(release)
	configureContinueTestAPI(t, s, upstream.URL)
	session := createLibraryTest(t, s, `{"scope":{"mode":"custom","documentIds":["doc"]}}`)
	path := librarySessionsPath + "/" + session.ID
	questionID := id()
	stream := request(t, s, "POST", path+"/chat", strings.NewReader(fmt.Sprintf(`{"userMessageId":"%s","question":"Compare","mentions":[{"kind":"document","id":"pdf-one","label":"mention-pdf"}]}`, questionID)))
	for _, event := range []string{"status", "activity", "tool", "read_sources", "delta", "usage", "done"} {
		if !strings.Contains(stream.Body.String(), "event: "+event+"\n") {
			t.Fatal(event, stream.Code, stream.Body.String())
		}
	}
	run := stream.Header().Get("X-NeoRead-Run-ID")
	replay := request(t, s, "GET", "/api/library/chat-runs/"+run+"/stream", nil)
	if replay.Body.String() != stream.Body.String() || calls.Load() != 2 {
		t.Fatal("replay diverged", replay.Body.String())
	}
	history, err := s.Store.libraryHistory(t.Context(), session.ID)
	if err != nil || len(history) != 2 || history[0].ID != questionID || len(history[0].Mentions) != 1 || history[1].Usage == nil || history[1].Usage.TotalTokens <= 0 || !strings.Contains(string(history[1].References), key) {
		t.Fatal(history, err)
	}
	failed := make(chan *httptest.ResponseRecorder, 1)
	go func() { failed <- request(t, s, "POST", path+"/chat", strings.NewReader(`{"question":"Wait"}`)) }()
	select {
	case <-started:
	case <-time.After(15 * time.Second):
		t.Fatal("provider did not start")
	}
	out := request(t, s, "GET", path+"/messages", nil)
	var state struct{ LatestRun ChatRun }
	if json.Unmarshal(out.Body.Bytes(), &state) != nil || state.LatestRun.Status != "running" {
		t.Fatal(out.Body.String())
	}
	if out = request(t, s, "DELETE", path, nil); out.Code != 409 {
		t.Fatal("active session deleted")
	}
	attached := make(chan *httptest.ResponseRecorder, 1)
	go func() { attached <- request(t, s, "GET", "/api/library/chat-runs/"+state.LatestRun.ID+"/stream", nil) }()
	if out = request(t, s, "POST", path+"/chat/stop", nil); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	a, b := <-failed, <-attached
	if !strings.Contains(a.Body.String(), "event: error") || strings.Contains(a.Body.String(), "event: done") || a.Body.String() != b.Body.String() {
		t.Fatal(a.Body.String(), b.Body.String())
	}
	hist, _ := s.Store.libraryHistory(t.Context(), session.ID)
	if len(hist) != 3 || hist[2].Role != "user" || !chatMessageIDPattern.MatchString(hist[2].ID) {
		t.Fatal(hist)
	}
	out = request(t, s, "POST", path+"/chat", strings.NewReader(`{"regenerate":true}`))
	final, err := s.Store.libraryHistory(t.Context(), session.ID)
	if !strings.Contains(out.Body.String(), "event: done") || err != nil || len(final) != 4 || final[2].ID != hist[2].ID || final[3].Content != "retried answer" {
		t.Fatal(out.Body.String(), final, err)
	}
}

func TestLibraryToollessChatCachePrefixAndScope(t *testing.T) {
	piTestRuntime(t)
	s, _, _ := libraryFixture(t)
	var firstSystem string
	var calls atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if continueTestModels(w, r) {
			return
		}
		raw, _ := io.ReadAll(r.Body)
		var body struct {
			Messages []toolCompletionMessage
			Tools    []any
		}
		if json.Unmarshal(raw, &body) != nil {
			t.Error("bad request")
		}
		if len(body.Tools) != 0 {
			t.Errorf("tool-less adapter registered %d tools", len(body.Tools))
		}
		system, user := "", ""
		for _, m := range body.Messages {
			if m.Role == "system" || m.Role == "developer" {
				system = jsonText(m.Content)
			}
			if m.Role == "user" {
				user = jsonText(m.Content)
			}
		}
		call := calls.Add(1)
		if call == 1 {
			firstSystem = system
			if !strings.Contains(user, "spectral adaptation") || !strings.Contains(user, "COBALT-19") {
				t.Error("round robin omitted matching paper")
			}
			writeConversationReply(w, "Prior answer discusses the private sample", "")
			return
		}
		if system != firstSystem || !strings.Contains(user, "COBALT-19") || strings.Contains(string(raw), "spectral adaptation") || strings.Contains(string(raw), "private sample") {
			t.Error("provider received an out-of-scope question, passage or answer, or lost scoped retrieval")
		}
		if call > 2 && !strings.Contains(string(raw), "Current scope answer") {
			t.Error("provider lost prior answer under unchanged scope")
		}
		writeConversationReply(w, "Current scope answer", "")
	}))
	defer up.Close()
	cfg := configureContinueTestAPI(t, s, up.URL)
	cap := cfg.Capabilities["api:test"]
	cap.Tools = "unsupported"
	cfg.Capabilities["api:test"] = cap
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}
	session := createLibraryTest(t, s, "{}")
	path := librarySessionsPath + "/" + session.ID
	for turn, effort := range []string{"low", "high", "high", "low"} {
		question := "cobalt"
		if turn == 0 {
			question = "cobalt private sample"
		}
		if turn == 2 {
			// A new provider or missing cache rebuilds from the scoped transcript.
			userDataExec(t, s, "DELETE FROM library_chat_conversations WHERE session_id=?", session.ID)
		}
		if turn == 1 {
			out := request(t, s, "PATCH", path, strings.NewReader(`{"scope":{"mode":"custom","documentIds":["doc"]}}`))
			if out.Code != 200 {
				t.Fatal(out.Code)
			}
		}
		out := request(t, s, "POST", path+"/chat", strings.NewReader(jsonText(map[string]string{"question": question, "effort": effort})))
		if !strings.Contains(out.Body.String(), "event: done") {
			t.Fatal(out.Body.String())
		}
	}
	visible := request(t, s, "GET", path+"/messages", nil)
	if visible.Code != 200 || !strings.Contains(visible.Body.String(), "Prior answer discusses the private sample") || strings.Contains(visible.Body.String(), "libraryScopeKey") {
		t.Fatal("scope change altered visible history or exposed internal context keys")
	}
	var count int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM library_chat_conversations WHERE session_id=?", session.ID).Scan(&count); err != nil || count != 1 {
		t.Fatal("effort or scope fragmented cache", count, err)
	}
}

func TestLibraryCheckpointContinuesWithChangedPaper(t *testing.T) {
	const followUp = "Compare only the evidence already read."
	piTestRuntime(t)
	s, ep, pdf := libraryFixture(t)
	bad := pdf.DocumentID + "-" + pdf.Passages[0].ID
	good := ep.DocumentID + "-" + ep.Passages[0].ID
	var reads atomic.Int32
	var resume atomic.Bool
	var calls atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if continueTestModels(w, r) {
			return
		}
		raw, _ := io.ReadAll(r.Body)
		calls.Add(1)
		if !strings.Contains(string(raw), pdf.Passages[0].Text) {
			reads.Add(1)
			writeToolReply(w, "read_passage", jsonText(map[string]string{"blockId": bad}))
			return
		}
		if !strings.Contains(string(raw), ep.Passages[0].Text) {
			reads.Add(1)
			writeToolReply(w, "read_passage", jsonText(map[string]string{"blockId": good}))
			return
		}
		if !resume.Load() {
			w.WriteHeader(502)
			return
		}
		if strings.Count(string(raw), followUp) != 1 {
			t.Error("provider did not receive the follow-up with the saved tool results")
		}
		writeAPIReply(w, "Evidence ["+bad+", "+good+"]")
	}))
	defer up.Close()
	configureContinueTestAPI(t, s, up.URL)
	session := createLibraryTest(t, s, "{}")
	path := librarySessionsPath + "/" + session.ID + "/chat"
	failed := request(t, s, "POST", path, strings.NewReader(`{"question":"question","effort":"low"}`))
	run := failed.Header().Get("X-NeoRead-Run-ID")
	if run == "" || !strings.Contains(failed.Body.String(), "event: error") || reads.Load() != 2 {
		t.Fatal(failed.Body.String())
	}
	// Crash with a committed checkpoint, then reopen the library after a reparse.
	userDataExec(t, s, "UPDATE library_chat_runs SET body=json_set(body,'$.status','running') WHERE id=?", run)
	userDataExec(t, s, "UPDATE document_corpora SET revision=? WHERE document_id=?", sourceKey("new revision"), pdf.DocumentID)
	store, err := OpenStore(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	next := NewServer(store, "test-secret", "")
	defer next.Close()
	resume.Store(true)
	for _, tc := range []struct {
		request map[string]string
		status  int
	}{
		{map[string]string{"continueRunId": run, "question": "another question", "continuationPrompt": followUp}, 409},
		{map[string]string{"continueRunId": run, "continuationPrompt": strings.Repeat("续", 4001)}, 400},
		{map[string]string{"question": "new question", "continuationPrompt": followUp}, 400},
	} {
		if rejected := request(t, next, "POST", path, strings.NewReader(jsonText(tc.request))); rejected.Code != tc.status {
			t.Fatalf("expected %d, got %d %s", tc.status, rejected.Code, rejected.Body.String())
		}
	}
	before := calls.Load()
	continueRun := func() *httptest.ResponseRecorder {
		return request(t, next, "POST", path, strings.NewReader(jsonText(map[string]string{"continueRunId": run, "continuationPrompt": followUp})))
	}
	userDataExec(t, next, "UPDATE documents SET library='books' WHERE id=?", pdf.DocumentID)
	if out := continueRun(); out.Code != 409 || calls.Load() != before {
		t.Fatal("checkpoint replayed a paper moved to books", out.Code)
	}
	userDataExec(t, next, "UPDATE documents SET library='papers' WHERE id=?", pdf.DocumentID)
	var checkpointKey string
	if err := store.DB.QueryRow("SELECT body->>'$.piCheckpoint.conversation.libraryScopeKey' FROM library_chat_runs WHERE id=?", run).Scan(&checkpointKey); err != nil {
		t.Fatal(err)
	}
	userDataExec(t, next, "UPDATE library_chat_runs SET body=json_remove(body,'$.piCheckpoint.conversation.libraryScopeKey') WHERE id=?", run)
	if out := continueRun(); out.Code != 409 || calls.Load() != before {
		t.Fatal("checkpoint without scope provenance was replayed", out.Code)
	}
	userDataExec(t, next, "UPDATE library_chat_runs SET body=json_set(body,'$.piCheckpoint.conversation.libraryScopeKey',?) WHERE id=?", checkpointKey, run)
	out := continueRun()
	if out.Header().Get("X-NeoRead-Run-ID") != run || !strings.Contains(out.Body.String(), "event: done") || reads.Load() != 2 {
		t.Fatal(out.Code, out.Body.String())
	}
	history, err := store.libraryHistory(t.Context(), session.ID)
	if err != nil || len(history) != 2 || history[0].Content != "question" {
		t.Fatal(history, err)
	}
	answer := history[1]
	if strings.Contains(answer.Content, bad) || !strings.Contains(answer.Content, good) || !strings.Contains(answer.Content, "已更新") || strings.Contains(string(answer.References), bad) || !strings.Contains(string(answer.References), good) {
		t.Fatal(answer)
	}
	if valid := request(t, next, "GET", "/api/documents/"+ep.DocumentID+"/messages/"+answer.ID+"/sources/"+good, nil); valid.Code != 200 {
		t.Fatal(valid.Code, valid.Body.String())
	}
	var attempt string
	if err = store.DB.QueryRow("SELECT body->>'$.readSourceScope.attemptId' FROM library_chat_runs WHERE id=?", run).Scan(&attempt); err != nil {
		t.Fatal(err)
	}
	live := request(t, next, "GET", "/api/documents/"+ep.DocumentID+"/chat-sessions/"+session.ID+"/runs/"+run+"/read-sources/"+attempt+"/"+good, nil)
	if live.Code != 200 || !strings.Contains(live.Body.String(), ep.Passages[0].Text) {
		t.Fatal(live.Code, live.Body.String())
	}
}

func TestLibraryAdmissionSharesGlobalChatLimit(t *testing.T) {
	s, _, _ := libraryFixture(t)
	configureContinueTestAPI(t, s, "http://127.0.0.1:10000")
	session := createLibraryTest(t, s, "{}")
	s.chatRuns = map[string]*chatRun{}
	for range maxConcurrentChats {
		s.chatRuns[id()] = &chatRun{}
	}
	res := request(t, s, "POST", librarySessionsPath+"/"+session.ID+"/chat", strings.NewReader(`{"question":"q"}`))
	if res.Code != 429 {
		t.Fatal(res.Code, res.Body.String())
	}
	history, err := s.Store.libraryHistory(t.Context(), session.ID)
	if err != nil || len(history) != 0 {
		t.Fatal(history, err)
	}
}

func TestLibraryProposalMigrationPreservesDocumentOwners(t *testing.T) {
	s, r := userDataFixture(t)
	p := previewProposal(t, r, "propose_note_update", `{"content":"migration test"}`)
	owner := savePreview(t, s, p)
	// Recreate the pre-M2.1 schema with an existing indexed proposal.
	userDataExec(t, s, `DROP TRIGGER index_library_proposals; DROP TRIGGER index_assistant_proposals; DROP TABLE chat_proposals;
 CREATE TABLE chat_proposals(id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,document_id TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE INDEX chat_proposals_message ON chat_proposals(message_id);
 CREATE TRIGGER index_assistant_proposals AFTER INSERT ON messages BEGIN SELECT 1; END;`)
	userDataExec(t, s, "INSERT INTO chat_proposals VALUES(?,?,?,?)", p.ID, owner, "doc", p.CreatedAt)
	store, err := OpenStore(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	migrated := NewServer(store, "test-secret", "")
	confirmPreview(t, migrated, p, "apply", "{}", 200)
	session := createLibraryTest(t, migrated, "{}")
	m := Message{ID: id(), Role: "assistant", SessionID: session.ID, Proposals: []ActionProposal{p}}
	if _, err = store.DB.Exec("INSERT INTO library_chat_messages VALUES(?,?,?,?)", m.ID, m.SessionID, jsonText(m), now()); err == nil {
		t.Fatal("cross-table duplicate proposal was accepted")
	}
}
