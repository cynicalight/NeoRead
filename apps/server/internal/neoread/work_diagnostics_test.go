package neoread

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

// A worker reporting Work extension failures must reach the host only as
// whitelisted categories, and only for runs that actually have a workspace.
func TestWorkDiagnosticEventsAreNormalizedAndScopedToWork(t *testing.T) {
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
const lines=createInterface({input:process.stdin});
lines.once('line', line=>{
 const {input}=JSON.parse(line);
 const send=e=>process.stdout.write(JSON.stringify({version:1,runId:input.runId,...e})+'\n');
 send({type:'workspace_diagnostic',workDiagnostic:{stage:'extension_load',origin:'project',hook:'PRIVATE_HOOK',reasonCode:'load_failed'}});
 send({type:'workspace_diagnostic',workDiagnostic:{stage:'extension_runtime',origin:'/Users/PRIVATE',hook:'PRIVATE_HOOK',reasonCode:'PRIVATE_REASON'}});
 send({type:'complete',text:'answer',entries:[{type:'session'}]});
 lines.close(); process.stdin.destroy();
});`
	if err := os.WriteFile(worker, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_AGENT", worker)

	var got []piWorkDiagnostic
	collect := func(e piEvent) error {
		if e.Type == "workspace_diagnostic" {
			got = append(got, *e.WorkDiagnostic)
		}
		return nil
	}
	workspace := &piWorkspace{Directory: root, AgentDir: root}
	if _, err := runPiWorker(t.Context(), root, piRequest{RunID: "run-work", Workspace: workspace}, collect, nil); err != nil {
		t.Fatal(err)
	}
	want := []piWorkDiagnostic{
		{Stage: "extension_load", Origin: "project", ReasonCode: "load_failed"},
		{Stage: "extension_runtime", Origin: "unrecognized", Hook: "unrecognized", ReasonCode: "unrecognized"},
	}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("diagnostics = %+v, want %+v", got, want)
	}

	if _, err := runPiWorker(t.Context(), root, piRequest{RunID: "run-chat"}, collect, nil); err == nil {
		t.Fatal("a chat run accepted a Work diagnostic")
	}
}

func TestWorkRunDiagnosticsLogFirstFailureAndSummary(t *testing.T) {
	root := t.TempDir()
	store, err := diagnostics.New(filepath.Join(root, "logs"), "fixture-session")
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Diagnostics: store}
	work := &workRunDiagnostics{server: s, sessionID: "session", runID: "run", permission: workReadOnly, failures: map[piWorkDiagnostic]int{}}
	hook := piWorkDiagnostic{Stage: "extension_runtime", Origin: "agent", Hook: "turn_end", ReasonCode: "hook_failed"}
	for range 3 {
		work.extensionFailure(hook)
	}
	work.extensionFailure(piWorkDiagnostic{Stage: "extension_load", Origin: "project", ReasonCode: "load_failed"})
	work.rejected = 1
	work.finish([]ToolActivity{
		{ID: "a", Status: "completed", Work: &WorkToolTrace{Engine: "pi", Output: "PRIVATE_OUTPUT"}},
		{ID: "b", Status: "failed", Detail: "PRIVATE_DETAIL", Work: &WorkToolTrace{Engine: "go"}},
		{ID: "c", Status: "cancelled", Work: &WorkToolTrace{Engine: "pi"}},
		{ID: "d", Status: "completed", Tool: "library_search"},
	}, generationError(ErrorCanceled, "PRIVATE_MESSAGE"))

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
		if bytes.Contains(data, []byte("PRIVATE_")) {
			t.Fatal("Work content entered the diagnostic export")
		}
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			var e map[string]any
			if json.Unmarshal([]byte(line), &e) == nil {
				name, _ := e["event"].(string)
				events[name] = append(events[name], e)
			}
		}
	}
	if failures := events["chat.work.extension_failed"]; len(failures) != 2 || failures[0]["hook"] != "turn_end" || failures[1]["stage"] != "extension_load" {
		t.Fatalf("extension failures = %v", failures)
	}
	finish := events["chat.work.finish"]
	if len(finish) != 1 {
		t.Fatalf("finish = %v", finish)
	}
	for key, want := range map[string]any{
		"runId": "run", "permission": workReadOnly, "outcome": string(ErrorCanceled),
		"piTools": 2.0, "hostTools": 1.0, "completedTools": 1.0, "failedTools": 1.0,
		"cancelledTools": 1.0, "rejectedTools": 1.0, "extensionFailures": 4.0,
	} {
		if finish[0][key] != want {
			t.Fatalf("finish %s = %v, want %v (%v)", key, finish[0][key], want, finish[0])
		}
	}
}
