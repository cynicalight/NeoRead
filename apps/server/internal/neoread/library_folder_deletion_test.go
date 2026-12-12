package neoread

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"testing"
)

const folderDeletionApprovalURL = "/api/chat-sessions/session/messages/answer/folder-plan/apply"

func saveFolderDeletionReview(t *testing.T, s *Server, library string, paths ...string) *libraryFolderPlan {
	t.Helper()
	folders, snapshot, err := s.Store.planLibraryFolderDeletions(t.Context(), library, paths, nil)
	if err != nil {
		t.Fatal(err)
	}
	plan := &libraryFolderPlan{
		Library: library, Create: []string{}, Assignments: []libraryFolderPlanAssignment{},
		DeleteFolders: folders, DeletionSnapshot: snapshot,
	}
	folderPlanExec(t, s, `INSERT INTO chat_sessions VALUES('session',NULL,'Workbench','provider','now','now')`)
	saveFolderPlanTestMessage(t, s, "", "session", "answer", "assistant", plan)
	return plan
}

func TestLibraryFolderDeletionRemovesOnlyReviewedSubtrees(t *testing.T) {
	s := testServer(t)
	const prefs = `{"mode":"books","papers":{"categories":["Keep","Keep/Child","Keeper","Parent/Leaf","Other"],"pinned":["folder:keep/Child","tag:keep","folder:Keeper"],"hidden":["folder:KEEP","smart:keep"],"collapsed":["Keep/Child","Keeper"],"colorCategories":[{"name":"KeeP/Child","color":"red"},{"name":"Keeper","color":"blue","extra":{"x":1}}],"future":["x","y"]},"books":{"categories":["Keep"]}}`
	folderPlanExec(t, s, `INSERT INTO settings VALUES('preferences:library',?)`, prefs)
	const live = `["Keep/Child","keep","Keep/Second","KEEPER"," other ","Duplicate","duplicate","Duplicate"]`
	folderPlanDocument(t, s, "live", "Live", "papers", live, "")
	folderPlanDocument(t, s, "empty", "Empty", "papers", `["Keep/Child"]`, "")
	folderPlanDocument(t, s, "trash", "Trash", "papers", `["keep/Trash","Keeper"]`, "already deleted")
	folderPlanDocument(t, s, "unrelated", "Unrelated", "papers", `[ "Keeper", "Parentish/Leaf" ]`, "")
	folderPlanDocument(t, s, "book", "Book", "books", `[ "Keep/Child" ]`, "")
	folderPlanExec(t, s, `CREATE TRIGGER forbid_unrelated_folder_update BEFORE UPDATE OF folders ON documents WHEN OLD.id IN ('unrelated','book')
		BEGIN SELECT RAISE(ABORT,'unrelated folder update'); END`)

	plan := saveFolderDeletionReview(t, s, "papers", "KEEP/child", "keep", "parent/leaf")
	want := []libraryFolderSummary{{Path: "Keep/Child", DocumentCount: 2}, {Path: "Keep", DocumentCount: 2}, {Path: "Parent/Leaf", DocumentCount: 0}}
	if !slices.Equal(plan.DeleteFolders, want) {
		t.Fatalf("reviewed folders = %+v, want %+v", plan.DeleteFolders, want)
	}
	folderPlanSavedValue(t, s, live, `SELECT folders FROM documents WHERE id='live'`)
	folderPlanSavedValue(t, s, prefs, `SELECT value FROM settings WHERE key='preferences:library'`)

	// Changes outside the selected subtrees may land between preview and approval.
	folderPlanExec(t, s, `UPDATE documents SET folders=json_insert(folders,'$[#]','New Membership') WHERE id='live'`)
	folderPlanExec(t, s, `UPDATE settings SET value=json_insert(value,'$.papers.categories[#]','New Category','$.papers.hidden[#]','tag:new') WHERE key='preferences:library'`)
	w := request(t, s, "POST", folderDeletionApprovalURL, nil)
	var applied libraryFolderPlan
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &applied) != nil || applied.AppliedAt == "" || !slices.Equal(applied.DeleteFolders, want) {
		t.Fatalf("approval = %d %s", w.Code, w.Body.String())
	}
	folderPlanSavedValue(t, s, `["KEEPER"," other ","Duplicate","duplicate","Duplicate","New Membership"]`, `SELECT folders FROM documents WHERE id='live'`)
	folderPlanSavedValue(t, s, `[]`, `SELECT folders FROM documents WHERE id='empty'`)
	folderPlanSavedValue(t, s, `["Keeper"]`, `SELECT folders FROM documents WHERE id='trash'`)
	folderPlanSavedValue(t, s, "already deleted", `SELECT deleted_at FROM documents WHERE id='trash'`)
	folderPlanSavedValue(t, s, "", `SELECT deleted_at FROM documents WHERE id='empty'`)
	folderPlanSavedValue(t, s, `[ "Keeper", "Parentish/Leaf" ]`, `SELECT folders FROM documents WHERE id='unrelated'`)
	folderPlanSavedValue(t, s, `[ "Keep/Child" ]`, `SELECT folders FROM documents WHERE id='book'`)
	folderPlanSavedValue(t, s, `{"mode":"books","papers":{"categories":["Keeper","Other","New Category","Parent"],"pinned":["tag:keep","folder:Keeper"],"hidden":["smart:keep","tag:new"],"collapsed":["Keeper"],"colorCategories":[{"name":"Keeper","color":"blue","extra":{"x":1}}],"future":["x","y"]},"books":{"categories":["Keep"]}}`,
		`SELECT value FROM settings WHERE key='preferences:library'`)
}

func TestLibraryFolderDeletionKeepsImplicitParentWithoutRebuildingPreferences(t *testing.T) {
	s := testServer(t)
	folderPlanDocument(t, s, "paper", "Paper", "papers", `["Inferred/Only Child","Sibling/Target","Sibling/Keep","Direct/Target","Direct","Untouched/Inferred"]`, "")
	saveFolderDeletionReview(t, s, "papers", "Inferred/Only Child", "Sibling/Target", "Direct/Target")
	w := request(t, s, "POST", folderDeletionApprovalURL, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("approval = %d %s", w.Code, w.Body.String())
	}
	folderPlanSavedValue(t, s, `["Sibling/Keep","Direct","Untouched/Inferred"]`, `SELECT folders FROM documents WHERE id='paper'`)
	folderPlanSavedValue(t, s, `["Inferred"]`, `SELECT json_extract(value,'$.papers.categories') FROM settings WHERE key='preferences:library'`)
}

func TestLibraryFolderDeletionRejectsInvalidRequests(t *testing.T) {
	s := testServer(t)
	folderPlanExec(t, s, `INSERT INTO settings VALUES('preferences:library','{"papers":{"categories":["Folder/Child","Key"]},"books":{"categories":["Other Library"]}}')`)
	folderPlanDocument(t, s, "trash", "Trash", "papers", `["Trash Only"]`, "now")
	for _, tc := range []struct {
		name, library, reason string
		paths, scope          []string
	}{
		{name: "unknown library", library: "other", reason: "invalid_library", paths: []string{"Folder"}},
		{name: "scoped", reason: "folder_deletion_requires_library_scope", paths: []string{"Folder"}, scope: []string{"any document"}},
		{name: "no targets", reason: "invalid_folder_deletion_count"},
		{name: "too many targets", reason: "invalid_folder_deletion_count", paths: make([]string, maxFolderPlanDeletions+1)},
		{name: "path traversal", reason: "invalid_folder_path", paths: []string{"Folder/../Child"}},
		{name: "missing full path", reason: "folder_deletion_target_not_found", paths: []string{"Child"}},
		{name: "partial path", reason: "folder_deletion_target_not_found", paths: []string{"Fold"}},
		{name: "folder from other library", reason: "folder_deletion_target_not_found", paths: []string{"Other Library"}},
		{name: "trash-only target", reason: "folder_deletion_target_not_found", paths: []string{"Trash Only"}},
		{name: "duplicate folded path", reason: "duplicate_folder_deletion", paths: []string{"Key", "Key"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			library := tc.library
			if library == "" {
				library = "papers"
			}
			folders, snapshot, err := s.Store.planLibraryFolderDeletions(t.Context(), library, tc.paths, tc.scope)
			var failure libraryToolError
			if folders != nil || snapshot != "" || !errors.As(err, &failure) || failure.Reason != tc.reason {
				t.Fatalf("folders=%+v snapshot=%q error=%+v; want reason %s", folders, snapshot, err, tc.reason)
			}
		})
	}
}

func TestLibraryFolderDeletionRejectsStaleReviews(t *testing.T) {
	for _, tc := range []struct {
		name, mutate string
	}{
		{"removed target", `UPDATE settings SET value=json_remove(value,'$.papers.categories[1]') WHERE key='preferences:library'`},
		{"added empty descendant", `UPDATE settings SET value=json_insert(value,'$.papers.categories[#]','Folder/Added') WHERE key='preferences:library'`},
		{"rebuilt affected tree", `UPDATE settings SET value=json_set(value,'$.papers.categories[0]','Folder/Saved Replacement') WHERE key='preferences:library'`},
		{"changed live membership without changing count", `UPDATE documents SET folders='["Folder/New Child"]' WHERE id='live'`},
		{"added live membership", `UPDATE documents SET folders='["Folder/Another Child"]' WHERE id='unfiled'`},
		{"changed trashed membership", `UPDATE documents SET folders='["Folder/New Trash Child"]' WHERE id='trashed'`},
		{"restored trash", `UPDATE documents SET deleted_at='' WHERE id='trashed'`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			folderPlanExec(t, s, `INSERT INTO settings VALUES('preferences:library','{"papers":{"categories":["Folder","Empty"]}}')`)
			folderPlanDocument(t, s, "live", "Live", "papers", `["Folder/Child"]`, "")
			folderPlanDocument(t, s, "unfiled", "Unfiled", "papers", `[]`, "")
			folderPlanDocument(t, s, "trashed", "Trashed", "papers", `["Folder/Trash Child"]`, "now")
			folderPlanDocument(t, s, "unchanged", "Unchanged", "papers", `["Folder/Unchanged"]`, "")
			saveFolderDeletionReview(t, s, "papers", "Folder", "Empty")
			folderPlanExec(t, s, tc.mutate)
			w := request(t, s, "POST", folderDeletionApprovalURL, nil)
			if w.Code != http.StatusConflict {
				t.Fatalf("approval = %d %s, want stale review conflict", w.Code, w.Body.String())
			}
			folderPlanSavedValue(t, s, `["Folder/Unchanged"]`, `SELECT folders FROM documents WHERE id='unchanged'`)
			folderPlanSavedValue(t, s, "", `SELECT coalesce(json_extract(body,'$.workbenchFolderPlan.appliedAt'),'') FROM messages WHERE id='answer'`)
		})
	}
}
