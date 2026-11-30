package neoread

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const librarySessionsPath = "/api/library/chat-sessions"

func putLibraryTestDocument(t *testing.T, s *Server, documentID, library string) {
	t.Helper()
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES(?,'pdf',?,'',1,?,?,?)", documentID, documentID, now(), now(), library); err != nil {
		t.Fatal(err)
	}
}

func librarySessionRequest(t *testing.T, s *Server, sessionID, title string, manual bool, documentIDs ...string) *httptest.ResponseRecorder {
	t.Helper()
	return request(t, s, http.MethodPost, librarySessionsPath, strings.NewReader(jsonText(map[string]any{
		"title": title, "titleManual": manual, "id": sessionID, "provider": "api",
		"scope": libraryChatScope{Category: "全部论文", CategoryKey: "all", DocumentIDs: documentIDs},
	})))
}

func TestLibraryChatSessionsKeepScopeAndRoutesIsolated(t *testing.T) {
	s := testServer(t)
	putLibraryTestDocument(t, s, "paper-a", "papers")
	putLibraryTestDocument(t, s, "paper-b", "papers")
	putLibraryTestDocument(t, s, "book-c", "books")
	sessionID := "library-" + id()
	if out := librarySessionRequest(t, s, sessionID, "", false, "book-c"); out.Code != http.StatusConflict {
		t.Fatalf("book accepted as paper: %d %s", out.Code, out.Body.String())
	}
	out := librarySessionRequest(t, s, sessionID, "初始标题", true, "paper-b", "paper-a", "paper-a")
	var session libraryChatSession
	if out.Code != 201 || json.Unmarshal(out.Body.Bytes(), &session) != nil ||
		session.ID != sessionID || session.DocumentID != libraryChatOwner || !session.TitleManual ||
		strings.Join(session.Scope.DocumentIDs, ",") != "paper-a,paper-b" {
		t.Fatal(out.Code, out.Body.String())
	}
	if out = librarySessionRequest(t, s, sessionID, "retry", false, "paper-a", "paper-b"); out.Code != 201 || !strings.Contains(out.Body.String(), session.Title) {
		t.Fatalf("equal scope retry changed session: %d %s", out.Code, out.Body.String())
	}
	if out = librarySessionRequest(t, s, sessionID, "", false, "paper-a"); out.Code != http.StatusConflict {
		t.Fatalf("session ID reused for different scope: %d %s", out.Code, out.Body.String())
	}
	realSession := request(t, s, http.MethodPost, "/api/documents/paper-a/chat-sessions", strings.NewReader(`{"provider":"api"}`))
	var real ChatSession
	if realSession.Code != 201 || json.Unmarshal(realSession.Body.Bytes(), &real) != nil {
		t.Fatal(realSession.Code, realSession.Body.String())
	}
	for _, path := range []string{
		"/api/documents/library/chat-sessions/" + sessionID + "/messages",
		"/api/documents/paper-a/chat-sessions/" + sessionID + "/messages",
		librarySessionsPath + "/" + real.ID + "/messages",
	} {
		if out = request(t, s, http.MethodGet, path, nil); out.Code != http.StatusNotFound {
			t.Fatalf("cross-owner route %s: %d", path, out.Code)
		}
	}
	unauthenticated := httptest.NewRecorder()
	s.Handler().ServeHTTP(unauthenticated, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:17840"+librarySessionsPath, nil))
	if unauthenticated.Code != http.StatusUnauthorized {
		t.Fatalf("library endpoint bypassed local authentication: %d", unauthenticated.Code)
	}

	sessionPath := librarySessionsPath + "/" + sessionID
	out = request(t, s, http.MethodPatch, sessionPath, strings.NewReader(`{"title":"新标题"}`))
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &session) != nil || session.Title != "新标题" || session.Scope.CategoryKey != "all" || !session.TitleManual {
		t.Fatal(out.Code, out.Body.String())
	}

	reopened, err := OpenStore(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.DB.Close() })
	s = NewServer(reopened, "test-secret", "")
	t.Cleanup(s.Close)
	out = request(t, s, http.MethodGet, librarySessionsPath, nil)
	var sessions []libraryChatSession
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &sessions) != nil || len(sessions) != 1 || sessions[0].ID != sessionID || sessions[0].Title != "新标题" {
		t.Fatal(out.Code, out.Body.String())
	}
	if out = request(t, s, http.MethodDelete, sessionPath, nil); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	if out = request(t, s, http.MethodGet, librarySessionsPath, nil); out.Code != 200 || strings.TrimSpace(out.Body.String()) != "[]" {
		t.Fatal(out.Code, out.Body.String())
	}
	if _, err = reopened.chatSession("paper-a", real.ID); err != nil {
		t.Fatal("library deletion touched a paper chat", err)
	}
}

func libraryTestPassage(t *testing.T, s *Server, paperID, text string) string {
	t.Helper()
	putLibraryTestDocument(t, s, paperID, "papers")
	doc, err := s.Store.Document(paperID)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(s.Store.File(doc), []byte("test original"), 0600); err != nil {
		t.Fatal(err)
	}
	dir := s.analysisDir(paperID)
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	manifest := layoutManifest{Pages: 1, Blocks: []PDFBlock{
		{ID: "p1-b1", Page: 1, Label: "text", Text: text, Bounds: pdfPageBounds{X: .1, Y: .2, Width: .7, Height: .1}},
	}}
	if err = os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(jsonText(manifest)), 0600); err != nil {
		t.Fatal(err)
	}
	corpus, err := s.documentCorpus(t.Context(), paperID, nil)
	if err != nil || len(corpus.Passages) != 1 {
		t.Fatal(corpus, err)
	}
	return libraryBlockID(paperID, corpus.Passages[0].ID)
}

func TestLibraryChatRunContinuesPersistsAndCancels(t *testing.T) {
	piTestRuntime(t)
	s := testServer(t)
	const passage = "The scoped library evidence describes the voting protocol."
	block := libraryTestPassage(t, s, "paper-a", passage)
	libraryTestPassage(t, s, "excluded-paper", "EXCLUDED-PAPER-SECRET.")
	var resumed atomic.Bool
	var toolCalls atomic.Int32
	cancelStarted := make(chan struct{}, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if continueTestModels(w, r) {
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			return
		}
		if strings.Contains(string(body), "EXCLUDED-PAPER-SECRET") {
			t.Error("request leaked a paper outside the saved scope")
		}
		if strings.Contains(string(body), "CANCEL-LIBRARY-TURN") {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"partial response\"}}]}\n\n")
			w.(http.Flusher).Flush()
			select {
			case cancelStarted <- struct{}{}:
			default:
			}
			select {
			case <-r.Context().Done():
			case <-time.After(15 * time.Second):
				t.Error("cancel did not reach the upstream worker")
			}
			return
		}
		if !strings.Contains(string(body), passage) {
			toolCalls.Add(1)
			writeToolReply(w, "read_passage", jsonText(map[string]string{"blockId": block}))
			return
		}
		if !resumed.Load() {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(w, `{"error":{"message":"temporary upstream failure"}}`)
			return
		}
		writeAPIReply(w, "本次结论见原文 [S1]。")
	}))
	defer upstream.Close()
	configureContinueTestAPI(t, s, upstream.URL)

	sessionID := "library-" + id()
	if out := librarySessionRequest(t, s, sessionID, "新会话", true, "paper-a"); out.Code != 201 {
		t.Fatal(out.Code, out.Body.String())
	}
	path := librarySessionsPath + "/" + sessionID
	start := func(prompt string) ChatRun {
		t.Helper()
		out := request(t, s, http.MethodPost, path+"/chat", strings.NewReader(jsonText(map[string]any{
			"provider": "api", "prompt": prompt, "webSearch": false,
		})))
		var run ChatRun
		if out.Code != 202 || json.Unmarshal(out.Body.Bytes(), &run) != nil || run.DocumentID != libraryChatOwner || run.SessionID != sessionID {
			t.Fatal(out.Code, out.Body.String())
		}
		return run
	}
	run := start("CONTINUE-LIBRARY-TURN")
	runPath := path + "/runs/" + run.ID
	record := awaitRunTest(t, s, run)
	if record.Status != "failed" || !record.Resumable || toolCalls.Load() != 1 {
		t.Fatalf("library checkpoint was not retained: %+v, tool calls=%d", record.ChatRun, toolCalls.Load())
	}
	row, err := s.Store.chatSession(libraryChatOwner, sessionID)
	if err != nil || row.Title != "新会话" {
		t.Fatal("manual title changed on send", row, err)
	}
	if messages, err := s.Store.chatHistory(libraryChatOwner, sessionID); err != nil || len(messages) != 1 || messages[0].Role != "user" {
		t.Fatal("failed run persisted an assistant answer", messages, err)
	}

	resumed.Store(true)
	out := request(t, s, http.MethodPost, runPath+"/continue", nil)
	if out.Code != 202 {
		t.Fatal(out.Code, out.Body.String())
	}
	if record = awaitRunTest(t, s, run); record.Status != "completed" || toolCalls.Load() != 1 {
		t.Fatalf("continued library run replayed the tool or failed: %+v, tool calls=%d", record.ChatRun, toolCalls.Load())
	}
	out = request(t, s, http.MethodGet, path+"/messages", nil)
	var history []Message
	if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &history) != nil || len(history) != 2 || history[1].Role != "assistant" || !strings.Contains(history[1].Content, "[S1]") {
		t.Fatal(out.Code, out.Body.String())
	}
	var refs []documentEvidence
	if err = json.Unmarshal(history[1].References, &refs); err != nil || len(refs) != 1 ||
		refs[0].DocumentID != "paper-a" || refs[0].BlockID != block || refs[0].SourceID != "S1" || refs[0].Text != passage {
		t.Fatalf("saved evidence missing or duplicated: %s (%v)", history[1].References, err)
	}
	sourcePath := path + "/messages/" + history[1].ID + "/sources/S1"
	if out = request(t, s, http.MethodGet, sourcePath, nil); out.Code != 200 ||
		!strings.Contains(out.Body.String(), `"documentId":"paper-a"`) || !strings.Contains(out.Body.String(), `"page":1`) {
		t.Fatal(out.Code, out.Body.String())
	}
	if out = request(t, s, http.MethodGet, runPath+"/events", nil); out.Code != 200 || !strings.Contains(out.Body.String(), "event: done") {
		t.Fatal(out.Code, out.Body.String())
	}
	cancelRun := start("CANCEL-LIBRARY-TURN")
	select {
	case <-cancelStarted:
	case <-time.After(15 * time.Second):
		t.Fatal("library cancel fixture never reached the provider")
	}
	if out = request(t, s, http.MethodDelete, path, nil); out.Code != http.StatusConflict {
		t.Fatalf("active library session could be deleted: %d", out.Code)
	}
	if out = request(t, s, http.MethodPost, path+"/runs/"+cancelRun.ID+"/cancel", nil); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	if record = awaitRunTest(t, s, cancelRun); record.Status != "cancelled" {
		t.Fatal(record.ChatRun)
	}
	history, err = s.Store.chatHistory(libraryChatOwner, sessionID)
	if err != nil || len(history) != 3 || history[2].Role != "user" {
		t.Fatal("stopped answer was persisted or previous turn was lost", history, err)
	}
}
