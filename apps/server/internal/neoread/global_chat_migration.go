package neoread

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"modernc.org/sqlite"
)

const (
	chatSessionSchema = `(id TEXT PRIMARY KEY,document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,title TEXT NOT NULL,provider TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)`
	chatMessageSchema = `(id TEXT PRIMARY KEY,document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,body TEXT NOT NULL,created_at TEXT NOT NULL)`
	chatSessionIndex  = `CREATE INDEX IF NOT EXISTS chat_sessions_document ON chat_sessions(document_id)`
	chatMessageIndex  = `CREATE INDEX IF NOT EXISTS messages_session ON messages(document_id,json_extract(body,'$.sessionId'))`
	globalChatSchema  = `
 CREATE TABLE IF NOT EXISTS document_conversations(document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,provider TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(document_id,provider));
 CREATE TABLE IF NOT EXISTS chat_session_conversations(session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,provider TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(session_id,provider));
 CREATE TABLE IF NOT EXISTS chat_session_sidebar(
	session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
	pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1))
 );` + chatSessionDocumentSchema

	chatOwnerSessionColumns = `id,document_id,title,provider,created_at,updated_at`
	chatOwnerMessageColumns = `id,document_id,body,created_at`
)

type chatOwnerTable struct {
	name, columns, schema, index, copyRows string
}

// A file copy would miss committed WAL pages. Use the driver's online backup
// before rebuilding either owner table; do not touch source data on failure.
func backupChatDatabase(ctx context.Context, conn *sql.Conn) error {
	var file string
	if err := conn.QueryRowContext(ctx, "SELECT file FROM pragma_database_list WHERE name='main'").Scan(&file); err != nil || file == "" {
		return err
	}
	var populated bool
	if err := conn.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM chat_sessions) OR EXISTS(SELECT 1 FROM messages)").Scan(&populated); err != nil || !populated {
		return err
	}
	out, err := os.CreateTemp(filepath.Dir(file), "neoread-before-unified-chat-*.sqlite")
	if err != nil {
		return err
	}
	if err = out.Close(); err == nil {
		err = conn.Raw(func(driverConn any) error {
			backup, err := driverConn.(interface {
				NewBackup(string) (*sqlite.Backup, error)
			}).NewBackup(out.Name())
			if err != nil {
				return err
			}
			_, err = backup.Step(-1)
			return errors.Join(err, backup.Finish())
		})
	}
	if err != nil {
		_ = os.Remove(out.Name())
	}
	return err
}

func migrateGlobalChatSchema(db *sql.DB) (err error) {
	ctx := context.Background()
	started := time.Now()
	phase := "pin_connection"
	upgrading, rollbackFailed, restoreFailed := false, false, false
	defer func() {
		if err != nil {
			var sqliteErr *sqlite.Error
			var sqliteCode int
			if errors.As(err, &sqliteErr) {
				sqliteCode = sqliteErr.Code()
			}
			slog.Error("chat.schema_migration.finish", "status", "failed", "errorCode", "storage", "reasonCode", phase,
				"sqliteCode", sqliteCode, "rollbackFailed", rollbackFailed, "restoreFailed", restoreFailed, "durationMs", time.Since(started).Milliseconds())
			// Startup may report the returned error verbatim. Do not expose raw SQL errors.
			err = errors.New("global chat schema: " + phase)
		} else if upgrading {
			slog.Info("chat.schema_migration.finish", "status", "completed", "durationMs", time.Since(started).Milliseconds())
		}
	}()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()

	tables := [...]chatOwnerTable{
		{
			name: "chat_sessions", columns: chatOwnerSessionColumns, schema: chatSessionSchema, index: chatSessionIndex,
			copyRows: `INSERT INTO chat_sessions_global_chat_new(rowid,` + chatOwnerSessionColumns + `) SELECT rowid,` + chatOwnerSessionColumns + ` FROM chat_sessions`,
		},
		{
			name: "messages", columns: chatOwnerMessageColumns, schema: chatMessageSchema, index: chatMessageIndex,
			copyRows: `INSERT INTO messages_global_chat_new(rowid,` + chatOwnerMessageColumns + `) SELECT rowid,` + chatOwnerMessageColumns + ` FROM messages`,
		},
	}
	phase = "inspect_schema"
	pending := tables[:0]
	for _, table := range tables {
		var required bool
		// The first workbench schema already allowed NULL but still cascaded
		// document deletion into the entire transcript.
		if err = conn.QueryRowContext(ctx, `SELECT "notnull" OR NOT EXISTS(
			SELECT 1 FROM pragma_foreign_key_list(?1,'main')
			WHERE "from"='document_id' AND "table"='documents' AND "to"='id' AND on_delete='SET NULL'
		) FROM pragma_table_info(?1,'main') WHERE name='document_id'`, table.name).Scan(&required); err != nil {
			return err
		}
		if required {
			pending = append(pending, table)
		}
	}
	var linked, legacySidebar bool
	if err = conn.QueryRowContext(ctx, `SELECT
		EXISTS(SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='chat_session_documents'),
		EXISTS(SELECT 1 FROM pragma_table_info('chat_session_sidebar','main') WHERE name='archived')`).Scan(&linked, &legacySidebar); err != nil {
		return err
	}
	installTables := func() error {
		phase = "install_tables"
		if _, err := conn.ExecContext(ctx, globalChatSchema); err != nil || !legacySidebar {
			return err
		}
		// Drop only the flag, preserving pins even on previously hidden sessions.
		phase = "migrate_sidebar"
		_, err := conn.ExecContext(ctx, `ALTER TABLE chat_session_sidebar DROP COLUMN archived`)
		return err
	}
	if len(pending) == 0 && linked {
		return installTables()
	}

	upgrading = true
	slog.Info("chat.schema_migration.start", "tables", len(pending))
	inTransaction := false
	defer func() {
		if inTransaction {
			_, rollbackErr := conn.ExecContext(ctx, `ROLLBACK`)
			rollbackFailed = rollbackErr != nil
		}
		if restoreErr := setChatSchemaForeignKeys(ctx, conn, true); restoreErr != nil {
			restoreFailed = true
			if err == nil {
				phase, err = "restore_foreign_keys", restoreErr
			}
		}
		if rollbackFailed || restoreFailed {
			// Never return an unverified connection to the pool.
			_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	phase = "backup"
	if err = backupChatDatabase(ctx, conn); err != nil {
		return err
	}
	phase = "disable_foreign_keys"
	if err = setChatSchemaForeignKeys(ctx, conn, false); err != nil {
		return err
	}
	// Explicit transaction control lets the cleanup roll back even if COMMIT fails.
	phase = "begin"
	if _, err = conn.ExecContext(ctx, `BEGIN IMMEDIATE`); err != nil {
		return err
	}
	inTransaction = true
	// These legacy triggers on chat_runs query chat_sessions. SQLite checks
	// them during ALTER TABLE, when the replaced table temporarily has no name.
	phase = "retire_activity_triggers"
	if _, err = conn.ExecContext(ctx, "DROP TRIGGER IF EXISTS workbench_activity_start; DROP TRIGGER IF EXISTS workbench_activity_change"); err != nil {
		return err
	}
	for _, table := range pending {
		if phase, err = table.rebuild(ctx, conn); err != nil {
			return err
		}
	}
	if err = installTables(); err != nil {
		return err
	}
	phase = "link_documents"
	if _, err = conn.ExecContext(ctx, backfillChatSessionDocuments); err != nil {
		return err
	}
	phase = "move_conversations"
	if _, err = conn.ExecContext(ctx, migrateChatSessionConversations); err != nil {
		return err
	}
	phase = "check_foreign_keys"
	var violation bool
	// Check both rebuilt ownership tables and every table that references them.
	// CASE keeps unrelated tables out of the check, including older orphaned data.
	if err = conn.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM main.sqlite_schema AS s WHERE s.type='table' AND CASE WHEN
 s.name IN ('chat_sessions','messages') OR EXISTS(
  SELECT 1 FROM pragma_foreign_key_list(s.name, 'main') AS fk WHERE fk."table" COLLATE NOCASE IN ('chat_sessions','messages')
 ) THEN EXISTS(SELECT 1 FROM pragma_foreign_key_check(s.name, 'main')) ELSE 0 END
 )`).Scan(&violation); err != nil {
		return err
	}
	if violation {
		phase = "foreign_key_violation"
		return errors.New("foreign key violation")
	}
	phase = "commit"
	if _, err = conn.ExecContext(ctx, `COMMIT`); err != nil {
		return err
	}
	inTransaction = false
	return nil
}

func setChatSchemaForeignKeys(ctx context.Context, conn *sql.Conn, enabled bool) error {
	setting := `PRAGMA foreign_keys=OFF`
	if enabled {
		setting = `PRAGMA foreign_keys=ON`
	}
	if _, err := conn.ExecContext(ctx, setting); err != nil {
		return err
	}
	var actual bool
	if err := conn.QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&actual); err != nil {
		return err
	}
	if actual != enabled {
		return errors.New("foreign key enforcement did not change")
	}
	return nil
}

func (table chatOwnerTable) rebuild(ctx context.Context, conn *sql.Conn) (string, error) {
	name, replacement := table.name, table.name+"_global_chat_new"
	if _, err := conn.ExecContext(ctx, `CREATE TABLE `+replacement+table.schema); err != nil {
		return "create_replacement", err
	}
	if _, err := conn.ExecContext(ctx, table.copyRows); err != nil {
		return "copy_rows", err
	}
	oldFields := `o.` + strings.ReplaceAll(table.columns, ",", ",o.")
	newFields := `n.` + strings.ReplaceAll(table.columns, ",", ",n.")
	var verified bool
	if err := conn.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM `+name+`)=(SELECT count(*) FROM `+replacement+`) AND NOT EXISTS(
 SELECT 1 FROM `+name+` AS o LEFT JOIN `+replacement+` AS n ON n.rowid=o.rowid
 WHERE n.rowid IS NULL OR (`+oldFields+`) IS NOT (`+newFields+`))`).Scan(&verified); err != nil {
		return "verify_copy", err
	}
	if !verified {
		return "copy_mismatch", errors.New("copied chat rows differ")
	}
	// Drop and rename in this order so child references stay named chat_sessions.
	if _, err := conn.ExecContext(ctx, `DROP TABLE `+name+`; ALTER TABLE `+replacement+` RENAME TO `+name); err != nil {
		return "swap_tables", err
	}
	if _, err := conn.ExecContext(ctx, table.index); err != nil {
		return "restore_index", err
	}
	return "", nil
}
