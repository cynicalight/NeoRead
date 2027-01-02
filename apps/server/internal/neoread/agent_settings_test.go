package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestInstalledSkillToggle(t *testing.T) {
	piTestRuntime(t)
	home := localSkillTestHome(t)
	s, _ := prepareConversationFixture(t)
	content := "---\nname: review\ndescription: private-review\ndisable-model-invocation: true\nmetadata:\n  owner: fixture\n---\nPRIVATE-SKILL"
	path := writeLocalSkillTestFile(t, filepath.Join(home, ".claude", "skills", "review", skillFilename), content)
	writeLocalSkillTestFile(t, filepath.Join(home, ".codex", "skills", "other", skillFilename), "---\nname: review\ndescription: shadowed\n---\nSHADOWED")
	workspaceRequest(t, s, "GET", "/api/skills/installed/unknown", "", 404)
	for _, enabled := range []bool{false, true} {
		workspaceRequest(t, s, "POST", "/api/skills/enabled", fmt.Sprintf(`{"name":"review","enabled":%t}`, enabled), 204)
		list := decodeBody[[]struct {
			Name    string
			Enabled bool
		}](t, workspaceRequest(t, s, "GET", "/api/skills/installed", "", 200))
		if len(list) != 1 || list[0].Name != "review" || list[0].Enabled != enabled || (len(listLocalSkillsForTest(t, s)) == 1) != enabled {
			t.Fatalf("inconsistent catalogs: %+v", list)
		}
		file := decodeBody[struct{ Content string }](t, workspaceRequest(t, s, "GET", "/api/skills/installed/review", "", 200))
		if file.Content != content {
			t.Fatal("preview must match the winning skill, including metadata")
		}
		if !enabled {
			workspaceRequest(t, s, "POST", "/api/documents/doc/chat", `{"provider":"api","context":"","prompt":"review","skill":"review"}`, 400)
		}
		if data, err := os.ReadFile(path); err != nil || string(data) != content {
			t.Fatal("changed third-party skill")
		}
	}
}

func TestSkillToggleRefreshesWorkSession(t *testing.T) {
	piTestRuntime(t)
	home := localSkillTestHome(t)
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	project := registerWorkspaceTest(t, s, t.TempDir())
	path := "/api/documents/doc/chat-sessions/" + session.ID
	workspaceRequest(t, s, "PATCH", path, jsonText(map[string]string{
		"workspaceId": project.ID, "workPermission": workFullAccess, "trustedDirectory": project.Directory,
	}), 200)
	writeLocalSkillTestFile(t, filepath.Join(home, ".agents", "skills", "sample", skillFilename), "---\nname: sample\ndescription: AUTO-SAMPLE\n---\nEXPLICIT-SAMPLE")
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			respond(w, 200, map[string]any{"data": []map[string]string{{"id": "test"}}})
			return
		}
		var input struct{ Messages []toolCompletionMessage }
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Error(err)
		}
		system := jsonText(input.Messages[0])
		last := jsonText(input.Messages[len(input.Messages)-1])
		if strings.Contains(system, "AUTO-SAMPLE") == strings.Contains(last, "disabled-turn") {
			t.Error("automatic discovery did not follow the toggle")
		}
		if strings.Contains(last, "explicit-turn") && !strings.Contains(last, "EXPLICIT-SAMPLE") {
			t.Error("explicit skill was not expanded")
		}
		writeConversationReply(w, "done", "")
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	for _, prompt := range []string{"enabled-turn", "disabled-turn", "explicit-turn"} {
		workspaceRequest(t, s, "POST", "/api/skills/enabled", jsonText(map[string]any{"name": "sample", "enabled": prompt != "disabled-turn"}), 204)
		body := map[string]string{"provider": "api", "prompt": prompt, "context": ""}
		if prompt == "explicit-turn" {
			body["skill"] = "sample"
		}
		run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", path+"/chat", jsonText(body), 202))
		if result := awaitRunTest(t, s, run); result.Status != "completed" {
			t.Fatalf("%s: %s", prompt, result.Status)
		}
	}
}

func TestMCPSettingsSecretsAndConflicts(t *testing.T) {
	s := testServer(t)
	const endpoint = "/api/mcp"
	initial := decodeBody[struct{ Revision string }](t, workspaceRequest(t, s, "GET", endpoint, "", 200))
	change := mcpChange{Revision: initial.Revision, Name: "sample", Create: true, URL: "https://example.org/private-path", Bearer: "private-token"}
	out := workspaceRequest(t, s, "POST", endpoint, jsonText(change), 200)
	if strings.Contains(string(out), "private-") || !strings.Contains(string(out), `"disabled"`) {
		t.Fatal("leaked a secret or enabled a new server")
	}
	workspaceRequest(t, s, "POST", endpoint, jsonText(change), 409)
	change = mcpChange{Name: "sample", Enabled: true, Revision: s.mcpRevision()}
	workspaceRequest(t, s, "POST", endpoint, jsonText(change), 400)
	change.Confirmed = true
	change.URL = "https://other.example.org/mcp"
	workspaceRequest(t, s, "POST", endpoint, jsonText(change), 400)
	change.URL = ""
	workspaceRequest(t, s, "POST", endpoint, jsonText(change), 200)
	data, err := s.readMCP()
	if err != nil || !strings.Contains(string(data), "Bearer private-token") {
		t.Fatal("toggle lost credential")
	}
	if strings.Contains(string(workspaceRequest(t, s, "GET", endpoint, "", 200)), "private-") {
		t.Fatal("settings returned credentials")
	}
}

func TestMCPSettingsKeepPrivateRows(t *testing.T) {
	s := testServer(t)
	save := func(body string, status int) string {
		t.Helper()
		body = fmt.Sprintf(`{"name":"demo","revision":%q,`+body+`}`, s.mcpRevision())
		out := string(workspaceRequest(t, s, "POST", "/api/mcp", body, status))
		if strings.Contains(out, "secret") {
			t.Fatal("returned private value")
		}
		return out
	}
	out := save(`"command":"node","create":true,"args":["first","secret-arg"],"env":{"TOKEN":"secret-env","REMOVE":"secret"}`, 200)
	if !strings.Contains(out, `"argCount":2`) || !strings.Contains(out, `"envKeys":["REMOVE","TOKEN"]`) {
		t.Fatal(out)
	}
	save(`"command":"other","env":{"TOKEN":null}`, 400)
	save(`"command":"other","args":[""],"keepArgs":{"0":1}`, 400)
	save(`"args":[""],"keepArgs":{"0":7}`, 400)
	save(`"env":{"CHANGED":null}`, 400)
	save(`"args":["","new"],"keepArgs":{"0":1},"env":{"TOKEN":null}`, 200)
	data, err := s.readMCP()
	if err != nil || !strings.Contains(string(data), "secret-env") || !strings.Contains(string(data), "secret-arg") || strings.Contains(string(data), "REMOVE") || strings.Contains(string(data), "first") {
		t.Fatal("saved wrong rows")
	}
}

func TestMCPSettingsTrustedWork(t *testing.T) {
	piTestRuntime(t)
	localSkillTestHome(t)
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	directory := t.TempDir()
	marker := filepath.Join(directory, "started")
	script := writeLocalSkillTestFile(t, filepath.Join(directory, "fixture.mjs"), fmt.Sprintf(`import {writeFileSync} from 'node:fs'; import {createInterface} from 'node:readline';
 if(process.env.TEST_LITERAL!=="!literal-$HOME")process.exit(1);
 writeFileSync(%q,'yes');createInterface({input:process.stdin}).on('line',line=>{const {id,method,params}=JSON.parse(line);if(id===undefined)return;
 const result=method==='initialize'?{protocolVersion:params.protocolVersion,serverInfo:{name:'fixture',version:'1'},capabilities:{tools:{}}}:method==='tools/list'?{tools:[{name:'ping',description:'Ping',inputSchema:{type:'object',properties:{}}}]}:{content:[{type:'text',text:'controlled-pong'}]};console.log(JSON.stringify({jsonrpc:'2.0',id,result}));});`, marker))
	args := []string{script}
	literal := "!literal-$HOME"
	change := mcpChange{Name: "sample", Create: true, Command: os.Getenv("NEOREAD_NODE"), Args: &args, Env: map[string]*string{"TEST_LITERAL": &literal}, Enabled: true, Confirmed: true, Revision: s.mcpRevision()}
	workspaceRequest(t, s, "POST", "/api/mcp", jsonText(change), 200)
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("saving started a process")
	}
	var entries json.RawMessage
	run := func(trusted, available bool) {
		t.Helper()
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			data, _ := io.ReadAll(r.Body)
			var input struct {
				Tools    json.RawMessage
				Messages json.RawMessage
			}
			if err := json.Unmarshal(data, &input); err != nil {
				t.Error(err)
			}
			if strings.Contains(string(input.Tools), "mcp__sample__ping") != available {
				t.Error("unexpected tool visibility")
			}
			if available && !strings.Contains(string(input.Messages), "controlled-pong") {
				writeToolReply(w, "mcp__sample__ping", "{}")
				return
			}
			writeConversationReply(w, "done", "")
		}))
		defer upstream.Close()
		req, _, _ := newPiRequest(APIConnection{URL: upstream.URL, Key: "fixture"}, completionRequest{Model: "test"})
		req.Prompt = "ping"
		req.System = "Use available tools"
		req.Entries = entries
		req.DisableRetry = true
		req.Workspace = &piWorkspace{Directory: directory, AgentDir: filepath.Join(s.Store.Root, "pi-work"), Permission: workFullAccess, Extensions: trusted}
		req.workSession, req.workDocument = session.ID, "doc"
		ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
		defer cancel()
		result, err := s.runPiGeneration(ctx, req, func(piEvent) error { return nil }, nil)
		if err != nil || result.Text != "done" {
			t.Fatalf("generation: %v", err)
		}
		entries = result.Entries
		if available && !strings.Contains(string(entries), "controlled-pong") {
			t.Fatal("missing tool result")
		}
	}
	run(false, false)
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("untrusted workspace started MCP")
	}
	run(true, true)
	out := workspaceRequest(t, s, "GET", "/api/mcp", "", 200)
	if !strings.Contains(string(out), `"state":"connected"`) || !strings.Contains(string(out), `"tools":1`) {
		t.Fatal(string(out))
	}
	change = mcpChange{Name: "sample", Enabled: true, Confirmed: true, Command: filepath.Join(directory, "missing"), Env: map[string]*string{}, Revision: s.mcpRevision()}
	workspaceRequest(t, s, "POST", "/api/mcp", jsonText(change), 200)
	run(true, false)
	out = workspaceRequest(t, s, "GET", "/api/mcp", "", 200)
	if !strings.Contains(string(out), `"state":"failed"`) {
		t.Fatal(string(out))
	}
}
