package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"
)

const maxConcurrentChats = 4

var (
	errManagedChatBusy     = errors.New("当前会话正在运行")
	errManagedChatCapacity = fmt.Errorf("最多同时运行 %d 个会话，请等待一个会话结束", maxConcurrentChats)
)

type ChatRun struct {
	ApprovalPolicy string               `json:"approvalPolicy,omitempty"`
	Resumable      bool                 `json:"resumable,omitempty"`
	ID             string               `json:"id"`
	SessionID      string               `json:"sessionId"`
	DocumentID     string               `json:"documentId"`
	UserMessageID  string               `json:"userMessageId"`
	Provider       string               `json:"provider"`
	Status         string               `json:"status"`
	Error          string               `json:"error,omitempty"`
	StartedAt      string               `json:"startedAt"`
	FinishedAt     string               `json:"finishedAt,omitempty"`
	Instructions   []chatRunInstruction `json:"instructions,omitempty"`
	StoppedOutput  *chatStoppedOutput   `json:"stoppedOutput,omitempty"`
}
type chatRunEvent struct {
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}
type chatRunRecord struct {
	Prior []chatRunEvent `json:"prior,omitempty"`
	ChatRun
	Events          []chatRunEvent       `json:"events"`
	Checkpoint      *piCheckpoint        `json:"piCheckpoint,omitempty"`
	Input           *chatRunInput        `json:"input,omitempty"`
	ReadSourceScope *chatReadSourceScope `json:"readSourceScope,omitempty"`
	AutomationRunID string               `json:"automationRunId,omitempty"`
}
type chatRun struct {
	approvals     map[string]piApproval
	ctx           context.Context
	mu            sync.Mutex
	record        chatRunRecord
	events        []chatRunEvent
	changed       chan struct{}
	done          chan struct{}
	settled       bool
	terminal      *chatRunEvent
	cancel        context.CancelFunc
	header        http.Header
	readSources   *chatReadSources
	automationID  string
	stoppedByUser bool
	steerQueue    chan chatRunInstruction
}

// Keep replay cursors stable, but an approval dialog and its unredacted
// arguments belong only to the live run, never to a persisted event stream.
func (r *chatRun) savedEvents() []chatRunEvent {
	out := make([]chatRunEvent, 0, len(r.events)+1)
	for _, e := range r.events {
		if e.Event == "approval" {
			e = chatRunEvent{"item", json.RawMessage(`{"kind":"approval","phase":"expired"}`)}
		}
		out = append(out, e)
	}
	return out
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
func (s *Store) latestChatRun(sessionID string) (ChatRun, error) {
	var raw []byte
	if err := s.DB.QueryRow("SELECT body FROM chat_runs WHERE session_id=? ORDER BY rowid DESC LIMIT 1", sessionID).Scan(&raw); err != nil {
		return ChatRun{}, err
	}
	return decodeLatestChatRun(raw)
}
func (s *Store) readChatRun(sessionID, runID string) (chatRunRecord, error) {
	var raw string
	err := s.DB.QueryRow("SELECT body FROM chat_runs WHERE id=? AND session_id=?", runID, sessionID).Scan(&raw)
	var run chatRunRecord
	if err == nil {
		err = json.Unmarshal([]byte(raw), &run)
		run.settleInterruptedInstructions()
	}
	return run, err
}

func (s *Server) startSessionChat(parent context.Context, w http.ResponseWriter, r *http.Request, document Document, config AIConfig, user Message, images [][]byte, text string, skill *chatSkill) {
	if docID := r.PathValue("id"); docID != "" {
		if _, err := s.Store.chatSession(docID, r.PathValue("session")); err != nil {
			fail(w, 404, "会话不存在")
			return
		}
	}
	record, status, err := s.startManagedSessionChat(r.Context(), parent, r.PathValue("session"), document, config, user, images, text, skill, nil)
	if err != nil {
		fail(w, status, err.Error())
		return
	}
	if r.PathValue("legacy") == "true" {
		r.SetPathValue("run", record.ID)
		s.sessionRunEvents(w, r)
	} else {
		respond(w, http.StatusAccepted, record)
	}
}

func (s *Server) startManagedSessionChat(admission, parent context.Context, sessionID string, document Document, config AIConfig, user Message, images [][]byte, text string, skill *chatSkill, automation *automationChatStart) (ChatRun, int, error) {
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	var session ChatSession
	var createSession bool
	var err error
	if automation != nil {
		session, createSession, err = automation.session(s.Store)
		if err != nil {
			return ChatRun{}, 409, err
		}
		sessionID = session.ID
	} else {
		session, err = s.Store.chatSession("", sessionID)
		if err != nil {
			return ChatRun{}, 404, errors.New("会话不存在")
		}
	}
	if s.chatRuns[sessionID] != nil || s.chatReservations[sessionID] {
		return ChatRun{}, 409, errManagedChatBusy
	}
	if session.WorkDirectory != "" {
		if directory, err := resolveChatWorkDirectory(session.WorkDirectory); err != nil || directory != session.WorkDirectory {
			return ChatRun{}, 409, errors.New("工作区目录已变化或不可用，请重新选择")
		}
	} else if automation == nil && !session.Automation {
		if status, err := s.ensureSessionWorkspace(admission, &session); err != nil {
			return ChatRun{}, status, err
		}
	}
	if len(s.chatRuns) >= maxConcurrentChats {
		return ChatRun{}, 429, errManagedChatCapacity
	}
	ctx, cancel := context.WithCancel(parent)
	ctx, finish, err := s.beginSessionChatTask(ctx, document.ID, sessionID, user.DocumentIDs)
	if err != nil {
		cancel()
		if document.ID == "" {
			return ChatRun{}, 409, errors.New("会话暂不可用")
		}
		return ChatRun{}, 409, errors.New("文档不可用")
	}
	launched := false
	defer func() {
		if !launched {
			cancel()
			finish()
		}
	}()
	var history []Message
	var libraryIDs libraryResourceIDs
	switch {
	case automation == nil:
		history, err = s.Store.chatHistory(document.ID, sessionID)
		if err != nil {
			return ChatRun{}, 500, errors.New("无法读取会话历史")
		}
	case !createSession:
		// Reused automation sessions inherit citation IDs, not model context.
		libraryIDs, err = s.Store.workbenchLibraryResourceIDs(ctx, sessionID)
		if err != nil {
			return ChatRun{}, 500, errors.New("无法读取会话引用")
		}
	}
	user.SessionID = sessionID
	if user.ID == "" {
		user.ID = id()
	}
	var appliedInstructions map[string][]string
	if automation == nil {
		var status int
		history, status, err = s.Store.prepareChatQuestion(history, user)
		if err != nil {
			return ChatRun{}, status, err
		}
		appliedInstructions, err = s.Store.appliedChatInstructions(ctx, sessionID, history)
		if err != nil {
			return ChatRun{}, 500, errors.New("无法读取会话历史")
		}
	}
	stamp := now()
	record := chatRunRecord{ChatRun: ChatRun{ID: id(), SessionID: sessionID, DocumentID: document.ID, UserMessageID: user.ID, Provider: config.Primary, Status: "running", StartedAt: stamp}, Events: []chatRunEvent{}}
	if automation != nil {
		record.AutomationRunID = automation.run.ID
	} else {
		record.ApprovalPolicy, _ = admission.Value(approvalPolicyKey{}).(string)
		record.Input = &chatRunInput{QuestionKey: chatRunQuestionKey(user), Text: text, Images: images, Skill: user.Skill, ConfigKey: chatRunConfigKey(config)}
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return ChatRun{}, 500, errors.New("无法记录运行状态")
	}
	defer tx.Rollback()
	if automation != nil {
		err = linkWorkbenchAutomationChat(ctx, tx, *automation, record.ChatRun, user, session, createSession)
		if errors.Is(err, errWorkbenchAutomationInactive) {
			return ChatRun{}, 409, err
		}
	}
	if err == nil {
		if session.Title == "新会话" {
			session.Title = sessionTitle(user.Content)
		}
		_, err = tx.ExecContext(ctx, "UPDATE chat_sessions SET title=?,provider=?,updated_at=? WHERE id=?", session.Title, config.Primary, stamp, sessionID)
	}
	if err == nil {
		_, err = tx.ExecContext(ctx, "INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", record.ID, sessionID, jsonText(record))
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return ChatRun{}, 500, errors.New("无法记录运行状态")
	}
	run := &chatRun{ctx: ctx, record: record, changed: make(chan struct{}), done: make(chan struct{}), cancel: cancel, header: http.Header{}}
	if s.chatRuns == nil {
		s.chatRuns = map[string]*chatRun{}
	}
	s.chatRuns[sessionID] = run
	s.logSkillAttachment(ctx, skill)
	chat := &chatInput{WebAPI: searchAPIConnection(config), WebSearch: user.WebSearch, server: s, SessionID: sessionID, WorkDirectory: session.WorkDirectory, WorkPermission: session.WorkPermission, WorkExtensions: session.WorkExtensions, AutomationSession: session.Automation, DocumentID: document.ID, Title: document.Title, Summary: document.Metadata.Abstract, Question: user.Content, CurrentText: text, History: history, ReadingLocation: user.ReadingLocation, Skill: skill}
	if automation == nil && !session.Automation {
		chat.ChatPrompt = chatPromptText(config.ChatPrompt)
	}
	chat.readingKind = document.readingKind()
	chat.appliedInstructions = appliedInstructions
	chat.Libraries, chat.DocumentIDs = user.Libraries, user.DocumentIDs
	chat.libraryResourceIDs = libraryIDs
	chat.piRunID = record.ID
	if automation != nil {
		run.automationID = automation.task.ID
		chat.AutomationID, chat.AutomationRunID = run.automationID, record.AutomationRunID
		s.workbenchAutomation.active.Add(1)
		s.diagnosticEvent(slog.LevelInfo, "automation.run.started", "requestId", requestID(ctx), "taskId", run.automationID, "runId", record.AutomationRunID, "chatRunId", record.ID, "sessionId", sessionID, "trigger", automation.run.Trigger)
	} else {
		chat.piCheckpoint = func(cp *piCheckpoint) error { return s.checkpointChat(run, cp) }
		chat.piInvalidateCheckpoint = func() { s.invalidateChatCheckpoint(run) }
	}
	launched = true
	go func() {
		if automation != nil {
			defer s.workbenchAutomation.active.Done()
		}
		defer finish()
		defer cancel()
		s.streamChat(ctx, cancel, run, document.ID, config, AIInput{Prompt: user.Content, Images: images, Chat: chat})
		s.finishChatRun(ctx, run)
	}()
	return record.ChatRun, http.StatusAccepted, nil
}
func (s *Server) finishChatRun(ctx context.Context, run *chatRun) {
	run.mu.Lock()
	terminal := run.terminal
	if terminal == nil {
		message := "运行中断，回答未保存"
		if run.record.AutomationRunID != "" {
			if ctx.Err() == context.Canceled {
				message = "自动化运行已停止"
			} else if ctx.Err() == context.DeadlineExceeded {
				message = "自动化运行超时，未保存回答"
			}
		} else if run.stoppedByUser {
			message = "已停止"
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
		if run.stoppedByUser {
			run.record.Status = "cancelled"
		} else if ctx.Err() == context.Canceled {
			run.record.Status = "interrupted"
		}
	}
	run.record.Resumable = run.record.AutomationRunID == "" && run.record.Status != "completed" && run.record.Checkpoint != nil && run.record.Checkpoint.CanContinue
	if run.record.Status == "completed" {
		run.record.Checkpoint = nil
		run.record.Input = nil
		if run.readSources != nil && len(run.readSources.byKey) > 0 {
			scope := run.readSources.scope
			run.record.ReadSourceScope = &scope
		}
	}
	run.record.FinishedAt = now()
	run.finishInstructions()
	run.record.Events = append(run.savedEvents(), *terminal)
	// Publish the terminal frame after the transcript save and worker cleanup.
	var err error
	if run.record.AutomationRunID != "" {
		err = s.finishWorkbenchAutomationRun(ctx, run, terminal)
	} else {
		_, err = s.Store.DB.Exec("UPDATE chat_runs SET body=? WHERE id=?", jsonText(run.record), run.record.ID)
	}
	if err != nil && (terminal.Event != "done" || run.record.AutomationRunID != "") {
		terminal = &chatRunEvent{"error", json.RawMessage(`{"error":"运行已结束，但无法保存运行状态；请同步会话历史"}`)}
	}
	run.events = append(run.events, *terminal)
	run.settled = true
	run.notify()
	run.mu.Unlock()
	s.chatMu.Lock()
	if s.chatRuns[run.record.SessionID] == run {
		delete(s.chatRuns, run.record.SessionID)
	}
	close(run.done)
	s.chatMu.Unlock()
	s.wakeWorkbenchAutomations()
}
func (s *Server) sessionRunEvents(w http.ResponseWriter, r *http.Request) {
	session, err := s.Store.chatSession(r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	s.chatMu.Lock()
	run := s.chatRuns[session.ID]
	if run != nil && (run.record.ID != r.PathValue("run") || !matchesRunDocument(r, run.record.DocumentID)) {
		run = nil
	}
	s.chatMu.Unlock()
	items := r.URL.Query().Get("items") == "1"
	var after int
	if v := r.URL.Query().Get("after"); v != "" {
		after, err = strconv.Atoi(v)
		if err != nil || after < 0 || !items {
			fail(w, 400, "无效的事件序号")
			return
		}
	}
	var events, prior []chatRunEvent
	if run != nil {
		prior = run.record.Prior
	}
	if run == nil {
		record, e := s.Store.readChatRun(session.ID, r.PathValue("run"))
		if e != nil || !matchesRunDocument(r, record.DocumentID) {
			fail(w, 404, "运行不存在")
			return
		}
		events = record.Events
		prior = record.Prior
		if len(record.Instructions) != 0 {
			var boundary steerBoundary
			for i := range events {
				boundary.restore(&events[i])
			}
		}
		if len(events) == 0 || (events[len(events)-1].Event != "done" && events[len(events)-1].Event != "error") {
			event := "error"
			message := "运行已中断，可重新生成"
			if record.AutomationRunID != "" {
				message = "自动化运行已中断，请在任务中运行"
			} else if record.Checkpoint != nil && record.Checkpoint.CanContinue {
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
	seq := 0
	send := func(e chatRunEvent) error {
		if !items && e.Event == "item" {
			return nil
		}
		seq++
		if seq <= after {
			return nil
		}
		_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if items {
			if _, err := fmt.Fprintf(w, "id: %d\n", seq); err != nil {
				return err
			}
		}
		_, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", e.Event, e.Data)
		if err == nil {
			err = controller.Flush()
		}
		return err
	}
	defer controller.SetWriteDeadline(time.Time{})
	if items {
		for _, e := range prior {
			if send(e) != nil {
				return
			}
		}
	}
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
		if settled {
			// 收到终态后可立即追问或继续，不能仍被上一轮占用会话。
			<-run.done
		}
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
			if _, err = fmt.Fprint(w, ": keepalive\n\n"); err != nil {
				return
			}
			if controller.Flush() != nil {
				return
			}
		}
	}
}
func matchesRunDocument(r *http.Request, documentID string) bool {
	docID := r.PathValue("id")
	return docID == "" || docID == documentID
}

func (s *Server) cancelSessionRun(w http.ResponseWriter, r *http.Request) {
	session, err := s.Store.chatSession(r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	s.chatMu.Lock()
	run := s.chatRuns[session.ID]
	if run != nil && (run.record.ID != r.PathValue("run") || !matchesRunDocument(r, run.record.DocumentID)) {
		run = nil
	}
	s.chatMu.Unlock()
	if run == nil {
		if saved, err := s.Store.readChatRun(session.ID, r.PathValue("run")); err != nil || !matchesRunDocument(r, saved.DocumentID) {
			fail(w, 404, "运行不存在")
			return
		}
	} else {
		run.mu.Lock()
		run.stoppedByUser = true
		run.cancel()
		run.mu.Unlock()
		select {
		case <-run.done:
		case <-r.Context().Done():
			return
		}
	}
	respond(w, 200, map[string]bool{"ok": true})
}
