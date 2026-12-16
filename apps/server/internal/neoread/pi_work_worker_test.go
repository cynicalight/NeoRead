package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Check continuity through the real Pi process, including an MCP connection,
// then stop it via the same mode switch used by the desktop.
func TestWorkWorkerKeepsPiSessionUntilClosed(t *testing.T) {
	piTestRuntime(t)
	s, _ := prepareConversationFixture(t)
	chat := createSessionTest(t, s)
	path := "/api/documents/doc/chat-sessions/" + chat.ID
	directory := t.TempDir()
	patch := func(fields map[string]string) {
		t.Helper()
		if out := request(t, s, "PATCH", path, strings.NewReader(jsonText(fields))); out.Code != 200 {
			t.Fatalf("update session: %d %s", out.Code, out.Body.String())
		}
	}
	project := registerWorkspaceTest(t, s, directory)
	patch(map[string]string{"mode": "work", "workspaceId": project.ID, "workPermission": workNative, "trustedDirectory": project.Directory})
	extensions := filepath.Join(directory, ".pi", "extensions")
	if err := os.MkdirAll(extensions, 0700); err != nil {
		t.Fatal(err)
	}
	events := filepath.Join(t.TempDir(), "events.log")
	code := fmt.Sprintf(`import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
const log = (line) => appendFileSync(%q, line + "\n");
export default (pi) => {
  pi.on("session_start", () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "ignore"] });
    log("start " + process.pid + " " + child.pid);
  });
  pi.on("session_shutdown", () => log("shutdown " + process.pid));
};`, events)
	if err := os.WriteFile(filepath.Join(extensions, "probe.ts"), []byte(code), 0600); err != nil {
		t.Fatal(err)
	}
	mcpStarts := filepath.Join(t.TempDir(), "mcp-starts.txt")
	mcpServer := filepath.Join(directory, "mcp.mjs")
	if err := os.WriteFile(mcpServer, []byte(fmt.Sprintf(`
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  let result = {};
  if (method === "initialize") {
    appendFileSync(%q, "connected\n");
    result = { protocolVersion: params.protocolVersion, serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} } };
  } else if (method === "tools/list") {
    result = { tools: [{ name: "ping", description: "Test connection", inputSchema: { type: "object", properties: {} } }] };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});`, mcpStarts)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(directory, ".pi", "mcp.json"), []byte(jsonText(map[string]any{
		"mcpServers": map[string]any{"fixture": map[string]any{
			"command": os.Getenv("NEOREAD_NODE"), "args": []string{mcpServer}, "exposure": "direct",
		}},
	})), 0600); err != nil {
		t.Fatal(err)
	}
	agentDir := t.TempDir()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Messages []toolCompletionMessage
			Tools    []struct{ Function struct{ Name string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) == 0 {
			t.Errorf("invalid model request: %v", err)
			w.WriteHeader(400)
			return
		}
		prompt := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer key-")
		last := jsonText(payload.Messages[len(payload.Messages)-1])
		messages := jsonText(payload.Messages)
		if prompt == "" || !strings.Contains(last, strconv.Quote(prompt)) ||
			strings.Contains(messages, "\"one\"") != (prompt == "two" || prompt == "one") {
			t.Errorf("unexpected credentials or history: %q %s", prompt, messages)
		}
		found := false
		for _, tool := range payload.Tools {
			name := tool.Function.Name
			found = found || strings.Contains(name, "fixture") && strings.Contains(name, "ping")
		}
		if !found {
			t.Error("MCP tool was not available to the model")
		}
		writeConversationReply(w, "answer", "")
	}))
	t.Cleanup(upstream.Close)
	generate := func(prompt string, entries json.RawMessage) json.RawMessage {
		t.Helper()
		request, _, _ := newPiRequest(APIConnection{URL: upstream.URL, Key: "key-" + prompt}, completionRequest{Model: "test"})
		request.Prompt, request.System, request.DisableRetry, request.Entries = prompt, "Reply to the user", true, entries
		request.Workspace = &piWorkspace{Directory: directory, AgentDir: agentDir}
		request.workSession, request.workDocument = chat.ID, "doc"
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		defer cancel()
		result, err := s.runPiGeneration(ctx, request, nil, nil)
		if err != nil || result.Text != "answer" {
			t.Fatalf("Work run %q: %q %v", prompt, result.Text, err)
		}
		return result.Entries
	}
	first := generate("one", nil)
	generate("two", first)
	generate("three", nil)

	s.workWorkers.mu.Lock()
	w := s.workWorkers.workers[chat.ID]
	s.workWorkers.mu.Unlock()
	if w == nil {
		t.Fatal("the Work worker did not stay after its runs")
	}
	patch(map[string]string{"mode": "chat"})
	select {
	case <-w.done:
	case <-time.After(10 * time.Second):
		t.Fatal("the Work worker did not exit")
	}
	if starts, err := os.ReadFile(mcpStarts); err != nil || string(starts) != "connected\nconnected\n" {
		t.Fatalf("MCP should connect only once for matching history: %q %v", starts, err)
	}
	raw, err := os.ReadFile(events)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	worker := strconv.Itoa(w.process.cmd.Process.Pid)
	// The second run continued the first Pi session; the third started over.
	var children []int
	expected := []string{"start", "shutdown", "start", "shutdown"}
	records := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(records) != len(expected) {
		t.Fatalf("Pi session lifecycle: %s", text)
	}
	for i, record := range records {
		fields := strings.Fields(record)
		if len(fields) < 2 || fields[0] != expected[i] || fields[1] != worker {
			t.Fatalf("Pi session lifecycle: %s (worker %s)", text, worker)
		}
		if fields[0] == "start" {
			if len(fields) != 3 {
				t.Fatalf("missing child PID: %s", record)
			}
			pid, err := strconv.Atoi(fields[2])
			if err != nil || pid <= 0 {
				t.Fatalf("invalid child PID: %s", record)
			}
			children = append(children, pid)
		}
	}
	deadline := time.Now().Add(3 * time.Second)
	for _, pid := range children {
		for piProcessAlive(pid) {
			if time.Now().After(deadline) {
				t.Fatalf("child process %d outlived its Work worker", pid)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	if entries, err := os.ReadDir(filepath.Join(s.Store.Root, "ai-work")); err != nil || len(entries) != 0 {
		t.Fatalf("worker left scratch directories behind: %d, %v", len(entries), err)
	}
}

func TestWorkWorkerClosesOnSessionChanges(t *testing.T) {
	worker := filepath.Join(t.TempDir(), "resident.mjs")
	if err := os.WriteFile(worker, []byte(`
import { createInterface } from "node:readline";
const send = (runId, event) => console.log(JSON.stringify({ version: 1, runId, ...event }));
send("", { type: "ready" });
createInterface({ input: process.stdin }).on("line", (line) => {
  const { input } = JSON.parse(line);
  send(input.runId, { type: "complete", text: "answer", entries: [] });
});
`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_AGENT", worker)
	for _, change := range []string{"directory", "permission", "session deletion", "document deletion", "server close"} {
		t.Run(change, func(t *testing.T) {
			s, _ := prepareConversationFixture(t)
			chat := createSessionTest(t, s)
			path := "/api/documents/doc/chat-sessions/" + chat.ID
			patch := func(fields map[string]string) {
				t.Helper()
				if out := request(t, s, "PATCH", path, strings.NewReader(jsonText(fields))); out.Code != 200 {
					t.Fatalf("update session: %d %s", out.Code, out.Body.String())
				}
			}
			directory := t.TempDir()
			project := registerWorkspaceTest(t, s, directory)
			patch(map[string]string{"mode": "work", "workspaceId": project.ID, "workPermission": workFullAccess, "trustedDirectory": project.Directory})
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			_, err := s.runPiGeneration(ctx, piRequest{
				Version: 1, RunID: id(), Prompt: "test",
				Workspace:   &piWorkspace{Directory: directory, AgentDir: t.TempDir()},
				workSession: chat.ID, workDocument: "doc",
			}, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			s.workWorkers.mu.Lock()
			w := s.workWorkers.workers[chat.ID]
			s.workWorkers.mu.Unlock()
			if w == nil {
				t.Fatal("Work worker exited before the session changed")
			}
			switch change {
			case "directory":
				patch(map[string]string{"mode": "work", "workDirectory": t.TempDir()})
			case "permission":
				patch(map[string]string{"workPermission": workReadOnly})
			case "session deletion":
				if out := request(t, s, "DELETE", path, nil); out.Code != 200 {
					t.Fatal(out.Code, out.Body.String())
				}
			case "document deletion":
				if status, message := s.purgeDocument(ctx, "doc"); status != 204 {
					t.Fatal(status, message)
				}
			case "server close":
				s.Close()
			}
			select {
			case <-w.done:
			case <-ctx.Done():
				t.Fatal("Work worker outlived the session change")
			}
		})
	}
}
