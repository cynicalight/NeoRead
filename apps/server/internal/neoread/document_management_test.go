package neoread

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDocumentMetadataPatch(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	for _, body := range []string{`{"title":" "}`, `{"title":null}`, `{"author":null}`, `{"title":"bad\ntext"}`, `{"author":9}`} {
		if w := request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(body)); w.Code != 400 {
			t.Fatalf("accepted %s: %d", body, w.Code)
		}
	}
	w := request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"title":" New title ","author":" New author "}`))
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	got, _ := s.Store.Document(d.ID)
	if got.Title != "New title" || got.Author != "New author" || got.LastOpenedAt != d.LastOpenedAt || got.CategorySource != d.CategorySource {
		t.Fatalf("metadata patch: %+v", got)
	}
}
func TestDeleteDocumentCancelsWorkAndCleansOwnedData(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	_, err := s.Store.DB.Exec(`INSERT INTO search_index(document_id,href,content) VALUES(?, 'p1', 'hello');`, d.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.Store.DB.Exec(`INSERT INTO annotations VALUES('note', ?, '{}')`, d.ID)
	if err != nil {
		t.Fatal(err)
	}
	chatMigrationExec(t, s.Store.DB, `INSERT INTO chat_sessions VALUES('chat',?,'Reader','api','created','updated')`, d.ID)
	_, err = s.Store.DB.Exec(`INSERT INTO messages VALUES('message', ?, '{"sessionId":"chat","role":"user","content":"keep"}', 'now')`, d.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.Store.DB.Exec(`INSERT INTO translations VALUES(?, 'block', 'hash', 'complete', '{}', 0)`, d.ID)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(s.Store.Root, "cache", d.ID)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ctx, finish, err := s.beginDocumentTask(context.Background(), d.ID)
	if err != nil {
		t.Fatal(err)
	}
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		<-ctx.Done()
		// A final write before task exit must also be removed by deletion.
		_ = os.WriteFile(filepath.Join(dir, "last-write"), []byte("pending"), 0600)
		finish()
	}()
	w := request(t, s, "DELETE", "/api/documents/"+d.ID, nil)
	if w.Code != 204 {
		t.Fatal(w.Body.String())
	}
	select {
	case <-finished:
	case <-time.After(time.Second):
		t.Fatal("did not join document task")
	}
	assertChatMigrationValue(t, s.Store.DB, `SELECT json_extract(body,'$.content') FROM messages WHERE id='message' AND document_id IS NULL`, "keep")
	assertChatMigrationValue(t, s.Store.DB, `SELECT id FROM chat_sessions WHERE document_id IS NULL`, "chat")
	for _, table := range []string{"documents", "annotations", "chat_session_documents", "translations", "document_processing", "search_index"} {
		var count int
		if err := s.Store.DB.QueryRow("SELECT count(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("%s: count=%d err=%v", table, count, err)
		}
	}
	for _, path := range []string{dir, s.Store.File(d)} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("left files: %s %v", path, err)
		}
	}
	if _, _, err := s.beginDocumentTask(context.Background(), d.ID); err == nil {
		t.Fatal("deleted document can start work")
	}
	if w := request(t, s, "DELETE", "/api/documents/"+d.ID, nil); w.Code != 204 {
		t.Fatal("retry must be idempotent")
	}
}

func TestDeleteDocumentOptionalFocusedHistoryIsAtomic(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	db := s.Store.DB
	chatMigrationExec(t, db, `INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at) VALUES('other','pdf','Other','',1,'c','o')`)
	chatMigrationExec(t, db, `INSERT INTO chat_sessions VALUES('shared',?,'Shared','api','created','updated')`, d.ID)
	chatMigrationExec(t, db, `INSERT INTO messages VALUES
		('focused',?1,json_object('sessionId','shared','role','user','documentId',?1),'asked'),
		('answer',?1,json_object('sessionId','shared','role','assistant','documentId',?1),'answered'),
		('unfocused',NULL,json_object('sessionId','shared','role','user','documentIds',json_array(?1)),'asked'),
		('refocused','other','{"sessionId":"shared","role":"user","documentId":"other"}','asked')`, d.ID)
	chatMigrationExec(t, db, `INSERT INTO chat_runs VALUES
		('first','shared',json_object('documentId',?,'userMessageId','focused')),
		('second','shared','{"documentId":"other","userMessageId":"refocused"}')`, d.ID)
	chatMigrationExec(t, db, `CREATE TRIGGER reject_purge BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT,'blocked'); END`)
	path := "/api/documents/" + d.ID + "?clearChat=true"
	if w := request(t, s, "DELETE", path, nil); w.Code != 500 {
		t.Fatal(w.Code)
	}
	assertChatMigrationValue(t, db, `SELECT count(*) FROM messages WHERE json_extract(body,'$.sessionId')='shared'`, "4")
	assertChatMigrationValue(t, db, `SELECT count(*) FROM chat_runs WHERE session_id='shared'`, "2")
	chatMigrationExec(t, db, `DROP TRIGGER reject_purge`)
	if w := request(t, s, "DELETE", path, nil); w.Code != 204 {
		t.Fatalf("%d: %s", w.Code, w.Body.String())
	}
	assertChatMigrationValue(t, db, `SELECT document_id IS NULL FROM chat_sessions WHERE id='shared'`, "1")
	assertChatMigrationValue(t, db, `SELECT group_concat(id,',' ORDER BY rowid) FROM messages WHERE json_extract(body,'$.sessionId')='shared'`, "unfocused,refocused")
	assertChatMigrationValue(t, db, `SELECT id FROM chat_runs WHERE session_id='shared'`, "second")
	assertChatMigrationValue(t, db, `SELECT document_id FROM chat_session_documents WHERE session_id='shared'`, "other")
}

func TestPurgeDocumentJoinsAndInvalidatesLaterUnfocusedRun(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	chatMigrationExec(t, s.Store.DB, `INSERT INTO chat_sessions VALUES('chat',?,'Reader','api','created','updated')`, d.ID)
	ctx, finish, err := s.beginSessionChatTask(t.Context(), "", "chat", nil)
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		defer finish()
		<-ctx.Done()
		// A model can save its last checkpoint while winding down.
		if _, err := s.Store.DB.Exec(`INSERT INTO chat_runs VALUES('run','chat','{"status":"interrupted","piCheckpoint":{"canContinue":true}}')`); err != nil {
			t.Error(err)
		}
	}()
	timeout, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if status, message := s.purgeDocument(timeout, d.ID); status != 204 {
		t.Fatalf("purge: %d %s", status, message)
	}
	assertChatMigrationValue(t, s.Store.DB, `SELECT json_type(body,'$.piCheckpoint') IS NULL FROM chat_runs WHERE id='run'`, "1")
	next, done, err := s.beginSessionChatTask(t.Context(), "", "chat", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	if next.Err() != nil {
		t.Fatalf("surviving session cannot run: %v", next.Err())
	}
}

func TestDeleteDocumentRollsBackOnDatabaseFailure(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	_, err := s.Store.DB.Exec(`INSERT INTO search_index(document_id,href,content) VALUES(?, 'p1', 'keep');`, d.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.Store.DB.Exec(`CREATE TRIGGER fail_delete BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'blocked'); END`)
	if err != nil {
		t.Fatal(err)
	}
	if w := request(t, s, "DELETE", "/api/documents/"+d.ID, nil); w.Code != 500 {
		t.Fatal(w.Code)
	}
	if _, err := s.Store.Document(d.ID); err != nil {
		t.Fatal("lost document", err)
	}
	if _, err := os.Stat(s.Store.File(d)); err != nil {
		t.Fatal("lost original", err)
	}
	var count int
	s.Store.DB.QueryRow("SELECT count(*) FROM search_index WHERE document_id=?", d.ID).Scan(&count)
	if count != 1 {
		t.Fatal("lost search index")
	}
}

func TestDeleteSerializesReimportAndRejectsNewBackgroundWork(t *testing.T) {
	s := testServer(t)
	d := organizationDoc(t, s)
	ctx, finish, err := s.beginDocumentTask(context.Background(), d.ID)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan int, 1)
	go func() { done <- request(t, s, "DELETE", "/api/documents/"+d.ID, nil).Code }()
	select {
	case <-ctx.Done():
	case <-time.After(time.Second):
		finish()
		t.Fatal("deletion did not cancel work")
	}
	if s.importMu.TryLock() {
		s.importMu.Unlock()
		t.Error("reimport can race with file cleanup")
	}
	if _, end, err := s.beginDocumentTask(context.Background(), d.ID); err == nil {
		end()
		t.Error("task started while deleting")
	}
	finish()
	if code := <-done; code != 204 {
		t.Fatal(code)
	}
	restored := organizationDoc(t, s)
	if restored.ID != d.ID {
		t.Fatal("document ID should be stable on reimport")
	}
	if _, err := os.Stat(s.Store.File(restored)); err != nil {
		t.Fatal("reimported file lost", err)
	}
}
