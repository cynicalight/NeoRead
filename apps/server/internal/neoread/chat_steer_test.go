package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestSteerActiveChatRun(t *testing.T) {
	s, corpus, _ := libraryFixture(t)
	var docSession ChatSession
	out := request(t, s, "POST", "/api/documents/"+corpus.DocumentID+"/chat-sessions", strings.NewReader(`{"title":"纠偏测试","provider":"codex"}`))
	if out.Code != 201 || json.Unmarshal(out.Body.Bytes(), &docSession) != nil {
		t.Fatal(out.Code, out.Body.String())
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	run := &chatRun{
		ctx:    ctx,
		cancel: cancel,
		done:   make(chan struct{}),
		record: chatRunRecord{
			ChatRun: ChatRun{
				ID:         "run-steer-1",
				SessionID:  docSession.ID,
				DocumentID: corpus.DocumentID,
				Provider:   "codex",
				Status:     "running",
			},
		},
	}
	var received string
	run.setSteer(func(text string) error {
		received = text
		return nil
	})
	s.chatMu.Lock()
	s.chatRuns = map[string]*chatRun{docSession.ID: run}
	s.chatMu.Unlock()
	t.Cleanup(func() {
		s.chatMu.Lock()
		s.chatRuns = nil
		s.chatMu.Unlock()
	})

	// Empty steer rejected with 400.
	bad := request(t, s, "POST", "/api/chat-runs/run-steer-1/steer", strings.NewReader(`{"text":"   "}`))
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", bad.Code)
	}

	// Valid steer forwarded to active worker hook.
	ok := request(t, s, "POST", "/api/chat-runs/run-steer-1/steer", strings.NewReader(`{"text":"聚焦实验部分即可"}`))
	if ok.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d %s", ok.Code, ok.Body.String())
	}
	if received != "聚焦实验部分即可" {
		t.Fatalf("steer text=%q", received)
	}

	// Once cleared/settled, steer returns 409.
	run.setSteer(nil)
	gone := request(t, s, "POST", "/api/chat-runs/run-steer-1/steer", strings.NewReader(`{"text":"再补一句"}`))
	if gone.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d", gone.Code)
	}
}
