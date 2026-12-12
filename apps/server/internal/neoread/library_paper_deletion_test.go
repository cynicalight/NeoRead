package neoread

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestLibraryPaperDeletionPlanRequiresExactVisibleLivePaperIDs(t *testing.T) {
	s := testServer(t)
	folderPlanDocument(t, s, "first", "Paper title", "papers", `["Reading"]`, "")
	folderPlanDocument(t, s, "second", "Second title", "papers", `[]`, "")
	folderPlanDocument(t, s, "trashed", "Trashed", "papers", `[]`, "then")
	folderPlanDocument(t, s, "book", "Book", "books", `[]`, "")
	for _, tc := range []struct {
		name, reason string
		ids, scope   []string
	}{
		{name: "none", reason: "invalid_paper_deletion_count"},
		{name: "too many", ids: make([]string, 51), reason: "invalid_paper_deletion_count"},
		{name: "title", ids: []string{"Paper title"}, reason: "document_not_found"},
		{name: "wrong case", ids: []string{"First"}, reason: "document_not_found"},
		{name: "whitespace", ids: []string{" first"}, reason: "document_not_found"},
		{name: "missing in batch", ids: []string{"first", "missing"}, reason: "document_not_found"},
		{name: "already trashed", ids: []string{"trashed"}, reason: "document_not_found"},
		{name: "other library", ids: []string{"book"}, reason: "document_not_found"},
		{name: "out of scope", ids: []string{"first", "second"}, scope: []string{"first"}, reason: "document_not_found"},
		{name: "duplicate", ids: []string{"first", "first"}, reason: "duplicate_paper_deletion"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			papers, err := s.Store.planLibraryPaperDeletions(t.Context(), tc.ids, tc.scope)
			var failure libraryToolError
			if papers != nil || !errors.As(err, &failure) || failure.Reason != tc.reason {
				t.Fatalf("papers = %+v, error = %+v, want %s", papers, err, tc.reason)
			}
		})
	}
}

func stagePaperTrashForApproval(t *testing.T, s *Server) *libraryFolderPlan {
	t.Helper()
	folderPlanExec(t, s, `INSERT INTO chat_sessions VALUES('session',NULL,'Workbench','provider','now','now')`)
	folderPlanDocument(t, s, "first", "First", "papers", `["Reading","Keep"]`, "")
	folderPlanDocument(t, s, "second", "Second", "papers", `[]`, "")
	papers, err := s.Store.planLibraryPaperDeletions(t.Context(), []string{"first", "second"}, []string{"second", "first"})
	if err != nil {
		t.Fatal(err)
	}
	if want := []libraryPaperDeletion{{DocumentID: "first", Title: "First", CreatedAt: "now"}, {DocumentID: "second", Title: "Second", CreatedAt: "now"}}; !reflect.DeepEqual(papers, want) {
		t.Fatalf("reviewed papers = %+v, want %+v", papers, want)
	}
	plan := &libraryFolderPlan{Library: "papers", Create: []string{}, Assignments: []libraryFolderPlanAssignment{}, TrashPapers: papers}
	saveFolderPlanTestMessage(t, s, "", "session", "answer", "assistant", plan)
	return plan
}

func approvePaperTrash(t *testing.T, s *Server, want int) *httptest.ResponseRecorder {
	t.Helper()
	w := request(t, s, "POST", "/api/chat-sessions/session/messages/answer/folder-plan/apply", nil)
	if w.Code != want {
		t.Fatalf("approval = %d %s, want %d", w.Code, w.Body.String(), want)
	}
	return w
}

func TestLibraryPaperTrashApprovalCommitsBeforeStoppingWorkAndIsRestorable(t *testing.T) {
	s := testServer(t)
	plan := stagePaperTrashForApproval(t, s)
	folderPlanDocument(t, s, "other", "Not selected", "papers", `["Reading"]`, "")
	folderPlanDocument(t, s, "book", "Book", "books", `[]`, "")
	folderPlanDocument(t, s, "trashed", "Already trashed", "papers", `[]`, "then")
	const prefs = `{"papers":{"categories":["Saved"],"pinned":["other"]},"books":{"categories":["Separate"]}}`
	folderPlanExec(t, s, `INSERT INTO settings VALUES('preferences:library',?)`, prefs)
	folderPlanExec(t, s, `INSERT INTO document_processing VALUES('first','extract','running',?)`, jsonText(Processing{DocumentID: "first", Phase: "extract", Status: "running"}))
	taskContext, finish, err := s.beginDocumentTask(t.Context(), "first")
	if err != nil {
		t.Fatal(err)
	}
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		<-taskContext.Done()
		finish()
	}()
	assertUnapplied := func() {
		t.Helper()
		folderPlanSavedValue(t, s, "2", `SELECT count(*) FROM documents WHERE id IN ('first','second') AND deleted_at=''`)
		folderPlanSavedValue(t, s, "", `SELECT coalesce(json_extract(body,'$.workbenchFolderPlan.appliedAt'),'') FROM messages WHERE id='answer'`)
		folderPlanSavedValue(t, s, prefs, `SELECT value FROM settings WHERE key='preferences:library'`)
		if taskContext.Err() != nil {
			t.Fatal("task was cancelled before approval committed")
		}
	}
	assertUnapplied()
	folderPlanExec(t, s, `CREATE TRIGGER fail_paper_trash_approval BEFORE UPDATE OF body ON messages WHEN OLD.id='answer'
		BEGIN SELECT RAISE(ABORT,'failed to save approved plan'); END`)
	approvePaperTrash(t, s, 500)
	assertUnapplied()
	folderPlanExec(t, s, `DROP TRIGGER fail_paper_trash_approval`)

	approved := approvePaperTrash(t, s, 200)
	var applied libraryFolderPlan
	if err := json.Unmarshal(approved.Body.Bytes(), &applied); err != nil || applied.AppliedAt == "" || !reflect.DeepEqual(applied.TrashPapers, plan.TrashPapers) {
		t.Fatalf("unexpected approved plan: %s (%v)", approved.Body.String(), err)
	}
	if taskContext.Err() == nil {
		t.Fatal("committed approval did not cancel the task")
	}
	<-finished
	folderPlanSavedValue(t, s, "queued", `SELECT status FROM document_processing WHERE document_id='first'`)
	folderPlanSavedValue(t, s, "2", `SELECT count(*) FROM documents WHERE id IN ('first','second') AND deleted_at!=''`)
	folderPlanSavedValue(t, s, "2", `SELECT count(*) FROM documents WHERE id IN ('other','book') AND deleted_at=''`)
	folderPlanSavedValue(t, s, "then", `SELECT deleted_at FROM documents WHERE id='trashed'`)
	// Keep was inferred solely from the trashed paper; Reading is still
	// inferred from another live paper and need not become a saved path.
	folderPlanSavedValue(t, s, `{"papers":{"categories":["Saved","Keep"],"pinned":["other"]},"books":{"categories":["Separate"]}}`,
		`SELECT value FROM settings WHERE key='preferences:library'`)

	if w := request(t, s, "POST", "/api/documents/first/restore", nil); w.Code != 200 {
		t.Fatalf("restore = %d %s", w.Code, w.Body.String())
	}
	if retry := approvePaperTrash(t, s, 200); retry.Body.String() != approved.Body.String() {
		t.Fatalf("retry changed applied plan: %s", retry.Body.String())
	}
	folderPlanSavedValue(t, s, "", `SELECT deleted_at FROM documents WHERE id='first'`)
	folderPlanSavedValue(t, s, `["Reading","Keep"]`, `SELECT folders FROM documents WHERE id='first'`)
}

func TestLibraryPaperTrashApprovalRejectsStaleBatch(t *testing.T) {
	for _, tc := range []struct {
		name, change string
	}{
		{"renamed", `UPDATE documents SET title='Renamed' WHERE id='second'`},
		{"replaced", `UPDATE documents SET created_at='later' WHERE id='second'`},
		{"moved to books", `UPDATE documents SET library='books' WHERE id='second'`},
		{"already trashed", `UPDATE documents SET deleted_at='later' WHERE id='second'`},
		{"purged", `DELETE FROM documents WHERE id='second'`},
		{"being deleted", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			stagePaperTrashForApproval(t, s)
			if tc.change == "" {
				s.deletingDocuments = map[string]bool{"second": true}
			} else {
				folderPlanExec(t, s, tc.change)
			}
			approvePaperTrash(t, s, 409)
			folderPlanSavedValue(t, s, "", `SELECT deleted_at FROM documents WHERE id='first'`)
			folderPlanSavedValue(t, s, "", `SELECT coalesce(json_extract(body,'$.workbenchFolderPlan.appliedAt'),'') FROM messages WHERE id='answer'`)
		})
	}
}
