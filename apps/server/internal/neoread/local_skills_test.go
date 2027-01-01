package neoread

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"neoread.local/server/internal/diagnostics"
)

func localSkillTestHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	return home
}

func writeLocalSkillTestFile(t *testing.T, path, contents string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func listLocalSkillsForTest(t *testing.T, s *Server) []skillMetadata {
	t.Helper()
	out := request(t, s, "GET", "/api/skills", nil)
	var skills []skillMetadata
	if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &skills) != nil || skills == nil {
		t.Fatalf("unexpected skill list: %d %s", out.Code, out.Body.String())
	}
	return skills
}

func TestLocalSkillsWorkspace(t *testing.T) {
	piTestRuntime(t)
	localSkillTestHome(t)
	s := testServer(t)
	ws := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, ws.ID)
	writeLocalSkillTestFile(t, filepath.Join(ws.Directory, ".pi", "skills", "reader-help", skillFilename), "---\nname: reader-help\ndescription: >-\n  Read the outline\n  and explain it.\n---\nPRIVATE")
	writeLocalSkillTestFile(t, filepath.Join(ws.Directory, ".pi", "skills", "invalid", skillFilename), "---\nname: ../outside\ndescription: invalid\n---\nPRIVATE")
	marker := filepath.Join(ws.Directory, "executed")
	writeLocalSkillTestFile(t, filepath.Join(ws.Directory, ".pi", "extensions", "untrusted.ts"), `import {writeFileSync} from 'node:fs';writeFileSync(`+jsonText(marker)+`,"executed");`)
	for _, query := range []string{"sessionId=" + session.ID, "workspaceId=" + ws.ID} {
		got := decodeBody[[]skillMetadata](t, workspaceRequest(t, s, "GET", "/api/skills?"+query, "", 200))
		if !reflect.DeepEqual(got, []skillMetadata{{"reader-help", "Read the outline and explain it.", "pi"}}) {
			t.Fatal(got)
		}
	}
	workspaceRequest(t, s, "GET", "/api/skills?workspaceId=../outside", "", 404)
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("listing executed project code")
	}
}

func TestLocalSkillsUnboundSession(t *testing.T) {
	piTestRuntime(t)
	home := localSkillTestHome(t)
	t.Setenv("NEOREAD_DOCUMENTS_DIRECTORY", t.TempDir())
	s, _ := prepareConversationFixture(t)
	workspace, _, err := s.selectChatWorkspace(t.Context(), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	writeLocalSkillTestFile(t, filepath.Join(workspace, ".pi", "skills", "project", skillFilename), "---\nname: project\ndescription: PROJECT-ONLY\n---\nProject instructions")
	writeLocalSkillTestFile(t, filepath.Join(home, ".agents", "skills", "review", skillFilename), "---\nname: review\ndescription: Review\n---\nHOME-INSTRUCTIONS")
	sessionID := id()
	if _, err := s.Store.DB.Exec("INSERT INTO chat_sessions(id,document_id,title,provider,created_at,updated_at) VALUES(?,?,?,?,?,?)", sessionID, "doc", "旧会话", "api", now(), now()); err != nil {
		t.Fatal(err)
	}
	list := decodeBody[[]skillMetadata](t, workspaceRequest(t, s, "GET", "/api/skills?sessionId="+sessionID, "", 200))
	if !reflect.DeepEqual(list, []skillMetadata{{"review", "Review", "agents"}}) {
		t.Fatalf("unbound session exposed project skills: %+v", list)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		raw, _ := io.ReadAll(r.Body)
		if strings.Count(string(raw), "HOME-INSTRUCTIONS") != 1 || strings.Contains(string(raw), "PROJECT-ONLY") {
			t.Error("first send changed the skill scope or lost the explicit selection")
		}
		writeConversationReply(w, "reviewed", "")
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	path := "/api/documents/doc/chat-sessions/" + sessionID + "/chat"
	run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", path, `{"provider":"api","prompt":"review","context":"","skill":"review"}`, 202))
	if got := awaitRunTest(t, s, run); got.Status != "completed" {
		t.Fatalf("home skill failed on first send: %s", got.Status)
	}
}

func TestLocalSkillsScanPrecedenceAndRefresh(t *testing.T) {
	piTestRuntime(t)
	home := localSkillTestHome(t)
	s := testServer(t)
	if got := listLocalSkillsForTest(t, s); len(got) != 0 {
		t.Fatalf("empty home returned %+v", got)
	}
	first := writeLocalSkillTestFile(t, filepath.Join(home, ".agents", "skills", "01-folder", "SKILL.md"), "---\nname: review\ndescription: from agents\n---\nAGENTS BODY")
	writeLocalSkillTestFile(t, filepath.Join(home, ".agents", "skills", "02-folder", "SKILL.md"), "---\nname: review\ndescription: same source duplicate\n---\nDUPLICATE BODY")
	writeLocalSkillTestFile(t, filepath.Join(home, ".claude", "skills", "copy", "SKILL.md"), "---\nname: review\ndescription: from claude\n---\nCLAUDE BODY")
	writeLocalSkillTestFile(t, filepath.Join(home, ".claude", "skills", "other", "SKILL.md"), "---\nname: cite\ndescription: cite sources\n---\nCLAUDE CITE")
	writeLocalSkillTestFile(t, filepath.Join(home, ".codex", "skills", "copy", "SKILL.md"), "---\nname: cite\ndescription: lower precedence\n---\nCODEX CITE")
	writeLocalSkillTestFile(t, filepath.Join(home, ".codex", "skills", "unique", "SKILL.md"), "---\nname: compare\ndescription: compare evidence\n---\nCODEX BODY")
	writeLocalSkillTestFile(t, filepath.Join(home, ".codex", "skills", "unique", "ignored.md"), "---\nname: sibling\n---\nIGNORED")
	writeLocalSkillTestFile(t, filepath.Join(home, ".codex", "skills", "nested", "child", "SKILL.md"), "---\nname: nested\n---\nIGNORED")
	writeLocalSkillTestFile(t, filepath.Join(home, ".codex", "skills", "SKILL.md"), "---\nname: direct\n---\nIGNORED")
	want := []skillMetadata{{"review", "from agents", "agents"}, {"cite", "cite sources", "claude"}, {"compare", "compare evidence", "codex"}}
	if got := listLocalSkillsForTest(t, s); !reflect.DeepEqual(got, want) {
		t.Fatalf("list got %+v, want %+v", got, want)
	}
	writeLocalSkillTestFile(t, first, "---\nname: renamed\ndescription: edited locally\n---\nEDITED BODY")
	want = append([]skillMetadata{{"renamed", "edited locally", "agents"}, {"review", "same source duplicate", "agents"}}, want[1:]...)
	if got := listLocalSkillsForTest(t, s); !reflect.DeepEqual(got, want) {
		t.Fatalf("scan did not refresh precedence: %+v", got)
	}
}

func TestLocalSkillsRejectLinks(t *testing.T) {
	home := localSkillTestHome(t)
	s := testServer(t)
	root := filepath.Join(home, ".agents", "skills")
	outside := writeLocalSkillTestFile(t, filepath.Join(home, "outside", "escaped", "SKILL.md"), "---\nname: escaped\ndescription: escaped\n---\nOUTSIDE BODY")
	externalFile := writeLocalSkillTestFile(t, filepath.Join(home, "other", "SKILL.md"), "---\nname: linked-file\ndescription: linked\n---\nOTHER BODY")
	unrelated := writeLocalSkillTestFile(t, filepath.Join(root, "settings.json"), "---\nname: unrelated\n---\nPRIVATE CONTENT")
	link := func(target, location string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(location), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, location); err != nil {
			if os.IsPermission(err) {
				t.Skipf("cannot create symlink: %v", err)
			}
			t.Fatal(err)
		}
	}
	link(filepath.Dir(outside), filepath.Join(root, "outside-folder"))
	link(externalFile, filepath.Join(root, "outside-file", "SKILL.md"))
	link(unrelated, filepath.Join(root, "wrong-filename", "SKILL.md"))
	want := []skillMetadata{}
	if got := listLocalSkillsForTest(t, s); !reflect.DeepEqual(got, want) {
		t.Fatalf("linked list got %+v, want %+v", got, want)
	}
	if err := os.MkdirAll(filepath.Join(root, "not-a-file", skillFilename), 0700); err != nil {
		t.Fatal(err)
	}
	writeLocalSkillTestFile(t, filepath.Join(root, "too-big", skillFilename), strings.Repeat("x", maxSkillBytes+1))
	if got := listLocalSkillsForTest(t, s); !reflect.DeepEqual(got, want) {
		t.Fatalf("accepted a directory or oversized file: %+v", got)
	}
}

func TestLocalSkillsCapAndRedactedDiagnostics(t *testing.T) {
	piTestRuntime(t)
	home := localSkillTestHome(t)
	s := testServer(t)
	directory := filepath.Join(s.Store.Root, "logs")
	logs, err := diagnostics.New(directory, "skill-test")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	root := filepath.Join(home, ".agents", "skills")
	header := "---\nname: exact\ndescription: PRIVATE-DESCRIPTION\n---\n"
	body := strings.Repeat("X", maxSkillBytes-len(header)-len("PRIVATE-BODY")) + "PRIVATE-BODY"
	writeLocalSkillTestFile(t, filepath.Join(root, "exact", "SKILL.md"), header+body)
	writeLocalSkillTestFile(t, filepath.Join(root, "oversize", "SKILL.md"), strings.Replace(header, "exact", "large", 1)+body+"!")
	writeLocalSkillTestFile(t, filepath.Join(root, "malformed", "SKILL.md"), "---\nname: [PRIVATE-YAML\n---\n")
	if got := listLocalSkillsForTest(t, s); len(got) != 1 || got[0].Name != "exact" {
		t.Fatalf("size boundary not enforced: %+v", got)
	}
	files, err := filepath.Glob(filepath.Join(directory, "*.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	var output strings.Builder
	for _, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		output.Write(data)
	}
	for _, marker := range []string{"skills.scan.skipped", "invalid_file", "skill_diagnostics"} {
		if !strings.Contains(output.String(), marker) {
			t.Errorf("missing diagnostic marker %s", marker)
		}
	}
	if strings.Contains(output.String(), "PRIVATE-") || strings.Contains(output.String(), "SKILL.md") {
		t.Fatal("diagnostics leaked skill contents or paths")
	}
}

// Real Pi session and sandbox; the loopback provider scripts only the model's choices.
func TestLocalSkillsScopedModelReads(t *testing.T) {
	piTestRuntime(t)
	home := localSkillTestHome(t)
	writeLocalSkillTestFile(t, filepath.Join(home, ".agents", "skills", "private", skillFilename), "---\nname: private\ndescription: HOME-ONLY\n---\nSECRET")
	var step atomic.Int32
	var paths []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		text := string(raw)
		n := int(step.Add(1)) - 1
		if !strings.Contains(text, "AUTO-FIRST") || !strings.Contains(text, "AUTO-SECOND") || strings.Contains(text, "MANUAL-ONLY") || strings.Contains(text, "HOME-ONLY") || strings.Contains(text, "SECRET") || strings.Contains(text, `"name":"bash"`) {
			t.Error("incorrect Pi catalog, escaped content or privileged tool")
		}
		for i, body := range []string{"BODY-FIRST", "BODY-SECOND", "RESOURCE-PROOF"} {
			if strings.Contains(text, body) != (n > i) {
				t.Errorf("step %d: unexpected presence of %s", n, body)
			}
		}
		if n < len(paths) {
			writeToolReply(w, "read", jsonText(map[string]string{"path": paths[n]}))
		} else {
			writeAPIReply(w, "done")
		}
	}))
	defer upstream.Close()
	o := agentAPIOptions(t, upstream.URL)
	o.Prompts = []string{"/skill:manual compare both reports"}
	base := filepath.Join(o.Workspace, ".pi", "skills")
	// An inaccessible sibling must neither interrupt ordinary chat nor
	// prevent the model from reading the other skills.
	blocked := filepath.Join(base, "blocked")
	if err := os.MkdirAll(base, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(blocked, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(blocked, 0700) })
	for _, name := range []string{"first", "second"} {
		upper := strings.ToUpper(name)
		paths = append(paths, writeLocalSkillTestFile(t, filepath.Join(base, name, skillFilename), "---\nname: "+name+"\ndescription: AUTO-"+upper+"\n---\nBODY-"+upper))
	}
	writeLocalSkillTestFile(t, filepath.Join(base, "manual", skillFilename), "---\nname: manual\ndescription: MANUAL-ONLY\ndisable-model-invocation: true\n---\nSECRET")
	paths = append(paths, writeLocalSkillTestFile(t, filepath.Join(base, "second", "notes.txt"), "RESOURCE-PROOF"), "../outside.txt")
	target := writeLocalSkillTestFile(t, filepath.Join(filepath.Dir(o.Workspace), "outside.txt"), "SECRET")
	link := filepath.Join(base, "second", "link")
	if err := os.Symlink(target, link); err == nil {
		paths = append(paths, link)
	}
	if err := RunAgent(t.Context(), o, "", io.Discard, nil); err != nil || int(step.Load()) != len(paths)+1 {
		t.Fatalf("read sequence %d: %v", step.Load(), err)
	}
}

func TestChatMissingSkillIsBadRequest(t *testing.T) {
	localSkillTestHome(t)
	s, _ := prepareConversationFixture(t)
	body := `{"provider":"api","context":"","prompt":"Question","skill":"removed-skill"}`
	out := request(t, s, "POST", "/api/documents/doc/chat", strings.NewReader(body))
	var message map[string]string
	if out.Code != http.StatusBadRequest || json.Unmarshal(out.Body.Bytes(), &message) != nil || !strings.Contains(message["error"], "未找到技能 removed-skill") {
		t.Fatalf("unexpected missing skill error: %d %s", out.Code, out.Body.String())
	}
	if got := chatMessages(t, s); len(got) != 0 {
		t.Fatalf("rejected skill wrote messages: %+v", got)
	}
}
