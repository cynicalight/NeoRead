package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func awaitResidentPi(t *testing.T, worker *piResidentWorker, previous *piWorkerProcess) *piWorkerProcess {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		p := worker.acquire()
		if p != nil {
			worker.release(p)
			if p != previous {
				return p
			}
		}
		select {
		case <-ctx.Done():
			t.Fatal("Pi resident worker did not become ready")
			return nil
		case <-ticker.C:
		}
	}
}

func TestPiResidentWorkerParallelRunCancellationAndCrash(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "ai-work"), 0700); err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(root, "resident.mjs")
	if err := os.WriteFile(worker, []byte(`
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
const resident = process.argv.includes('--resident');
const lines = createInterface({input: process.stdin});
const send = (runId, event, callback) =>
  process.stdout.write(JSON.stringify({version: 1, runId, ...event})+'\n', callback);
if (resident) send('', {type: 'ready'});
lines.on('line', line => {
  const {input, workDir} = JSON.parse(line);
  if (resident && (!workDir || !existsSync(workDir))) process.exit(2);
  if (input.prompt === 'crash') process.exit(3);
  if (input.prompt === 'wait') {
    send(input.runId, {type: 'activity', message: String(process.pid)});
    return;
  }
  send(input.runId, {type: 'complete', text: String(process.pid), entries: []},
    () => { if (!resident) process.exit(0); });
});
`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_AGENT", worker)
	s := &Server{Store: &Store{Root: root}}
	s.StartPiWorker(t.Context())
	t.Cleanup(s.piWorker.close)
	first := awaitResidentPi(t, &s.piWorker, nil)
	generate := func(ctx context.Context, prompt string, onEvent func(piEvent) error) (piEvent, error) {
		return s.runPiGeneration(ctx, piRequest{Version: 1, RunID: id(), Prompt: prompt}, onEvent, nil)
	}
	assertPID := func(expected string) {
		t.Helper()
		result, err := generate(t.Context(), "answer", nil)
		if err != nil || result.Text != expected {
			t.Fatalf("worker result pid=%q err=%v, expected %s", result.Text, err, expected)
		}
	}
	firstPID := strconv.Itoa(first.cmd.Process.Pid)
	assertPID(firstPID)
	assertPID(firstPID)

	waitCtx, cancel := context.WithCancel(t.Context())
	defer cancel()
	started := make(chan string, 1)
	result := make(chan error, 1)
	go func() {
		_, err := generate(waitCtx, "wait", func(event piEvent) error {
			started <- event.Message
			return nil
		})
		result <- err
	}()
	select {
	case pid := <-started:
		if pid != firstPID {
			t.Fatalf("the blocking run used pid %s, expected %s", pid, firstPID)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the blocking run did not start")
	}
	spillCtx, stopSpill := context.WithTimeout(t.Context(), 5*time.Second)
	defer stopSpill()
	spill, err := generate(spillCtx, "answer", nil)
	if err != nil || spill.Text == firstPID || spill.Text == "" {
		t.Fatalf("parallel run did not start a private worker: pid=%q err=%v", spill.Text, err)
	}
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("unexpected cancellation result: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("cancelled worker did not exit")
	}
	afterCancel := awaitResidentPi(t, &s.piWorker, first)
	assertPID(strconv.Itoa(afterCancel.cmd.Process.Pid))
	crashCtx, stopCrash := context.WithTimeout(t.Context(), 5*time.Second)
	defer stopCrash()
	if result, err := generate(crashCtx, "crash", nil); err == nil || result.Type != "" {
		t.Fatalf("an interrupted run returned a completion: type=%q err=%v", result.Type, err)
	}
	afterCrash := awaitResidentPi(t, &s.piWorker, afterCancel)
	assertPID(strconv.Itoa(afterCrash.cmd.Process.Pid))
	s.piWorker.close()
	if entries, err := os.ReadDir(filepath.Join(root, "ai-work")); err != nil || len(entries) != 0 {
		t.Fatalf("worker left scratch directories behind: %d, %v", len(entries), err)
	}
}

func TestPiResidentWorkerReusesRealRuntime(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	s.StartPiWorker(t.Context())
	t.Cleanup(s.piWorker.close)
	worker := awaitResidentPi(t, &s.piWorker, nil)
	for _, tc := range []struct {
		key      string
		prompt   string
		rejected bool
	}{
		{"key-a", "private-prompt-a", false},
		{"key-b", "private-prompt-b", true},
		{"key-c", "private-prompt-c", false},
	} {
		assertRealResidentPiRun(t, s, tc.key, tc.prompt, tc.rejected, nil)
		if p := s.piWorker.acquire(); p != worker {
			t.Fatal("a settled model request replaced the resident process")
		} else {
			s.piWorker.release(p)
		}
	}
	assertRealResidentPiRun(t, s, "key-work", "private-prompt-work", false, &piWorkspace{
		Directory: t.TempDir(),
		AgentDir:  t.TempDir(),
	})
	if reused := s.piWorker.acquire(); reused != worker {
		t.Fatal("a Work run replaced the resident process")
	} else {
		s.piWorker.release(reused)
	}
}

func assertRealResidentPiRun(t *testing.T, s *Server, key, prompt string, rejected bool, workspace *piWorkspace) {
	t.Helper()
	requests := make(chan struct{}, 3)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case requests <- struct{}{}:
		default:
		}
		var payload struct {
			Messages []toolCompletionMessage `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error("invalid model payload")
			w.WriteHeader(400)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+key {
			t.Error("model request used credentials from another run")
		}
		text := jsonText(payload.Messages)
		if strings.Count(text, "private-prompt-") != 1 || !strings.Contains(text, prompt) {
			t.Error("model request used history from another run")
		}
		if rejected {
			w.WriteHeader(403)
			return
		}
		writeConversationReply(w, "answer "+prompt, "")
	}))
	defer upstream.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	request, _, _ := newPiRequest(APIConnection{URL: upstream.URL, Key: key}, completionRequest{Model: "test"})
	request.Prompt, request.System, request.DisableRetry = prompt, "Reply to the user", true
	request.Workspace = workspace
	result, err := s.runPiGeneration(ctx, request, nil, nil)
	if rejected {
		if err == nil || errorKind(err) != ErrorPermission {
			t.Fatalf("expected a model rejection, got %v", err)
		}
	} else if err != nil || result.Text != "answer "+prompt {
		t.Fatalf("unexpected model result: %q %v", result.Text, err)
	}
	if len(requests) != 1 {
		t.Fatalf("model received %d requests, expected one", len(requests))
	}
}
