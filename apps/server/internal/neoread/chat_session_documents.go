package neoread

import (
	"errors"
	"log/slog"
	"time"
)

// Only explicit user choices associate a session with a document. In particular,
// don't infer membership from an assistant's citations or a library tool result.
// The column (not the immutable JSON snapshot) is the live focus FK.
const linkChatMessageDocuments = `
	INSERT INTO chat_session_documents(session_id,document_id)
	SELECT id,NEW.document_id FROM chat_sessions
	WHERE id=json_extract(NEW.body,'$.sessionId') AND NEW.document_id IS NOT NULL
	ON CONFLICT DO NOTHING;
	INSERT INTO chat_session_documents(session_id,document_id)
	SELECT s.id,d.id FROM chat_sessions s JOIN json_each(NEW.body,'$.documentIds') scope
	JOIN documents d ON d.id=scope.value
	WHERE s.id=json_extract(NEW.body,'$.sessionId') AND json_type(NEW.body,'$.documentIds')='array' AND scope.type='text'
	ON CONFLICT DO NOTHING;`

// Discard opaque provider state before the relation cascades, including later
// checkpoints in the same session that could replay the deleted source. Keep
// the transcript and run events, and leave other documents' read proofs intact.
const chatSessionDocumentSchema = `
 CREATE TABLE IF NOT EXISTS chat_session_documents(
	session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
	document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
	PRIMARY KEY(session_id,document_id)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS chat_sessions_by_document ON chat_session_documents(document_id);
 CREATE INDEX IF NOT EXISTS messages_by_session ON messages(json_extract(body,'$.sessionId'));
 CREATE INDEX IF NOT EXISTS chat_runs_by_focus ON chat_runs(json_extract(body,'$.documentId'));
 CREATE TRIGGER IF NOT EXISTS chat_session_origin AFTER INSERT ON chat_sessions
 WHEN NEW.document_id IS NOT NULL BEGIN
	INSERT INTO chat_session_documents(session_id,document_id) VALUES(NEW.id,NEW.document_id);
 END;
 CREATE TRIGGER IF NOT EXISTS chat_message_documents AFTER INSERT ON messages
 WHEN json_extract(NEW.body,'$.role')='user' BEGIN ` + linkChatMessageDocuments + `
 END;
 CREATE TRIGGER IF NOT EXISTS chat_message_assignment AFTER UPDATE OF body ON messages
 WHEN json_extract(NEW.body,'$.role')='user' AND (
	json_extract(OLD.body,'$.sessionId') IS NOT json_extract(NEW.body,'$.sessionId') OR
	json_extract(OLD.body,'$.documentIds') IS NOT json_extract(NEW.body,'$.documentIds')
 ) BEGIN ` + linkChatMessageDocuments + `
 END;
 CREATE TRIGGER IF NOT EXISTS chat_document_purge BEFORE DELETE ON documents BEGIN
	DELETE FROM chat_session_conversations WHERE session_id IN (
		SELECT session_id FROM chat_session_documents WHERE document_id=OLD.id
	);
	UPDATE chat_runs SET body=json_remove(body,'$.piCheckpoint','$.checkpoint','$.resumable')
	WHERE session_id IN (SELECT session_id FROM chat_session_documents WHERE document_id=OLD.id)
	AND (json_type(body,'$.piCheckpoint') IS NOT NULL OR json_type(body,'$.checkpoint') IS NOT NULL OR json_type(body,'$.resumable') IS NOT NULL);
	UPDATE chat_runs SET body=json_remove(body,'$.readSourceScope')
	WHERE json_extract(body,'$.documentId')=OLD.id AND json_type(body,'$.readSourceScope') IS NOT NULL;
 END;`

// Run only when installing the relation. Replaying old JSON after a purge and
// reimport of the same content hash would incorrectly restore deleted links.
const backfillChatSessionDocuments = `
 INSERT OR IGNORE INTO chat_session_documents(session_id,document_id)
 SELECT id,document_id FROM chat_sessions WHERE document_id IS NOT NULL;
 INSERT OR IGNORE INTO chat_session_documents(session_id,document_id)
 SELECT s.id,m.document_id FROM messages m JOIN chat_sessions s ON s.id=json_extract(m.body,'$.sessionId')
 WHERE m.document_id IS NOT NULL AND json_extract(m.body,'$.role')='user';
 INSERT OR IGNORE INTO chat_session_documents(session_id,document_id)
 SELECT s.id,d.id FROM messages m JOIN chat_sessions s ON s.id=json_extract(m.body,'$.sessionId')
 JOIN json_each(m.body,'$.documentIds') scope JOIN documents d ON d.id=scope.value
 WHERE json_extract(m.body,'$.role')='user' AND json_type(m.body,'$.documentIds')='array' AND scope.type='text';`

// Match the exact old owner and prefix, not LIKE: a provider suffix may itself
// contain colons. Unscoped providers remain available to pre-session clients.
const migrateChatSessionConversations = `
 INSERT INTO chat_session_conversations(session_id,provider,body)
 SELECT s.id,substr(c.provider,length(s.id)+10),c.body
 FROM document_conversations c JOIN chat_sessions s ON s.document_id=c.document_id
 WHERE substr(c.provider,1,length(s.id)+9)='session:'||s.id||':' AND length(c.provider)>length(s.id)+9
 ON CONFLICT(session_id,provider) DO NOTHING;
 -- Keep a conflicting legacy continuation if the current session already has
 -- a different snapshot; never silently discard either side during upgrade.
 DELETE FROM document_conversations AS c WHERE EXISTS(
	SELECT 1 FROM chat_sessions s JOIN chat_session_conversations moved ON moved.session_id=s.id
	WHERE s.document_id=c.document_id AND c.provider='session:'||s.id||':'||moved.provider
	AND moved.body=c.body
 );`

// Each legacy transcript and its provider state move atomically. An interrupted
// startup resumes with only the documents that still have unassigned messages.
func (s *Store) migrateUnassignedChatHistory() (err error) {
	started := time.Now()
	phase := "find_history"
	migrated := 0
	defer func() {
		if err != nil {
			slog.Error("chat.history_migration.finish", "status", "failed", "errorCode", "storage", "reasonCode", phase, "migrated", migrated, "durationMs", time.Since(started).Milliseconds())
			err = errors.New("chat history migration: " + phase)
		} else if migrated > 0 {
			slog.Info("chat.history_migration.finish", "status", "completed", "migrated", migrated, "durationMs", time.Since(started).Milliseconds())
		}
	}()
	rows, err := s.DB.Query(`SELECT DISTINCT document_id FROM messages WHERE document_id IS NOT NULL
		AND (json_extract(body,'$.sessionId') IS NULL OR json_extract(body,'$.sessionId')='')`)
	if err != nil {
		return err
	}
	var documents []string
	for rows.Next() {
		var documentID string
		if err = rows.Scan(&documentID); err != nil {
			rows.Close()
			return err
		}
		documents = append(documents, documentID)
	}
	err = rows.Err()
	rows.Close()
	if err != nil || len(documents) == 0 {
		return err
	}
	slog.Info("chat.history_migration.start", "documents", len(documents))
	phase = "assign_history"
	for _, documentID := range documents {
		if _, err = s.ensureDefaultChatSession(documentID, "api"); err != nil {
			return err
		}
		migrated++
	}
	return nil
}
