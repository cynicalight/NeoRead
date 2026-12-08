package neoread

import (
	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func folderPlanExec(t *testing.T, s *Server, query string, args ...any) {
	t.Helper()
	if _, err := s.Store.DB.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

func folderPlanDocument(t *testing.T, s *Server, id, title, library, folders, deletedAt string) {
	t.Helper()
	folderPlanExec(t, s, `INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library,folders,deleted_at)
		VALUES(?,'pdf',?,'Author',1,'now','now',?,?,?)`, id, title, library, folders, deletedAt)
}

func folderPlanSavedValue(t *testing.T, s *Server, want, query string, args ...any) {
	t.Helper()
	var got string
	if err := s.Store.DB.QueryRow(query, args...).Scan(&got); err != nil || got != want {
		t.Fatalf("got %q, want %q: %v", got, want, err)
	}
}

func TestLibraryFolderCatalogCountsOnlyVisibleActiveDocuments(t *testing.T) {
	s := testServer(t)
	folderPlanExec(t, s, `INSERT INTO settings VALUES('preferences:library',?)`, `{"papers":{"categories":["Empty/Nested","ML","OS/Case","Σ"]},"books":{"categories":["Saved Book"]}}`)
	folderPlanDocument(t, s, "picked", "One", "papers", `["ml/Vision","ML/Vision","mL/Language","OS/cASE/Child","ς/Sub"]`, "")
	folderPlanDocument(t, s, "other", "Two", "papers", `["ML/Other","Private"]`, "")
	folderPlanDocument(t, s, "trash", "Deleted", "papers", `["ML","Trash"]`, "now")
	folderPlanDocument(t, s, "book", "Book", "books", `["Book Only"]`, "")

	assert := func(library string, scope []string, want map[string]int) {
		t.Helper()
		entries, err := s.Store.listLibraryFolders(t.Context(), library, scope)
		if err != nil {
			t.Fatal(err)
		}
		got := make(map[string]int, len(entries))
		for _, v := range entries {
			got[v.Path] = v.DocumentCount
		}
		if entries == nil || len(entries) != len(want) || !reflect.DeepEqual(got, want) {
			t.Fatalf("catalog(%s, %v) = %+v, want %v", library, scope, entries, want)
		}
	}
	assert("papers", nil, map[string]int{"Empty": 0, "Empty/Nested": 0, "ML": 2, "ML/Vision": 1, "ML/Language": 1, "ML/Other": 1,
		"OS": 1, "OS/Case": 1, "OS/Case/Child": 1, "Σ": 1, "Σ/Sub": 1, "Private": 1})
	assert("papers", []string{"picked", "trash", "book"}, map[string]int{"ML": 1, "ML/Vision": 1, "ML/Language": 1,
		"OS": 1, "OS/Case": 1, "OS/Case/Child": 1, "Σ": 1, "Σ/Sub": 1})
	assert("papers", []string{"Picked", "One"}, map[string]int{})
	assert("books", nil, map[string]int{"Saved Book": 0, "Book Only": 1})
}

func TestLibraryFolderPlanRejectsInvalidRequests(t *testing.T) {
	s := testServer(t)
	folderPlanExec(t, s, `INSERT INTO settings VALUES('preferences:library',?)`, `{"papers":{"categories":["Folder","Folder/Nested","Target"]}}`)
	folderPlanDocument(t, s, "exact", "Paper Title", "papers", `["Folder/Nested"]`, "")
	folderPlanDocument(t, s, "other", "Other", "papers", `[]`, "")
	folderPlanDocument(t, s, "trashed", "Trashed", "papers", `[]`, "now")
	folderPlanDocument(t, s, "book", "Book", "books", `[]`, "")
	assign := func(id, to, from string) libraryFolderAssignment {
		return libraryFolderAssignment{DocumentID: id, To: to, From: from}
	}
	for _, tc := range []struct {
		name, reason string
		create       []string
		assignments  []libraryFolderAssignment
		scope        []string
	}{
		{name: "missing parent", reason: "folder_parent_not_found", create: []string{"Unknown/Child"}},
		{name: "path traversal", reason: "invalid_folder_path", create: []string{"Folder/../Name"}},
		{name: "empty level", reason: "invalid_folder_path", create: []string{"Folder//Name"}},
		{name: "unknown target", reason: "folder_destination_not_found", assignments: []libraryFolderAssignment{assign("exact", "Missing", "")}},
		{name: "implicit source membership", reason: "folder_source_not_member", assignments: []libraryFolderAssignment{assign("exact", "Target", "Folder")}},
		{name: "duplicate document", reason: "duplicate_folder_assignment", assignments: []libraryFolderAssignment{assign("exact", "Target", ""), assign("exact", "Folder", "")}},
		{name: "outside scope", reason: "document_not_found", assignments: []libraryFolderAssignment{assign("other", "Target", "")}, scope: []string{"exact"}},
		{name: "title fallback", reason: "document_not_found", assignments: []libraryFolderAssignment{assign("Paper Title", "Target", "")}},
		{name: "case-sensitive document ID", reason: "document_not_found", assignments: []libraryFolderAssignment{assign("Exact", "Target", "")}},
		{name: "deleted document", reason: "document_not_found", assignments: []libraryFolderAssignment{assign("trashed", "Target", "")}},
		{name: "other library document", reason: "document_not_found", assignments: []libraryFolderAssignment{assign("book", "Target", "")}},
		{name: "existing changes only", reason: "folder_plan_no_changes", create: []string{"fOLDER"}, assignments: []libraryFolderAssignment{assign("exact", "fOLDER/nested", "")}},
		{name: "too many creates", reason: "folder_plan_too_large", create: make([]string, maxFolderPlanCreates+1)},
		{name: "too many assignments", reason: "folder_plan_too_large", assignments: make([]libraryFolderAssignment, maxFolderPlanAssignments+1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			plan, err := s.Store.planLibraryFolders(t.Context(), libraryFolderPlanInput{Library: "papers", Create: tc.create, Assignments: tc.assignments}, tc.scope)
			var failure libraryToolError
			if plan != nil || !errors.As(err, &failure) || failure.Reason != tc.reason {
				t.Fatalf("plan=%+v error=%+v, want reason %s", plan, err, tc.reason)
			}
		})
	}
}

func saveFolderPlanTestMessage(t *testing.T, s *Server, doc, session, message, role string, plan *libraryFolderPlan) {
	t.Helper()
	m := Message{ID: message, SessionID: session, DocumentID: doc, Role: role, Content: "Plan content", WorkbenchFolderPlan: plan}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal([]byte(jsonText(m)), &fields); err != nil {
		t.Fatal(err)
	}
	fields["futureProperty"] = json.RawMessage(`{"keep":["in","order"]}`)
	folderPlanExec(t, s, `INSERT INTO messages VALUES(?,NULLIF(?,''),?,'now')`, message, doc, jsonText(fields))
}

func TestLibraryFolderPlanApplyRollsBackAndReplaysAtomically(t *testing.T) {
	s := testServer(t)
	const prefs = `{"mode":"books","papers":{"categories":["Reading","Keep","Target"],"smartCategories":[{"tags":["B","A"]}],"pinned":["Y","X"]},"books":{"categories":["Separate"]}}`
	folderPlanExec(t, s, `INSERT INTO settings VALUES('preferences:library',?)`, prefs)
	folderPlanExec(t, s, `INSERT INTO chat_sessions VALUES('session',NULL,'Workbench','provider','now','now'),('other',NULL,'Other','provider','now','now')`)
	const firstBefore = `["KEEP","Reading/Existing","Elsewhere"]`
	const secondBefore = `["Reading","Reading/Existing","Elsewhere","Target"]`
	folderPlanDocument(t, s, "first", "First title", "papers", firstBefore, "")
	folderPlanDocument(t, s, "second", "Second title", "papers", secondBefore, "")
	folderPlanDocument(t, s, "empty", "Third title", "papers", `[]`, "")
	folderPlanDocument(t, s, "untouched", "Untouched", "papers", `["Reading/Existing"]`, "")
	folderPlanExec(t, s, `INSERT INTO chat_sessions VALUES('docsession','first','Reader','provider','now','now')`)
	plan, err := s.Store.planLibraryFolders(t.Context(), libraryFolderPlanInput{
		Library: "papers", Create: []string{"reading/New/Child", "Reading/New", "rEaDiNg/neW", "Keep"},
		Assignments: []libraryFolderAssignment{{DocumentID: "first", To: "READING/NEW/CHILD"}, {DocumentID: "second", From: "reading", To: "tArGeT"},
			{DocumentID: "empty", To: "target"}},
	}, []string{"first", "second", "empty"})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(plan.Create, []string{"Reading/New", "Reading/New/Child"}) || len(plan.Assignments) != 3 ||
		plan.Assignments[0].Title != "First title" || plan.Assignments[0].To != "Reading/New/Child" || plan.Assignments[1].From != "Reading" ||
		plan.Assignments[1].To != "Target" || plan.Assignments[2].Before == nil || len(plan.Assignments[2].Before) != 0 {
		t.Fatalf("unexpected canonical plan: %s", jsonText(plan))
	}
	saveFolderPlanTestMessage(t, s, "", "session", "answer", "assistant", plan)
	saveFolderPlanTestMessage(t, s, "", "session", "user", "user", plan)
	saveFolderPlanTestMessage(t, s, "first", "session", "document-answer", "assistant", plan)
	saveFolderPlanTestMessage(t, s, "", "docsession", "wrong-session-scope", "assistant", plan)
	saveFolderPlanTestMessage(t, s, "", "session", "no-plan", "assistant", nil)
	apply := func(session, message string, body io.Reader, expected int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(t, s, "POST", "/api/chat-sessions/"+session+"/messages/"+message+"/folder-plan/apply", body)
		if w.Code != expected {
			t.Fatalf("apply = %d %s, want %d", w.Code, w.Body.String(), expected)
		}
		return w
	}
	apply("session", "answer", strings.NewReader(`{"create":["Unapproved"]}`), 400)
	apply("other", "answer", nil, 404)
	apply("session", "user", nil, 404)
	apply("session", "document-answer", nil, 404)
	apply("docsession", "wrong-session-scope", nil, 404)
	apply("session", "no-plan", nil, 404)
	assertUnchanged := func() {
		t.Helper()
		folderPlanSavedValue(t, s, firstBefore, `SELECT folders FROM documents WHERE id='first'`)
		folderPlanSavedValue(t, s, secondBefore, `SELECT folders FROM documents WHERE id='second'`)
		folderPlanSavedValue(t, s, `[]`, `SELECT folders FROM documents WHERE id='empty'`)
		folderPlanSavedValue(t, s, prefs, `SELECT value FROM settings WHERE key='preferences:library'`)
		folderPlanSavedValue(t, s, "", `SELECT coalesce(json_extract(body,'$.workbenchFolderPlan.appliedAt'),'') FROM messages WHERE id='answer'`)
	}
	assertUnchanged()
	folderPlanExec(t, s, `CREATE TRIGGER fail_folder_approval BEFORE UPDATE OF body ON messages WHEN OLD.id='answer'
		BEGIN SELECT RAISE(ABORT,'sensitive storage detail'); END`)
	if w := apply("session", "answer", nil, 500); strings.Contains(w.Body.String(), "sensitive storage detail") {
		t.Fatal("internal database details exposed")
	}
	assertUnchanged()
	folderPlanExec(t, s, `DROP TRIGGER fail_folder_approval`)
	approved := apply("session", "answer", nil, 200)
	var saved libraryFolderPlan
	if err := json.Unmarshal(approved.Body.Bytes(), &saved); err != nil || saved.AppliedAt == "" {
		t.Fatalf("missing appliedAt: %s, %v", approved.Body.String(), err)
	}
	plan.AppliedAt = saved.AppliedAt
	if !reflect.DeepEqual(*plan, saved) {
		t.Fatalf("applied plan differs from the reviewed plan: %s", approved.Body.String())
	}
	folderPlanSavedValue(t, s, saved.AppliedAt, `SELECT json_extract(body,'$.workbenchFolderPlan.appliedAt') FROM messages WHERE id='answer'`)
	folderPlanSavedValue(t, s, `{"keep":["in","order"]}`, `SELECT json_extract(body,'$.futureProperty') FROM messages WHERE id='answer'`)
	folderPlanSavedValue(t, s, `["KEEP","Reading/Existing","Elsewhere","Reading/New/Child"]`, `SELECT folders FROM documents WHERE id='first'`)
	folderPlanSavedValue(t, s, `["Reading/Existing","Elsewhere","Target"]`, `SELECT folders FROM documents WHERE id='second'`)
	folderPlanSavedValue(t, s, `["Target"]`, `SELECT folders FROM documents WHERE id='empty'`)
	folderPlanSavedValue(t, s, `["Reading/Existing"]`, `SELECT folders FROM documents WHERE id='untouched'`)
	folderPlanSavedValue(t, s, `{"mode":"books","papers":{"categories":["Reading","Keep","Target","Reading/New","Reading/New/Child"],"smartCategories":[{"tags":["B","A"]}],"pinned":["Y","X"]},"books":{"categories":["Separate"]}}`,
		`SELECT value FROM settings WHERE key='preferences:library'`)

	// A retried request succeeds even if the user already filed a paper elsewhere.
	folderPlanExec(t, s, `UPDATE documents SET folders='["Manual Change"]' WHERE id='first'`)
	if retried := apply("session", "answer", nil, 200); retried.Body.String() != approved.Body.String() {
		t.Fatalf("retry changed the returned plan: %s", retried.Body.String())
	}
	folderPlanSavedValue(t, s, `["Manual Change"]`, `SELECT folders FROM documents WHERE id='first'`)
}

func TestLibraryFolderPlanCreatesFirstEmptyFolder(t *testing.T) {
	s := testServer(t)
	folderPlanExec(t, s, `INSERT INTO chat_sessions VALUES('session',NULL,'Workbench','provider','now','now')`)
	plan, err := s.Store.planLibraryFolders(t.Context(), libraryFolderPlanInput{Library: "books", Create: []string{"Reading"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	saveFolderPlanTestMessage(t, s, "", "session", "answer", "assistant", plan)
	w := request(t, s, "POST", "/api/chat-sessions/session/messages/answer/folder-plan/apply", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"assignments":[]`) {
		t.Fatalf("create-only approval: %d %s", w.Code, w.Body.String())
	}
	folderPlanSavedValue(t, s, `["Reading"]`, `SELECT json_extract(value,'$.books.categories') FROM settings WHERE key='preferences:library'`)
}

func TestLibraryFolderPlanConflictsWithChangedReviewSnapshot(t *testing.T) {
	for _, tc := range []struct {
		name   string
		mutate string
	}{
		{"reordered document memberships", `UPDATE documents SET folders='["Second","First"]' WHERE id='second'`},
		{"moved document to other library", `UPDATE documents SET library='books' WHERE id='second'`},
		{"deleted document", `UPDATE documents SET deleted_at='now' WHERE id='second'`},
		{"removed existing destination", `UPDATE settings SET value=json_remove(value,'$.papers.categories[0]') WHERE key='preferences:library'`},
		{"renamed destination case", `UPDATE settings SET value=json_set(value,'$.papers.categories[0]','tARGET') WHERE key='preferences:library'`},
		{"created folder after approval preview", `UPDATE settings SET value=json_insert(value,'$.papers.categories[#]','nEW') WHERE key='preferences:library'`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			folderPlanExec(t, s, `INSERT INTO settings VALUES('preferences:library','{"papers":{"categories":["Target"]}}')`)
			folderPlanExec(t, s, `INSERT INTO chat_sessions VALUES('session',NULL,'Workbench','provider','now','now')`)
			folderPlanDocument(t, s, "first", "First", "papers", `[]`, "")
			folderPlanDocument(t, s, "second", "Second", "papers", `["First","Second"]`, "")
			plan, err := s.Store.planLibraryFolders(t.Context(), libraryFolderPlanInput{Library: "papers", Create: []string{"New"},
				Assignments: []libraryFolderAssignment{{DocumentID: "first", To: "New"}, {DocumentID: "second", To: "Target"}}}, nil)
			if err != nil {
				t.Fatal(err)
			}
			saveFolderPlanTestMessage(t, s, "", "session", "answer", "assistant", plan)
			folderPlanExec(t, s, tc.mutate)
			w := request(t, s, "POST", "/api/chat-sessions/session/messages/answer/folder-plan/apply", nil)
			if w.Code != 409 {
				t.Fatalf("changed review snapshot accepted: %d %s", w.Code, w.Body.String())
			}
			folderPlanSavedValue(t, s, `[]`, `SELECT folders FROM documents WHERE id='first'`)
			folderPlanSavedValue(t, s, "", `SELECT coalesce(json_extract(body,'$.workbenchFolderPlan.appliedAt'),'') FROM messages WHERE id='answer'`)
		})
	}
}
