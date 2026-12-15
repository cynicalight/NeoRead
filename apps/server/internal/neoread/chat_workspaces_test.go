package neoread

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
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
	if err != nil || selected.WorkDirectory != canonical || saved.WorkDirectory != canonical || saved.WorkPermission != workWorkspaceWrite {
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
	if len(got) != 2 || !got[0].IsDefault || got[1] != first || fallback.WorkDirectory != got[0].Directory || fallback.WorkPermission != workWorkspaceWrite {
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
	if unavailable.WorkDirectory != "" || unavailable.WorkPermission != workWorkspaceWrite {
		t.Fatal(unavailable)
	}
	if got := decodeBody[[]ChatSession](t, send("GET", sessions, "", 200)); len(got) != 3 {
		t.Fatalf("unknown and stale workspace IDs must not create sessions: %+v", got)
	}
}

func TestInteractiveWorkspacePermissionDefaults(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	const reader = "/api/documents/doc/chat-sessions"
	first := decodeBody[[]ChatSession](t, workspaceRequest(t, s, "GET", reader, "", 200))
	if len(first) != 1 || first[0].WorkPermission != workWorkspaceWrite || first[0].Mode != "work" {
		t.Fatalf("first reader session: %+v", first)
	}
	for _, path := range []string{reader, "/api/chat-sessions"} {
		workspaceRequest(t, s, "POST", path, `{"provider":"api","workPermission":"unknown"}`, 400)
		locked := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", path, `{"provider":"api","workPermission":"read-only"}`, 201))
		fresh := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", path, `{"provider":"api"}`, 201))
		saved, err := s.Store.chatSession(locked.DocumentID, locked.ID)
		if err != nil || saved.WorkPermission != workReadOnly || locked.WorkPermission != workReadOnly || fresh.WorkPermission != workWorkspaceWrite || fresh.WorkDirectory == "" {
			t.Fatalf("%s: locked=%+v saved=%+v fresh=%+v err=%v", path, locked, saved, fresh, err)
		}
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
	if first.WorkDirectory == "" || second.WorkDirectory != first.WorkDirectory || first.WorkPermission != workWorkspaceWrite || second.WorkPermission != workWorkspaceWrite {
		t.Fatal(first, second)
	}
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(root, "NeoRead", "default-workspace")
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
	if out := patch(first, map[string]string{"mode": "work", "workDirectory": project}); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	if out := patch(first, map[string]string{"mode": "chat"}); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	workspaces = list()
	if len(workspaces) != 2 || workspaces[0].ID != defaultID || workspaces[1].IsDefault {
		t.Fatal(workspaces)
	}
	if out := patch(second, map[string]string{"mode": "work", "workspaceId": workspaces[1].ID}); out.Code != 200 {
		t.Fatal(out.Code, out.Body.String())
	}
	project, err = filepath.EvalSymlinks(project)
	if err != nil {
		t.Fatal(err)
	}
	active, err := s.Store.chatSession("doc", second.ID)
	if err != nil || active.Mode != "work" || active.WorkDirectory != project {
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
	sessionID := id()
	if _, err := s.Store.DB.Exec("INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,?,?,?,?,?)", sessionID, "doc", "旧会话", "api", now(), now()); err != nil {
		t.Fatal(err)
	}
	directory := t.TempDir()
	if _, err := s.Store.DB.Exec("INSERT INTO chat_workspaces(session_id,directory) VALUES(?,?)", sessionID, directory); err != nil {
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
	if path == workspaceDocChatsPath {
		session := createSessionTest(t, s)
		if workspaceID != "" {
			return decodeBody[ChatSession](t, workspaceRequest(t, s, "PATCH", path+"/"+session.ID, jsonText(map[string]string{"mode": "work", "workspaceId": workspaceID}), 200))
		}
		return session
	}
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
		{"POST", projectPath + "/archive-sessions"},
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
	if got, err := s.Store.chatSession("", session.ID); err != nil || got != session {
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

func TestChatWorkspaceArchiveSessionsAtomicAndScoped(t *testing.T) {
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
	document := createWorkspaceSessionTest(t, s, workspaceDocChatsPath, def.ID)
	previous := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, def.ID)
	previous = decodeBody[ChatSession](t, workspaceRequest(t, s, "PATCH", workspaceGlobalChatsPath+"/"+previous.ID, `{"archived":true}`, 200))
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
	const runID = "workspace-saved-run"
	record := chatRunRecord{
		ChatRun:    ChatRun{ID: runID, SessionID: target.ID, UserMessageID: question.ID, Provider: "api", Status: "interrupted", StartedAt: "start", FinishedAt: "finish"},
		Checkpoint: &piCheckpoint{RunID: runID, CanContinue: true, Entries: json.RawMessage(`[{"checkpoint":"保留"}]`)},
	}
	raw := jsonText(record)
	if _, err := db.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", runID, target.ID, raw); err != nil {
		t.Fatal(err)
	}

	assertSessions := func(wants ...ChatSession) {
		t.Helper()
		for _, want := range wants {
			got, err := s.Store.chatSession(want.DocumentID, want.ID)
			if err != nil || got != want {
				t.Errorf("saved session = %+v, want %+v, err=%v", got, want, err)
			}
		}
	}
	archive := func(id string, status int) []byte {
		t.Helper()
		return workspaceRequest(t, s, "POST", workspaceRegistryTestPath+"/"+id+"/archive-sessions", "", status)
	}
	active := &chatRun{cancel: func() { t.Error("bulk archive stopped an active run") }}
	s.chatRuns = map[string]*chatRun{target.ID: active, previous.ID: active, foreign.ID: active, document.ID: active}
	archive(def.ID, 409)
	assertSessions(target, legacy, previous, foreign, document)
	if s.chatRuns[target.ID] != active {
		t.Fatal("archiving changed the active run")
	}
	delete(s.chatRuns, target.ID)
	s.chatReservations = map[string]bool{legacy.ID: true}
	archive(def.ID, 409)
	assertSessions(target, legacy, previous, foreign, document)
	delete(s.chatReservations, legacy.ID)

	if got := decodeBody[map[string]int](t, archive(def.ID, 200)); got["archived"] != 2 {
		t.Fatal("must archive precisely the bound and legacy default sessions:", got)
	}
	target.Archived, legacy.Archived = true, true
	assertSessions(target, legacy, previous, foreign, document)
	if got := decodeBody[map[string]int](t, archive(def.ID, 200)); len(got) != 1 || got["archived"] != 0 {
		t.Fatal("repeating archive must skip archived sessions:", got)
	}
	archive("missing", 404)
	if got := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/"+target.ID+"/messages", "", 200)); len(got) != 1 || got[0].ID != question.ID || got[0].Content != question.Content {
		t.Fatal("archive changed the transcript:", got)
	}
	var savedRun string
	if err := db.QueryRow("SELECT body FROM chat_runs WHERE id=?", runID).Scan(&savedRun); err != nil || savedRun != raw {
		t.Fatal("archive changed the run checkpoint:", savedRun, err)
	}
	var documentSidebarRows int
	if err := db.QueryRow("SELECT count(*) FROM chat_session_sidebar WHERE session_id=?", document.ID).Scan(&documentSidebarRows); err != nil || documentSidebarRows != 0 {
		t.Fatal("archive wrote document session sidebar state:", documentSidebarRows, err)
	}
	workspaceRequest(t, s, "PATCH", workspaceGlobalChatsPath+"/"+legacy.ID, `{"archived":false}`, 200)
	legacy.Archived = false
	delete(s.chatRuns, foreign.ID)
	if got := decodeBody[map[string]int](t, archive(foreignWorkspace.ID, 200)); got["archived"] != 1 {
		t.Fatal("non-default archive must only count its bound sessions:", got)
	}
	foreign.Archived = true
	assertSessions(target, legacy, previous, foreign, document)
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
	archived := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, project.ID)
	archivedPath := workspaceGlobalChatsPath + "/" + archived.ID
	workspaceRequest(t, s, "PATCH", archivedPath, `{"archived":true}`, 200)
	if err := s.Store.saveMessage(Message{ID: "keep-removed-workspace-history", SessionID: archived.ID, Role: "user", Content: "keep history"}); err != nil {
		t.Fatal(err)
	}
	blocked := func() {
		t.Helper()
		got := decodeBody[map[string]string](t, workspaceRequest(t, s, "DELETE", path, "", 409))
		if !strings.Contains(got["error"], "移到其他工作区") {
			t.Fatal("expected actionable conflict:", got)
		}
	}
	blocked() // An archived global session alone blocks removal.
	document := createWorkspaceSessionTest(t, s, workspaceDocChatsPath, project.ID)
	move := jsonText(map[string]string{"workspaceId": def.ID})
	workspaceRequest(t, s, "PATCH", archivedPath, move, 200)
	blocked() // A document session alone also blocks removal.
	workspaceRequest(t, s, "PATCH", workspaceDocChatsPath+"/"+document.ID, jsonText(map[string]string{"mode": "work", "workspaceId": def.ID}), 200)
	if got := decodeBody[map[string]bool](t, workspaceRequest(t, s, "DELETE", path, "", 200)); !got["ok"] {
		t.Fatal("unregister failed:", got)
	}
	if contents, err := os.ReadFile(filename); err != nil || string(contents) != "keep file" {
		t.Fatal("unregister changed workspace files:", string(contents), err)
	}
	if history, err := s.Store.chatHistory("", archived.ID); err != nil || len(history) != 1 || history[0].Content != "keep history" {
		t.Fatal("unregister changed archived session history:", history, err)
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
