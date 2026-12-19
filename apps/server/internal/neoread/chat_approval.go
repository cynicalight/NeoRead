package neoread

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"
)

type approvalPolicyKey struct{}
type piApproval struct {
	answer   chan string
	deadline time.Time
}

func (r *chatRun) item(e piEvent) error {
	return r.send("item", map[string]any{"threadId": e.Thread, "turnId": e.Turn, "attemptId": e.Attempt, "itemId": e.ItemID, "kind": e.Kind, "phase": e.Type, "name": e.Name, "status": e.Status})
}
func (r *chatRun) approve(ctx context.Context, e piEvent) (string, error) {
	timeout := time.Duration(min(piLimit("NEOREAD_PI_APPROVAL_MS", 45000), 60000)) * time.Millisecond
	pending := piApproval{make(chan string, 1), time.Now().Add(timeout)}
	r.mu.Lock()
	if r.approvals == nil {
		r.approvals = make(map[string]piApproval)
	}
	r.approvals[e.rpcID] = pending
	r.events = append(r.events, chatRunEvent{"approval", json.RawMessage(jsonText(map[string]any{"id": e.rpcID, "threadId": e.Thread, "turnId": e.Turn, "attemptId": e.Attempt, "itemId": e.ItemID, "name": e.Name, "args": e.Args, "deadline": pending.deadline}))})
	r.notify()
	r.mu.Unlock()
	var decision string
	select {
	case decision = <-pending.answer:
	case <-ctx.Done():
		decision = "cancel"
	case <-time.After(timeout):
		decision = "timeout"
	}
	r.mu.Lock()
	if _, waiting := r.approvals[e.rpcID]; !waiting {
		select {
		case decision = <-pending.answer:
		default:
		}
	}
	delete(r.approvals, e.rpcID)
	r.mu.Unlock()
	slog.InfoContext(ctx, "pi.approval.finish", "runId", e.Turn, "attemptId", e.Attempt, "outcome", decision)
	return decision, ctx.Err()
}
func (s *Server) resolveApproval(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Decision string `json:"decision"`
	}
	if !decode(w, r, &body) {
		return
	}
	if body.Decision != "approve" && body.Decision != "deny" && body.Decision != "cancel" {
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
	if !ok || run.record.DocumentID != r.PathValue("id") || run.record.ID != r.PathValue("run") || run.ctx.Err() != nil || !time.Now().Before(pending.deadline) {
		run.mu.Unlock()
		fail(w, 409, "审批已失效")
		return
	}
	delete(run.approvals, key)
	pending.answer <- body.Decision
	run.mu.Unlock()
	respond(w, 200, map[string]bool{"ok": true})
}
