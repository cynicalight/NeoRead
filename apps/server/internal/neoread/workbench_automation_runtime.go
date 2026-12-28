package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"
)

const (
	automationPollInterval = time.Second
	// A tick can lag briefly during ordinary operation. If the wall clock
	// jumped or the process was suspended for longer, skip missed ticks.
	automationTickJitter = 2 * time.Second
)

type workbenchAutomationRuntime struct {
	mu     sync.Mutex
	ctx    context.Context
	wake   chan struct{}
	active sync.WaitGroup
}

func notifyAutomationWake(wake chan struct{}) {
	select {
	case wake <- struct{}{}:
	default:
	}
}

func (s *Server) wakeWorkbenchAutomations() {
	runtime := &s.workbenchAutomation
	runtime.mu.Lock()
	notifyAutomationWake(runtime.wake)
	runtime.mu.Unlock()
}

// StartWorkbenchAutomations recovers durable state before accepting imports or
// manual requests. The returned stop function cancels and joins the workers.
func (s *Server) StartWorkbenchAutomations(parent context.Context) func() {
	runtime := &s.workbenchAutomation
	runtime.mu.Lock()
	defer runtime.mu.Unlock()
	if runtime.ctx != nil {
		return func() {}
	}
	current := time.Now().UTC()
	if err := s.Store.tickWorkbenchAutomations(parent, time.Time{}, current, true); err != nil {
		s.diagnosticEvent(slog.LevelError, "automation.scheduler.recovery_failed", "errorCode", "storage")
		return func() {}
	}
	ctx, cancel := context.WithCancel(parent)
	wake := make(chan struct{}, 1)
	runtime.ctx, runtime.wake = ctx, wake
	done := make(chan struct{})
	started := time.Now()
	go func() {
		defer close(done)
		s.runWorkbenchAutomationScheduler(ctx, wake, started)
		runtime.active.Wait()
		runtime.mu.Lock()
		if err := s.Store.interruptWorkbenchAutomationRuns("应用已退出，未继续此运行"); err != nil {
			s.diagnosticEvent(slog.LevelError, "automation.scheduler.shutdown_failed", "errorCode", "storage")
		}
		runtime.ctx, runtime.wake = nil, nil
		runtime.mu.Unlock()
	}()
	return func() { cancel(); <-done }
}

func (s *Store) interruptWorkbenchAutomationRuns(message string) error {
	_, err := s.DB.Exec(`UPDATE workbench_automation_runs SET status='interrupted',finished_at=?,error=? WHERE status IN ('queued','running')`, now(), message)
	return err
}

func (s *Server) runWorkbenchAutomationScheduler(ctx context.Context, wake <-chan struct{}, previous time.Time) {
	// Workspace and session checks can block. Keep dispatch serial without
	// delaying the clock that records scheduled occurrences.
	dispatch := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-ctx.Done():
				return
			case <-dispatch:
				s.dispatchWorkbenchAutomations(ctx)
			}
		}
	}()
	defer func() { <-done }()
	ticker := time.NewTicker(automationPollInterval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			// Read the actual clock, not the timestamp of a buffered ticker.
			current := time.Now()
			if err := s.Store.tickWorkbenchAutomations(ctx, previous, current, false); err != nil && ctx.Err() == nil {
				s.diagnosticEvent(slog.LevelError, "automation.scheduler.tick_failed", "errorCode", "storage")
			}
			previous = current
		case <-wake:
		}
		notifyAutomationWake(dispatch)
	}
}

func automationTickObserved(previous, current, due time.Time) bool {
	wallElapsed := current.Round(0).Sub(previous.Round(0))
	// On platforms whose monotonic clock stops during suspension, this
	// also detects a short suspend that falls within ordinary timer jitter.
	return due.After(previous) && !due.After(current) &&
		wallElapsed <= automationTickJitter && wallElapsed-current.Sub(previous) <= 250*time.Millisecond
}

// A due time and its run record advance atomically. Recovery uses the same
// transition without ever inserting a schedule occurrence.
func (s *Store) tickWorkbenchAutomations(ctx context.Context, previous, current time.Time, recovering bool) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if recovering {
		if _, err := tx.ExecContext(ctx, `UPDATE workbench_automation_runs SET status='interrupted',finished_at=?,error='应用已重启，未继续此运行' WHERE status IN ('queued','running')`, current.Format(time.RFC3339Nano)); err != nil {
			return err
		}
	}
	tasks, err := queryWorkbenchAutomations(ctx, tx, `WHERE status='enabled' AND next_at<=? ORDER BY next_at,rowid`, current.UnixMilli())
	if err != nil {
		return err
	}
	for _, task := range tasks {
		calendar, err := parseAutomationCalendar(task.Rule)
		if err != nil {
			return err
		}
		due := *task.NextAt
		if !recovering && automationTickObserved(previous, current, due) {
			run := newWorkbenchAutomationRun(task.ID, "schedule", due)
			run.requestID = run.ID
			if _, err := enqueueWorkbenchAutomation(ctx, tx, run, run.ScheduledAt); err != nil {
				return err
			}
		}
		task.setNext(calendar, current)
		if _, err := tx.ExecContext(ctx, `UPDATE workbench_automations SET status=?,next_at=? WHERE id=?`, task.Status, task.nextMillis(), task.ID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// Called by the local import path after a newly inserted document is committed.
// No startup or generic document read synthesizes a paper-import event.
func (s *Server) onWorkbenchPaperImported(documentID string) {
	runtime := &s.workbenchAutomation
	runtime.mu.Lock()
	defer runtime.mu.Unlock()
	ctx := runtime.ctx
	if ctx == nil || ctx.Err() != nil {
		return
	}
	if err := s.recordWorkbenchPaperImport(ctx, documentID); err != nil {
		if ctx.Err() == nil {
			s.diagnosticEvent(slog.LevelError, "automation.import.capture_failed", "documentId", documentID, "errorCode", "storage")
		}
		return
	}
	notifyAutomationWake(runtime.wake)
}

func (s *Server) recordWorkbenchPaperImport(ctx context.Context, documentID string) error {
	doc, err := s.Store.Document(documentID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if doc.Library != "papers" || doc.DeletedAt != "" {
		return nil
	}
	current := time.Now()
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	tasks, err := queryWorkbenchAutomations(ctx, tx, `WHERE status='enabled' AND json_extract(body,'$.rule.kind')='paper-import' ORDER BY rowid`)
	if err != nil {
		return err
	}
	for _, task := range tasks {
		if !slices.Contains(task.Libraries, "papers") || (len(task.DocumentIDs) > 0 && !slices.Contains(task.DocumentIDs, doc.ID)) {
			continue
		}
		run := newWorkbenchAutomationRun(task.ID, "paper-import", current)
		run.documentID, run.requestID = doc.ID, run.ID
		if _, err := enqueueWorkbenchAutomation(ctx, tx, run, doc.ID+"\n"+doc.CreatedAt); err != nil {
			return err
		}
	}
	return tx.Commit()
}

type automationChatStart struct {
	task      workbenchAutomation
	run       workbenchAutomationRun
	directory string
}

// Called under chatMu by the shared chat start code: session sidebar, directory
// and permission changes cannot interleave between validation and admission.
func (job *automationChatStart) session(s *Store) (ChatSession, bool, error) {
	if job.task.Target == "reuse" && job.task.SessionID != "" {
		session, err := s.chatSession("", job.task.SessionID)
		if errors.Is(err, sql.ErrNoRows) {
			// Deleting the session clears the binding; a start queued before
			// that still holds the old ID and gets a new session instead.
			var bound string
			if s.DB.QueryRow(`SELECT session_id FROM workbench_automations WHERE id=?`, job.task.ID).Scan(&bound) == nil && bound == "" {
				job.task.SessionID = ""
				return job.session(s)
			}
		}
		switch {
		case errors.Is(err, sql.ErrNoRows):
			return session, false, errors.New("专用会话已不存在，未改用其他会话")
		case err != nil:
			return session, false, errors.New("无法读取专用会话")
		case session.Archived:
			return session, false, errors.New("专用会话已归档，请取消归档后重试")
		case session.WorkPermission != workReadOnly || session.WorkDirectory != job.directory:
			return session, false, errors.New("专用会话的权限或工作区已改变，未改用其他会话")
		}
		return session, false, nil
	}
	return ChatSession{ID: id(), Title: job.task.Name, Provider: job.task.Provider, WorkDirectory: job.directory, WorkPermission: workReadOnly}, true, nil
}

func (s *Server) dispatchWorkbenchAutomations(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	s.chatMu.Lock()
	available := maxConcurrentChats - len(s.chatRuns)
	if available <= 0 {
		s.chatMu.Unlock()
		return
	}
	busySessions := make([]string, 0, len(s.chatRuns)+len(s.chatReservations))
	for sessionID, run := range s.chatRuns {
		if run != nil {
			busySessions = append(busySessions, sessionID)
		}
	}
	for sessionID, reserved := range s.chatReservations {
		if reserved {
			busySessions = append(busySessions, sessionID)
		}
	}
	s.chatMu.Unlock()

	// Select only the oldest occurrence of each idle task, skipping occupied
	// reuse targets before applying the slot limit. Admission rechecks live state.
	runs, err := queryWorkbenchAutomationRuns(ctx, s.Store.DB, `JOIN workbench_automations a ON a.id=r.automation_id
		WHERE r.status='queued'
		AND NOT (a.session_id IN (SELECT value FROM json_each(?)) AND json_extract(a.body,'$.target') IS 'reuse')
		AND NOT EXISTS (SELECT 1 FROM workbench_automation_runs active WHERE active.automation_id=r.automation_id
		AND (active.status='running' OR (active.status='queued' AND active.rowid<r.rowid)))
		ORDER BY r.rowid LIMIT ?`, jsonText(busySessions), available)
	if err != nil {
		if ctx.Err() == nil {
			s.diagnosticEvent(slog.LevelError, "automation.scheduler.queue_failed", "errorCode", "storage")
		}
		return
	}
	for _, run := range runs {
		if ctx.Err() != nil {
			return
		}
		s.chatMu.Lock()
		full := len(s.chatRuns) >= maxConcurrentChats
		s.chatMu.Unlock()
		if full {
			return
		}
		s.dispatchWorkbenchAutomation(ctx, run)
	}
}

func (s *Server) dispatchWorkbenchAutomation(parent context.Context, run workbenchAutomationRun) {
	started := time.Now()
	ctx := context.WithValue(parent, diagnosticRequestKey{}, run.requestID)
	reject := func(code, message string) {
		result, err := s.Store.DB.ExecContext(ctx, `UPDATE workbench_automation_runs SET status='failed',finished_at=?,error=? WHERE id=? AND status='queued'`, now(), message, run.ID)
		if err != nil {
			if ctx.Err() == nil {
				s.diagnosticEvent(slog.LevelError, "automation.run.settle_failed", "taskId", run.AutomationID, "runId", run.ID, "errorCode", "storage")
			}
			return
		}
		if count, _ := result.RowsAffected(); count == 1 {
			s.diagnosticEvent(slog.LevelError, "automation.run.finished", "requestId", run.requestID, "taskId", run.AutomationID, "runId", run.ID, "trigger", run.Trigger, "status", "failed", "durationMs", time.Since(started).Milliseconds(), "errorCode", code)
		}
	}
	task, err := readWorkbenchAutomation(ctx, s.Store.DB, run.AutomationID)
	if err != nil {
		reject("storage", "无法读取自动化任务")
		return
	}
	if task.Status == "deleted" {
		return
	}
	libraries, docs := task.Libraries, task.DocumentIDs
	if run.Trigger == "paper-import" {
		doc, err := s.Store.Document(run.documentID)
		if err != nil || doc.DeletedAt != "" || doc.Library != "papers" || run.occurrence != doc.ID+"\n"+doc.CreatedAt || !slices.Contains(libraries, "papers") || (len(docs) > 0 && !slices.Contains(docs, doc.ID)) {
			reject("scope", "导入的论文已不可用或不在此任务范围内")
			return
		}
		libraries, docs = []string{"papers"}, []string{doc.ID}
	}
	if err := s.validateWorkbenchScope(libraries, docs); err != nil {
		reject("scope", err.Error())
		return
	}
	var directory string
	if task.WorkspaceID != "" {
		directory, _, err = s.selectChatWorkspace(ctx, &task.WorkspaceID, nil)
		if err != nil {
			reject("workspace", err.Error())
			return
		}
	}
	config := s.aiConfig()
	config.Primary = task.Provider
	config.Models[task.Provider] = task.Model
	if task.Model == "" || !task.matchesConnection(config) {
		reject("configuration", "模型连接无法核对，请重新保存任务设置")
		return
	}
	if task.Provider == "api" && apiModelDisabled(config, task.Model) {
		reject("configuration", "所选模型已停用，请重新选择")
		return
	}
	allowWeb := backgroundWebSearchEnabled(config)
	webSearch, err := s.validateChatAdmission(ctx, config, &allowWeb, nil, true)
	if err != nil {
		reject("configuration", err.Error())
		return
	}
	user := Message{ID: id(), Role: "user", Content: task.Prompt, WebSearch: webSearch, Libraries: libraries, DocumentIDs: docs}
	job := &automationChatStart{task: task, run: run, directory: directory}
	_, _, err = s.startManagedSessionChat(ctx, ctx, "", Document{}, config, user, nil, "", nil, job)
	switch {
	case err == nil, errors.Is(err, errManagedChatCapacity), errors.Is(err, errManagedChatBusy), errors.Is(err, errWorkbenchAutomationInactive):
		return
	default:
		reject("chat_admission", err.Error())
	}
}

func (s *Server) finishWorkbenchAutomationRun(ctx context.Context, run *chatRun, terminal *chatRunEvent) error {
	status, message, code := "completed", "", ""
	if terminal.Event != "done" {
		status, message = "failed", "模型运行未完成，未保存回答"
		var failure struct {
			Kind string `json:"kind"`
		}
		_ = json.Unmarshal(terminal.Data, &failure)
		code = failure.Kind
		switch {
		case ctx.Err() == context.Canceled:
			status, message, code = "interrupted", "自动化运行已停止", "canceled"
		case ctx.Err() == context.DeadlineExceeded:
			message, code = "自动化运行超时，未保存回答", "timeout"
		case code == string(ErrorSave):
			message = "无法保存回答或产物"
		case code == string(ErrorModel) || code == string(ErrorCapability) || code == string(ErrorAuthentication) || code == string(ErrorConfiguration):
			message = "所选模型或连接不可用，请检查任务设置"
		}
	}
	started, _ := time.Parse(time.RFC3339Nano, run.record.StartedAt)
	level := slog.LevelInfo
	if status == "failed" {
		level = slog.LevelError
	}
	if err := s.Store.finishWorkbenchAutomationChat(run.record, status, message); err != nil {
		s.diagnosticEvent(slog.LevelError, "automation.run.settle_failed", "requestId", requestID(ctx), "taskId", run.automationID, "runId", run.record.AutomationRunID, "chatRunId", run.record.ID, "errorCode", "storage")
		return err
	}
	s.diagnosticEvent(level, "automation.run.finished", "requestId", requestID(ctx), "taskId", run.automationID, "runId", run.record.AutomationRunID, "chatRunId", run.record.ID, "sessionId", run.record.SessionID, "status", status, "errorCode", code, "durationMs", time.Since(started).Milliseconds())
	return nil
}
