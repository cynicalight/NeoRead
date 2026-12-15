package neoread

import (
	"net/http"
	"path/filepath"
)

// A sparse inbox, not a scan of session histories. Only new runs and explicit
// continuations enter it; upgrading must not announce old answers. The same
// transaction that settles a run updates its entry, including during recovery.
const workbenchActivitySchema = `
CREATE TABLE IF NOT EXISTS workbench_activity(
 run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
 question_id TEXT NOT NULL, started_at TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS workbench_activity_start AFTER INSERT ON chat_runs
WHEN (SELECT document_id IS NULL FROM chat_sessions WHERE id=NEW.session_id)
 AND json_extract(NEW.body,'$.status')='running'
 AND json_extract(NEW.body,'$.userMessageId') IS NOT NULL
 AND json_extract(NEW.body,'$.startedAt') IS NOT NULL
BEGIN
 INSERT INTO workbench_activity(run_id,question_id,started_at)
 VALUES(NEW.id,json_extract(NEW.body,'$.userMessageId'),json_extract(NEW.body,'$.startedAt'));
END;
CREATE TRIGGER IF NOT EXISTS workbench_activity_change AFTER UPDATE OF body ON chat_runs
WHEN (SELECT document_id IS NULL FROM chat_sessions WHERE id=NEW.session_id)
 AND json_extract(OLD.body,'$.status')<>json_extract(NEW.body,'$.status')
BEGIN
 INSERT INTO workbench_activity(run_id,question_id,started_at)
 SELECT NEW.id,json_extract(NEW.body,'$.userMessageId'),COALESCE(json_extract(NEW.body,'$.startedAt'),'')
 WHERE json_extract(NEW.body,'$.status')='running';
 UPDATE workbench_activity SET completed=1 WHERE run_id=NEW.id AND json_extract(NEW.body,'$.status')='completed';
 DELETE FROM workbench_activity WHERE run_id=NEW.id AND json_extract(NEW.body,'$.status') NOT IN ('running','completed');
END;`

type workbenchActivity struct {
	RunID      string `json:"runId"`
	SessionID  string `json:"sessionId"`
	QuestionID string `json:"questionId"`
	Title      string `json:"title"`
	Workspace  string `json:"workspace"`
	Directory  string `json:"directory"`
	StartedAt  string `json:"startedAt"`
	Completed  bool   `json:"completed"`
}

func (s *Server) listWorkbenchActivity(w http.ResponseWriter, r *http.Request) {
	rows, err := s.Store.DB.QueryContext(r.Context(), `
		SELECT a.run_id,c.id,a.question_id,c.title,COALESCE(n.name,''),COALESCE(w.directory,''),
		       COALESCE(g.is_default,0),a.started_at,a.completed
		FROM workbench_activity a JOIN chat_runs x ON x.id=a.run_id
		JOIN chat_sessions c ON c.id=x.session_id
		LEFT JOIN chat_session_sidebar b ON b.session_id=c.id
		LEFT JOIN chat_workspaces w ON w.session_id=c.id
		LEFT JOIN chat_workspace_registry g ON g.directory=w.directory
		LEFT JOIN chat_workspace_names n ON n.workspace_id=g.id
		WHERE c.document_id IS NULL AND COALESCE(b.archived,0)=0 ORDER BY a.rowid DESC`)
	if err != nil {
		fail(w, 500, "无法读取工作台任务")
		return
	}
	defer rows.Close()
	items := []workbenchActivity{}
	for rows.Next() {
		var item workbenchActivity
		var isDefault bool
		if err := rows.Scan(&item.RunID, &item.SessionID, &item.QuestionID, &item.Title, &item.Workspace, &item.Directory, &isDefault, &item.StartedAt, &item.Completed); err != nil {
			fail(w, 500, "无法读取工作台任务")
			return
		}
		if item.Workspace == "" && !isDefault && item.Directory != "" {
			item.Workspace = filepath.Base(item.Directory)
		}
		items = append(items, item)
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取工作台任务")
		return
	}
	respond(w, 200, items)
}

func (s *Server) dismissWorkbenchActivity(w http.ResponseWriter, r *http.Request) {
	if _, err := s.Store.DB.ExecContext(r.Context(), `DELETE FROM workbench_activity WHERE run_id=? AND completed=1`, r.PathValue("run")); err != nil {
		fail(w, 500, "无法保存任务查看状态")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
