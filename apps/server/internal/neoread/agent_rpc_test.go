package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestAgentCLIRPC(t *testing.T) {
	piTestRuntime(t)
	var requests atomic.Int32
	blocked := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		switch requests.Add(1) {
		case 1:
			writeToolReply(w, "read", `{"path":"sample.txt"}`)
		case 2:
			if !bytes.Contains(raw, []byte("file-evidence")) || !bytes.Contains(raw, []byte("new-instruction")) {
				t.Error("missing tool result or steering")
			}
			writeAPIReply(w, "first-result")
		case 3:
			if !bytes.Contains(raw, []byte("first-result")) || !bytes.Contains(raw, []byte("second-question")) {
				t.Error("follow-up did not use the same conversation")
			}
			writeAPIReply(w, "second-result")
		case 4:
			close(blocked)
			select {
			case <-r.Context().Done():
			case <-time.After(10 * time.Second):
				t.Error("abort did not cancel the model request")
			}
		default:
			t.Error("unexpected model call")
		}
	}))
	defer upstream.Close()
	o := agentAPIOptions(t, upstream.URL)
	o.Prompts = nil
	o.Approval = "each"
	if err := os.WriteFile(filepath.Join(o.Workspace, "sample.txt"), []byte("file-evidence"), 0600); err != nil {
		t.Fatal(err)
	}
	in, commands := io.Pipe()
	events, out := io.Pipe()
	o.RPCInput = in
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	defer commands.Close()
	defer events.Close()
	finished := make(chan error, 1)
	go func() {
		finished <- RunAgent(ctx, o, "", out, nil)
		out.Close()
		in.Close()
	}()
	send := func(line string) {
		t.Helper()
		if _, err := io.WriteString(commands, line+"\n"); err != nil {
			t.Fatal(err)
		}
	}
	type frame struct {
		Type, ID, Command, RunID, Status, SessionID string
		Success                                     bool
		Data                                        struct {
			Event, ID, RunID, Text, SessionID string
			IsStreaming                       bool
		}
	}
	dec := json.NewDecoder(events)
	next := func(kind, id string) frame {
		t.Helper()
		for {
			var f frame
			if err := dec.Decode(&f); err != nil {
				t.Fatal(err)
			}
			if f.Type == "event" && f.Data.Event != kind {
				continue
			}
			if f.Type != kind && f.Data.Event != kind || f.ID != id {
				t.Fatalf("want %s %s, got %+v", kind, id, f)
			}
			return f
		}
	}
	ready := next("ready", "")
	send(`{broken`)
	if f := next("response", ""); f.Success || f.Command != "parse" {
		t.Fatal("invalid line accepted")
	}
	send(`{"id":"p1","type":"prompt","message":"read-sample"}`)
	ack := next("response", "p1")
	run := ack.Data.RunID
	if !ack.Success || run == "" || ready.SessionID == "" {
		t.Fatal("missing admission")
	}
	approval := next("approval", "p1").Data.ID
	send(`{"id":"state","type":"get_state"}`)
	if f := next("response", "state"); !f.Data.IsStreaming || f.Data.RunID != run {
		t.Fatal("unresponsive during approval")
	}
	send(`{"id":"stale","type":"approval_response","runId":"other","approvalId":"` + approval + `","decision":"approve"}`)
	if next("response", "stale").Success {
		t.Fatal("stale approval accepted")
	}
	send(`{"id":"busy","type":"prompt","message":"must not run"}`)
	if next("response", "busy").Success {
		t.Fatal("concurrent prompt accepted")
	}
	send(`{"id":"p2","type":"follow_up","message":"second-question"}`)
	if !next("response", "p2").Success {
		t.Fatal("could not queue follow-up")
	}
	send(`{"id":"add","type":"steer","runId":"` + run + `","message":"new-instruction"}`)
	if !next("response", "add").Success {
		t.Fatal("steering rejected")
	}
	send(`{"id":"allow","type":"approval_response","runId":"` + run + `","approvalId":"` + approval + `","decision":"approve"}`)
	if !next("response", "allow").Success {
		t.Fatal("approval rejected")
	}
	for _, id := range []string{"p1", "p2"} {
		f := next("prompt_result", id)
		if f.Status != "completed" || f.Data.SessionID != ready.SessionID || f.Data.Text != map[string]string{"p1": "first-result", "p2": "second-result"}[id] {
			t.Fatalf("wrong result: %+v", f)
		}
	}
	send(`{"id":"p3","type":"prompt","message":"interrupt"}`)
	run = next("response", "p3").Data.RunID
	next("started", "p3")
	send(`{"id":"p4","type":"follow_up","message":"skip"}`)
	next("response", "p4")
	select {
	case <-blocked:
	case <-ctx.Done():
		t.Fatal("model request not started")
	}
	send(`{"id":"stop","type":"abort","runId":"` + run + `"}`)
	if !next("response", "stop").Success || next("prompt_result", "p3").Status != "aborted" || next("prompt_result", "p4").Status != "skipped" {
		t.Fatal("abort did not settle active and queued prompts")
	}
	send(`{"id":"exit","type":"shutdown"}`)
	if !next("response", "exit").Success {
		t.Fatal("shutdown failed")
	}
	if err := <-finished; err != nil {
		t.Fatal(err)
	}
}

func TestAgentCLIRPCDrainsEOF(t *testing.T) {
	piTestRuntime(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { writeAPIReply(w, "complete-after-eof") }))
	defer upstream.Close()
	o := agentAPIOptions(t, upstream.URL)
	o.Prompts = nil
	o.RPCInput = strings.NewReader(strings.Repeat("x", 140<<10) + "\n" + `{"type":"prompt","id":"one","message":"hello"}` + "\n")
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), `"command":"parse"`) || strings.Count(out.String(), `"type":"prompt_result"`) != 1 || !strings.Contains(out.String(), `"text":"complete-after-eof"`) {
		t.Fatal(out.String())
	}
}
