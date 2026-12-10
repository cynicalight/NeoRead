package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

const maxConcurrentChats = 4

type ChatRun struct {
	Resumable     bool   `json:"resumable,omitempty"`
	ID            string `json:"id"`
	SessionID     string `json:"sessionId"`
	DocumentID    string `json:"documentId"`
	UserMessageID string `json:"userMessageId"`
	Provider      string `json:"provider"`
	Status        string `json:"status"`
	Error         string `json:"error,omitempty"`
	StartedAt     string `json:"startedAt"`
	FinishedAt    string `json:"finishedAt,omitempty"`
}
type chatRunEvent struct {
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}
type chatRunRecord struct {
	LibraryReads map[string]libraryReadProof `json:"libraryReads,omitempty"`
	ChatRun
	Events          []chatRunEvent       `json:"events"`
	Checkpoint      *piCheckpoint        `json:"piCheckpoint,omitempty"`
	Input           *chatRunInput        `json:"input,omitempty"`
	ReadSourceScope *chatReadSourceScope `json:"readSourceScope,omitempty"`
}
type steerHandler func(context.Context, string) error

type chatRun struct {
	library     bool
	ctx         context.Context
	mu          sync.Mutex
	record      chatRunRecord
	events      []chatRunEvent
	changed     chan struct{}
	done        chan struct{}
	settled     bool
	terminal    *chatRunEvent
	cancel      context.CancelFunc
	steerFn     steerHandler
	header      http.Header
	readSources *chatReadSources
}

func (r *chatRun) setSteer(fn steerHandler) {
	r.mu.Lock()
	r.steerFn = fn
	r.mu.Unlock()
}

func (r *chatRun) steer(ctx context.Context, text string) error {
	r.mu.Lock()
	fn := r.steerFn
	settled := r.settled
	r.mu.Unlock()
	if settled || fn == nil {
		return generationError(ErrorProtocol, "当前运行不支持中途纠偏或已结束")
	}
	return fn(ctx, text)
}

func (r *chatRun) Header() http.Header { return r.header }
func (r *chatRun) WriteHeader(int)     {}
func (r *chatRun) Write([]byte) (int, error) {
	return 0, fmt.Errorf("managed chat requires structured events")
}
func (r *chatRun) Flush()  {}
func (r *chatRun) notify() { close(r.changed); r.changed = make(chan struct{}) }
func (r *chatRun) send(event string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.terminal != nil || r.settled {
		return generationError(ErrorProtocol, "运行已结束")
	}
	e := chatRunEvent{event, raw}
	if event == "fallback" {
		// Revoke the old scope before the fallback provider can emit output.
		r.readSources = nil
	}
	if event == "done" || event == "error" {
		r.terminal = &e
		return nil
	}
	r.events = append(r.events, e)
	r.notify()
	return nil
}
func (r *chatRun) table() string {
	if r.library {
		return "library_chat_runs"
	}
	return "chat_runs"
}
func (s *Store) latestChatRun(sessionID string) (ChatRun, error) {
	var raw string
	err := s.DB.QueryRow("SELECT body FROM chat_runs WHERE session_id=? ORDER BY rowid DESC LIMIT 1", sessionID).Scan(&raw)
	var run chatRunRecord
	if err == nil {
		err = json.Unmarshal([]byte(raw), &run)
	}
	run.Resumable = run.Status != "completed" && run.Status != "running" && run.Checkpoint != nil && run.Checkpoint.CanContinue
	return run.ChatRun, err
}
func (s *Store) readChatRun(sessionID, runID string) (chatRunRecord, error) {
	var raw string
	err := s.DB.QueryRow("SELECT body FROM chat_runs WHERE id=? AND session_id=?", runID, sessionID).Scan(&raw)
	var run chatRunRecord
	if err == nil {
		err = json.Unmarshal([]byte(raw), &run)
	}
	return run, err
}
func (s *Server) startSessionChat(w http.ResponseWriter, r *http.Request, document Document, config AIConfig, user Message, images [][]byte, text string, skill *chatSkill) {
	s.chatMu.Lock()
	sessionID := r.PathValue("session")
	session, err := s.Store.chatSession(document.ID, sessionID)
	if err != nil {
		s.chatMu.Unlock()
		fail(w, 404, "会话不存在")
		return
	}
	if s.chatRuns[sessionID] != nil || s.chatReservations[sessionID] {
		s.chatMu.Unlock()
		fail(w, 409, "当前会话正在运行")
		return
	}
	if session.WorkDirectory != "" {
		if directory, err := resolveChatWorkDirectory(session.WorkDirectory); err != nil || directory != session.WorkDirectory {
			s.chatMu.Unlock()
			fail(w, 409, "工作区目录已变化或不可用，请重新选择")
			return
		}
	}
	if len(s.chatRuns) >= maxConcurrentChats {
		s.chatMu.Unlock()
		fail(w, 429, "最多同时运行 4 个会话，请等待一个会话结束")
		return
	}
	ctx, cancel := context.WithTimeout(context.WithValue(context.Background(), diagnosticRequestKey{}, requestID(r.Context())), time.Hour)
	ctx, finish, err := s.beginDocumentTask(ctx, document.ID)
	if err != nil {
		cancel()
		s.chatMu.Unlock()
		fail(w, 409, "文档不可用")
		return
	}
	abandon := func() { cancel(); finish(); s.chatMu.Unlock() }
	messages, err := s.Store.chatHistory(document.ID, sessionID)
	if err != nil {
		abandon()
		fail(w, 500, "无法读取会话历史")
		return
	}
	user.SessionID = sessionID
	if user.ID == "" {
		user.ID = id()
	}
	history, status, err := s.Store.prepareChatQuestion(messages, user)
	if err != nil {
		abandon()
		fail(w, status, err.Error())
		return
	}
	stamp := now()
	record := chatRunRecord{ChatRun: ChatRun{ID: id(), SessionID: sessionID, DocumentID: document.ID, UserMessageID: user.ID, Provider: config.Primary, Status: "running", StartedAt: stamp}, Events: []chatRunEvent{}, Input: &chatRunInput{QuestionKey: chatRunQuestionKey(user), Text: text, Images: images, Skill: user.Skill, ConfigKey: chatRunConfigKey(config)}}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		abandon()
		fail(w, 500, "无法记录运行状态")
		return
	}
	if session.Title == "新会话" {
		session.Title = sessionTitle(user.Content)
	}
	_, err = tx.ExecContext(ctx, "UPDATE chat_sessions SET title=?,provider=?,updated_at=? WHERE id=?", session.Title, config.Primary, stamp, sessionID)
	if err == nil {
		_, err = tx.ExecContext(ctx, "INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", record.ID, sessionID, jsonText(record))
	}
	if err == nil {
		err = tx.Commit()
	} else {
		_ = tx.Rollback()
	}
	if err != nil {
		abandon()
		fail(w, 500, "无法记录运行状态")
		return
	}
	run := &chatRun{ctx: ctx, record: record, changed: make(chan struct{}), done: make(chan struct{}), cancel: cancel, header: http.Header{}}
	if s.chatRuns == nil {
		s.chatRuns = map[string]*chatRun{}
	}
	s.chatRuns[sessionID] = run
	s.chatMu.Unlock()
	s.logSkillAttachment(ctx, skill)
	chat := &chatInput{Mentions: user.Mentions, WebAPI: searchAPIConnection(config), WebSearch: user.WebSearch, server: s, SessionID: sessionID, WorkDirectory: session.WorkDirectory, WorkPermission: session.WorkPermission, DocumentID: document.ID, Title: document.Title, Summary: document.Metadata.Abstract, Question: user.Content, CurrentText: text, History: history, ReadingLocation: user.ReadingLocation, Skill: skill}
	chat.piRunID = record.ID
	chat.piBindSteer = run.setSteer
	chat.piCheckpoint = func(cp *piCheckpoint) error { return s.checkpointChat(run, cp) }
	chat.piInvalidateCheckpoint = func() { s.invalidateChatCheckpoint(run) }
	go func() {
		defer finish()
		defer cancel()
		s.streamChat(ctx, cancel, run, document.ID, config, AIInput{Prompt: user.Content, Images: images, Chat: chat})
		s.finishChatRun(ctx, run)
	}()
	if r.PathValue("legacy") == "true" {
		r.SetPathValue("run", record.ID)
		s.sessionRunEvents(w, r)
	} else {
		respond(w, http.StatusAccepted, record.ChatRun)
	}
}
func (s *Server) finishChatRun(ctx context.Context, run *chatRun) {
	run.mu.Lock()
	terminal := run.terminal
	if terminal == nil {
		message := "运行中断，回答未保存"
		if ctx.Err() == context.Canceled {
			message = "已停止，可重新生成"
		} else if ctx.Err() == context.DeadlineExceeded {
			message = "运行超时，可重新生成"
		}
		terminal = &chatRunEvent{"error", json.RawMessage(jsonText(map[string]string{"error": message}))}
	}
	run.record.Status = "failed"
	if terminal.Event == "done" {
		run.record.Status = "completed"
	} else {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(terminal.Data, &e)
		run.record.Error = e.Error
		if ctx.Err() == context.Canceled {
			run.record.Status = "cancelled"
		}
	}
	run.record.Resumable = run.record.Status != "completed" && run.record.Checkpoint != nil && run.record.Checkpoint.CanContinue
	if run.record.Status == "completed" {
		run.record.Checkpoint = nil
		run.record.Input = nil
		if run.readSources != nil && len(run.readSources.byKey) > 0 {
			scope := run.readSources.scope
			run.record.ReadSourceScope = &scope
			if run.library {
				run.record.LibraryReads = make(map[string]libraryReadProof, len(run.readSources.byKey))
				for key, p := range run.readSources.byKey {
					run.record.LibraryReads[key] = p.library
				}
			}
		}
	}
	run.record.FinishedAt = now()
	run.record.Events = append(append([]chatRunEvent{}, run.events...), *terminal)

	// Publish the terminal frame after the transcript save and worker cleanup.
	_, err := s.Store.DB.Exec("UPDATE "+run.table()+" SET body=? WHERE id=?", jsonText(run.record), run.record.ID)
	if run.library {
		level := slog.LevelInfo
		attrs := []any{"requestId", requestID(ctx), "chatSessionId", run.record.SessionID, "runId", run.record.ID, "status", run.record.Status}
		if err != nil {
			level = slog.LevelError
			attrs = append(attrs, "errorCode", ErrorSave)
		}
		s.diagnosticEvent(level, "library_chat.run_finished", attrs...)
	}

	if err != nil && terminal.Event != "done" {
		terminal = &chatRunEvent{"error", json.RawMessage(`{"error":"运行已结束，但无法保存运行状态；请同步会话历史"}`)}
	}
	// Release admission before waking terminal-event and stop subscribers.
	// A client can start its next turn as soon as either operation returns.
	run.mu.Unlock()
	s.chatMu.Lock()
	if s.chatRuns[run.record.SessionID] == run {
		delete(s.chatRuns, run.record.SessionID)
	}
	run.mu.Lock()
	run.events = append(run.events, *terminal)
	run.settled = true
	run.notify()
	close(run.done)
	run.mu.Unlock()
	s.chatMu.Unlock()
}
func (s *Server) sessionRunEvents(w http.ResponseWriter, r *http.Request) {
	session, err := s.Store.chatSession(r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	s.chatMu.Lock()
	run := s.chatRuns[session.ID]
	if run != nil && run.record.ID != r.PathValue("run") {
		run = nil
	}
	s.chatMu.Unlock()
	var record chatRunRecord
	if run == nil {
		record, err = s.Store.readChatRun(session.ID, r.PathValue("run"))
		if err != nil {
			fail(w, 404, "运行不存在")
			return
		}
	}
	streamRunEvents(w, r, run, record)
}
func streamRunEvents(w http.ResponseWriter, r *http.Request, run *chatRun, record chatRunRecord) {
	var events []chatRunEvent
	if run == nil {
		events = record.Events
		if len(events) == 0 || (events[len(events)-1].Event != "done" && events[len(events)-1].Event != "error") {
			event := "error"
			message := "运行已中断，可重新生成"
			if record.Checkpoint != nil && record.Checkpoint.CanContinue {
				message = "运行已中断，可从已保存的位置继续"
			}
			data := map[string]any{"error": message}
			if record.Status == "completed" {
				event = "done"
				data = map[string]any{"ok": true}
			}
			events = append(events, chatRunEvent{event, json.RawMessage(jsonText(data))})
		}
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	send := func(e chatRunEvent) error {
		_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
		_, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", e.Event, e.Data)
		if err == nil {
			err = controller.Flush()
		}
		return err
	}
	defer controller.SetWriteDeadline(time.Time{})
	if run == nil {
		for _, e := range events {
			if send(e) != nil {
				return
			}
		}
		return
	}
	cursor := 0
	for {
		run.mu.Lock()
		// Events are immutable after append; the slice retains this batch across unlock.
		batch := run.events[cursor:]
		cursor = len(run.events)
		settled, changed := run.settled, run.changed
		run.mu.Unlock()
		for _, e := range batch {
			if send(e) != nil {
				return
			}
		}
		if settled {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-changed:
		case <-time.After(15 * time.Second):
			_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil {
				return
			}
			if controller.Flush() != nil {
				return
			}
		}
	}
}
func (s *Server) cancelSessionRun(w http.ResponseWriter, r *http.Request) {
	session, err := s.Store.chatSession(r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	s.chatMu.Lock()
	run := s.chatRuns[session.ID]
	if run != nil && run.record.ID != r.PathValue("run") {
		run = nil
	}
	s.chatMu.Unlock()
	if run == nil {
		if _, err = s.Store.readChatRun(session.ID, r.PathValue("run")); err != nil {
			fail(w, 404, "运行不存在")
			return
		}
	} else {
		run.cancel()
		select {
		case <-run.done:
		case <-r.Context().Done():
			return
		}
	}
	respond(w, 200, map[string]bool{"ok": true})
}

type ActiveChatRun struct {
	ID            string `json:"id"`
	SessionID     string `json:"sessionId"`
	Kind          string `json:"kind"`
	DocumentID    string `json:"documentId,omitempty"`
	DocumentTitle string `json:"documentTitle,omitempty"`
	SessionTitle  string `json:"sessionTitle"`
	Provider      string `json:"provider"`
	StartedAt     string `json:"startedAt"`
}

func (s *Server) activeChatRuns(w http.ResponseWriter, r *http.Request) {
	type snapshot struct {
		id, sessionID, documentID, provider, startedAt string
		library                                        bool
	}
	s.chatMu.Lock()
	items := make([]snapshot, 0, len(s.chatRuns))
	for _, run := range s.chatRuns {
		if run == nil {
			continue
		}
		run.mu.Lock()
		rec := run.record
		lib := run.library
		run.mu.Unlock()
		items = append(items, snapshot{
			id:         rec.ID,
			sessionID:  rec.SessionID,
			documentID: rec.DocumentID,
			provider:   rec.Provider,
			startedAt:  rec.StartedAt,
			library:    lib,
		})
	}
	s.chatMu.Unlock()

	runs := make([]ActiveChatRun, 0, len(items))
	for _, item := range items {
		active := ActiveChatRun{
			ID:        item.id,
			SessionID: item.sessionID,
			Kind:      "document",
			Provider:  item.provider,
			StartedAt: item.startedAt,
		}
		if item.library {
			active.Kind = "library"
			_ = s.Store.DB.QueryRowContext(r.Context(), "SELECT title FROM library_chat_sessions WHERE id=?", item.sessionID).Scan(&active.SessionTitle)
		} else {
			active.DocumentID = item.documentID
			_ = s.Store.DB.QueryRowContext(r.Context(), "SELECT title FROM chat_sessions WHERE id=?", item.sessionID).Scan(&active.SessionTitle)
			_ = s.Store.DB.QueryRowContext(r.Context(), "SELECT title FROM documents WHERE id=?", item.documentID).Scan(&active.DocumentTitle)
		}
		runs = append(runs, active)
	}
	slices.SortFunc(runs, func(a, b ActiveChatRun) int {
		if cmp := strings.Compare(a.StartedAt, b.StartedAt); cmp != 0 {
			return cmp
		}
		return strings.Compare(a.ID, b.ID)
	})
	respond(w, 200, map[string]any{
		"maxConcurrency": maxConcurrentChats,
		"runs":           runs,
	})
}

func (s *Server) stopActiveChatRun(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("run")
	s.chatMu.Lock()
	var target *chatRun
	for _, run := range s.chatRuns {
		if run == nil {
			continue
		}
		run.mu.Lock()
		match := run.record.ID == targetID
		run.mu.Unlock()
		if match {
			target = run
			break
		}
	}
	s.chatMu.Unlock()
	if target == nil {
		respond(w, 200, map[string]bool{"ok": true, "stopped": false})
		return
	}
	target.cancel()
	select {
	case <-target.done:
	case <-r.Context().Done():
		return
	}
	respond(w, 200, map[string]bool{"ok": true, "stopped": true})
}

func (s *Server) steerActiveChatRun(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Text string `json:"text"`
	}
	if !decode(w, r, &body) {
		return
	}
	text := strings.TrimSpace(body.Text)
	if text == "" || len([]rune(text)) > 4000 {
		fail(w, 400, "纠偏指令不能为空且最多 4000 个字符")
		return
	}
	targetID := r.PathValue("run")
	s.chatMu.Lock()
	var target *chatRun
	for _, run := range s.chatRuns {
		if run == nil {
			continue
		}
		run.mu.Lock()
		match := run.record.ID == targetID
		run.mu.Unlock()
		if match {
			target = run
			break
		}
	}
	s.chatMu.Unlock()
	if target == nil {
		fail(w, 409, "运行已结束或不存在")
		return
	}
	if err := target.steer(r.Context(), text); err != nil {
		fail(w, 409, err.Error())
		return
	}
	respond(w, 200, map[string]bool{"ok": true})
}
