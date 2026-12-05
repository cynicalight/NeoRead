package neoread

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

func exportedDiagnosticEvents(t *testing.T, store *diagnostics.Store, root string) map[string][]map[string]any {
	t.Helper()
	var out bytes.Buffer
	if err := store.Export(&out, root, map[string]any{}, map[string]any{}); err != nil {
		t.Fatal(err)
	}
	archive, err := zip.NewReader(bytes.NewReader(out.Bytes()), int64(out.Len()))
	if err != nil {
		t.Fatal(err)
	}
	events := map[string][]map[string]any{}
	for _, file := range archive.File {
		if !strings.HasSuffix(file.Name, ".jsonl") {
			continue
		}
		reader, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(reader)
		reader.Close()
		if err != nil {
			t.Fatal(err)
		}
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			var e map[string]any
			if json.Unmarshal([]byte(line), &e) == nil {
				name, _ := e["event"].(string)
				events[name] = append(events[name], e)
			}
		}
	}
	return events
}

// Pi, its extensions and MCP servers report problems only as text. The export
// keeps that text line by line, including a final line without a newline.
func TestPiWorkerLogKeepsStderrAndMCPMessages(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "ai-work"), 0700); err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(root, "fixture.mjs")
	script := `import {createInterface} from 'node:readline';
import {writeFileSync} from 'node:fs';
const lines=createInterface({input:process.stdin});
lines.once('line', line=>{
 const {input}=JSON.parse(line);
 process.stderr.write('[pi extension] load failed /Users/me/work/.pi/extensions/broken.ts: Error: extension-load Bearer sk-fixture-secret\n');
 process.stderr.write('[pi warning] MCP servers need attention:\n  local: failed: spawn ENOENT\n');
 writeFileSync('mcp.log', '2026-12-05T00:00:00.000Z [local] error mcp-server-message\n');
 process.stdout.write(JSON.stringify({version:1,runId:input.runId,type:'complete',text:'answer',entries:[{type:'session'}]})+'\n');
 process.stderr.write('last line without newline');
 lines.close(); process.stdin.destroy();
});`
	if err := os.WriteFile(worker, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_AGENT", worker)
	store, err := diagnostics.New(filepath.Join(root, "logs"), "fixture-session", "sk-fixture-secret")
	if err != nil {
		t.Fatal(err)
	}
	old := slog.Default()
	slog.SetDefault(store.Logger())
	defer slog.SetDefault(old)
	if _, err := runPiWorker(t.Context(), root, piRequest{RunID: "run-work"}, func(piEvent) error { return nil }, nil); err != nil {
		t.Fatal(err)
	}

	events := exportedDiagnosticEvents(t, store, root)
	start := events["pi.worker.start"]
	if len(start) != 1 {
		t.Fatalf("start = %v", start)
	}
	var got []string
	for _, e := range events["pi.worker.log"] {
		if e["pid"] != start[0]["pid"] {
			t.Fatalf("log line not tied to the worker: %v", e)
		}
		line := e["line"].(string)
		// Node's own runtime warnings are kept too, but differ by version.
		if !strings.HasPrefix(line, "(node:") && !strings.HasPrefix(line, "(Use `node") {
			got = append(got, e["stream"].(string)+" "+line)
		}
	}
	want := []string{
		"stderr [pi extension] load failed /Users/me/work/.pi/extensions/broken.ts: Error: extension-load Bearer [REDACTED]",
		"stderr [pi warning] MCP servers need attention:",
		"stderr   local: failed: spawn ENOENT",
		"stderr last line without newline",
		"mcp 2026-12-05T00:00:00.000Z [local] error mcp-server-message",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("worker log =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestWorkRunDiagnosticsSummary(t *testing.T) {
	root := t.TempDir()
	store, err := diagnostics.New(filepath.Join(root, "logs"), "fixture-session")
	if err != nil {
		t.Fatal(err)
	}
	work := &workRunDiagnostics{server: &Server{Diagnostics: store}, sessionID: "session", runID: "run", permission: workReadOnly, rejected: 1}
	work.finish([]ToolActivity{
		{ID: "a", Status: "completed", Work: &WorkToolTrace{Engine: "pi"}},
		{ID: "b", Status: "failed", Work: &WorkToolTrace{Engine: "go"}},
		{ID: "c", Status: "cancelled", Work: &WorkToolTrace{Engine: "pi"}},
		{ID: "d", Status: "completed", Tool: "library_search"},
	}, generationError(ErrorCanceled, "stopped"))

	finish := exportedDiagnosticEvents(t, store, root)["chat.work.finish"]
	if len(finish) != 1 {
		t.Fatalf("finish = %v", finish)
	}
	for key, want := range map[string]any{
		"runId": "run", "permission": workReadOnly, "outcome": string(ErrorCanceled),
		"piTools": 2.0, "hostTools": 1.0, "completedTools": 1.0, "failedTools": 1.0,
		"cancelledTools": 1.0, "rejectedTools": 1.0,
	} {
		if finish[0][key] != want {
			t.Fatalf("finish %s = %v, want %v (%v)", key, finish[0][key], want, finish[0])
		}
	}
}
