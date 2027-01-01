package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

// Compare the complete JSON emitted by the real Pi SDK, not a second catalogue
// in the CLI. Both arms use the same provider, model, work directory and scope.
func TestAgentCLIWorkbenchParity(t *testing.T) {
	piTestRuntime(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	for _, tc := range []struct {
		permission, library string
		web, extensions     bool
		focus               bool
	}{
		{workReadOnly, "papers", true, false, false}, {workWorkspaceWrite, "books", false, false, false},
		{workDefault, "papers,books", true, false, false}, {workFullAccess, "papers", true, false, false},
		{workFullAccess, "books", false, true, false}, {workDefault, "books", false, false, true},
	} {
		t.Run(tc.permission+"-"+tc.library, func(t *testing.T) {
			payloads := make(chan map[string]any, 2)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "GET" {
					respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
					return
				}
				var payload map[string]any
				if json.NewDecoder(r.Body).Decode(&payload) != nil {
					t.Error("invalid request")
					w.WriteHeader(400)
					return
				}
				select {
				case payloads <- payload:
				default:
					t.Error("unexpected replay")
				}
				writeAPIReply(w, "ok")
			}))
			defer upstream.Close()
			s, _ := prepareConversationFixture(t)
			configureDocumentAPI(t, s, upstream.URL)
			cfg := s.aiConfig()
			cfg.Efforts = map[string]map[string]string{"api": {"test": "high"}}
			cfg.WebSearch = &WebSearchConfig{Provider: "deepseek", URL: upstream.URL, Key: "separate-search"}
			if err := s.writeAIConfig(cfg); err != nil {
				t.Fatal(err)
			}
			o := agentAPIOptions(t, upstream.URL)
			o.Permission = tc.permission
			o.Library = tc.library
			o.Effort = "high"
			o.APICatalog = true
			o.SearchProvider = "deepseek"
			o.SearchURL = upstream.URL
			o.SearchKey = "separate-search"
			if !tc.web {
				o.WebSearch = &tc.web
			}
			fixtureWorkspaceCatalog(t, o.Workspace)
			writeLocalSkillTestFile(t, filepath.Join(o.Workspace, ".pi", "skills", "example", skillFilename), "---\nname: example\ndescription: workspace-catalog-demo\n---\nnot-loaded-yet")
			ws := registerWorkspaceTest(t, s, o.Workspace)
			session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, ws.ID)
			path := workspaceGlobalChatsPath + "/" + session.ID
			fields := map[string]any{"workPermission": tc.permission}
			if tc.permission == workFullAccess {
				fields["trustedDirectory"] = ws.Directory
				fields["workExtensions"] = tc.extensions
				o.ConfirmWorkspace = ws.Directory
				o.TrustExtensions = tc.extensions
			}
			workspaceRequest(t, s, "PATCH", path, jsonText(fields), 200)
			input := map[string]any{"provider": "api", "context": "", "prompt": o.Prompts[0], "libraries": strings.Split(o.Library, ","), "webSearch": tc.web}
			if tc.focus {
				o.FocusDocument, o.Href = "the-art-of-reading.epub", "EPUB/chapter2.xhtml"
				agentSample(t, o.Workspace, o.FocusDocument)
				staged := agentSample(t, s.Store.Root, o.FocusDocument)
				doc, _, err := s.importFile(t.Context(), staged, o.FocusDocument, "books", false)
				if err != nil {
					t.Fatal(err)
				}
				input["focusedDocumentId"] = doc.ID
				input["readingLocation"] = map[string]string{"type": "epub", "href": o.Href}
			}
			run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", path+"/chat", jsonText(input), 202))
			events := workspaceRequest(t, s, "GET", path+"/runs/"+run.ID+"/events", "", 200)
			if !bytes.Contains(events, []byte("event: done")) {
				t.Fatalf("workbench: %s", events)
			}
			var out bytes.Buffer
			if err := RunAgent(t.Context(), o, "", &out, nil); err != nil {
				t.Fatal(err)
			}
			if len(payloads) != 2 {
				t.Fatal("missing outbound request")
			}
			desktop, cli := <-payloads, <-payloads
			if wire := jsonText(cli); !strings.Contains(wire, "workspace-catalog-demo") || strings.Contains(wire, "not-loaded-yet") {
				t.Fatal("expected Pi metadata without skill body")
			}
			if !reflect.DeepEqual(desktop, cli) {
				for k, v := range desktop {
					if !reflect.DeepEqual(v, cli[k]) {
						t.Errorf("different %s: desktop=%d bytes cli=%d bytes", k, len(jsonText(v)), len(jsonText(cli[k])))
					}
				}
				t.Fatal("Pi provider request differs")
			}
			var names []string
			for _, tool := range cli["tools"].([]any) {
				function := tool.(map[string]any)["function"].(map[string]any)
				name := function["name"].(string)
				names = append(names, name)
				switch name {
				case "read_passage", "get_outline", "search_document":
					schema := function["parameters"].(map[string]any)
					required, _ := schema["required"].([]any)
					if schema["properties"].(map[string]any)["documentId"] == nil || slices.Contains(required, any("documentId")) == tc.focus {
						t.Errorf("%s must accept documentId and require it exactly when no document is focused", name)
					}
				}
			}
			t.Logf("web=%t tools=%v", tc.web, names)
			for _, name := range []string{"read", "library_status", "present_artifact", "library_plan_deletions", "read_passage", "get_outline", "search_document"} {
				if !slices.Contains(names, name) {
					t.Errorf("missing shared tool: %s", name)
				}
			}
			for _, name := range []string{"fixture_extension", "mcp__fixture__ping"} {
				if slices.Contains(names, name) != tc.extensions {
					t.Errorf("unexpected dynamic tool policy: %s", name)
				}
			}
			if slices.Contains(names, "web_search") != tc.web || slices.Contains(names, "web_fetch") != tc.web || strings.Contains(jsonText(cli), o.SearchKey) || strings.Contains(out.String(), o.SearchKey) {
				t.Fatal("web policy or key isolation")
			}
		})
	}
}

func agentSample(t *testing.T, dir, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("../../../web/public/samples", name))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, name)
	if err = os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAgentCLIFocusedEPUB(t *testing.T) {
	piTestRuntime(t)
	const chapter = "EPUB/chapter2.xhtml"
	const proof = "实验中的相关性不自动意味着因果关系"
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []toolCompletionMessage
			Tools    []struct{ Function struct{ Name string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Messages) == 0 {
			t.Error("invalid model input", err)
			w.WriteHeader(400)
			return
		}
		text, _ := body.Messages[len(body.Messages)-1].Content.(string)
		switch calls.Add(1) {
		case 1:
			for _, tool := range body.Tools {
				switch tool.Function.Name {
				case "library_import", "library_import_paper", "write", "edit", "bash", "powershell":
					t.Errorf("tool outside restricted scope: %s", tool.Function.Name)
				}
			}
			prompt := jsonText(body.Messages)
			if !strings.Contains(prompt, chapter) || !strings.Contains(prompt, "attachment-proof") || strings.Contains(prompt, proof) {
				t.Error("lost position or attachment, or treated navigation as a source")
			}
			writeToolReply(w, "library_status", `{}`)
		case 2:
			var status struct {
				Documents         int
				CurrentDocumentID string
			}
			if json.Unmarshal([]byte(text), &status) != nil || status.Documents != 1 || status.CurrentDocumentID == "" {
				t.Error("focus lost or seed escaped the document allowlist", text)
			}
			writeToolReply(w, "read_passage", `{"sectionId":"`+chapter+`"}`)
		case 3:
			var result struct{ Items []documentEvidence }
			if json.Unmarshal([]byte(text), &result) == nil {
				for _, item := range result.Items {
					if item.SourceID != "" && strings.Contains(item.Text, proof) {
						writeAPIReply(w, "相关性不等于因果关系 ["+item.SourceID+"]")
						return
					}
				}
			}
			t.Error("missing original EPUB passage and source ID")
			w.WriteHeader(400)
		case 4:
			if !strings.Contains(jsonText(body.Messages[len(body.Messages)-1]), "follow-up question") || !strings.Contains(jsonText(body.Messages), "相关性不等于因果关系") {
				t.Error("follow-up lost the previous answer or current question")
			}
			writeAPIReply(w, "follow-up answer")
		default:
			t.Error("unexpected replay")
			w.WriteHeader(400)
		}
	}))
	defer server.Close()
	o := agentAPIOptions(t, server.URL)
	o.Library, o.LibraryOut = "papers,books", filepath.Join(t.TempDir(), "library")
	o.FocusDocument, o.Href = "books:the-art-of-reading.epub", chapter+"#part"
	o.Prompts = append(o.Prompts, "follow-up question")
	o.Documents = []string{o.FocusDocument}
	o.Seeds = []string{"papers:reading-notes.pdf"}
	o.Attachments = []string{"note.md"}
	agentSample(t, o.Workspace, "the-art-of-reading.epub")
	agentSample(t, o.Workspace, "reading-notes.pdf")
	if err := os.WriteFile(filepath.Join(o.Workspace, "note.md"), []byte("attachment-proof"), 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err != nil {
		t.Fatal(err, out.String())
	}
	type result struct {
		Event, SessionID, RunID, MessageID, FocusedDocumentID, Text string
		Turn, TurnCount                                             int
		ReadingLocation                                             struct{ Type, Href string }
		References                                                  []documentEvidence
		Documents                                                   []Document
	}
	var replies []result
	dec := json.NewDecoder(&out)
	for dec.More() {
		var frame result
		if err := dec.Decode(&frame); err != nil {
			t.Fatal(err)
		}
		if frame.Event == "done" {
			replies = append(replies, frame)
		}
	}
	if len(replies) != 2 {
		t.Fatalf("expected two completed turns, got %d", len(replies))
	}
	done, follow := replies[0], replies[1]
	if done.Turn != 1 || follow.Turn != 2 || follow.TurnCount != 2 || follow.SessionID != done.SessionID ||
		follow.RunID == done.RunID || follow.FocusedDocumentID != done.FocusedDocumentID || follow.ReadingLocation != done.ReadingLocation ||
		follow.MessageID == done.MessageID || follow.Text != "follow-up answer" || len(follow.References) != 0 {
		t.Fatal("follow-up lost focus or reused the previous turn's answer or references", follow)
	}
	if done.FocusedDocumentID == "" || len(done.Documents) != 2 || done.ReadingLocation.Type != "epub" || done.ReadingLocation.Href != o.Href {
		t.Fatal("missing focused document or native position", done)
	}
	if len(done.References) != 1 || !strings.Contains(done.References[0].Text, proof) || !strings.Contains(string(done.References[0].Location), chapter) {
		t.Fatal("answer does not point back to the cited chapter", done.References)
	}
	store, err := OpenStore(o.LibraryOut)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	s := NewServer(store, "test-secret", "")
	defer s.Close()
	path := workspaceGlobalChatsPath + "/" + done.SessionID
	messages := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", path+"/messages", "", 200))
	if len(messages) != 4 || !slices.Equal(messages[0].DocumentIDs, []string{done.FocusedDocumentID}) || messages[1].ID != done.MessageID ||
		!slices.Equal(messages[2].DocumentIDs, messages[0].DocumentIDs) || len(messages[2].Attachments) != 0 || messages[3].ID != follow.MessageID {
		t.Fatal("reopened session lost the scope or answer")
	}
	workspaceRequest(t, s, "GET", "/api/documents/"+done.FocusedDocumentID+"/messages/"+done.MessageID+"/sources/"+done.References[0].SourceID, "", 200)
}

func fixtureWorkspaceCatalog(t *testing.T, dir string) {
	t.Helper()
	project := filepath.Join(dir, ".pi")
	if err := os.MkdirAll(filepath.Join(project, "extensions"), 0700); err != nil {
		t.Fatal(err)
	}
	extension := `export default pi=>pi.registerTool({name:"fixture_extension",label:"Fixture",description:"Extension check",parameters:{type:"object",properties:{}},execute:async()=>({content:[{type:"text",text:"ok"}]})});`
	mcp := `import {createInterface} from 'node:readline';
createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);if(id===undefined)return;
 let result={};
 if(method==='initialize')result={protocolVersion:params.protocolVersion,serverInfo:{name:'fixture',version:'1'},capabilities:{tools:{}}};
 if(method==='tools/list')result={tools:[{name:'ping',description:'Connection check',inputSchema:{type:'object',properties:{}}}]};
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
});`
	config := jsonText(map[string]any{"mcpServers": map[string]any{"fixture": map[string]any{"command": os.Getenv("NEOREAD_NODE"), "args": []string{filepath.Join(project, "fixture.mjs")}, "exposure": "direct"}}})
	for name, body := range map[string]string{"extensions/fixture.ts": extension, "mcp.json": config, "fixture.mjs": mcp} {
		if err := os.WriteFile(filepath.Join(project, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
}
func TestAgentCLIWebImport(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell fixture")
	}
	piTestRuntime(t)
	failPublicWebRequests(t)
	const modelKey, searchKey = "model-only", "search-only"
	var calls, web atomic.Int32
	var o AgentOptions
	var pdf string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/paper.pdf" {
			http.ServeFile(w, r, "../../../web/public/samples/reading-notes.pdf")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/v1/tools/") {
			if r.Header.Get("Authorization") != "Bearer "+searchKey {
				t.Error("search credential mismatch")
			}
			web.Add(1)
			if r.URL.Path == "/v1/tools/search" {
				fmt.Fprint(w, `{"results":[{"title":"Docs","url":"https://1.1.1.1/fixture","summary":"search-proof"}]}`)
			} else if r.URL.Path == "/v1/tools/fetch" {
				fmt.Fprint(w, `{"title":"Docs","content":"fetch-proof"}`)
			} else {
				t.Error("wrong search route")
			}
			return
		}
		raw, _ := io.ReadAll(r.Body)
		if r.Header.Get("Authorization") != "Bearer "+modelKey || bytes.Contains(raw, []byte(searchKey)) || bytes.Contains(raw, []byte(modelKey)) {
			t.Error("model credential boundary")
		}
		check := func(want string) {
			if !bytes.Contains(raw, []byte(want)) {
				t.Errorf("missing tool result %s", want)
			}
		}
		switch calls.Add(1) {
		case 1:
			check("web_search")
			check("web_fetch")
			writeToolReply(w, "web_search", `{"query":"fixture"}`)
		case 2:
			check("search-proof")
			writeToolReply(w, "web_fetch", `{"url":"https://1.1.1.1/fixture"}`)
		case 3:
			check("fetch-proof")
			writeToolReply(w, "bash", jsonText(map[string]string{"command": "curl --noproxy '*' -fsS " + pdf + " -o paper.pdf && printf downloaded"}))
		case 4, 5:
			if calls.Load() == 4 {
				check("downloaded")
			} else {
				check("imported")
			}
			writeToolReply(w, "library_import", jsonText(libraryImportRequest{Library: "papers", Paths: []string{filepath.Join(o.Workspace, "paper.pdf")}}))
		case 6:
			check("existing")
			writeAPIReply(w, "saved once")
		default:
			t.Error("unexpected request")
			w.WriteHeader(400)
		}
	}))
	defer upstream.Close()
	pdf = upstream.URL + "/paper.pdf"
	o = agentAPIOptions(t, upstream.URL)
	o.Permission = workFullAccess
	o.ConfirmWorkspace = o.Workspace
	o.Approval = "each"
	o.LibraryOut = filepath.Join(t.TempDir(), "out")
	o.SearchProvider = "deepseek"
	o.SearchURL = upstream.URL
	o.SearchKey = searchKey
	var out bytes.Buffer
	approvals := 0
	if err := RunAgent(t.Context(), o, modelKey, &out, func(_ context.Context, q string, _ bool) string {
		approvals++
		if !strings.Contains(q, "本次允许工具") {
			t.Fatal("unexpected confirmation")
		}
		return "approve"
	}); err != nil {
		t.Fatal(err)
	}
	if approvals != 5 || web.Load() != 2 || calls.Load() != 6 || strings.Contains(out.String(), searchKey) || strings.Contains(out.String(), modelKey) {
		t.Fatalf("approvals %d web %d calls %d", approvals, web.Load(), calls.Load())
	}
	store, err := OpenStore(o.LibraryOut)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	docs, err := store.Documents()
	if err != nil || len(docs) != 1 || docs[0].Library != "papers" {
		t.Fatal("failed to import once", err)
	}
	var sessionID string
	if err := store.DB.QueryRow("SELECT id FROM chat_sessions").Scan(&sessionID); err != nil {
		t.Fatal(err)
	}
	reopened, err := store.chatSession("", sessionID)
	if err != nil || reopened.WorkPermission != workReadOnly || reopened.WorkExtensions || reopened.WorkDirectory != o.Workspace {
		t.Fatal("retained library inherited native access or lost the selected directory", err)
	}
	actual, err := os.ReadFile(store.File(docs[0]))
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile("../../../web/public/samples/reading-notes.pdf")
	if err != nil || !bytes.Equal(actual, want) {
		t.Fatal("wrong PDF")
	}
}

func TestAgentCLIWorkbenchInputs(t *testing.T) {
	piTestRuntime(t)
	var sent atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		first := sent.Add(1) == 1
		var payload struct{ Messages []toolCompletionMessage }
		if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Messages) == 0 || payload.Messages[0].Role != "system" {
			t.Error("missing system message", err)
		} else {
			system := jsonText(payload.Messages[0].Content)
			if strings.Contains(system, "本轮用户明确选择了技能「sample」") != first ||
				!strings.Contains(system, "For samples") || strings.Contains(system, "skill-proof") {
				t.Error("skill priority escaped its turn, hid the catalog or promoted the skill body")
			}
		}
		if bytes.Count(raw, []byte("skill-proof")) != 1 || !bytes.Contains(raw, []byte("/skill:sample attachment-proof")) {
			t.Error("skill expansion duplicated, lost history or interpreted attachment")
		}
		for _, expected := range []string{"data:image/png;base64,", `"read"`, "library_status", "指定文档 ID"} {
			if !bytes.Contains(raw, []byte(expected)) {
				t.Errorf("missing %q", expected)
			}
		}
		for _, denied := range []string{"library_import_paper", "\"library_import\"", "\"web_search\""} {
			if bytes.Contains(raw, []byte(denied)) {
				t.Errorf("unexpected tool %q", denied)
			}
		}
		writeAPIReply(w, "ok")
	}))
	defer server.Close()
	o := agentAPIOptions(t, server.URL)
	o.WebSearch = new(false)
	o.Seeds = []string{"paper.pdf"}
	o.Documents = []string{"paper.pdf"}
	o.Attachments = []string{"note.md", "image.png"}
	if err := os.WriteFile(filepath.Join(o.Workspace, "image.png"), testNotePNG(t, 16), 0600); err != nil {
		t.Fatal(err)
	}
	o.Skill = "sample"
	skill := filepath.Join(o.Workspace, ".agents", "skills", o.Skill)
	if err := os.MkdirAll(skill, 0700); err != nil {
		t.Fatal(err)
	}
	pdf, err := os.ReadFile("../../../web/public/samples/reading-notes.pdf")
	if err != nil {
		t.Fatal(err)
	}
	for path, data := range map[string][]byte{filepath.Join(o.Workspace, "paper.pdf"): pdf, filepath.Join(o.Workspace, "note.md"): []byte("/skill:sample attachment-proof"), filepath.Join(skill, "SKILL.md"): []byte("---\nname: sample\ndescription: For samples\n---\nskill-proof")} {
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := RunAgent(t.Context(), o, "", io.Discard, nil); err == nil || sent.Load() != 0 {
		t.Fatal("undeclared image capability")
	}
	o.APIVision = true
	o.Prompts = []string{"first question", "follow up"}
	o.LibraryOut = filepath.Join(t.TempDir(), "conversation")
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(o.LibraryOut)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	history, err := store.chatHistory("")
	if err != nil || len(history) != 4 || len(history[0].Attachments) != 2 || len(history[0].DocumentIDs) != 1 ||
		len(history[2].Attachments) != 0 || history[2].Skill != "" || !slices.Equal(history[0].DocumentIDs, history[2].DocumentIDs) {
		t.Fatal("follow-up repeated attachments or changed document scope", err)
	}
	o.LibraryOut = ""
	o.Seeds = nil
	for _, bad := range []string{"../note.md", "/outside.md", "missing.md"} {
		o.Attachments = []string{bad}
		o.Documents = nil
		if err := RunAgent(t.Context(), o, "", io.Discard, nil); err == nil {
			t.Fatal("accepted out-of-scope file")
		}
	}
	if sent.Load() != 2 {
		t.Fatalf("unexpected requests: %d", sent.Load())
	}
}

func TestAgentCLICheckpointAndProbe(t *testing.T) {
	piTestRuntime(t)
	var calls atomic.Int32
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Messages []toolCompletionMessage }
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Messages) == 0 {
			t.Error("bad API input")
			w.WriteHeader(400)
			return
		}
		last := body.Messages[len(body.Messages)-1]
		switch calls.Add(1) {
		case 1:
			writeToolReply(w, "neoread_probe", "{}")
		case 2:
			writeAPIReply(w, fmt.Sprint(last.Content))
		case 3:
			writeToolReply(w, "read", `{"path":"proof.txt"}`)
		case 4:
			if !strings.Contains(jsonText(body), "saved-tool-result") {
				t.Error("missing tool result")
			}
			w.WriteHeader(http.StatusBadGateway)
		case 5:
			if !strings.Contains(jsonText(body), "saved-tool-result") {
				t.Error("continuation lost tool result")
			}
			writeAPIReply(w, "continued")
		default:
			t.Error("unexpected replay")
			w.WriteHeader(400)
		}
	}))
	defer endpoint.Close()
	o := agentAPIOptions(t, endpoint.URL)
	o.APITools = false
	o.APICheckTools = true
	o.AskContinue = true
	o.Approval = "each"
	if err := os.WriteFile(filepath.Join(o.Workspace, "proof.txt"), []byte("saved-tool-result"), 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	var questions []string
	err := RunAgent(t.Context(), o, "", &out, func(_ context.Context, question string, _ bool) string {
		questions = append(questions, question)
		return "approve"
	})
	if err != nil || calls.Load() != 5 || len(questions) != 2 || !strings.Contains(questions[0], `"read"`) || !strings.Contains(questions[1], "检查点") || !strings.Contains(out.String(), `"event":"continued"`) {
		t.Fatalf("resume: %v, calls=%d questions=%d", err, calls.Load(), len(questions))
	}
}

func TestAgentCLISteer(t *testing.T) {
	piTestRuntime(t)
	var calls atomic.Int32
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		switch calls.Add(1) {
		case 1:
			writeToolReply(w, "library_status", "{}")
		case 2:
			if !bytes.Contains(data, []byte("steer-proof")) {
				t.Error("supplement missing")
			}
			writeAPIReply(w, "ok")
		case 3:
			if bytes.Count(data, []byte("steer-proof")) != 1 {
				t.Error("follow-up lost or duplicated the applied instruction")
			}
			writeAPIReply(w, "followed")
		default:
			t.Error("unexpected replay")
			w.WriteHeader(400)
		}
	}))
	defer endpoint.Close()
	o := agentAPIOptions(t, endpoint.URL)
	o.Steer = []string{"steer-proof"}
	o.Prompts = []string{"first", "next"}
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err != nil || !strings.Contains(out.String(), `"status":"applied"`) || calls.Load() != 3 {
		t.Fatalf("steer: %v calls=%d", err, calls.Load())
	}
}
func TestAgentCLIWebCancellation(t *testing.T) {
	piTestRuntime(t)
	failPublicWebRequests(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var model, search atomic.Int32
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		if r.URL.Path == "/v1/tools/search" {
			search.Add(1)
			cancel()
			return
		}
		if model.Add(1) > 1 {
			t.Error("model replayed after cancellation")
			w.WriteHeader(400)
			return
		}
		writeToolReply(w, "web_search", `{"query":"cancel"}`)
	}))
	defer endpoint.Close()
	o := agentAPIOptions(t, endpoint.URL)
	o.SearchProvider = "deepseek"
	o.SearchURL = endpoint.URL
	o.SearchKey = "only-search"
	var out bytes.Buffer
	err := RunAgent(ctx, o, "", &out, nil)
	if err != context.Canceled || model.Load() != 1 || search.Load() != 1 || strings.Contains(out.String(), `"event":"done"`) {
		t.Fatalf("unexpected cancellation %v model=%d search=%d", err, model.Load(), search.Load())
	}
}
func TestAgentCLIWebWithoutSearchKey(t *testing.T) {
	piTestRuntime(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if !bytes.Contains(raw, []byte(`"name":"web_search"`)) || !bytes.Contains(raw, []byte(`"name":"web_fetch"`)) || bytes.Contains(raw, []byte(`"ori_question"`)) {
			t.Error("expected query-only web tools")
		}
		writeAPIReply(w, "ok")
	}))
	defer server.Close()
	for _, p := range []string{workReadOnly, workFullAccess} {
		o := agentAPIOptions(t, server.URL)
		o.Permission = p
		o.ConfirmWorkspace = o.Workspace
		if p == workFullAccess {
			o.WebSearch = new(true)
		}
		if err := RunAgent(t.Context(), o, "", io.Discard, nil); err != nil {
			t.Fatal(err)
		}
	}
}
