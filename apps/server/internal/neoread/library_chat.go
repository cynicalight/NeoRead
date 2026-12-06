package neoread

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

type LibraryChatSession struct {
	ID        string           `json:"id"`
	Title     string           `json:"title"`
	Provider  string           `json:"provider"`
	Scope     LibraryChatScope `json:"scope"`
	CreatedAt string           `json:"createdAt"`
	UpdatedAt string           `json:"updatedAt"`
	LatestRun *ChatRun         `json:"latestRun,omitempty"`
}

// Project only public run fields. Listing sessions must not load provider
// checkpoints, model transcripts or SSE logs for every session.
const librarySessionSelect = `SELECT s.id,s.title,s.provider,s.scope_json,s.created_at,s.updated_at,
 coalesce(json_remove(r.body,'$.events','$.input','$.piCheckpoint','$.readSourceScope','$.libraryReads'),''),
 coalesce(r.body->>'$.piCheckpoint.canContinue',0)
 FROM library_chat_sessions s LEFT JOIN library_chat_runs r ON r.id=(SELECT id FROM library_chat_runs WHERE session_id=s.id ORDER BY rowid DESC LIMIT 1)`

func scanLibrarySession(row rowScanner) (LibraryChatSession, error) {
	var s LibraryChatSession
	var raw, run string
	var canContinue bool
	err := row.Scan(&s.ID, &s.Title, &s.Provider, &raw, &s.CreatedAt, &s.UpdatedAt, &run, &canContinue)
	if err == nil {
		err = json.Unmarshal([]byte(raw), &s.Scope)
	}
	if err == nil && run != "" {
		s.LatestRun = &ChatRun{}
		err = json.Unmarshal([]byte(run), s.LatestRun)
		s.LatestRun.Resumable = canContinue && s.LatestRun.Status != "completed" && s.LatestRun.Status != "running"
	}
	return s, err
}
func (s *Server) librarySession(w http.ResponseWriter, r *http.Request) (LibraryChatSession, bool) {
	v, err := scanLibrarySession(s.Store.DB.QueryRowContext(r.Context(), librarySessionSelect+" WHERE s.id=?", r.PathValue("session")))
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 404, "书库会话不存在")
	} else if err != nil {
		fail(w, 500, "无法读取书库会话")
	}
	return v, err == nil
}
func (s *Server) listLibraryChats(w http.ResponseWriter, r *http.Request) {
	rows, err := s.Store.DB.QueryContext(r.Context(), librarySessionSelect+" ORDER BY s.updated_at DESC,s.rowid DESC")
	if err != nil {
		fail(w, 500, "无法读取书库会话")
		return
	}
	defer rows.Close()
	out := []LibraryChatSession{}
	for rows.Next() {
		v, err := scanLibrarySession(rows)
		if err != nil {
			fail(w, 500, "无法读取书库会话")
			return
		}
		out = append(out, v)
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取书库会话")
		return
	}
	respond(w, 200, out)
}

type libraryChatPatch struct {
	Title *string           `json:"title"`
	Scope *LibraryChatScope `json:"scope"`
}

func (p libraryChatPatch) apply(s *LibraryChatSession) bool {
	if p.Title != nil {
		v, err := metadataText(json.RawMessage(jsonText(*p.Title)), 80, false)
		if err != nil {
			return false
		}
		s.Title = v
	}
	if p.Scope != nil {
		scope := p.Scope
		if !slices.Contains([]string{"all", "filtered", "custom"}, scope.Mode) || len(scope.Tags) > 128 || len(scope.DocumentIDs) > 10000 || utf8.RuneCountInString(scope.Label) > 256 || len(scope.Folder) > 1024 || len(scope.SmartCategoryID) > 256 {
			return false
		}
		for _, xs := range [][]string{scope.DocumentIDs, scope.Tags} {
			for _, v := range xs {
				if strings.TrimSpace(v) == "" || len(v) > 256 {
					return false
				}
			}
		}
		s.Scope = *scope
	}
	return true
}
func (s *Server) createLibraryChat(w http.ResponseWriter, r *http.Request) {
	var patch struct {
		libraryChatPatch
		ID            string `json:"id"`
		CreationToken string `json:"creationToken"`
	}
	if r.ContentLength != 0 && !decode(w, r, &patch) {
		return
	}
	stamp := now()
	v := LibraryChatSession{ID: id(), Title: "新会话", Scope: LibraryChatScope{Mode: "all"}, Provider: s.aiConfig().Primary, CreatedAt: stamp, UpdatedAt: stamp}
	if !validAgent(v.Provider) {
		v.Provider = "api"
	}
	if patch.ID != "" || patch.CreationToken != "" {
		if !chatMessageIDPattern.MatchString(patch.ID) || !chatMessageIDPattern.MatchString(patch.CreationToken) {
			fail(w, 400, "会话创建标识无效")
			return
		}
		v.ID = patch.ID
	}
	if !patch.apply(&v) {
		fail(w, 400, "书库会话名称或范围无效")
		return
	}
	tx, err := s.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		fail(w, 500, "无法保存书库会话")
		return
	}
	defer tx.Rollback()
	result, err := tx.Exec("INSERT INTO library_chat_sessions(id,title,provider,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING", v.ID, v.Title, v.Provider, jsonText(v.Scope), stamp, stamp)
	if err == nil {
		if n, _ := result.RowsAffected(); n == 0 {
			fail(w, 409, "会话创建标识已存在")
			return
		}
		if patch.CreationToken != "" {
			_, err = tx.Exec("INSERT INTO library_chat_creations(session_id,token) VALUES(?,?)", v.ID, patch.CreationToken)
		}
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		fail(w, 500, "无法保存书库会话")
		return
	}
	s.diagnosticEvent(slog.LevelInfo, "library_chat.session_created", "requestId", requestID(r.Context()), "chatSessionId", v.ID, "mode", v.Scope.Mode)
	respond(w, 201, v)
}
func (s *Server) updateLibraryChat(w http.ResponseWriter, r *http.Request) {
	var patch libraryChatPatch
	if !decode(w, r, &patch) {
		return
	}
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	v, ok := s.librarySession(w, r)
	if !ok {
		return
	}
	if !patch.apply(&v) {
		fail(w, 400, "书库会话名称或范围无效")
		return
	}
	v.UpdatedAt = now()
	_, err := s.Store.DB.ExecContext(r.Context(), "UPDATE library_chat_sessions SET title=?,scope_json=?,updated_at=? WHERE id=?", v.Title, jsonText(v.Scope), v.UpdatedAt, v.ID)
	if err != nil {
		fail(w, 500, "无法保存书库会话")
		return
	}
	s.diagnosticEvent(slog.LevelInfo, "library_chat.session_updated", "requestId", requestID(r.Context()), "chatSessionId", v.ID, "mode", v.Scope.Mode)
	respond(w, 200, v)
}
func (s *Server) deleteLibraryChat(w http.ResponseWriter, r *http.Request) {
	s.chatMu.Lock()
	defer s.chatMu.Unlock()
	v, ok := s.librarySession(w, r)
	if !ok {
		return
	}
	if s.chatRuns[v.ID] != nil {
		fail(w, 409, "请先停止当前运行")
		return
	}
	// An abandoned POST can commit even if its response was lost. Only its
	// creator may discard the still-empty, unmodified session.
	if token := r.Header.Get("X-NeoRead-Discard-Creation"); token != "" {
		result, err := s.Store.DB.ExecContext(r.Context(), `DELETE FROM library_chat_sessions
          WHERE id=? AND updated_at=created_at
            AND EXISTS(SELECT 1 FROM library_chat_creations WHERE session_id=? AND token=?)
            AND NOT EXISTS(SELECT 1 FROM library_chat_messages WHERE session_id=?)`, v.ID, v.ID, token, v.ID)
		if err != nil {
			fail(w, 500, "无法清理未使用的会话")
			return
		}
		if n, _ := result.RowsAffected(); n == 0 {
			fail(w, 409, "无法清理此会话")
			return
		}
	} else if _, err := s.Store.DB.ExecContext(r.Context(), "DELETE FROM library_chat_sessions WHERE id=?", v.ID); err != nil {
		fail(w, 500, "无法删除书库会话")
		return
	}
	s.diagnosticEvent(slog.LevelInfo, "library_chat.session_deleted", "requestId", requestID(r.Context()), "chatSessionId", v.ID)
	respond(w, 200, map[string]bool{"ok": true})
}
func (s *Store) libraryHistory(ctx context.Context, session string) ([]Message, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT body FROM library_chat_messages WHERE session_id=? ORDER BY rowid", session)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Message{}
	for rows.Next() {
		var raw string
		var m Message
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &m); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// References cannot identify every document in free-form questions, answers or
// model summaries. Replay only the contiguous history under this membership.
func scopedLibraryHistory(history []Message, scopeKey string) []Message {
	if scopeKey == "" {
		return nil
	}
	start := len(history)
	for start > 0 && history[start-1].LibraryScopeKey == scopeKey {
		start--
	}
	return history[start:]
}

func (s *Server) libraryChatMessages(w http.ResponseWriter, r *http.Request) {
	v, ok := s.librarySession(w, r)
	if !ok {
		return
	}
	history, err := s.Store.libraryHistory(r.Context(), v.ID)
	if err != nil {
		fail(w, 500, "无法读取书库对话")
		return
	}
	for i := range history {
		history[i].LibraryScopeKey = ""
	}
	respond(w, 200, map[string]any{"messages": history, "latestRun": v.LatestRun})
}
func (s *Server) libraryRunStream(w http.ResponseWriter, r *http.Request) {
	var session string
	if err := s.Store.DB.QueryRowContext(r.Context(), "SELECT session_id FROM library_chat_runs WHERE id=?", r.PathValue("run")).Scan(&session); err != nil {
		fail(w, 404, "运行不存在")
		return
	}
	s.chatMu.Lock()
	run := s.chatRuns[session]
	if run != nil && (!run.library || run.record.ID != r.PathValue("run")) {
		run = nil
	}
	s.chatMu.Unlock()
	var record chatRunRecord
	if run == nil {
		var raw string
		if err := s.Store.DB.QueryRowContext(r.Context(), "SELECT body FROM library_chat_runs WHERE id=? AND session_id=?", r.PathValue("run"), session).Scan(&raw); err != nil {
			fail(w, 404, "运行不存在")
			return
		}
		if json.Unmarshal([]byte(raw), &record) != nil {
			fail(w, 500, "无法读取运行")
			return
		}
	}
	streamRunEvents(w, r, run, record)
}
func (s *Server) stopLibraryChat(w http.ResponseWriter, r *http.Request) {
	v, ok := s.librarySession(w, r)
	if !ok {
		return
	}
	s.chatMu.Lock()
	run := s.chatRuns[v.ID]
	s.chatMu.Unlock()
	if run != nil && run.library {
		run.cancel()
		select {
		case <-run.done:
		case <-r.Context().Done():
			return
		}
	}
	respond(w, 200, map[string]bool{"ok": true})
}

type libraryChatRequest struct {
	UserMessageID      string        `json:"userMessageId,omitempty"`
	Question           string        `json:"question"`
	WebSearch          *bool         `json:"webSearch,omitempty"`
	Skill              string        `json:"skill,omitempty"`
	Mentions           []ChatMention `json:"mentions,omitempty"`
	Effort             string        `json:"effort,omitempty"`
	Regenerate         bool          `json:"regenerate,omitempty"`
	ContinueRunID      string        `json:"continueRunId,omitempty"`
	ContinuationPrompt string        `json:"continuationPrompt,omitempty"`
}

func (s *Server) startLibraryChat(w http.ResponseWriter, r *http.Request) {
	var req libraryChatRequest
	if !decode(w, r, &req) {
		return
	}
	if (req.UserMessageID != "" && !chatMessageIDPattern.MatchString(req.UserMessageID)) || len(req.Question) > 16000 || !validChatMentions(req.Mentions) || !slices.Contains([]string{"", "none", "minimal", "low", "medium", "high", "xhigh", "max"}, req.Effort) || req.Regenerate && req.ContinueRunID != "" {
		fail(w, 400, "书库提问参数无效")
		return
	}
	req.ContinuationPrompt = strings.TrimSpace(req.ContinuationPrompt)
	if req.ContinuationPrompt != "" && (req.ContinueRunID == "" || utf8.RuneCountInString(req.ContinuationPrompt) > 4000) {
		fail(w, 400, "补充问题仅可用于继续运行，最多 4000 个字符")
		return
	}
	s.chatMu.Lock()
	run, chat, cfg, ok := s.admitLibraryChat(w, r, req)
	s.chatMu.Unlock()
	if !ok {
		return
	}
	go func() {
		defer run.cancel()
		s.streamChat(run.ctx, run.cancel, run, "", cfg, AIInput{Chat: chat, Prompt: chat.Question})
		s.finishChatRun(run.ctx, run)
	}()
	w.Header().Set("X-NeoRead-Run-ID", run.record.ID)
	streamRunEvents(w, r, run, chatRunRecord{})
}

// Admission shares the document-chat lock and cap. Persist the question,
// session activity and run atomically before exposing it to reconnect/stop.
func (s *Server) admitLibraryChat(w http.ResponseWriter, r *http.Request, req libraryChatRequest) (*chatRun, *chatInput, AIConfig, bool) {
	cfg := s.aiConfig()
	reject := func(code int, message string) (*chatRun, *chatInput, AIConfig, bool) {
		fail(w, code, message)
		return nil, nil, cfg, false
	}
	s.documentMu.Lock()
	closed := s.documentClosed
	s.documentMu.Unlock()
	if closed {
		return reject(http.StatusServiceUnavailable, "书库服务正在关闭")
	}
	v, ok := s.librarySession(w, r)
	if !ok {
		return nil, nil, cfg, false
	}
	if s.chatRuns[v.ID] != nil || s.chatReservations[v.ID] {
		return reject(409, "当前会话正在运行")
	}
	if len(s.chatRuns) >= maxConcurrentChats {
		return reject(429, "已达到并发会话上限")
	}
	cfg.Primary = v.Provider
	if err := s.generationService(cfg).ValidateInput(AIInput{}, true); err != nil {
		return reject(400, err.Error())
	}
	history, err := s.Store.libraryHistory(r.Context(), v.ID)
	if err != nil {
		return reject(500, "无法读取书库对话")
	}
	stamp := now()
	user := Message{ID: id(), SessionID: v.ID, CreatedAt: stamp, Role: "user", Content: req.Question, WebSearch: req.WebSearch != nil && *req.WebSearch, Mentions: req.Mentions, Skill: req.Skill}
	if req.UserMessageID != "" {
		user.ID = req.UserMessageID
	}
	record := chatRunRecord{ChatRun: ChatRun{ID: id(), SessionID: v.ID, Provider: cfg.Primary, Status: "running", StartedAt: stamp}}
	reuse := req.Regenerate || req.ContinueRunID != ""
	if reuse {
		if len(history) == 0 || history[len(history)-1].Role != "user" {
			return reject(409, "仅可重试最后一个未回答的问题")
		}
		tail := history[len(history)-1]
		if req.UserMessageID != "" && req.UserMessageID != tail.ID || req.Question != "" && req.Question != tail.Content || req.WebSearch != nil && *req.WebSearch != tail.WebSearch || req.Mentions != nil && !slices.Equal(req.Mentions, tail.Mentions) || req.Skill != "" && req.Skill != tail.Skill {
			return reject(409, "原问题已改变")
		}
		user = tail
		history = history[:len(history)-1]
	} else if strings.TrimSpace(req.Question) == "" {
		return reject(400, "问题不能为空")
	}
	if user.WebSearch {
		if err := validateWebSearchConfig(cfg); err != nil {
			return reject(400, err.Error())
		}
	}
	skill, ok := s.resolveRequestedSkill(w, r, user.Skill)
	if !ok {
		return nil, nil, cfg, false
	}
	if req.ContinueRunID != "" {
		if v.LatestRun == nil || v.LatestRun.ID != req.ContinueRunID || !v.LatestRun.Resumable {
			return reject(409, "此运行没有可继续的位置")
		}
		var raw string
		err = s.Store.DB.QueryRowContext(r.Context(), "SELECT body FROM library_chat_runs WHERE id=? AND session_id=?", req.ContinueRunID, v.ID).Scan(&raw)
		if err != nil || json.Unmarshal([]byte(raw), &record) != nil {
			return reject(500, "无法读取检查点")
		}
		if record.Input == nil || record.Checkpoint == nil || record.UserMessageID != user.ID || record.Input.QuestionKey != chatRunQuestionKey(user) || record.Input.ConfigKey != chatRunConfigKey(cfg) || jsonText(record.Input.LibraryScope) != jsonText(v.Scope) {
			return reject(409, "问题、范围或模型配置已改变，请重新生成")
		}
		req.Effort = record.Input.Effort
		record.Status, record.Error, record.FinishedAt, record.Resumable = "running", "", "", false
		record.Events = nil
		record.ReadSourceScope = nil
	} else {
		record.UserMessageID = user.ID
		record.Input = &chatRunInput{QuestionKey: chatRunQuestionKey(user), ConfigKey: chatRunConfigKey(cfg), LibraryScope: &v.Scope, Effort: req.Effort}
	}
	corpus, err := s.newLibraryCorpus(r.Context(), v.Scope, user.Mentions)
	if err != nil {
		return reject(500, "无法读取书库目录")
	}
	if req.ContinueRunID == "" {
		record.Input.LibraryVersions = map[string][2]string{}
		for _, p := range corpus.papers {
			record.Input.LibraryVersions[p.ID] = [2]string{p.Revision, p.Fingerprint}
		}
	} else {
		snapshot := record.Input.LibraryVersions
		corpus.papers = slices.DeleteFunc(corpus.papers, func(p libraryPaper) bool {
			version, ok := snapshot[p.ID]
			if !ok {
				delete(corpus.byID, p.ID)
				delete(corpus.notices, p.ID)
				return true
			}
			if version != [2]string{p.Revision, p.Fingerprint} {
				corpus.notice(r.Context(), p.ID, "paper_changed")
			}
			return false
		})
	}
	// Checkpoints may include passages, tool outputs and summaries from any
	// original member. A lost member requires a fresh generation.
	corpus.scopeKey = sourceKey(jsonText(slices.Sorted(maps.Keys(corpus.byID))))
	if record.Checkpoint != nil && record.Checkpoint.Conversation.LibraryScopeKey != corpus.scopeKey {
		return reject(409, "论文范围已改变或旧检查点缺少范围记录，请重新生成")
	}
	user.LibraryScopeKey = corpus.scopeKey
	history = scopedLibraryHistory(history, corpus.scopeKey)
	tx, err := s.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		return reject(500, "无法开始书库对话")
	}
	defer tx.Rollback()
	if !reuse {
		var result sql.Result
		result, err = tx.Exec("INSERT INTO library_chat_messages VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING", user.ID, v.ID, jsonText(user), stamp)
		if err == nil {
			if n, _ := result.RowsAffected(); n == 0 {
				return reject(409, "问题标识已存在")
			}
		}
	} else if req.Regenerate {
		_, err = tx.Exec("UPDATE library_chat_messages SET body=json_set(body,'$.libraryScopeKey',?) WHERE id=? AND session_id=?", corpus.scopeKey, user.ID, v.ID)
	}
	if err == nil {
		if req.ContinueRunID != "" {
			_, err = tx.Exec("UPDATE library_chat_runs SET body=? WHERE id=?", jsonText(record), record.ID)
		} else {
			_, err = tx.Exec("INSERT INTO library_chat_runs VALUES(?,?,?)", record.ID, v.ID, jsonText(record))
		}
	}
	if v.Title == "新会话" {
		v.Title = sessionTitle(user.Content)
	}
	if err == nil {
		_, err = tx.Exec("UPDATE library_chat_sessions SET title=?,updated_at=? WHERE id=?", v.Title, stamp, v.ID)
	}
	if err != nil || tx.Commit() != nil {
		return reject(500, "无法保存书库运行")
	}
	ctx, cancel := context.WithTimeout(context.WithValue(context.Background(), diagnosticRequestKey{}, requestID(r.Context())), time.Hour)
	run := &chatRun{library: true, ctx: ctx, record: record, changed: make(chan struct{}), done: make(chan struct{}), cancel: cancel, header: http.Header{}}
	corpus.run = run
	if s.chatRuns == nil {
		s.chatRuns = map[string]*chatRun{}
	}
	s.chatRuns[v.ID] = run
	chat := &chatInput{Library: corpus, libraryEffort: req.Effort, SessionID: v.ID, server: s, History: history, Question: user.Content, Mentions: user.Mentions, WebSearch: user.WebSearch, WebAPI: searchAPIConnection(cfg), Skill: skill, piRunID: record.ID, piResume: record.Checkpoint, piResumePrompt: req.ContinuationPrompt}
	if cp := record.Checkpoint; cp != nil {
		chat.proposals = cp.Proposals
		chat.Tools = cp.Tools
		chat.WebSources = cp.WebSources
		if cp.LibraryUsage != nil {
			chat.usage = *cp.LibraryUsage
		}
	}
	chat.piBindSteer = run.setSteer
	chat.piCheckpoint = func(cp *piCheckpoint) error { return s.checkpointChat(run, cp) }
	chat.piInvalidateCheckpoint = func() { s.invalidateChatCheckpoint(run) }
	s.logSkillAttachment(ctx, skill)
	s.diagnosticEvent(slog.LevelInfo, "library_chat.run_started", "requestId", requestID(ctx), "chatSessionId", v.ID, "runId", record.ID, "paperCount", len(corpus.papers), "mentionCount", len(user.Mentions))
	return run, chat, cfg, true
}
