package neoread

import (
	"database/sql"
	"path/filepath"
	"testing"
)

const legacyChatUserBody = `{"sessionId":"session","documentId":"doc","role":"user","content":"早上好"}`
const legacyChatAssistantBody = `{"sessionId":"session","documentId":"doc","role":"assistant","content":"Answer\nwith a newline"}`

func legacyChatMigrationDB(t *testing.T, root string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(root, "neoread.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { db.Close() })
	// Literal old schema, independent of the application's fresh schema constants.
	chatMigrationExec(t, db, `PRAGMA foreign_keys=ON;
 CREATE TABLE documents(id TEXT PRIMARY KEY,type TEXT NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,size INTEGER NOT NULL,created_at TEXT NOT NULL,last_opened_at TEXT NOT NULL,favorite INTEGER NOT NULL DEFAULT 0,progress TEXT,percentage REAL NOT NULL DEFAULT 0);
 CREATE TABLE chat_sessions(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,title TEXT NOT NULL,provider TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE INDEX chat_sessions_document ON chat_sessions(document_id);
 CREATE TABLE messages(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,body TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE INDEX messages_session ON messages(document_id,json_extract(body,'$.sessionId'));
 CREATE TABLE chat_work_permissions(session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,permission TEXT NOT NULL CHECK(permission IN ('read-only','workspace-write','full-access')));
 CREATE TABLE chat_workspaces(session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,directory TEXT NOT NULL);
 CREATE TABLE chat_runs(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,body TEXT NOT NULL);
 CREATE INDEX chat_runs_session ON chat_runs(session_id);
 INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at) VALUES ('doc','pdf','Document','Author',10,'first','last');
 INSERT INTO chat_sessions(rowid,id,document_id,title,provider,created_at,updated_at) VALUES (41,'session','doc','Title','provider','created','updated');
 INSERT INTO chat_work_permissions VALUES ('session','workspace-write');
 INSERT INTO chat_workspaces VALUES ('session','/example/work');
 INSERT INTO chat_runs(rowid,id,session_id,body) VALUES (89,'historical','session','{"status":"failed","documentId":"doc","checkpoint":{"saved":true}}');
 INSERT INTO chat_runs(id,session_id,body) VALUES ('doc-restart','session','{"status":"running","documentId":"doc","userMessageId":"legacy-user"}');`)
	chatMigrationExec(t, db, `INSERT INTO messages(rowid,id,document_id,body,created_at) VALUES (90,'legacy-user','doc',?,'asked'), (240,'legacy-answer','doc',?,'answered')`, legacyChatUserBody, legacyChatAssistantBody)
	return db
}

func chatMigrationExec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

func chatMigrationString(t *testing.T, db *sql.DB, query string) string {
	t.Helper()
	var got string
	if err := db.QueryRow(query).Scan(&got); err != nil {
		t.Fatal(err)
	}
	return got
}

func assertChatMigrationValue(t *testing.T, db *sql.DB, query, want string) {
	t.Helper()
	if got := chatMigrationString(t, db, query); got != want {
		t.Errorf("%s: got %q, want %q", query, got, want)
	}
}

func assertLegacyChatRows(t *testing.T, db *sql.DB) {
	t.Helper()
	for _, check := range []struct{ query, want string }{
		{`SELECT rowid||'|'||id||'|'||document_id||'|'||title||'|'||provider||'|'||created_at||'|'||updated_at FROM chat_sessions WHERE id='session'`, "41|session|doc|Title|provider|created|updated"},
		{`SELECT rowid||'|'||id||'|'||document_id||'|'||created_at||'|'||body FROM messages WHERE id='legacy-user'`, "90|legacy-user|doc|asked|" + legacyChatUserBody},
		{`SELECT rowid||'|'||id||'|'||document_id||'|'||created_at||'|'||body FROM messages WHERE id='legacy-answer'`, "240|legacy-answer|doc|answered|" + legacyChatAssistantBody},
		{`SELECT permission FROM chat_work_permissions WHERE session_id='session'`, "workspace-write"},
		{`SELECT directory FROM chat_workspaces WHERE session_id='session'`, "/example/work"},
		{`SELECT rowid||'|'||session_id||'|'||body FROM chat_runs WHERE id='historical'`, `89|session|{"status":"failed","documentId":"doc","checkpoint":{"saved":true}}`},
		{`SELECT count(*) FROM chat_sessions INDEXED BY chat_sessions_document WHERE document_id='doc'`, "1"},
		{`SELECT count(*) FROM messages INDEXED BY messages_session WHERE document_id='doc' AND json_extract(body,'$.sessionId')='session'`, "2"},
	} {
		assertChatMigrationValue(t, db, check.query, check.want)
	}
}

func TestGlobalChatMigrationPreservesLegacyRowsAndCascades(t *testing.T) {
	root := t.TempDir()
	old := legacyChatMigrationDB(t, root)
	// This intentionally violated FK is unrelated to chat and must not be checked or repaired.
	chatMigrationExec(t, old, `PRAGMA foreign_keys=OFF;
 CREATE TABLE unrelated_chat_migration_fixture(document_id TEXT REFERENCES documents(id));
 INSERT INTO unrelated_chat_migration_fixture VALUES ('missing-document');
 PRAGMA foreign_keys=ON;`)
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.DB.Close() })
	db := store.DB
	assertLegacyChatRows(t, db)
	assertChatMigrationValue(t, db, `PRAGMA foreign_keys`, "1")
	assertChatMigrationValue(t, db, `SELECT document_id FROM unrelated_chat_migration_fixture`, "missing-document")
	assertChatMigrationValue(t, db, `SELECT json_extract(body,'$.status') FROM chat_runs WHERE id='doc-restart'`, "completed")

	chatMigrationExec(t, db, `
 INSERT INTO chat_sessions VALUES ('global',NULL,'Global','provider','created','updated');
 INSERT INTO messages VALUES ('global-user',NULL,'{"sessionId":"global","role":"user"}','asked');
 INSERT INTO chat_session_conversations VALUES ('session','provider','{"saved":"document"}'), ('global','provider','{"saved":"global"}');`)
	version := chatMigrationString(t, db, `PRAGMA schema_version`)
	if err := migrateGlobalChatSchema(db); err != nil {
		t.Fatal(err)
	}
	assertChatMigrationValue(t, db, `PRAGMA schema_version`, version)

	chatMigrationExec(t, db, `DELETE FROM documents WHERE id='doc'`)
	for _, table := range []string{"chat_work_permissions", "chat_workspaces", "chat_runs"} {
		assertChatMigrationValue(t, db, `SELECT count(*) FROM `+table, "0")
	}
	assertChatMigrationValue(t, db, `SELECT id FROM chat_sessions`, "global")
	assertChatMigrationValue(t, db, `SELECT id FROM messages`, "global-user")
	assertChatMigrationValue(t, db, `SELECT body FROM chat_session_conversations`, `{"saved":"global"}`)
	chatMigrationExec(t, db, `DELETE FROM chat_sessions WHERE id='global'`)
	assertChatMigrationValue(t, db, `SELECT count(*) FROM chat_session_conversations`, "0")
}

func TestChatWorkPermissionMigrationRequiresMatchingLegacyTrust(t *testing.T) {
	root := t.TempDir()
	db := legacyChatMigrationDB(t, root)
	chatMigrationExec(t, db, `
		CREATE TABLE chat_work_trust(session_id TEXT PRIMARY KEY REFERENCES chat_workspaces(session_id) ON DELETE CASCADE,directory TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('workspace-native','full-access')));
		INSERT INTO chat_sessions VALUES
			('native','doc','Native','api','c','u'),('stale','doc','Stale','api','c','u'),
			('full','doc','Full','api','c','u'),('read','doc','Read','api','c','u'),
			('untrusted','doc','Untrusted','api','c','u'),('missing','doc','Missing','api','c','u'),
			('unassigned','doc','Unassigned','api','c','u');
		INSERT INTO chat_work_permissions VALUES
			('native','full-access'),('stale','full-access'),('full','full-access'),
			('untrusted','full-access'),('unassigned','full-access'),('read','read-only');
		INSERT INTO chat_workspaces VALUES
			('native','/example/work'),('stale','/example/work'),('full','/example/work'),
			('untrusted','/example/work'),('read','/example/work'),('missing','/example/work');
		INSERT INTO chat_work_trust VALUES
			('native','/example/work','workspace-native'),('stale','/other','full-access'),
			('full','/example/work','full-access'),('read','/example/work','full-access'),
			('session','/example/work','workspace-native'),('missing','/example/work','workspace-native');
		INSERT INTO chat_runs VALUES ('native-run','native','{"status":"failed","piCheckpoint":{"canContinue":true},"resumable":true}');`)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		store, err := OpenStore(root)
		if err != nil {
			t.Fatal(err)
		}
		for session, want := range map[string]string{
			"session": workWorkspaceWrite, "native": workFullAccess, "stale": workReadOnly, "full": workFullAccess,
			"read": workReadOnly, "untrusted": workReadOnly, "missing": workReadOnly, "unassigned": workReadOnly,
		} {
			got, err := store.chatSession("doc", session)
			if err != nil || got.WorkPermission != want || got.WorkExtensions {
				t.Errorf("%s after migration: %+v, want %s without extensions, err=%v", session, got, want, err)
			}
		}
		assertChatMigrationValue(t, store.DB, `SELECT json_type(body,'$.piCheckpoint') IS NULL AND json_type(body,'$.resumable') IS NULL FROM chat_runs WHERE id='native-run'`, "1")
		if err := store.DB.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestGlobalChatMigrationRollsBackOnReferencingTableViolation(t *testing.T) {
	db := legacyChatMigrationDB(t, t.TempDir())
	chatMigrationExec(t, db, `PRAGMA foreign_keys=OFF;
 INSERT INTO chat_workspaces VALUES ('missing-session','/example/orphan');
 PRAGMA foreign_keys=ON;`)
	version := chatMigrationString(t, db, `PRAGMA schema_version`)
	if err := migrateGlobalChatSchema(db); err == nil || err.Error() != "global chat schema: foreign_key_violation" {
		t.Fatalf("expected the scoped FK check to fail, got %v", err)
	}
	assertChatMigrationValue(t, db, `PRAGMA foreign_keys`, "1")
	assertChatMigrationValue(t, db, `PRAGMA schema_version`, version)
	assertChatMigrationValue(t, db, `SELECT "notnull" FROM pragma_table_info('chat_sessions') WHERE name='document_id'`, "1")
	assertChatMigrationValue(t, db, `SELECT "notnull" FROM pragma_table_info('messages') WHERE name='document_id'`, "1")
	assertChatMigrationValue(t, db, `SELECT count(*) FROM sqlite_schema WHERE name IN ('chat_sessions_global_chat_new','messages_global_chat_new','chat_session_conversations')`, "0")
	assertChatMigrationValue(t, db, `SELECT directory FROM chat_workspaces WHERE session_id='missing-session'`, "/example/orphan")
	assertLegacyChatRows(t, db)
	if _, err := db.Exec(`INSERT INTO chat_workspaces VALUES ('other-missing-session','/example/rejected')`); err == nil {
		t.Fatal("foreign key enforcement remained disabled after rollback")
	}
}

func TestGlobalChatRunRecoveryUsesNullableOwner(t *testing.T) {
	root := t.TempDir()
	store, err := OpenStore(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.DB.Close() })
	chatMigrationExec(t, store.DB, `
 INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at) VALUES ('doc','pdf','Document','Author',10,'created','opened');
 INSERT INTO chat_sessions VALUES ('answered',NULL,'Answered','provider','created','updated'), ('unanswered',NULL,'Unanswered','provider','created','updated');
 INSERT INTO messages VALUES
 ('question',NULL,'{"sessionId":"answered","role":"user"}','asked'),
 ('answer',NULL,'{"sessionId":"answered","role":"assistant"}','answered'),
 ('unanswered-question',NULL,'{"sessionId":"unanswered","role":"user"}','asked'),
 ('other-owner-answer','doc','{"sessionId":"unanswered","role":"assistant"}','answered');
 INSERT INTO chat_runs VALUES
 ('answered-run','answered','{"status":"running","documentId":"","userMessageId":"question"}'),
 ('unanswered-run','unanswered','{"status":"running","documentId":"","userMessageId":"unanswered-question"}');`)
	if err := store.DB.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reopened.DB.Close() })
	assertChatMigrationValue(t, reopened.DB, `SELECT json_extract(body,'$.status') FROM chat_runs WHERE id='answered-run'`, "completed")
	assertChatMigrationValue(t, reopened.DB, `SELECT json_extract(body,'$.status') FROM chat_runs WHERE id='unanswered-run'`, "interrupted")
}
