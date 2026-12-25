package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"
)

const (
	instructionQueued     = "queued"
	instructionApplied    = "applied"
	instructionNotApplied = "not-applied"
	maxRunInstructions    = 32
	maxInstructionBytes   = 16000
)

var errInstructionConflict = errors.New("当前运行不能接收这条补充指令")

type chatRunInstruction struct {
	ID        string `json:"id"`
	Text      string `json:"text"`
	Status    string `json:"status"`
	CreatedAt string `json:"createdAt,omitempty"`
}

type chatSteerKey struct{}
type chatSteerBridge struct {
	run   *chatRun
	store *Store
}

func (s *Server) steerSessionRun(w http.ResponseWriter, r *http.Request) {
	session, err := s.Store.chatSession(r.PathValue("id"), r.PathValue("session"))
	if err != nil {
		fail(w, 404, "会话不存在")
		return
	}
	var input struct {
		ID   string `json:"id"`
		Text string `json:"text"`
	}
	if !decode(w, r, &input) {
		return
	}
	input.Text = strings.TrimSpace(input.Text)
	if len(input.ID) != 32 || strings.IndexFunc(input.ID, func(c rune) bool {
		return !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f')
	}) >= 0 || input.Text == "" || len(input.Text) > maxInstructionBytes || strings.ContainsRune(input.Text, 0) {
		fail(w, 400, "补充指令无效或过长")
		return
	}
	s.chatMu.Lock()
	run := s.chatRuns[session.ID]
	s.chatMu.Unlock()
	if run == nil {
		fail(w, 409, "当前运行已结束，请重新发送")
		return
	}
	instruction, err := s.Store.queueRunInstruction(r.Context(), run, session.ID, r.PathValue("id"), r.PathValue("run"), input.ID, input.Text)
	if errors.Is(err, errInstructionConflict) {
		fail(w, 409, err.Error())
		return
	}
	if err != nil {
		s.diagnosticEvent(slog.LevelError, "chat.instruction.save_failed", "requestId", requestID(r.Context()), "runId", r.PathValue("run"), "errorCode", "storage")
		fail(w, 500, "无法保存补充指令")
		return
	}
	respond(w, http.StatusAccepted, instruction)
}

func (s *Store) queueRunInstruction(ctx context.Context, run *chatRun, sessionID, documentID, runID, id, text string) (chatRunInstruction, error) {
	run.mu.Lock()
	defer run.mu.Unlock()
	if run.record.ID != runID || run.record.SessionID != sessionID || documentID != "" && run.record.DocumentID != documentID || run.record.AutomationRunID != "" {
		return chatRunInstruction{}, errInstructionConflict
	}
	for _, existing := range run.record.Instructions {
		if existing.ID == id {
			if existing.Text != text {
				return chatRunInstruction{}, errInstructionConflict
			}
			return existing, nil
		}
	}
	if run.steerQueue == nil || run.terminal != nil || run.settled || run.ctx.Err() != nil ||
		len(run.steerQueue) >= cap(run.steerQueue) || len(run.record.Instructions) >= maxRunInstructions {
		return chatRunInstruction{}, errInstructionConflict
	}
	instruction := chatRunInstruction{ID: id, Text: text, Status: instructionQueued, CreatedAt: now()}
	if err := s.persistRunInstruction(ctx, run, -1, instruction); err != nil {
		return chatRunInstruction{}, err
	}
	run.steerQueue <- instruction
	return instruction, nil
}

// persistRunInstruction is called with run.mu held, like checkpoint writes.
func (s *Store) persistRunInstruction(ctx context.Context, run *chatRun, index int, instruction chatRunInstruction) error {
	next := run.record
	next.Instructions = slices.Clone(next.Instructions)
	if index < 0 {
		next.Instructions = append(next.Instructions, instruction)
	} else {
		next.Instructions[index] = instruction
	}
	event := chatRunEvent{"run_instruction", json.RawMessage(jsonText(instruction))}
	next.Events = append(run.savedEvents(), event)
	result, err := s.DB.ExecContext(ctx, "UPDATE chat_runs SET body=? WHERE id=? AND session_id=?", jsonText(next), next.ID, next.SessionID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil || count != 1 {
		return generationError(ErrorSave, "补充指令的运行记录已失效")
	}
	run.record.Instructions = next.Instructions
	run.record.Events = next.Events
	run.events = append(run.events, event)
	run.notify()
	return nil
}

func (b *chatSteerBridge) hasInstructions() bool {
	b.run.mu.Lock()
	defer b.run.mu.Unlock()
	return len(b.run.record.Instructions) != 0
}

func (b *chatSteerBridge) attach(runID string) chan chatRunInstruction {
	b.run.mu.Lock()
	defer b.run.mu.Unlock()
	r := b.run
	if r.record.ID != runID || r.record.AutomationRunID != "" || r.settled || r.terminal != nil || r.steerQueue != nil {
		return nil
	}
	queue := make(chan chatRunInstruction, maxRunInstructions)
	r.steerQueue = queue
	return queue
}

func (b *chatSteerBridge) detach(queue chan chatRunInstruction) {
	b.run.mu.Lock()
	defer b.run.mu.Unlock()
	if b.run.steerQueue == queue {
		b.run.steerQueue = nil
	}
}

func (r *chatRunRecord) checkpointInstructions(raw json.RawMessage) bool {
	if !slices.ContainsFunc(r.Instructions, func(i chatRunInstruction) bool { return i.Status == instructionQueued }) {
		return false
	}
	var entries []struct {
		Type       string          `json:"type"`
		CustomType string          `json:"customType"`
		Content    json.RawMessage `json:"content"`
		Details    json.RawMessage `json:"details"`
	}
	if json.Unmarshal(raw, &entries) != nil {
		return false
	}
	changed := false
	for _, entry := range entries {
		if entry.Type != "custom_message" || entry.CustomType != "neoread_steer" {
			continue
		}
		var marker struct {
			ID    string `json:"id"`
			RunID string `json:"runId"`
		}
		var text string
		if json.Unmarshal(entry.Details, &marker) != nil || marker.RunID != r.ID || json.Unmarshal(entry.Content, &text) != nil {
			continue
		}
		for i, instruction := range r.Instructions {
			if instruction.ID != marker.ID || instruction.Status != instructionQueued || instruction.Text != text {
				continue
			}
			if !changed {
				r.Instructions = slices.Clone(r.Instructions)
				changed = true
			}
			instruction.Status = instructionApplied
			r.Instructions[i] = instruction
			r.Events = append(r.Events, chatRunEvent{"run_instruction", json.RawMessage(jsonText(instruction))})
			break
		}
	}
	return changed
}

func (b *chatSteerBridge) settle(ctx context.Context, id, status string) error {
	run := b.run
	run.mu.Lock()
	defer run.mu.Unlock()
	for index, instruction := range run.record.Instructions {
		if instruction.ID != id {
			continue
		}
		if instruction.Status == instructionApplied {
			// The durable checkpoint is authoritative if the worker was
			// cancelled between persisting the input and receiving its ACK.
			return nil
		}
		if instruction.Status == instructionQueued {
			instruction.Status = status
			return b.store.persistRunInstruction(ctx, run, index, instruction)
		}
	}
	return generationError(ErrorProtocol, "pi 返回了无法匹配的补充指令")
}

func (r *chatRun) finishInstructions() {
	for i, instruction := range r.record.Instructions {
		if instruction.Status != instructionQueued {
			continue
		}
		instruction.Status = instructionNotApplied
		r.record.Instructions[i] = instruction
		r.events = append(r.events, chatRunEvent{"run_instruction", json.RawMessage(jsonText(instruction))})
	}
}

func (r *ChatRun) settleInterruptedInstructions() {
	if r.Status == "running" {
		return
	}
	for i := range r.Instructions {
		if r.Instructions[i].Status == instructionQueued {
			r.Instructions[i].Status = instructionNotApplied
		}
	}
}

// Regeneration replaces the previous attempt for a question. Select the latest
// run before filtering instructions, even when it has no applied instructions.
func (s *Store) appliedChatInstructions(ctx context.Context, sessionID string, history []Message) (map[string][]string, error) {
	users := make(map[string]string)
	var applied map[string][]string
	for _, m := range history {
		if m.Role != "user" || m.SessionID != sessionID {
			continue
		}
		// Forked turns carry their applied instructions as history, not as
		// new attempts. Don't look up the same instructions in run records.
		if len(m.AppliedInstructions) == 0 {
			users[m.ID] = m.DocumentID
			continue
		}
		for _, instruction := range m.AppliedInstructions {
			if instruction.Status != instructionApplied {
				continue
			}
			if applied == nil {
				applied = make(map[string][]string)
			}
			applied[m.ID] = append(applied[m.ID], instruction.Text)
		}
	}
	if len(users) == 0 {
		return applied, nil
	}
	rows, err := s.DB.QueryContext(ctx, `
		SELECT json_extract(r.body,'$.userMessageId'), json_extract(r.body,'$.documentId'), json_extract(i.value,'$.text')
		FROM chat_runs AS r CROSS JOIN json_each(r.body,'$.instructions') AS i
		WHERE r.rowid IN (
			SELECT max(rowid) FROM chat_runs WHERE session_id=?
			AND json_extract(body,'$.userMessageId') IN (SELECT key FROM json_each(?))
			GROUP BY json_extract(body,'$.userMessageId')
		)
		AND json_extract(r.body,'$.sessionId')=r.session_id
		AND json_extract(i.value,'$.status')=?
		ORDER BY r.rowid, i.key`, sessionID, jsonText(users), instructionApplied)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var userID, documentID, text string
		if err := rows.Scan(&userID, &documentID, &text); err != nil {
			return nil, err
		}
		if documentID != users[userID] {
			continue
		}
		if applied == nil {
			applied = make(map[string][]string)
		}
		applied[userID] = append(applied[userID], text)
	}
	return applied, rows.Err()
}

// Session messages expose the latest run on its original user turn without
// introducing another question or rewriting the persisted message identity.
func (s *Store) attachChatRuns(ctx context.Context, sessionID string, messages []Message) error {
	users := make(map[string]int)
	for i := range messages {
		if messages[i].Role == "user" && messages[i].SessionID == sessionID {
			users[messages[i].ID] = i
		}
	}
	if len(users) == 0 {
		return nil
	}
	rows, err := s.DB.QueryContext(ctx, `
		SELECT json_remove(body,'$.events','$.piCheckpoint','$.input','$.readSourceScope','$.stoppedOutput'),
		       CASE WHEN json_extract(body,'$.status')='cancelled' OR
		                 (json_extract(body,'$.status')='completed' AND json_array_length(body,'$.instructions')>0)
		            THEN json_extract(body,'$.events') END
		FROM chat_runs
		WHERE rowid IN (
			SELECT max(rowid) FROM chat_runs WHERE session_id=? GROUP BY json_extract(body,'$.userMessageId')
		) ORDER BY rowid DESC`, sessionID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for len(users) > 0 && rows.Next() {
		var raw, journal []byte
		if err := rows.Scan(&raw, &journal); err != nil {
			return err
		}
		var run ChatRun
		if err := json.Unmarshal(raw, &run); err != nil {
			return err
		}
		if i, ok := users[run.UserMessageID]; ok && run.SessionID == sessionID && run.DocumentID == messages[i].DocumentID {
			run.settleInterruptedInstructions()
			var boundary steerBoundary
			output := replayChatOutput(journal, &boundary)
			if run.Status == "cancelled" {
				run.StoppedOutput = output
			} else if boundary.repaired && output != nil && len(output.WorkTimeline) > 0 &&
				i+1 < len(messages) && messages[i+1].Role == "assistant" &&
				messages[i+1].SessionID == sessionID && messages[i+1].DocumentID == run.DocumentID {
				// Repair the display only. The saved answer and model history stay authoritative.
				messages[i+1].WorkTimeline = output.WorkTimeline
			}
			messages[i].ChatRun = &run
			delete(users, run.UserMessageID)
		}
	}
	return rows.Err()
}
