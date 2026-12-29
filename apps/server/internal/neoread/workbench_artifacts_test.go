package neoread

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const workbenchArtifactTestPath = "/api/workbench/artifacts"

func TestWorkbenchReportDraftRequiresConfirmation(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	other := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	chat := &chatInput{SessionID: session.ID, WorkDirectory: session.WorkDirectory, piRunID: "test-chat-run"}
	past := LibraryResource{ID: "R1", Kind: "document", DocumentID: "older-document", Title: "已核验来源"}
	current := LibraryResource{ID: "R2", Kind: "passage", DocumentID: "next-document", Title: "已核验段落", BlockID: "block", Page: 2, ContentHash: "proof"}
	chat.Tools = []ToolActivity{{Status: "completed", Resources: []LibraryResource{past}}}
	save := func(answer string, drafts ...workbenchArtifactDraft) {
		t.Helper()
		chat.artifactDrafts = drafts
		if err := s.Store.saveChatAnswer(t.Context(), chat, answer, "不要写入成果的思考内容"); err != nil {
			t.Fatal(err)
		}
	}
	history := func() []Message {
		t.Helper()
		return decodeBody[[]Message](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/"+session.ID+"/messages", "", 200))
	}
	post := func(sessionID, messageID string, status int) []byte {
		t.Helper()
		return workspaceRequest(t, s, "POST", workbenchArtifactTestPath,
			jsonText(map[string]string{"sessionId": sessionID, "messageId": messageID}), status)
	}
	list := func() []workbenchArtifactDetail {
		t.Helper()
		return decodeBody[[]workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200))
	}
	save("普通回答 [R1]")
	chat.History = history()
	chat.Tools = nil
	save("已准备初稿", workbenchArtifactDraft{title: "初稿", content: "初始内容"})
	chat.Tools = []ToolActivity{
		{Status: "completed", Resources: []LibraryResource{current}},
		{Status: "failed", Resources: []LibraryResource{{ID: "R3"}}},
	}
	const title = "阅读报告"
	const report = "# 与成果标题不同的标题\n\n核验 [R2]、[R1]、[R2]；未核验 [R3] 和 [R4]。"
	const answer = "我已按要求修订报告。"
	save(answer, workbenchArtifactDraft{title: title, content: report})
	// A later plain answer neither supersedes the draft nor changes what it cites.
	chat.Tools = []ToolActivity{{Status: "completed", Resources: []LibraryResource{{ID: "R4"}}}}
	save("下轮 [R4]")
	if err := s.Store.saveMessage(Message{ID: "chat-user", SessionID: session.ID, Role: "user", Content: "继续修订"}); err != nil {
		t.Fatal(err)
	}
	otherChat := &chatInput{
		SessionID: other.ID, WorkDirectory: other.WorkDirectory,
		artifactDrafts: []workbenchArtifactDraft{{title: "其他会话", content: "无关报告"}},
	}
	if err := s.Store.saveChatAnswer(t.Context(), otherChat, "其他会话的报告已准备", ""); err != nil {
		t.Fatal(err)
	}
	messages := history()
	if len(messages) != 5 {
		t.Fatalf("messages=%+v", messages)
	}
	message := messages[2]
	draft := message.WorkbenchReportDraft
	wantRefs := []LibraryResource{current, past}
	if message.Content != answer || draft == nil || draft.Title != title || draft.Content != report || !slices.Equal(draft.Resources, wantRefs) {
		t.Fatalf("transcript did not preserve the report separately from the answer: %+v, draft=%+v", message, draft)
	}
	post(other.ID, message.ID, 404)
	post(session.ID, messages[0].ID, 404)
	post(session.ID, "chat-user", 404)
	post(session.ID, "uncommitted-draft", 404)
	conflict := decodeBody[map[string]string](t, post(session.ID, messages[1].ID, 409))
	if conflict["error"] == "" {
		t.Fatalf("stale approval failed without an explanation: %+v", conflict)
	}
	if entries := list(); len(entries) != 0 {
		t.Fatalf("unconfirmed or rejected reports appeared in outputs: %+v", entries)
	}
	a := decodeBody[workbenchArtifactDetail](t, post(session.ID, message.ID, 200))
	if a.Title != title || a.Content != report || a.Kind != "markdown" || a.Source != "manual" || !a.Available || a.MessageID != message.ID || a.SessionID != session.ID || a.WorkspaceID != workspace.ID || a.ChatRunID != chat.piRunID || !slices.Equal(a.Resources, wantRefs) {
		t.Fatalf("unexpected report: %+v", a)
	}
	save("已另拟新版本", workbenchArtifactDraft{title: "进一步修订", content: "下一版"})
	assertUnchanged := func(saved workbenchArtifactDetail) {
		t.Helper()
		if saved.workbenchArtifact != a.workbenchArtifact || saved.Content != report || !saved.Available || !slices.Equal(saved.Resources, wantRefs) {
			t.Fatalf("confirmed report changed: %+v", saved)
		}
	}
	assertUnchanged(decodeBody[workbenchArtifactDetail](t, post(session.ID, message.ID, 200)))
	workspaceRequest(t, s, "DELETE", workspaceGlobalChatsPath+"/"+session.ID, "", 200)
	workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/"+session.ID+"/messages", "", 404)
	post(session.ID, messages[1].ID, 404)
	assertUnchanged(decodeBody[workbenchArtifactDetail](t, post(session.ID, message.ID, 200)))
	assertUnchanged(decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath+"/"+a.ID, "", 200)))
	if entries := list(); len(entries) != 1 || entries[0].ID != a.ID || entries[0].Content != "" || len(entries[0].Resources) != 0 {
		t.Fatalf("output metadata exposed report data or duplicated the report: %+v", entries)
	}
}

func TestWorkbenchReportEditPreservesDraftAndRejectsStaleWrites(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	refs := []LibraryResource{{ID: "R1", Kind: "document", DocumentID: "book", Title: "报告来源"}}
	const original = "# 原始报告\n\n参考 [R1]"
	chat := &chatInput{
		SessionID: session.ID, WorkDirectory: session.WorkDirectory, piRunID: "chat-run",
		Tools:          []ToolActivity{{Status: "completed", Resources: refs}},
		artifactDrafts: []workbenchArtifactDraft{{title: "只修改正文", content: original}},
	}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "已拟好报告", ""); err != nil {
		t.Fatal(err)
	}
	historyURL := workspaceGlobalChatsPath + "/" + session.ID + "/messages"
	history := workspaceRequest(t, s, "GET", historyURL, "", 200)
	message := decodeBody[[]Message](t, history)[0]
	publishBody := jsonText(map[string]string{"sessionId": session.ID, "messageId": message.ID})
	saved := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "POST", workbenchArtifactTestPath, publishBody, 200))
	url := workbenchArtifactTestPath + "/" + saved.ID
	get := func() workbenchArtifactDetail {
		t.Helper()
		return decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", url, "", 200))
	}
	initial := get()
	if initial.Content != original || initial.Revision != sourceKey(original) || !slices.Equal(initial.Resources, refs) {
		t.Fatal("initial detail lost the report, revision, or cited resource")
	}
	body := func(content, revision string) string {
		return jsonText(map[string]string{"content": content, "revision": revision})
	}
	// Whitespace is significant in Markdown, including indentation and hard breaks.
	edited := "    code block\r\n\r\n# 修改过的标题\r\n" + strings.Repeat("x", 1<<20) + "  \r\n\r\n"
	patch := body(edited, initial.Revision)
	unauthenticated := httptest.NewRecorder()
	s.Handler().ServeHTTP(unauthenticated, httptest.NewRequest(http.MethodPatch, "http://127.0.0.1:17840"+url, strings.NewReader(patch)))
	if unauthenticated.Code != 401 {
		t.Fatalf("report editable without authorization: %d", unauthenticated.Code)
	}
	updated := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "PATCH", url, patch, 200))
	assertEdited := func(a workbenchArtifactDetail) {
		t.Helper()
		if a.Content != edited || a.workbenchArtifact != initial.workbenchArtifact || !a.Available || !slices.Equal(a.Resources, refs) {
			t.Fatal("edit modified report metadata, citations, or Markdown bytes")
		}
	}
	assertEdited(updated)
	if updated.Revision != sourceKey(edited) {
		t.Fatal("edit did not return the new content revision")
	}
	conflict := decodeBody[map[string]string](t, workspaceRequest(t, s, "PATCH", url, body("不能覆盖", initial.Revision), 409))
	if conflict["code"] != "stale_artifact" || conflict["error"] == "" {
		t.Fatalf("unexpected stale report error: %+v", conflict)
	}
	for name, malformed := range map[string]string{
		"empty request":    "",
		"malformed JSON":   `{"content":`,
		"trailing JSON":    body("不能保存", updated.Revision) + `{}`,
		"trailing junk":    body("不能保存", updated.Revision) + "x",
		"blank report":     body(" \r\n\t", updated.Revision),
		"blank revision":   body("不能保存", " \t"),
		"invalid revision": body("不能保存", "abc"),
		"missing revision": `{"content":"不能保存"}`,
		"non-string body":  `{"content":42,"revision":"` + updated.Revision + `"}`,
		"unknown field":    strings.TrimSuffix(body("不能保存", updated.Revision), "}") + `,"title":"不能修改"}`,
	} {
		t.Run(name, func(t *testing.T) {
			workspaceRequest(t, s, "PATCH", url, malformed, 400)
		})
	}
	workspaceRequest(t, s, "PATCH", workbenchArtifactTestPath+"/missing", body("不存在", updated.Revision), 404)
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER fail_artifact_edit_test BEFORE UPDATE ON workbench_artifacts BEGIN SELECT RAISE(ABORT, 'test edit failure'); END`); err != nil {
		t.Fatal(err)
	}
	workspaceRequest(t, s, "PATCH", url, body("保存失败不应覆盖报告", updated.Revision), 500)
	reloaded := get()
	assertEdited(reloaded)
	if reloaded.Revision != updated.Revision {
		t.Fatal("reloaded detail did not retain the new revision")
	}
	assertEdited(decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "POST", workbenchArtifactTestPath, publishBody, 200)))
	if current := workspaceRequest(t, s, "GET", historyURL, "", 200); string(current) != string(history) {
		t.Fatal("editing the report modified the original conversation")
	}
}

func TestWorkbenchReportDeleteAndSource(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	chat := &chatInput{SessionID: session.ID, WorkDirectory: workspace.Directory,
		artifactDrafts: []workbenchArtifactDraft{{title: "分析报告", content: "保留正文", publish: true}}}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "已生成报告", ""); err != nil {
		t.Fatal(err)
	}
	list := func() []workbenchArtifact {
		t.Helper()
		return decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200))
	}
	kept := list()[0]
	chat.artifactDrafts = nil
	chat.AutomationID, chat.AutomationRunID = "task", "scheduled-run"
	if err := s.Store.saveChatAnswer(t.Context(), chat, "自动报告", ""); err != nil {
		t.Fatal(err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := s.Store.DB.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	// Older reports have no session title snapshot. Resolve the original IDs
	// even if the conversation has moved and both names have changed.
	exec(`UPDATE workbench_artifacts SET metadata=json_remove(metadata,'$.sessionTitle') WHERE id<>?`, kept.ID)
	other := registerWorkspaceTest(t, s, t.TempDir())
	workspaceRequest(t, s, "PATCH", workspaceGlobalChatsPath+"/"+session.ID, jsonText(map[string]string{"workspaceId": other.ID, "title": "新对话名"}), 200)
	exec(`INSERT OR REPLACE INTO chat_workspace_names(workspace_id,name) VALUES(?, '原项目')`, workspace.ID)
	var target string
	for _, item := range list() {
		if item.WorkspaceName != "原项目" || item.SessionTitle != "新对话名" {
			t.Fatalf("wrong report origin: %+v", item)
		}
		if item.Source == "automation" {
			target = workbenchArtifactTestPath + "/" + item.ID
		}
	}
	historyURL := workspaceGlobalChatsPath + "/" + session.ID + "/messages"
	history := workspaceRequest(t, s, "GET", historyURL, "", 200)
	exec(`CREATE TRIGGER reject_delete BEFORE DELETE ON workbench_artifacts BEGIN SELECT RAISE(ABORT, 'delete failure'); END`)
	workspaceRequest(t, s, "DELETE", target, "", 500)
	workspaceRequest(t, s, "GET", target, "", 200)
	exec("DROP TRIGGER reject_delete")
	workspaceRequest(t, s, "DELETE", target, "", 204)
	workspaceRequest(t, s, "GET", target, "", 404)
	workspaceRequest(t, s, "DELETE", target, "", 404)
	if items := list(); len(items) != 1 || items[0].ID != kept.ID {
		t.Fatalf("wrong report removed: %+v", items)
	}
	if got := workspaceRequest(t, s, "GET", historyURL, "", 200); string(got) != string(history) {
		t.Fatal("deleting a report changed the conversation")
	}
	exec("DELETE FROM chat_sessions WHERE id=?", session.ID)
	if got := list()[0]; got.SessionTitle == "" || got.SessionTitle != session.Title {
		t.Fatalf("lost saved title after source removal: %+v", got)
	}
}
func TestWorkbenchAgentReportRollsBackWithAnswer(t *testing.T) {
	s := testServer(t)
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	chat := &chatInput{
		SessionID: session.ID, WorkDirectory: session.WorkDirectory,
		artifactDrafts: []workbenchArtifactDraft{{title: "正式报告", content: "# 正文", publish: true}},
	}
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER reject_agent_report BEFORE INSERT ON workbench_artifacts BEGIN SELECT RAISE(ABORT, 'report write failure'); END`); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "报告已提交", ""); err == nil {
		t.Fatal("reported success after the artifact write failed")
	}
	if messages, err := s.Store.chatHistory("", session.ID); err != nil || len(messages) != 0 {
		t.Fatalf("failed report left a saved answer: %v, %v", messages, err)
	}
	if outputs := decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200)); len(outputs) != 0 {
		t.Fatalf("failed report appeared in outputs: %+v", outputs)
	}
}

func TestWorkbenchReportOnlyInheritsVisibleCitations(t *testing.T) {
	s, _ := originalDocumentFixture(t)
	old := LibraryResource{ID: "S1", DocumentID: "doc", Kind: "passage"}
	kept := LibraryResource{ID: "S2", DocumentID: "doc", Kind: "passage"}
	removed := LibraryResource{ID: "S3", DocumentID: "doc", Kind: "passage"}
	chat := &chatInput{server: s, History: []Message{
		{Role: "assistant", WorkbenchReportDraft: &workbenchReportDraft{Content: "[S1]", Resources: []LibraryResource{old}}},
		{Role: "user", Content: "update"},
		{Role: "assistant", WorkbenchReportDraft: &workbenchReportDraft{Content: "[S2] [S3]", Resources: []LibraryResource{kept, removed}}},
	}}
	report := workbenchReportDraft{Content: "edited [S1] [S2] [S2]"}
	if err := report.collectResources(chat, Message{}); err != nil || !slices.Equal(report.Resources, []LibraryResource{kept}) {
		t.Fatal("inherited uncited or superseded evidence", report.Resources, err)
	}
	chat.DocumentIDs = []string{"other"}
	if err := report.collectResources(chat, Message{}); err != nil || len(report.Resources) != 0 {
		t.Fatal("inherited a draft hidden by the current scope", report.Resources, err)
	}
}

func TestWorkbenchReportConfirmationFromFocusedTurn(t *testing.T) {
	s, _ := originalDocumentFixture(t)
	session := createWorkspaceSessionTest(t, s, workspaceDocChatsPath, "")
	if err := s.Store.saveMessage(Message{
		ID: "document-draft", DocumentID: "doc", SessionID: session.ID, Role: "assistant", Content: "报告已准备",
		WorkbenchReportDraft: &workbenchReportDraft{Title: "报告", Content: "来自阅读器的报告"},
	}); err != nil {
		t.Fatal(err)
	}
	workspaceRequest(t, s, "POST", workbenchArtifactTestPath,
		jsonText(map[string]string{"sessionId": session.ID, "messageId": "document-draft"}), 200)
	if entries := decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200)); len(entries) != 1 || entries[0].SessionID != session.ID || entries[0].MessageID != "document-draft" {
		t.Fatalf("the focused report lost its session or message identity: %+v", entries)
	}
}

func TestWorkbenchArtifactFilesKeepImmutableCopy(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	chat := &chatInput{SessionID: session.ID, WorkDirectory: session.WorkDirectory, server: s}
	const html = "<html><script>alert(1)</script></html>"
	file := filepath.Join(workspace.Directory, "report.html")
	changed := filepath.Join(workspace.Directory, "changed.txt")
	for name, text := range map[string]string{file: html, changed: "old", filepath.Join(workspace.Directory, "empty.txt"): ""} {
		if err := os.WriteFile(name, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	large := filepath.Join(workspace.Directory, "large.txt")
	largeFile, err := os.OpenFile(large, os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err := largeFile.Truncate(workbenchArtifactCopyLimit + 1); err != nil {
		largeFile.Close()
		t.Fatal(err)
	}
	if err := largeFile.Close(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"report.html", "changed.txt", "large.txt", "empty.txt"} {
		args := json.RawMessage(jsonText(map[string]string{"title": name, "path": name}))
		draft, reason := prepareWorkbenchArtifact(t.Context(), workspace.Directory, args)
		if reason != "" {
			t.Fatalf("could not stage %s: %s", name, reason)
		}
		chat.artifactDrafts = append(chat.artifactDrafts, draft)
	}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "成果已准备", ""); err != nil {
		t.Fatal(err)
	}
	urls := map[string]string{}
	for _, a := range decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200)) {
		urls[a.Filename] = workbenchArtifactTestPath + "/" + a.ID
	}
	htmlURL := urls["report.html"]
	htmlResponse := request(t, s, "GET", htmlURL+"/file", nil)
	if htmlResponse.Code != 200 || htmlResponse.Body.String() != html || htmlResponse.Header().Get("Content-Type") != "application/octet-stream" || !strings.HasPrefix(htmlResponse.Header().Get("Content-Disposition"), "attachment") || htmlResponse.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("unsafe or invalid download: %+v %s", htmlResponse.Header(), htmlResponse.Body)
	}
	unauthenticated := httptest.NewRecorder()
	s.Handler().ServeHTTP(unauthenticated, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:17840"+htmlURL+"/file", nil))
	if unauthenticated.Code != 401 || strings.Contains(unauthenticated.Body.String(), html) {
		t.Fatalf("download accessible without authorization: %d: %s", unauthenticated.Code, unauthenticated.Body)
	}
	copied := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "POST", htmlURL+"/copy", "", 200))
	if !copied.SavedCopy || !copied.Available {
		t.Fatalf("copy unavailable: %+v", copied)
	}
	for _, url := range []string{htmlURL, urls["changed.txt"]} {
		workspaceRequest(t, s, "DELETE", url, "", 404)
		detail := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", url, "", 200))
		if detail.Revision != "" {
			t.Fatal("file detail exposed an edit revision")
		}
		conflict := decodeBody[map[string]string](t, workspaceRequest(t, s, "PATCH", url,
			jsonText(map[string]string{"content": "不应写入文件", "revision": sourceKey("")}), 409))
		if conflict["code"] == "stale_artifact" || conflict["error"] == "" {
			t.Fatalf("unexpected file edit error: %+v", conflict)
		}
	}
	workspaceRequest(t, s, "POST", urls["empty.txt"]+"/copy", "", 200)
	if got := workspaceRequest(t, s, "GET", urls["empty.txt"]+"/file", "", 200); len(got) != 0 {
		t.Fatalf("empty copy contains data: %q", got)
	}
	workspaceRequest(t, s, "POST", urls["large.txt"]+"/copy", "", 413)
	stamp, err := os.Stat(changed)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(changed, []byte("new"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(changed, stamp.ModTime(), stamp.ModTime()); err != nil {
		t.Fatal(err)
	}
	updated := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", urls["changed.txt"], "", 200))
	if updated.Available || !updated.Changed {
		t.Fatalf("changed file was not marked as such: %+v", updated)
	}
	workspaceRequest(t, s, "GET", urls["changed.txt"]+"/file", "", 409)
	workspaceRequest(t, s, "POST", urls["changed.txt"]+"/copy", "", 409)
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	other := registerWorkspaceTest(t, s, t.TempDir())
	workspaceRequest(t, s, "PATCH", workspaceGlobalChatsPath+"/"+session.ID, jsonText(map[string]string{"workspaceId": other.ID}), 200)
	if err := s.unregisterChatWorkspace(t.Context(), workspace.ID); err != nil {
		t.Fatal(err)
	}
	if got := string(workspaceRequest(t, s, "GET", htmlURL+"/file", "", 200)); got != html {
		t.Fatalf("copy changed or disappeared with source: %q", got)
	}
	workspaceRequest(t, s, "POST", htmlURL+"/copy", "", 200)
	missing := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", urls["changed.txt"], "", 200))
	if missing.Available || missing.Changed || missing.SavedCopy {
		t.Fatalf("missing workspace was not reflected in file detail: %+v", missing)
	}
}

func TestWorkbenchArtifactRejectsWorkspaceLinksAndEscapes(t *testing.T) {
	root, err := resolveChatWorkDirectory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(root, "nested")
	if err := os.Mkdir(nested, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(nested, "report.md")
	if err := os.WriteFile(file, []byte("# 安全成果"), 0600); err != nil {
		t.Fatal(err)
	}
	workspace, err := openWorkbenchArtifactRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	defer workspace.Close()
	f, _, err := openWorkspaceArtifactPath(workspace, "nested/report.md")
	if err != nil {
		t.Fatal(err)
	}
	f.Close()
	for _, name := range []string{"nested", "nested/../nested/report.md", "../report.md", "nested\\report.md", "nested/report.md:stream", filepath.ToSlash(file)} {
		if f, _, err := openWorkspaceArtifactPath(workspace, name); !errors.Is(err, errWorkbenchArtifactMissing) {
			if f != nil {
				f.Close()
			}
			t.Fatalf("opened unsafe path %q: %v", name, err)
		}
	}
	t.Run("symlinks", func(t *testing.T) {
		if err := os.Symlink(file, filepath.Join(root, "inside.md")); err != nil {
			t.Skipf("symlink not available: %v", err)
		}
		if err := os.Symlink(nested, filepath.Join(root, "redirect")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(t.TempDir(), filepath.Join(root, "outside")); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"inside.md", "redirect/report.md", "outside"} {
			if f, _, err := openWorkspaceArtifactPath(workspace, name); !errors.Is(err, errWorkbenchArtifactMissing) {
				if f != nil {
					f.Close()
				}
				t.Fatalf("followed workspace symlink %q: %v", name, err)
			}
		}
		if redirected, err := openWorkbenchArtifactRoot(filepath.Join(root, "redirect")); !errors.Is(err, errWorkbenchArtifactMissing) {
			if redirected != nil {
				redirected.Close()
			}
			t.Fatalf("followed workspace root symlink: %v", err)
		}
	})
}

func TestWorkbenchArtifactAutomationSaveIsAtomic(t *testing.T) {
	s := testServer(t)
	workspace := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, workspace.ID)
	chat := &chatInput{SessionID: session.ID, WorkDirectory: workspace.Directory}
	const priorAnswer = "普通回答"
	if err := s.Store.saveChatAnswer(t.Context(), chat, priorAnswer, ""); err != nil {
		t.Fatal(err)
	}
	chat.AutomationID, chat.AutomationRunID, chat.piRunID = "task", "run-2", "chat-run-2"
	if _, err := s.Store.DB.Exec(`CREATE TRIGGER fail_artifact_test BEFORE INSERT ON workbench_artifacts BEGIN SELECT RAISE(ABORT, 'test write failure'); END`); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "写入失败时不留下回答或成果", ""); err == nil {
		t.Fatal("artifact insert failure did not roll back the answer")
	}
	messages, err := s.Store.chatHistory("", session.ID)
	if err != nil || len(messages) != 1 || messages[0].Content != priorAnswer {
		t.Fatalf("failed transaction modified history or lost prior answer: %+v %v", messages, err)
	}
	if _, err := s.Store.DB.Exec(`DROP TRIGGER fail_artifact_test`); err != nil {
		t.Fatal(err)
	}
	const report = "# 自动报告\n\n已完成"
	if err := s.Store.saveChatAnswer(t.Context(), chat, report, ""); err != nil {
		t.Fatal(err)
	}
	artifacts := decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200))
	if len(artifacts) != 1 {
		t.Fatalf("expected only the committed automatic report: %+v", artifacts)
	}
	a := artifacts[0]
	if a.Source != "automation" || a.AutomationID != "task" || a.AutomationRunID != "run-2" || a.ChatRunID != "chat-run-2" || a.WorkspaceID != workspace.ID || a.MessageID == "" {
		t.Fatalf("automatic snapshot lost provenance: %+v", a)
	}
	manual := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "POST", workbenchArtifactTestPath,
		jsonText(map[string]string{"sessionId": session.ID, "messageId": a.MessageID}), 200))
	if manual.ID != a.ID || manual.Content != report {
		t.Fatalf("manual save did not reuse the automatic snapshot: %+v", manual)
	}
	artifactURL := workbenchArtifactTestPath + "/" + a.ID
	before := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", artifactURL, "", 200))
	const edited = "# 已编辑自动报告"
	after := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "PATCH", artifactURL,
		jsonText(map[string]string{"content": edited, "revision": before.Revision}), 200))
	if after.workbenchArtifact != a || after.Content != edited || after.Revision != sourceKey(edited) {
		t.Fatalf("automation report edit lost content or provenance: %+v", after)
	}
	messages, err = s.Store.chatHistory("", session.ID)
	if err != nil || len(messages) != 2 || !slices.ContainsFunc(messages, func(m Message) bool {
		return m.ID == a.MessageID && m.Content == report
	}) {
		t.Fatalf("automation report edit modified history: %+v %v", messages, err)
	}
}
