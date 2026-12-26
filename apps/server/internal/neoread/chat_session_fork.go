package neoread

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
)

var errChatForkNoAnswer = errors.New("session has no completed answer")

func (s *Server) forkChatSession(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	sourceID := r.PathValue("session")
	ctx, finish, err := s.beginChatTask(r.Context(), "")
	if err != nil {
		fail(w, http.StatusInternalServerError, "会话暂不可用")
		return
	}
	defer finish()

	v, err := s.Store.forkChatSession(ctx, sourceID)
	duration := time.Since(started).Milliseconds()
	switch {
	case err == nil:
		s.diagnosticEvent(slog.LevelInfo, "chat.session.fork", "requestId", requestID(ctx), "sourceSessionId", sourceID, "sessionId", v.ID, "outcome", "success", "durationMs", duration)
		respond(w, http.StatusCreated, v)
	case errors.Is(err, sql.ErrNoRows):
		fail(w, http.StatusNotFound, "会话不存在")
	case errors.Is(err, errChatForkNoAnswer):
		fail(w, http.StatusConflict, "会话还没有已完成的回答，无法分叉")
	default:
		level, outcome, code := slog.LevelError, "failed", "storage"
		if ctx.Err() != nil {
			level, outcome, code = slog.LevelInfo, "cancelled", "cancelled"
		}
		s.diagnosticEvent(level, "chat.session.fork", "requestId", requestID(ctx), "outcome", outcome, "errorCode", code, "durationMs", duration)
		fail(w, http.StatusInternalServerError, "无法分叉会话")
	}
}

func (s *Store) forkChatSession(ctx context.Context, sourceID string) (ChatSession, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return ChatSession{}, err
	}
	defer tx.Rollback()

	var v ChatSession
	// Default and scoped modes can carry over. Full access, project extensions
	// and remembered approvals belong to the original conversation only.
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(c.document_id,''),c.title,c.provider,COALESCE(w.directory,''),`+
		chatSessionPermission+chatSessionTables+` WHERE c.id=?`, sourceID).
		Scan(&v.DocumentID, &v.Title, &v.Provider, &v.WorkDirectory, &v.WorkPermission)
	if err != nil {
		return ChatSession{}, err
	}
	if v.WorkPermission == workFullAccess {
		v.WorkPermission = workReadOnly
	}

	// Only saved assistant messages mark completed turns. A newer live run or
	// an unanswered user message does not move the fork boundary.
	const transcript = `json_extract(body,'$.sessionId')=?1`
	var lastAnswer int64
	err = tx.QueryRowContext(ctx, `SELECT rowid FROM messages WHERE `+transcript+`
		AND json_extract(body,'$.role')='assistant' ORDER BY rowid DESC LIMIT 1`, sourceID).Scan(&lastAnswer)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatSession{}, errChatForkNoAnswer
	}
	if err != nil {
		return ChatSession{}, err
	}

	const suffix = "（分叉）"
	base := []rune(v.Title)
	v.Title = strings.TrimSpace(string(base[:min(len(base), chatSessionTitleLimit-len([]rune(suffix)))])) + suffix
	v.ID = id()
	v.CreatedAt = now()
	v.UpdatedAt = v.CreatedAt
	if _, err = tx.ExecContext(ctx, `INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at)
		VALUES(?,NULLIF(?,''),?,?,?,?)`, v.ID, v.DocumentID, v.Title, v.Provider, v.CreatedAt, v.UpdatedAt); err != nil {
		return ChatSession{}, err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO chat_work_permissions(session_id,permission) VALUES(?,?)`, v.ID, v.WorkPermission); err != nil {
		return ChatSession{}, err
	}
	if v.WorkDirectory != "" {
		if _, err = tx.ExecContext(ctx, `INSERT INTO chat_workspaces(session_id,directory) VALUES(?,?)`, v.ID, v.WorkDirectory); err != nil {
			return ChatSession{}, err
		}
	}

	// Materialize IDs once so the column ID and JSON ID agree. Store applied
	// steering as user-message history, preferring an existing history snapshot
	// over the latest attempt. Execution state and approvals stay with the source.
	if _, err = tx.ExecContext(ctx, `WITH ids AS MATERIALIZED (
			SELECT rowid AS source_row, lower(hex(randomblob(16))) AS new_id
			FROM messages WHERE `+transcript+` AND rowid<=?2
		), latest_runs AS (
			SELECT json_extract(body,'$.userMessageId') AS user_id, max(rowid) AS run_row
			FROM chat_runs WHERE session_id=?1 GROUP BY user_id
		)
		INSERT INTO messages(id,document_id,body,created_at)
		SELECT ids.new_id,m.document_id,
			json_patch(json_remove(m.body,'$.artifactOrigin','$.chatRun','$.workbenchReportDraft.published','$.workbenchFolderPlan'),
				json_object('id',ids.new_id,'sessionId',?3,'appliedInstructions',json(NULLIF(
					CASE WHEN json_extract(m.body,'$.role')='user' THEN (
						SELECT json_group_array(json_patch(
							json_object('id',json_extract(i.value,'$.id'),'text',json_extract(i.value,'$.text'),'status',?4),
							json_object('createdAt',NULLIF(json_extract(i.value,'$.createdAt'),''))) ORDER BY i.key)
						FROM json_each(COALESCE(NULLIF(json_extract(m.body,'$.appliedInstructions'),'[]'),json_extract(r.body,'$.instructions'))) AS i
						WHERE json_extract(i.value,'$.status')=?4
					) END,'[]')))), m.created_at
		FROM ids JOIN messages AS m ON m.rowid=ids.source_row
		LEFT JOIN latest_runs AS latest ON latest.user_id=m.id
		LEFT JOIN chat_runs AS r ON r.rowid=latest.run_row AND COALESCE(json_extract(r.body,'$.documentId'),'')=COALESCE(m.document_id,'')
		ORDER BY ids.source_row`, sourceID, lastAnswer, v.ID, instructionApplied); err != nil {
		return ChatSession{}, err
	}
	// Message triggers link the copied prefix, excluding later questions.
	// A purged document may have been reimported under the same content hash:
	// its historical scope snapshot must not resurrect the old association.
	if _, err = tx.ExecContext(ctx, `DELETE FROM chat_session_documents WHERE session_id=?
		AND document_id NOT IN (SELECT document_id FROM chat_session_documents WHERE session_id=?)`, v.ID, sourceID); err != nil {
		return ChatSession{}, err
	}
	if err = v.scan(tx.QueryRowContext(ctx, chatSessionSelect+" WHERE c.id=?", v.ID)); err != nil {
		return ChatSession{}, err
	}
	if err = tx.Commit(); err != nil {
		return ChatSession{}, err
	}
	return v, nil
}
