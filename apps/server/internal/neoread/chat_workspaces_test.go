package neoread

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestRegisterChatWorkspaceAndCreateSession(t *testing.T) {
	s := testServer(t)
	documents := filepath.Join(t.TempDir(), "Documents")
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", documents)
	const registry = "/api/chat-workspaces"
	const sessions = "/api/chat-sessions"
	send := func(method, path, body string, status int) []byte {
		t.Helper()
		out := request(t, s, method, path, strings.NewReader(body))
		if out.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, out.Code, status, out.Body)
		}
		return out.Body.Bytes()
	}
	register := func(directory string) chatWorkspace {
		t.Helper()
		return decodeBody[chatWorkspace](t, send("POST", registry, jsonText(map[string]string{"directory": directory}), 200))
	}

	out := httptest.NewRecorder()
	s.Handler().ServeHTTP(out, httptest.NewRequest("POST", "http://127.0.0.1:17840"+registry, strings.NewReader(`{"directory":"/"}`)))
	if out.Code != 401 {
		t.Fatal(out.Code, out.Body.String())
	}
	send("POST", registry, `{"directory":"relative"}`, 400)
	project := t.TempDir()
	canonical, err := filepath.EvalSymlinks(project)
	if err != nil {
		t.Fatal(err)
	}
	first, duplicate := register(project+string(filepath.Separator)+"."), register(canonical)
	if first.ID == "" || first != duplicate || first.Directory != canonical || first.IsDefault || first.Name != filepath.Base(canonical) {
		t.Fatal(first, duplicate)
	}
	if got := decodeBody[[]ChatSession](t, send("GET", sessions, "", 200)); len(got) != 0 {
		t.Fatalf("registration must not create sessions: %+v", got)
	}
	send("POST", sessions, `{"provider":"api","workspaceId":"missing"}`, 404)
	selected := decodeBody[ChatSession](t, send("POST", sessions, jsonText(map[string]string{"provider": "api", "workspaceId": first.ID}), 201))
	saved, err := s.Store.chatSession("", selected.ID)
	if err != nil || selected.WorkDirectory != canonical || saved.WorkDirectory != canonical || saved.WorkPermission != workDefault || saved.WorkExtensions {
		t.Fatal(selected, saved, err)
	}
	if got := decodeBody[[]chatWorkspace](t, send("GET", registry, "", 200)); len(got) != 1 || got[0] != first {
		t.Fatalf("explicit selection must not promote a workspace: %+v", got)
	}
	if _, err := os.Stat(documents); !os.IsNotExist(err) {
		t.Fatalf("explicit selection must not prepare a default folder: %v", err)
	}
	fallback := decodeBody[ChatSession](t, send("POST", sessions, `{"provider":"api"}`, 201))
	got := decodeBody[[]chatWorkspace](t, send("GET", registry, "", 200))
	if len(got) != 2 || !got[0].IsDefault || got[1] != first || fallback.WorkDirectory != got[0].Directory || fallback.WorkPermission != workDefault {
		t.Fatal(got, fallback)
	}
	if duplicate := register(got[0].Directory); duplicate != got[0] {
		t.Fatal("duplicate registration changed the default:", duplicate, got[0])
	}
	if err := os.Remove(project); err != nil {
		t.Fatal(err)
	}
	send("POST", sessions, jsonText(map[string]string{"provider": "api", "workspaceId": first.ID}), 409)
	if err := os.Remove(got[0].Directory); err != nil {
		t.Fatal(err)
	}
	unavailable := decodeBody[ChatSession](t, send("POST", sessions, `{"provider":"api"}`, 201))
	if unavailable.WorkDirectory != "" || unavailable.WorkPermission != workDefault || unavailable.WorkExtensions {
		t.Fatal(unavailable)
	}
	if got := decodeBody[[]ChatSession](t, send("GET", sessions, "", 200)); len(got) != 3 {
		t.Fatalf("unknown and stale workspace IDs must not create sessions: %+v", got)
	}
	if err := os.Mkdir(got[0].Directory, 0700); err != nil {
		t.Fatal(err)
	}
	s.chatMu.Lock()
	status, err := s.ensureSessionWorkspace(t.Context(), &unavailable)
	s.chatMu.Unlock()
	if err != nil || status != 200 || unavailable.WorkDirectory != got[0].Directory || unavailable.WorkPermission != workDefault {
		t.Fatal("late assignment changed the permission", unavailable, status, err)
	}
}

func TestDefaultDirectoryBeforeWorkbenchConsent(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	root := t.TempDir()
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", root)
	const path = "/api/chat-workspaces/default-directory"
	var preview struct{ Directory string }
	res := request(t, s, "POST", path, nil)
	want, err := filepath.EvalSymlinks(filepath.Join(root, "NeoRead", "default-workspace"))
	if err != nil || res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &preview) != nil || preview.Directory != want {
		t.Fatal(res.Code, res.Body.String(), err)
	}
	var count int
	if err := s.Store.DB.QueryRow("SELECT COUNT(*) FROM chat_sessions WHERE document_id IS NULL").Scan(&count); err != nil || count != 0 {
		t.Fatal("directory preview created a session", count, err)
	}
	if err := os.Remove(want); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(want, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if got := request(t, s, "POST", path, nil); got.Code != 409 {
		t.Fatal(got.Code, got.Body.String())
	}
}

func TestChatWorkspaceDefaultAndReusableSelection(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	root := filepath.Join(t.TempDir(), "Documents")
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", root)

	list := func() []chatWorkspace {
		t.Helper()
		out := request(t, s, "GET", "/api/chat-workspaces", nil)
		var workspaces []chatWorkspace
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &workspaces) != nil {
			t.Fatal(out.Code, out.Body.String())
		}
		return workspaces
	}
	patch := func(session ChatSession, fields map[string]string) *httptest.ResponseRecorder {
		t.Helper()
		return request(t, s, "PATCH", "/api/documents/doc/chat-sessions/"+session.ID, strings.NewReader(jsonText(fields)))
	}
	first, second := createSessionTest(t, s), createSessionTest(t, s)
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(root, "NeoRead", "default-workspace")
	for _, session := range []ChatSession{first, second} {
		if session.WorkDirectory != directory || session.WorkPermission != workDefault || session.WorkExtensions {
			t.Fatal(session)
		}
	}
	workspaces := list()
	if len(workspaces) != 1 || !workspaces[0].IsDefault || workspaces[0].Directory != directory ||
		workspaces[0].Name != "默认工作区" || workspaces[0].ID == "" {
		t.Fatal(workspaces)
	}
	if info, err := os.Stat(directory); err != nil || !info.IsDir() {
		t.Fatal(directory, err)
	}
	defaultID := workspaces[0].ID

	project := t.TempDir()
	if out := patch(first, map[string]string{"workDirectory": project}); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	if out := patch(first, map[string]string{"workspaceId": defaultID, "workDirectory": project}); out.Code != 400 {
		t.Fatal(out.Code, out.Body.String())
	}
	workspaces = list()
	if len(workspaces) != 2 || workspaces[0].ID != defaultID || workspaces[1].IsDefault {
		t.Fatal(workspaces)
	}
	if out := patch(second, map[string]string{"workspaceId": workspaces[1].ID}); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	project, err = filepath.EvalSymlinks(project)
	if err != nil {
		t.Fatal(err)
	}
	active, err := s.Store.chatSession("doc", second.ID)
	if err != nil || active.WorkDirectory != project || active.WorkPermission != workDefault || active.WorkExtensions {
		t.Fatal(active, err)
	}
}

func TestChatWorkspaceDefaultDoesNotFollowRedirectedChild(t *testing.T) {
	documents, other := t.TempDir(), t.TempDir()
	if err := os.Symlink(other, filepath.Join(documents, "NeoRead")); err != nil {
		t.Skipf("cannot create a symlink: %v", err)
	}
	if _, err := createDefaultChatWorkspace(documents); err == nil {
		t.Fatal("automatically selected a redirected Work directory")
	}
	if _, err := os.Stat(filepath.Join(other, "default-workspace")); !os.IsNotExist(err) {
		t.Fatal("created a Work directory outside Documents", err)
	}
}

func TestChatWorkspaceRegistryBackfillsExistingSessions(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	session := decodeBody[[]ChatSession](t, workspaceRequest(t, s, "GET", workspaceDocChatsPath, "", 200))[0]
	directory := t.TempDir()
	if _, err := s.Store.DB.Exec("INSERT INTO chat_workspaces(session_id,directory) VALUES(?,?)", session.ID, directory); err != nil {
		t.Fatal(err)
	}
	var previousID string
	for range 2 {
		store, err := OpenLibrary(s.Store.Root)
		if err != nil {
			t.Fatal(err)
		}
		var registered chatWorkspace
		err = store.DB.QueryRow("SELECT id,directory,is_default FROM chat_workspace_registry").Scan(&registered.ID, &registered.Directory, &registered.IsDefault)
		store.DB.Close()
		if err != nil || registered.Directory != directory || registered.IsDefault || registered.ID == "" {
			t.Fatal(registered, err)
		}
		if previousID != "" && registered.ID != previousID {
			t.Fatal("workspace identity changed across opens")
		}
		previousID = registered.ID
	}
}

const (
	workspaceRegistryTestPath = "/api/chat-workspaces"
	workspaceGlobalChatsPath  = "/api/chat-sessions"
	workspaceDocChatsPath     = "/api/documents/doc/chat-sessions"
)

func workspaceRequest(t *testing.T, s *Server, method, path, body string, status int) []byte {
	t.Helper()
	out := request(t, s, method, path, strings.NewReader(body))
	if out.Code != status {
		t.Fatalf("%s %s: got %d want %d: %s", method, path, out.Code, status, out.Body)
	}
	return out.Body.Bytes()
}

func registerWorkspaceTest(t *testing.T, s *Server, directory string) chatWorkspace {
	t.Helper()
	return decodeBody[chatWorkspace](t, workspaceRequest(t, s, "POST", workspaceRegistryTestPath, jsonText(map[string]string{"directory": directory}), 200))
}

func createWorkspaceSessionTest(t *testing.T, s *Server, path, workspaceID string) ChatSession {
	t.Helper()
	req := map[string]string{"provider": "api"}
	if workspaceID != "" {
		req["workspaceId"] = workspaceID
	}
	return decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", path, jsonText(req), 201))
}

func TestChatWorkspaceRenameKeepsDirectoryAndRegistration(t *testing.T) {
	s := testServer(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	original := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, original.ID)
	createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	list := func(server *Server) []chatWorkspace {
		t.Helper()
		return decodeBody[[]chatWorkspace](t, workspaceRequest(t, server, "GET", workspaceRegistryTestPath, "", 200))
	}
	initial := list(s)
	if len(initial) != 2 || !initial[0].IsDefault || initial[1] != original {
		t.Fatal(initial)
	}
	projectPath := workspaceRegistryTestPath + "/" + original.ID
	for _, route := range []struct{ method, path string }{
		{"PATCH", projectPath},
		{"DELETE", projectPath + "/sessions"},
		{"DELETE", projectPath},
	} {
		out := httptest.NewRecorder()
		s.Handler().ServeHTTP(out, httptest.NewRequest(route.method, "http://127.0.0.1:17840"+route.path, strings.NewReader(`{"name":"未授权"}`)))
		if out.Code != 401 {
			t.Fatalf("%s: got %d, want 401", route.method, out.Code)
		}
	}
	for _, body := range []string{`{}`, `{"name":null}`, `{"name":42}`, `{"name":"　 "}`, `{"name":"a\nb"}`, jsonText(map[string]string{"name": strings.Repeat("字", 81)})} {
		workspaceRequest(t, s, "PATCH", projectPath, body, 400)
	}
	workspaceRequest(t, s, "PATCH", workspaceRegistryTestPath+"/missing", `{"name":"新名称"}`, 404)
	rename := func(workspace chatWorkspace, name string) chatWorkspace {
		t.Helper()
		got := decodeBody[chatWorkspace](t, workspaceRequest(t, s, "PATCH", workspaceRegistryTestPath+"/"+workspace.ID, jsonText(map[string]string{"name": " \t" + name + "　"}), 200))
		workspace.Name = name
		if got != workspace {
			t.Fatalf("renamed %+v, want %+v", got, workspace)
		}
		return got
	}
	project := rename(rename(original, "草稿"), "论文资料")
	def := rename(initial[0], strings.Repeat("字", 80))
	if got := registerWorkspaceTest(t, s, original.Directory); got != project {
		t.Fatal("duplicate registration changed project metadata:", got, project)
	}
	if got := registerWorkspaceTest(t, s, def.Directory); got != def {
		t.Fatal("duplicate registration changed default metadata:", got, def)
	}
	if got, err := s.Store.chatSession("", session.ID); err != nil || !reflect.DeepEqual(got, session) {
		t.Fatal("rename changed the bound session:", got, err)
	}
	reopened, err := OpenStore(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.DB.Close()
	reopenedServer := NewServer(reopened, "test-secret", "")
	defer reopenedServer.Close()
	if got := list(reopenedServer); len(got) != 2 || got[0] != def || got[1] != project {
		t.Fatal("display names were not persisted:", got)
	}
}

func TestUnifiedChatSessionAssociationAndWorkspaceFilters(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at)
		VALUES('other','epub','other','',0,'c','u'),('scope','epub','scope','',0,'c','u')`); err != nil {
		t.Fatal(err)
	}
	project := registerWorkspaceTest(t, s, t.TempDir())
	second := registerWorkspaceTest(t, s, t.TempDir())
	list := func(query string) []ChatSession {
		t.Helper()
		return decodeBody[[]ChatSession](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+query, "", 200))
	}
	if len(list("?documentId=doc")) != 0 || len(list("")) != 0 {
		t.Fatal("a filter request created an empty session")
	}
	workspaceRequest(t, s, "POST", workspaceGlobalChatsPath, `{"provider":"api","documentId":"missing"}`, 404)
	workspaceRequest(t, s, "POST", workspaceDocChatsPath, `{"provider":"api","documentId":"other"}`, 400)
	initial := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", workspaceGlobalChatsPath,
		jsonText(map[string]string{"provider": "api", "workspaceId": project.ID, "documentId": "doc"}), 201))
	other := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, second.ID)
	if initial.DocumentID != "doc" || !slices.Equal(initial.RelatedDocumentIDs, []string{"doc"}) || len(list("")) != 2 {
		t.Fatal("initial association created another session or lost its origin", initial)
	}
	if got := list("?documentId=doc"); len(got) != 1 || got[0].HasMessages {
		t.Fatal("empty session reported a transcript", got)
	}
	path := workspaceGlobalChatsPath + "/" + initial.ID
	otherPath := "/api/documents/other/chat-sessions/" + initial.ID
	workspaceRequest(t, s, "GET", path+"/messages", "", 200)
	workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/missing", "", 404)
	workspaceRequest(t, s, "GET", otherPath+"/messages", "", 404)
	workspaceRequest(t, s, "PATCH", otherPath, `{"title":"wrong"}`, 404)
	workspaceRequest(t, s, "DELETE", otherPath, "", 404)
	for _, m := range []Message{
		{ID: "first", SessionID: initial.ID, DocumentID: "doc", Role: "user"},
		{ID: "different-session", SessionID: other.ID, Role: "user"},
		{ID: "unfocused", SessionID: initial.ID, Role: "user", DocumentIDs: []string{"scope"}},
		{ID: "last", SessionID: initial.ID, DocumentID: "other", Role: "user"},
	} {
		if err := s.Store.saveMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	if got := list("?documentId=doc"); len(got) != 1 || !got[0].HasMessages || got[0].LatestRun != nil {
		t.Fatal("missing transcript without a run", got)
	}
	run := ChatRun{ID: "latest", SessionID: initial.ID, DocumentID: "other", UserMessageID: "last", Status: "completed"}
	if _, err := s.Store.DB.Exec(`INSERT INTO chat_runs VALUES(?,?,?)`, run.ID, initial.ID, jsonText(run)); err != nil {
		t.Fatal(err)
	}
	detail := decodeBody[ChatSession](t, workspaceRequest(t, s, "GET", path, "", 200))
	if detail.DocumentID != "doc" || !slices.Equal(detail.RelatedDocumentIDs, []string{"doc", "other", "scope"}) ||
		detail.LatestRun == nil || detail.LatestRun.ID != run.ID || detail.LatestRun.DocumentID != "other" {
		t.Fatal("wrong origin, associations or latest focus", detail)
	}
	for _, query := range []string{"?documentId=doc", "?documentId=scope", "?documentId=other&workspaceId=" + project.ID} {
		if got := list(query); len(got) != 1 || !reflect.DeepEqual(got[0], detail) {
			t.Fatal(query, got)
		}
	}
	if got := list("?documentId=doc&workspaceId=" + second.ID); len(got) != 0 {
		t.Fatal("filters must intersect", got)
	}
	for _, base := range []string{path, otherPath} {
		messages := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", base+"/messages", "", 200))
		if len(messages) != 3 || messages[0].ID != "first" || messages[1].ID != "unfocused" || messages[2].ID != "last" {
			t.Fatal("mixed or truncated session history", messages)
		}
	}
	workspaceRequest(t, s, "PATCH", path, jsonText(map[string]string{"workspaceId": second.ID}), 200)
	if len(list("?workspaceId="+project.ID)) != 0 || len(list("?workspaceId="+second.ID)) != 2 {
		t.Fatal("moving a reader-origin session did not update workspace membership")
	}
}

func TestChatWorkspaceDeleteSessionsAtomicAndScoped(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	target := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	workspaces := decodeBody[[]chatWorkspace](t, workspaceRequest(t, s, "GET", workspaceRegistryTestPath, "", 200))
	def := workspaces[0]
	if !def.IsDefault || def.Directory != target.WorkDirectory {
		t.Fatal(def, target)
	}
	foreignWorkspace := registerWorkspaceTest(t, s, t.TempDir())
	foreign := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, foreignWorkspace.ID)
	defaultReader := decodeBody[[]ChatSession](t, workspaceRequest(t, s, "GET", workspaceDocChatsPath, "", 200))[0]
	document := createWorkspaceSessionTest(t, s, workspaceDocChatsPath, def.ID)
	previous := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, def.ID)
	target = decodeBody[ChatSession](t, workspaceRequest(t, s, "PATCH", workspaceGlobalChatsPath+"/"+target.ID, `{"pinned":true}`, 200))
	db := s.Store.DB
	const legacyID = "legacy-default-session"
	if _, err := db.Exec(`INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at)
		VALUES(?,NULL,'旧会话','api','created','updated')`, legacyID); err != nil {
		t.Fatal(err)
	}
	legacy, err := s.Store.chatSession("", legacyID)
	if err != nil {
		t.Fatal(err)
	}
	question := Message{ID: "keep-workspace-question", SessionID: target.ID, Role: "user", Content: "保留这段对话"}
	if err := s.Store.saveMessage(question); err != nil {
		t.Fatal(err)
	}
	target.HasMessages = true
	const runID = "workspace-saved-run"
	record := chatRunRecord{
		ChatRun:    ChatRun{ID: runID, SessionID: target.ID, UserMessageID: question.ID, Provider: "api", Status: "interrupted", StartedAt: "start", FinishedAt: "finish"},
		Checkpoint: &piCheckpoint{RunID: runID, CanContinue: true, Entries: json.RawMessage(`[{"checkpoint":"保留"}]`)},
	}
	raw := jsonText(record)
	if _, err := db.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", runID, target.ID, raw); err != nil {
		t.Fatal(err)
	}

	if _, err := db.Exec(`INSERT INTO annotations VALUES('answer-note','doc',json_object('answerId',?))`, question.ID); err != nil {
		t.Fatal(err)
	}

	assertSessions := func(wants ...ChatSession) {
		t.Helper()
		for _, want := range wants {
			got, err := s.Store.chatSession(want.DocumentID, want.ID)
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Errorf("saved session = %+v, want %+v, err=%v", got, want, err)
			}
		}
	}
	assertDeleted := func(ids ...string) {
		t.Helper()
		for _, id := range ids {
			if _, err := s.Store.chatSession("", id); !errors.Is(err, sql.ErrNoRows) {
				t.Errorf("session %s survived: %v", id, err)
			}
		}
	}
	deleteAll := func(id string, status int) []byte {
		t.Helper()
		return workspaceRequest(t, s, "DELETE", workspaceRegistryTestPath+"/"+id+"/sessions", "", status)
	}
	info, err := os.Stat(def.Directory)
	if err != nil {
		t.Fatal(err)
	}
	key := [32]byte{1}
	for _, v := range []ChatSession{document, target, foreign} {
		s.workGrants.session(v.ID, v.DocumentID).remember(key, info)
	}
	remembered := func(v ChatSession) bool {
		return s.workGrants.session(v.ID, v.DocumentID).allows(key, info)
	}
	active := &chatRun{cancel: func() { t.Error("bulk delete stopped an active run") }}
	s.chatRuns = map[string]*chatRun{target.ID: active, foreign.ID: active, document.ID: active}
	deleteAll(def.ID, 409)
	assertSessions(target, legacy, previous, foreign, document)
	if s.chatRuns[target.ID] != active {
		t.Fatal("bulk delete changed the active run")
	}
	delete(s.chatRuns, target.ID)
	deleteAll(def.ID, 409) // The active reader alone must veto the entire batch.
	assertSessions(target, legacy, previous, foreign, document, defaultReader)
	delete(s.chatRuns, document.ID)
	s.chatReservations = map[string]bool{legacy.ID: true}
	deleteAll(def.ID, 409)
	assertSessions(target, legacy, previous, foreign, document)
	delete(s.chatReservations, legacy.ID)
	if !remembered(document) || !remembered(target) {
		t.Fatal("a rejected deletion discarded remembered approvals")
	}

	filtered := decodeBody[[]ChatSession](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"?workspaceId="+def.ID, "", 200))
	if got := decodeBody[map[string]int](t, deleteAll(def.ID, 200)); got["deleted"] != 5 || got["deleted"] != len(filtered) {
		t.Fatal("must delete the same bound, pinned and unassigned sessions as listed:", got, filtered)
	}
	assertDeleted(target.ID, legacy.ID, previous.ID, document.ID, defaultReader.ID)
	assertSessions(foreign)
	if remembered(document) || remembered(target) || !remembered(foreign) {
		t.Fatal("only the deleted workspace's reader and workbench sessions should lose approvals")
	}
	if got := decodeBody[map[string]int](t, deleteAll(def.ID, 200)); len(got) != 1 || got["deleted"] != 0 {
		t.Fatal("repeating delete must find nothing:", got)
	}
	deleteAll("missing", 404)
	for table, query := range map[string]string{
		"messages":  "SELECT count(*) FROM messages WHERE json_extract(body,'$.sessionId')=?",
		"chat_runs": "SELECT count(*) FROM chat_runs WHERE session_id=?",
		"sidebar":   "SELECT count(*) FROM chat_session_sidebar WHERE session_id=?",
		"workspace": "SELECT count(*) FROM chat_workspaces WHERE session_id=?",
	} {
		var n int
		if err := db.QueryRow(query, target.ID).Scan(&n); err != nil || n != 0 {
			t.Errorf("%s kept %d rows of the deleted session: %v", table, n, err)
		}
	}
	var answerID string
	if err := db.QueryRow("SELECT json_extract(body,'$.answerId') FROM annotations WHERE id='answer-note'").Scan(&answerID); err != nil || answerID != "" {
		t.Fatal("annotation kept a link to a deleted answer:", answerID, err)
	}
	delete(s.chatRuns, foreign.ID)
	if got := decodeBody[map[string]int](t, deleteAll(foreignWorkspace.ID, 200)); got["deleted"] != 1 {
		t.Fatal("non-default delete must only count its bound sessions:", got)
	}
	assertDeleted(foreign.ID)
}

func TestDeleteGlobalChatSession(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	keep := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	gone := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	document := createWorkspaceSessionTest(t, s, workspaceDocChatsPath, "")
	for _, m := range []Message{
		{ID: "keep-q", SessionID: keep.ID, Role: "user", Content: "保留"},
		{ID: "gone-q", SessionID: gone.ID, Role: "user", Content: "删除"},
	} {
		if err := s.Store.saveMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	path := workspaceGlobalChatsPath + "/" + gone.ID
	s.chatRuns = map[string]*chatRun{gone.ID: {cancel: func() { t.Error("delete stopped an active run") }}}
	workspaceRequest(t, s, "DELETE", path, "", 409)
	delete(s.chatRuns, gone.ID)
	s.chatReservations = map[string]bool{gone.ID: true}
	workspaceRequest(t, s, "DELETE", path, "", 409)
	delete(s.chatReservations, gone.ID)

	if _, err := s.Store.DB.Exec(`INSERT INTO workbench_automations(id,body,status,session_id,created_at,updated_at)
		VALUES('reuse-gone','{}','enabled',?,'c','u'),('reuse-keep','{}','enabled',?,'c','u')`, gone.ID, keep.ID); err != nil {
		t.Fatal(err)
	}

	workspaceRequest(t, s, "DELETE", workspaceGlobalChatsPath+"/"+document.ID, "", 200)
	workspaceRequest(t, s, "DELETE", path, "", 200)
	// A reusing automation starts a new session next time instead of failing.
	for id, want := range map[string]string{"reuse-gone": "", "reuse-keep": keep.ID} {
		var bound string
		if err := s.Store.DB.QueryRow("SELECT session_id FROM workbench_automations WHERE id=?", id).Scan(&bound); err != nil || bound != want {
			t.Fatalf("automation %s bound to %q after delete, want %q: %v", id, bound, want, err)
		}
	}
	workspaceRequest(t, s, "DELETE", path, "", 404)
	workspaceRequest(t, s, "GET", path+"/messages", "", 404)
	if got := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/"+keep.ID+"/messages", "", 200)); len(got) != 1 || got[0].ID != "keep-q" {
		t.Fatal("delete touched another session:", got)
	}
	var n int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM messages WHERE id='gone-q'").Scan(&n); err != nil || n != 0 {
		t.Fatal("deleted session kept its messages:", n, err)
	}
	workspaceRequest(t, s, "GET", workspaceDocChatsPath+"/"+document.ID+"/messages", "", 404)
}

func TestOpenStorePreservesArchivedSessions(t *testing.T) {
	root := t.TempDir()
	store, err := OpenStore(root)
	if err != nil {
		t.Fatal(err)
	}
	chatMigrationExec(t, store.DB, `
		ALTER TABLE chat_session_sidebar ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1));
		INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES
			('old',NULL,'旧','api','c','u'),('other',NULL,'其他','api','c','u');
		INSERT INTO chat_session_sidebar(session_id,pinned,archived) VALUES('old',1,1),('other',0,1);
		INSERT INTO messages(id,body,created_at) VALUES
			('q','{"id":"q","sessionId":"old","role":"user","content":"保留问题"}','c'),
			('a','{"id":"a","sessionId":"old","role":"assistant","content":"保留回答"}','u'),
			('other-q','{"id":"other-q","sessionId":"other","role":"user","content":"其他问题"}','c');
		INSERT INTO chat_runs(id,session_id,body) VALUES('run','old','{"id":"run","sessionId":"old","userMessageId":"q","status":"running","startedAt":"c"}');
		UPDATE chat_runs SET body=json_set(body,'$.status','completed') WHERE id='run';`)
	store.DB.Close()
	store, err = OpenStore(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	assertChatMigrationValue(t, store.DB, `SELECT count(*) FROM pragma_table_info('chat_session_sidebar') WHERE name='archived'`, "0")
	s := NewServer(store, "test-secret", "")
	defer s.Close()
	raw := workspaceRequest(t, s, "GET", workspaceGlobalChatsPath, "", 200)
	sessions := decodeBody[[]ChatSession](t, raw)
	if len(sessions) != 2 || sessions[0].ID != "old" || !sessions[0].Pinned || sessions[0].UpdatedAt != "u" ||
		sessions[1].ID != "other" || sessions[1].Pinned || strings.Contains(string(raw), `"archived"`) {
		t.Fatalf("legacy sessions were hidden or changed: %s", raw)
	}
	history := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/old/messages", "", 200))
	if len(history) != 2 || history[0].Content != "保留问题" || history[1].Content != "保留回答" {
		t.Fatal("migration changed the transcript:", history)
	}
	activity := decodeBody[[]workbenchActivity](t, workspaceRequest(t, s, "GET", "/api/workbench/activity", "", 200))
	if len(activity) != 1 || activity[0].SessionID != "old" || !activity[0].Completed {
		t.Fatal("migration lost completed activity:", activity)
	}
	workspaceRequest(t, s, "DELETE", workspaceGlobalChatsPath+"/old", "", 200)
	assertChatMigrationValue(t, store.DB, `SELECT count(*) FROM chat_session_sidebar WHERE session_id='old'`, "0")
	history = decodeBody[[]Message](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/other/messages", "", 200))
	if len(history) != 1 || history[0].Content != "其他问题" {
		t.Fatal("deletion affected another migrated transcript:", history)
	}
}

func TestChatWorkspaceRemoveRejectsBindingsAndKeepsFilesAndHistory(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	defaultSession := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	workspaces := decodeBody[[]chatWorkspace](t, workspaceRequest(t, s, "GET", workspaceRegistryTestPath, "", 200))
	def := workspaces[0]
	if !def.IsDefault {
		t.Fatal(def)
	}
	project := registerWorkspaceTest(t, s, t.TempDir())
	defaultSessionPath := workspaceGlobalChatsPath + "/" + defaultSession.ID
	workspaceRequest(t, s, "PATCH", defaultSessionPath, jsonText(map[string]string{"workspaceId": project.ID}), 200)
	workspaceRequest(t, s, "DELETE", workspaceRegistryTestPath+"/"+def.ID, "", 409)
	workspaceRequest(t, s, "PATCH", defaultSessionPath, jsonText(map[string]string{"workspaceId": def.ID}), 200)
	path := workspaceRegistryTestPath + "/" + project.ID
	filename := filepath.Join(project.Directory, "keep.txt")
	if err := os.WriteFile(filename, []byte("keep file"), 0600); err != nil {
		t.Fatal(err)
	}
	workspaceRequest(t, s, "PATCH", path, `{"name":"临时标签"}`, 200)
	global := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, project.ID)
	globalPath := workspaceGlobalChatsPath + "/" + global.ID
	workspaceRequest(t, s, "PATCH", globalPath, `{"pinned":true}`, 200)
	if err := s.Store.saveMessage(Message{ID: "keep-removed-workspace-history", SessionID: global.ID, Role: "user", Content: "keep history"}); err != nil {
		t.Fatal(err)
	}
	blocked := func() {
		t.Helper()
		got := decodeBody[map[string]string](t, workspaceRequest(t, s, "DELETE", path, "", 409))
		if !strings.Contains(got["error"], "移到其他工作区") {
			t.Fatal("expected actionable conflict:", got)
		}
	}
	blocked() // A pinned global session alone blocks removal.
	document := createWorkspaceSessionTest(t, s, workspaceDocChatsPath, project.ID)
	move := jsonText(map[string]string{"workspaceId": def.ID})
	workspaceRequest(t, s, "PATCH", globalPath, move, 200)
	blocked() // A document session alone also blocks removal.
	workspaceRequest(t, s, "PATCH", workspaceDocChatsPath+"/"+document.ID, move, 200)
	if got := decodeBody[map[string]bool](t, workspaceRequest(t, s, "DELETE", path, "", 200)); !got["ok"] {
		t.Fatal("unregister failed:", got)
	}
	if contents, err := os.ReadFile(filename); err != nil || string(contents) != "keep file" {
		t.Fatal("unregister changed workspace files:", string(contents), err)
	}
	if history, err := s.Store.chatHistory("", global.ID); err != nil || len(history) != 1 || history[0].Content != "keep history" {
		t.Fatal("unregister changed session history:", history, err)
	}
	if got := decodeBody[[]chatWorkspace](t, workspaceRequest(t, s, "GET", workspaceRegistryTestPath, "", 200)); len(got) != 1 || got[0] != def {
		t.Fatal("unregister did not remove the registration:", got)
	}
	var nameRows int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM chat_workspace_names WHERE workspace_id=?", project.ID).Scan(&nameRows); err != nil || nameRows != 0 {
		t.Fatal("unregister left orphaned display metadata:", nameRows, err)
	}
	workspaceRequest(t, s, "DELETE", path, "", 404)
	if replacement := registerWorkspaceTest(t, s, project.Directory); replacement.ID == project.ID || replacement.Name != project.Name {
		t.Fatal("registration was not fresh after removal:", replacement)
	}
	workspaceRequest(t, s, "POST", workspaceGlobalChatsPath, jsonText(map[string]string{"provider": "api", "workspaceId": project.ID}), 404)
}
