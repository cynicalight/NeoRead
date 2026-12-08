package neoread

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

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
	if len(list()) != 0 {
		t.Fatal("Chat created a workspace")
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("Chat touched the Documents directory", err)
	}

	// Both sessions may activate Work from the same empty list.
	for _, session := range []ChatSession{first, second} {
		out := patch(session, map[string]string{"mode": "work"})
		if out.Code != 200 {
			t.Fatal(out.Code, out.Body.String())
		}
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
	session := createSessionTest(t, s)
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
