package neoread

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"time"
)

type approvalPolicyKey struct{}
type piApproval struct {
	ctx         context.Context
	answer      chan string
	deadline    time.Time
	canRemember bool
}

func (r *chatRun) item(e piEvent) error {
	return r.send("item", map[string]any{"threadId": e.Thread, "turnId": e.Turn, "attemptId": e.Attempt, "itemId": e.ItemID, "kind": e.Kind, "phase": e.Type, "name": e.Name, "status": e.Status})
}

func (s *Server) authorizeWorkTool(ctx context.Context, run *chatRun, workspace *piWorkspace, policy string, e piEvent) (string, error) {
	if err := ctx.Err(); err != nil {
		return "cancel", err
	}

	action := workAction{reason: "本轮要求逐次确认工具调用"}
	if policy != "each" {
		action = classifyWorkTool(workspace, e)
	}
	var grants *workSessionGrants
	if action.file != nil && run != nil {
		grants = s.workGrants.session(run.record.SessionID, run.record.DocumentID)
	}

	source, decision := "policy", "approve"
	var err error
	switch {
	case action.reason == "":
	case run == nil:
		decision = "deny"
	case grants != nil && grants.allows(action.key, action.file):
		source = "session"
	default:
		source = "user"
		decision, err = run.approve(ctx, e, action)
		if err == nil && (decision == "approve" || decision == "session") && grants != nil {
			// A path may have been replaced while the approval was visible.
			current := classifyWorkTool(workspace, e)
			if current.file == nil || current.key != action.key || !os.SameFile(action.file, current.file) {
				decision = "deny"
				source = "target_changed"
			} else if decision == "session" {
				grants.remember(action.key, action.file)
			}
		}
	}
	// No arguments, paths, command text or arbitrary extension names in diagnostics.
	fields := append(workToolLogFields(e), "decisionSource", source, "reason", action.reason, "outcome", decision)
	slog.InfoContext(ctx, "pi.approval.finish", fields...)
	if decision == "session" {
		decision = "approve"
	}
	return decision, err
}

func (r *chatRun) approve(ctx context.Context, e piEvent, action workAction) (string, error) {
	canRemember := action.file != nil
	timeout := time.Duration(min(piLimit("NEOREAD_PI_APPROVAL_MS", 45000), 60000)) * time.Millisecond
	pending := piApproval{ctx: ctx, answer: make(chan string, 1), deadline: time.Now().Add(timeout), canRemember: canRemember}
	// A worker may restart and reuse RPC IDs. A late answer must never resolve
	// a different call, even if it belongs to the same run.
	key := id()
	data, err := json.Marshal(map[string]any{
		"id": key, "threadId": e.Thread, "turnId": e.Turn, "attemptId": e.Attempt, "itemId": e.ItemID,
		"name": e.Name, "args": e.Args, "deadline": pending.deadline, "reason": action.reason, "canRemember": canRemember, "script": action.script,
	})
	if err != nil {
		return "deny", err
	}
	r.mu.Lock()
	if r.settled || r.terminal != nil || r.ctx.Err() != nil || ctx.Err() != nil {
		r.mu.Unlock()
		return "cancel", context.Canceled
	}
	if r.approvals == nil {
		r.approvals = make(map[string]piApproval)
	}
	r.approvals[key] = pending
	r.events = append(r.events, chatRunEvent{"approval", data})
	r.notify()
	r.mu.Unlock()

	select {
	case decision := <-pending.answer:
		return decision, ctx.Err()
	case <-ctx.Done():
	case <-r.ctx.Done():
	case <-time.After(time.Until(pending.deadline)):
	}
	r.mu.Lock()
	if _, waiting := r.approvals[key]; waiting {
		decision := "timeout"
		if ctx.Err() != nil || r.ctx.Err() != nil {
			decision = "cancel"
		}
		r.endApprovalLocked(key, decision)
	}
	r.mu.Unlock()
	return <-pending.answer, ctx.Err()
}

// The winning POST, cancellation or timeout resolves exactly once under r.mu.
// Publish the end event before the tool can run or the run can settle.
func (r *chatRun) endApprovalLocked(key, decision string) {
	pending := r.approvals[key]
	delete(r.approvals, key)
	data, _ := json.Marshal(map[string]string{"id": key, "decision": decision})
	r.events = append(r.events, chatRunEvent{"approval_end", data})
	r.notify()
	pending.answer <- decision
}

func (s *Server) resolveApproval(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Decision string `json:"decision"`
	}
	if !decode(w, r, &body) {
		return
	}
	if body.Decision != "approve" && body.Decision != "session" && body.Decision != "deny" && body.Decision != "cancel" {
		fail(w, 400, "无效的审批结果")
		return
	}
	s.chatMu.Lock()
	run := s.chatRuns[r.PathValue("session")]
	s.chatMu.Unlock()
	if run == nil {
		fail(w, 409, "审批已失效")
		return
	}
	run.mu.Lock()
	key := r.PathValue("approval")
	pending, ok := run.approvals[key]
	if !ok || !matchesRunDocument(r, run.record.DocumentID) || run.record.ID != r.PathValue("run") ||
		run.settled || run.terminal != nil || run.ctx.Err() != nil || pending.ctx.Err() != nil || !time.Now().Before(pending.deadline) {
		run.mu.Unlock()
		fail(w, 409, "审批已失效")
		return
	}
	if body.Decision == "session" && !pending.canRemember {
		run.mu.Unlock()
		fail(w, 400, "此操作需要逐次确认")
		return
	}
	if body.Decision == "cancel" {
		run.stoppedByUser = true
		run.cancel()
	}
	run.endApprovalLocked(key, body.Decision)
	run.mu.Unlock()
	respond(w, 200, map[string]bool{"ok": true})
}
