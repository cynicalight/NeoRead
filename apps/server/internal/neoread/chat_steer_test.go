package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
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
	run.setSteer(func(_ context.Context, text string) error {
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

func TestSteerWaitsForWorkerAcknowledgement(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "ai-work"), 0700); err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(root, "worker.mjs")
	const script = `
import {createInterface} from "node:readline";
const lines = createInterface({input: process.stdin});
let runId;
const send = data => process.stdout.write(JSON.stringify({version:1,runId,...data})+"\n");
lines.on("line", line => {
  const m = JSON.parse(line);
  if (m.type === "start") runId = m.input.runId;
  if (m.type === "steer") {
    const accepted = m.text === "ready";
    send({type:"steerAck",id:m.id,accepted});
    if (accepted) {
      send({type:"complete",text:"ok",entries:[]});
      lines.close();
      process.stdin.destroy();
    }
  }
});
`
	if err := os.WriteFile(worker, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_AGENT", worker)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	hooked := make(chan steerHandler, 1)
	done := make(chan error, 1)
	go func() {
		_, err := runPiWorker(ctx, root, piRequest{Version: 1, RunID: "steer-test", bindSteer: func(handler steerHandler) {
			if handler != nil {
				hooked <- handler
			}
		}}, nil, nil)
		done <- err
	}()
	var steer steerHandler
	select {
	case steer = <-hooked:
	case err := <-done:
		t.Fatalf("worker startup: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	first := steer(ctx, "too early")
	second := steer(ctx, "ready")
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if first == nil || second != nil {
		t.Fatalf("steer before ready: %v, accepted: %v", first, second)
	}
}

func TestSteerStaysWithItsResidentRun(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	s.StartPiWorker(t.Context())
	t.Cleanup(s.piWorker.close)
	worker := awaitResidentPi(t, &s.piWorker, nil)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()

	const instruction = "focus on the methods"
	bound := make(chan steerHandler, 1)
	received := make(chan bool, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Messages []toolCompletionMessage }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			return
		}
		if strings.Contains(jsonText(payload.Messages), instruction) {
			received <- true
		} else {
			select {
			case steer := <-bound:
				if err := steer(ctx, instruction); err != nil {
					t.Error(err)
				}
			case <-ctx.Done():
				t.Error(ctx.Err())
			}
		}
		writeConversationReply(w, "done", "")
	}))
	defer upstream.Close()
	req, _, _ := newPiRequest(APIConnection{URL: upstream.URL, Key: "test-key"}, completionRequest{Model: "test"})
	req.Prompt, req.DisableRetry = "read the first paper", true
	var previous steerHandler
	req.bindSteer = func(fn steerHandler) {
		if fn != nil {
			previous = fn
			bound <- fn
		}
	}
	if _, err := s.runPiGeneration(ctx, req, nil, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-received:
	default:
		t.Fatal("the active model did not receive the instruction")
	}
	if err := previous(ctx, "too late"); err == nil {
		t.Fatal("finished run accepted a steer")
	}

	// A steer already in the pipe can arrive after the worker emitted completion.
	if err := json.NewEncoder(worker.input).Encode(map[string]string{"type": "steer", "runId": req.RunID, "id": "late", "text": "too late"}); err != nil {
		t.Fatal(err)
	}
	assertRealResidentPiRun(t, s, "next-key", "private-prompt-next", false, nil)
	if next := s.piWorker.acquire(); next != worker {
		t.Fatal("late steer interrupted the resident worker")
	} else {
		s.piWorker.release(next)
	}
}
