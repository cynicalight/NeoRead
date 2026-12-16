package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

const workbenchAutomationSchema = `
CREATE TABLE IF NOT EXISTS workbench_automations (
	id TEXT PRIMARY KEY, body TEXT NOT NULL,
	status TEXT NOT NULL CHECK(status IN ('enabled','paused','ended','deleted')),
	next_at INTEGER, session_id TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workbench_automation_due ON workbench_automations(status,next_at);
CREATE TABLE IF NOT EXISTS workbench_automation_runs (
	id TEXT PRIMARY KEY, automation_id TEXT NOT NULL REFERENCES workbench_automations(id),
	session_id TEXT NOT NULL DEFAULT '', chat_run_id TEXT NOT NULL DEFAULT '', user_message_id TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','interrupted')),
	trigger TEXT NOT NULL CHECK(trigger IN ('schedule','manual','paper-import')),
	occurrence TEXT, document_id TEXT NOT NULL DEFAULT '', request_id TEXT NOT NULL DEFAULT '',
	scheduled_at TEXT NOT NULL, started_at TEXT NOT NULL DEFAULT '', finished_at TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS workbench_automation_occurrence ON workbench_automation_runs(automation_id,trigger,occurrence) WHERE occurrence IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS workbench_automation_running ON workbench_automation_runs(automation_id) WHERE status='running';
CREATE INDEX IF NOT EXISTS workbench_automation_run_history ON workbench_automation_runs(automation_id);
CREATE INDEX IF NOT EXISTS workbench_automation_run_session ON workbench_automation_runs(session_id);
CREATE INDEX IF NOT EXISTS workbench_automation_queue ON workbench_automation_runs(status);
`

type workbenchAutomationInput struct {
	Name        string                  `json:"name"`
	Prompt      string                  `json:"prompt"`
	WorkspaceID string                  `json:"workspaceId,omitempty"`
	Provider    string                  `json:"provider"`
	Model       string                  `json:"model,omitempty"`
	Libraries   []string                `json:"libraries"`
	DocumentIDs []string                `json:"documentIds,omitempty"`
	Target      string                  `json:"target"`
	Rule        workbenchAutomationRule `json:"rule"`
}

type workbenchAutomationConfig struct {
	workbenchAutomationInput
	ConnectionBinding string `json:"connectionBinding"`
}

type workbenchAutomation struct {
	workbenchAutomationInput
	ID        string                  `json:"id"`
	Status    string                  `json:"status"`
	CreatedAt string                  `json:"createdAt"`
	UpdatedAt string                  `json:"updatedAt"`
	NextAt    *time.Time              `json:"nextAt,omitempty"`
	SessionID string                  `json:"sessionId,omitempty"`
	LastRun   *workbenchAutomationRun `json:"lastRun,omitempty"`
	binding   string
}

type workbenchAutomationRun struct {
	ID            string `json:"id"`
	AutomationID  string `json:"automationId"`
	SessionID     string `json:"sessionId,omitempty"`
	ChatRunID     string `json:"chatRunId,omitempty"`
	UserMessageID string `json:"userMessageId,omitempty"`
	Status        string `json:"status"`
	Trigger       string `json:"trigger"`
	ScheduledAt   string `json:"scheduledAt"`
	StartedAt     string `json:"startedAt,omitempty"`
	FinishedAt    string `json:"finishedAt,omitempty"`
	Error         string `json:"error,omitempty"`
	occurrence    string
	documentID    string
	requestID     string
}

const workbenchAutomationColumns = `id,body,status,created_at,updated_at,next_at,session_id`
const workbenchAutomationRunColumns = `r.id,r.automation_id,r.session_id,r.chat_run_id,r.user_message_id,r.status,r.trigger,r.scheduled_at,r.started_at,r.finished_at,r.error,r.document_id,r.request_id,COALESCE(r.occurrence,'')`

type automationScanner interface{ Scan(...any) error }

type automationReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func (task *workbenchAutomation) scan(row automationScanner) error {
	var body []byte
	var next sql.NullInt64
	if err := row.Scan(&task.ID, &body, &task.Status, &task.CreatedAt, &task.UpdatedAt, &next, &task.SessionID); err != nil {
		return err
	}
	var config workbenchAutomationConfig
	if err := json.Unmarshal(body, &config); err != nil {
		return err
	}
	task.workbenchAutomationInput, task.binding = config.workbenchAutomationInput, config.ConnectionBinding
	task.NextAt = automationNextAt(next)
	return nil
}

func (task workbenchAutomation) body() string {
	return jsonText(workbenchAutomationConfig{task.workbenchAutomationInput, task.binding})
}

func automationNextAt(next sql.NullInt64) *time.Time {
	if !next.Valid {
		return nil
	}
	t := time.UnixMilli(next.Int64).UTC()
	return &t
}

func (task workbenchAutomation) nextMillis() any {
	if task.NextAt == nil {
		return nil
	}
	return task.NextAt.UnixMilli()
}

func (task *workbenchAutomation) setNext(calendar automationCalendar, after time.Time) {
	task.NextAt = nil
	if task.Status != "enabled" {
		return
	}
	if next := calendar.next(after); !next.IsZero() {
		task.NextAt = &next
	} else if calendar.rule.Kind == "once" {
		task.Status = "ended"
	}
}

func (run *workbenchAutomationRun) scan(row automationScanner) error {
	return row.Scan(&run.ID, &run.AutomationID, &run.SessionID, &run.ChatRunID, &run.UserMessageID, &run.Status, &run.Trigger, &run.ScheduledAt, &run.StartedAt, &run.FinishedAt, &run.Error, &run.documentID, &run.requestID, &run.occurrence)
}

func readWorkbenchAutomation(ctx context.Context, db automationReader, key string) (workbenchAutomation, error) {
	var task workbenchAutomation
	err := task.scan(db.QueryRowContext(ctx, "SELECT "+workbenchAutomationColumns+" FROM workbench_automations WHERE id=?", key))
	return task, err
}

func queryWorkbenchAutomations(ctx context.Context, db automationReader, filter string, args ...any) ([]workbenchAutomation, error) {
	rows, err := db.QueryContext(ctx, "SELECT "+workbenchAutomationColumns+" FROM workbench_automations "+filter, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tasks := []workbenchAutomation{}
	for rows.Next() {
		var task workbenchAutomation
		if err := task.scan(rows); err != nil {
			return nil, err
		}
		tasks = append(tasks, task)
	}
	return tasks, rows.Err()
}

func queryWorkbenchAutomationRuns(ctx context.Context, db automationReader, filter string, args ...any) ([]workbenchAutomationRun, error) {
	rows, err := db.QueryContext(ctx, "SELECT "+workbenchAutomationRunColumns+" FROM workbench_automation_runs r "+filter, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	runs := []workbenchAutomationRun{}
	for rows.Next() {
		var run workbenchAutomationRun
		if err := run.scan(rows); err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	return runs, rows.Err()
}

func latestWorkbenchAutomationRun(ctx context.Context, db automationReader, automationID string) (*workbenchAutomationRun, error) {
	var run workbenchAutomationRun
	err := run.scan(db.QueryRowContext(ctx, "SELECT "+workbenchAutomationRunColumns+" FROM workbench_automation_runs r WHERE r.automation_id=? ORDER BY r.rowid DESC LIMIT 1", automationID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &run, err
}

func newWorkbenchAutomationRun(automationID, trigger string, at time.Time) workbenchAutomationRun {
	return workbenchAutomationRun{ID: id(), AutomationID: automationID, Trigger: trigger, Status: "queued", ScheduledAt: at.UTC().Format(time.RFC3339Nano)}
}

func enqueueWorkbenchAutomation(ctx context.Context, tx *sql.Tx, run workbenchAutomationRun, occurrence any) (bool, error) {
	result, err := tx.ExecContext(ctx, `INSERT INTO workbench_automation_runs(id,automation_id,status,trigger,occurrence,document_id,request_id,scheduled_at)
		VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(automation_id,trigger,occurrence) WHERE occurrence IS NOT NULL DO NOTHING`,
		run.ID, run.AutomationID, run.Status, run.Trigger, occurrence, run.documentID, run.requestID, run.ScheduledAt)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count == 1, err
}

func interruptWorkbenchAutomationQueue(ctx context.Context, tx *sql.Tx, automationID, stamp, message string, automaticOnly bool) error {
	query := `UPDATE workbench_automation_runs SET status='interrupted',finished_at=?,error=? WHERE automation_id=? AND status='queued'`
	if automaticOnly {
		query += ` AND trigger!='manual'`
	}
	_, err := tx.ExecContext(ctx, query, stamp, message, automationID)
	return err
}

var errWorkbenchAutomationInactive = errors.New("automation run is no longer queued")

// Preparation, user message and both run links are committed together, before
// a worker can call the provider. The queue guard also covers direct starts.
func linkWorkbenchAutomationChat(ctx context.Context, tx *sql.Tx, job automationChatStart, record ChatRun, user Message, session ChatSession, createSession bool) error {
	changed, err := tx.ExecContext(ctx, `UPDATE workbench_automation_runs SET status='running',session_id=?,chat_run_id=?,user_message_id=?,started_at=?
		WHERE id=? AND status='queued' AND NOT EXISTS(SELECT 1 FROM workbench_automation_runs WHERE automation_id=? AND status='running')`,
		session.ID, record.ID, user.ID, record.StartedAt, job.run.ID, job.task.ID)
	if err != nil {
		return err
	}
	if count, err := changed.RowsAffected(); err != nil || count != 1 {
		return errWorkbenchAutomationInactive
	}
	if createSession {
		if _, err = tx.ExecContext(ctx, `INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,NULL,?,?,?,?)`, session.ID, session.Title, session.Provider, record.StartedAt, record.StartedAt); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO chat_work_permissions(session_id,permission) VALUES(?,?)`, session.ID, workReadOnly); err != nil {
			return err
		}
		if session.WorkDirectory != "" {
			result, err := tx.ExecContext(ctx, `INSERT INTO chat_workspaces(session_id,directory) SELECT ?,directory FROM chat_workspace_registry WHERE id=? AND directory=?`, session.ID, job.task.WorkspaceID, session.WorkDirectory)
			if err != nil {
				return err
			}
			if count, err := result.RowsAffected(); err != nil || count != 1 {
				return errors.New("automation workspace unavailable")
			}
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE workbench_automations SET session_id=? WHERE id=?`, session.ID, job.task.ID); err != nil {
		return err
	}
	user.CreatedAt = record.StartedAt
	_, err = tx.ExecContext(ctx, `INSERT INTO messages(id,document_id,body,created_at) VALUES(?,NULL,?,?)`, user.ID, jsonText(user), user.CreatedAt)
	return err
}

func (s *Store) finishWorkbenchAutomationChat(record chatRunRecord, status, message string) error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("UPDATE chat_runs SET body=? WHERE id=?", jsonText(record), record.ID); err != nil {
		return err
	}
	result, err := tx.Exec(`UPDATE workbench_automation_runs SET status=?,finished_at=?,error=? WHERE id=? AND status='running' AND chat_run_id=?`,
		status, record.FinishedAt, message, record.AutomationRunID, record.ID)
	if err != nil {
		return err
	}
	if count, err := result.RowsAffected(); err != nil || count != 1 {
		return errors.New("automation run link is no longer active")
	}
	return tx.Commit()
}
