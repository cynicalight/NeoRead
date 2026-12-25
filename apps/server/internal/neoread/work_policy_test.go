package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
)

func policyWorkspace(t *testing.T) *piWorkspace {
	t.Helper()
	root, err := resolveChatWorkDirectory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &piWorkspace{Directory: root, Permission: workDefault}
}

func TestWorkPolicyActions(t *testing.T) {
	w := policyWorkspace(t)
	outside := policyWorkspace(t)
	local := filepath.Join(w.Directory, "notes.pdf")
	remote := filepath.Join(outside.Directory, "notes.pdf")
	for _, path := range []string{
		local, remote,
		filepath.Join(w.Directory, "credentials.json"),
		filepath.Join(w.Directory, "secrets.json"),
		filepath.Join(w.Directory, "id_rsa"),
	} {
		if err := os.WriteFile(path, []byte(strings.Repeat("long line\n", 15000)+"unique “text”\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		name, args string
		automatic  bool
	}{
		{"read", `{"path":"notes.pdf"}`, true},
		{"read", `{"path":"credentials.json"}`, true},
		{"read", `{"path":"secrets.json"}`, true},
		{"read", `{"path":"id_rsa"}`, true},
		{"write", `{"path":"credentials.json","content":"replace"}`, false},
		{"edit", `{"path":"secrets.json","edits":[{"oldText":"unique “text”","newText":"replacement"}]}`, true},
		{"read", `{"path":` + jsonText(remote) + `,"Path":"notes.pdf"}`, false},
		{"ls", `{}`, true},
		{"find", `{"pattern":"**/*.pdf"}`, true},
		{"find", `{"pattern":"../*.pdf"}`, false},
		{"grep", `{"pattern":"notes","path":"."}`, true},
		{"grep", `{"pattern":"token","glob":"**/.env"}`, true},
		{"grep", `{"path":".","pattern":"token"}`, true},
		{"grep", `{"pattern":"token","glob":"../*.json"}`, false},
		{"find", `{"pattern":"**/*.pem"}`, true},
		{"write", `{"path":"new/subdir/notes.csv","content":"new"}`, true},
		{"write", `{"path":"notes.pdf","content":"new"}`, false},
		{"write", `{"path":"../outside.txt","content":"new"}`, false},
		{"write", `{"path":"@~/secret","content":"new"}`, false},
		{"write", `{"path":"file:///tmp/unexpected","content":"new"}`, false},
		{"write", `{"path":".pi/extensions/run.ts","content":"new"}`, true},
		{"write", `{"path":".git/hooks/pre-commit","content":"new"}`, true},
		{"write", `{"path":"AGENTS.md","content":"new"}`, true},
		{"write", `{"path":".env.local","content":"new"}`, true},
		{"edit", `{"path":"notes.pdf","edits":[{"oldText":"unique “text”","newText":"replacement"}]}`, true},
		{"edit", `{"path":"notes.pdf","edits":[{"oldText":"unique \"text\"","newText":"replacement"}]}`, false},
		{"edit", `{"path":"notes.pdf","edits":[{"oldText":"long line","newText":"replacement"}]}`, false},
		{"bash", `{"command":"pwd"}`, true},
		{"bash", `{"command":"ls -la"}`, true},
		{"powershell", `{"command":"Get-Location"}`, true},
		{"bash", `{"command":"ls; rm a","Command":"pwd"}`, false},
		{"bash", `{"command":"pwd\npython analyze.py"}`, false},
		{"bash", `{"command":"ls $(touch surprise)"}`, false},
		{"powershell", `{"command":"Get-Location | Out-File a"}`, false},
		{"codemode", `{"code":"run()"}`, false},
		{"library_import", jsonText(libraryImportRequest{Paths: []string{local}}), true},
		{"library_import", jsonText(libraryImportRequest{Paths: []string{local, remote}}), false},
		{"library_import_paper", `{"ref":"paper"}`, true},
		{"library_plan_deletions", `{}`, true},
		{"present_artifact", `{}`, true},
		{"web_search", `{}`, true},
		{"read_pdf_pages", `{}`, true},
		{"library_other", `{}`, false},
		{"mcp__example__read", `{}`, false},
	} {
		action := classifyWorkTool(w, piEvent{Name: tc.name, Args: json.RawMessage(tc.args)})
		if (action.reason == "") != tc.automatic {
			t.Errorf("%s %s: reason = %q, want automatic = %v", tc.name, tc.args, action.reason, tc.automatic)
		}
	}
}

func TestWorkPolicySymlinkTargets(t *testing.T) {
	w := policyWorkspace(t)
	outside := policyWorkspace(t)
	if err := os.Symlink(outside.Directory, filepath.Join(w.Directory, "link")); err != nil {
		t.Skip(err)
	}
	if err := os.Symlink(filepath.Join(outside.Directory, "new"), filepath.Join(w.Directory, "dangling")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(w.Directory, ".pi"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".pi", filepath.Join(w.Directory, "config")); err != nil {
		t.Fatal(err)
	}
	local := piEvent{Name: "write", Args: json.RawMessage(`{"path":"config/extensions/run.ts","content":"new"}`)}
	if action := classifyWorkTool(w, local); action.reason != "" {
		t.Errorf("workspace link to a hidden directory required approval: %s", action.reason)
	}
	for _, path := range []string{"link/new/notes.txt", "link/.env", "dangling"} {
		e := piEvent{Name: "write", Args: json.RawMessage(jsonText(map[string]string{"path": path, "content": "new"}))}
		if action := classifyWorkTool(w, e); action.reason == "" || action.file != nil {
			t.Errorf("%s: authorized an external or unresolved link target", path)
		}
	}
}

func TestWorkPolicyGrantScope(t *testing.T) {
	w := policyWorkspace(t)
	file := filepath.Join(w.Directory, "notes.txt")
	if err := os.WriteFile(file, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	s := &Server{}
	e := piEvent{Name: "write", Args: json.RawMessage(`{"path":"notes.txt","content":"one"}`)}
	action := classifyWorkTool(w, e)
	grants := s.workGrants.session("a", "doc")
	grants.remember(action.key, action.file)
	allowed := func(session string, a workAction) bool {
		return s.workGrants.session(session, "doc").allows(a.key, a.file)
	}
	if !allowed("a", action) || allowed("b", action) {
		t.Fatal("authorization crossed sessions or was lost")
	}
	other := e
	other.Args = json.RawMessage(`{"path":"notes.txt","content":"two"}`)
	if allowed("a", classifyWorkTool(w, other)) {
		t.Fatal("a different overwrite reused the grant")
	}
	if err := os.Rename(file, file+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	if allowed("a", classifyWorkTool(w, e)) {
		t.Fatal("a different file reused the grant")
	}
	s.clearWorkGrants("a")
	grants.remember(action.key, action.file)
	if allowed("a", action) {
		t.Fatal("late resolution restored a revoked grant")
	}
	s.workGrants.session("b", "doc").remember(action.key, action.file)
	s.workGrants.session("c", "other").remember(action.key, action.file)
	s.clearDocumentWorkGrants("doc")
	if allowed("b", action) || !s.workGrants.session("c", "other").allows(action.key, action.file) {
		t.Fatal("document revocation crossed scope or retained stale grants")
	}
}

func TestRememberScriptRequiresIdenticalBytesAndCommand(t *testing.T) {
	w := policyWorkspace(t)
	file := filepath.Join(w.Directory, "analysis.py")
	check := func(command string) workAction {
		return classifyWorkTool(w, piEvent{Name: "bash", Args: json.RawMessage(jsonText(map[string]string{"command": command}))})
	}
	write := func(text string) {
		if err := os.WriteFile(file, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const command = "python3 -I analysis.py"
	write("print(1)")
	original := check(command)
	if original.script != "print(1)" || original.file == nil || original.reason == "" {
		t.Fatal(original)
	}
	grants := new(workGrants).session("session", "")
	grants.remember(original.key, original.file)
	same := check(command)
	if !grants.allows(same.key, same.file) {
		t.Fatal("identical invocation lost grant")
	}
	for _, other := range []string{command + " && pwd", command + " output", "python3 -I ../analysis.py"} {
		if a := check(other); a.file != nil || a.reason == "" {
			t.Fatal("broad script grant", other)
		}
	}
	write("print(2)")
	changed := check(command)
	if changed.script != "print(2)" || grants.allows(changed.key, changed.file) {
		t.Fatal("grant survived edited script")
	}
}

func TestWorkApprovalLifecycle(t *testing.T) {
	workspace := policyWorkspace(t)
	if err := os.WriteFile(filepath.Join(workspace.Directory, "a"), []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, policy, decision, outcome string
		remember                        bool
	}{
		{"write", "", "session", "approve", true},
		{"bash", "", "approve", "approve", false},
		{"read_passage", "each", "deny", "deny", false},
		{"read_passage", "each", "cancel", "cancel", false},
		{"bash", "", "expire", "timeout", false},
		{"bash", "", "stop", "cancel", false},
	} {
		t.Run(tc.decision, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				run := &chatRun{ctx: ctx, cancel: cancel, changed: make(chan struct{}), record: chatRunRecord{ChatRun: ChatRun{ID: "turn", SessionID: "chat"}}}
				s := &Server{chatRuns: map[string]*chatRun{"chat": run}}
				w := workspace
				if tc.policy == "each" {
					w = nil
				}
				e := piEvent{Name: tc.name, Args: json.RawMessage(`{"path":"a","content":"new","command":"python analyze.py"}`)}
				var outcome string
				var err error
				done := make(chan struct{})
				go func() {
					outcome, err = s.authorizeWorkTool(ctx, run, w, tc.policy, e)
					close(done)
				}()
				synctest.Wait()
				if len(run.events) != 1 || run.events[0].Event != "approval" {
					t.Fatal("approval was not requested")
				}
				var a struct {
					ID, Name, Reason string
					CanRemember      bool
				}
				if json.Unmarshal(run.events[0].Data, &a) != nil || a.ID == "" || a.Name != tc.name || a.Reason == "" || a.CanRemember != tc.remember {
					t.Fatalf("invalid approval: %+v", a)
				}
				post := func(decision string, status int) {
					t.Helper()
					r := httptest.NewRequest("POST", "/", strings.NewReader(`{"decision":"`+decision+`"}`))
					r.SetPathValue("session", "chat")
					r.SetPathValue("run", "turn")
					r.SetPathValue("approval", a.ID)
					out := httptest.NewRecorder()
					s.resolveApproval(out, r)
					if out.Code != status {
						t.Fatalf("%s: got %d, want %d", decision, out.Code, status)
					}
				}
				if !tc.remember {
					post("session", 400)
				}
				endDecision := tc.decision
				switch tc.decision {
				case "stop":
					cancel()
					endDecision = "cancel"
				case "expire":
					<-done // synctest advances to the exact approval deadline
					endDecision = "timeout"
				default:
					post(tc.decision, 200)
				}
				post("approve", 409)
				synctest.Wait()
				cancelled := tc.decision == "stop" || tc.decision == "cancel"
				if outcome != tc.outcome || (cancelled && !errors.Is(err, context.Canceled)) || (!cancelled && err != nil) || run.stoppedByUser != (tc.decision == "cancel") {
					t.Fatalf("decision = %q, err = %v", outcome, err)
				}
				if len(run.approvals) != 0 || len(run.events) != 2 || run.events[1].Event != "approval_end" {
					t.Fatal("pending approval not resolved exactly once")
				}
				var end struct{ ID, Decision string }
				if json.Unmarshal(run.events[1].Data, &end) != nil || end.ID != a.ID || end.Decision != endDecision {
					t.Fatalf("wrong end event: %+v", end)
				}
				if tc.remember {
					if next, err := s.authorizeWorkTool(ctx, run, w, tc.policy, e); err != nil || next != "approve" || len(run.events) != 2 {
						t.Fatal("identical call required another approval")
					}
				}
			})
		})
	}
}
