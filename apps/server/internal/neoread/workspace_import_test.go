package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkspaceImportScope(t *testing.T) {
	s := testServer(t)
	dir := t.TempDir()
	root, err := openScopedWorkspace(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	ctx := context.WithValue(t.Context(), workspaceImportRootKey{}, root)
	chat := &chatInput{server: s, SessionID: id(), WorkDirectory: dir, WorkPermission: workWorkspaceWrite}
	call := func(path string) string {
		t.Helper()
		args := json.RawMessage(jsonText(libraryImportRequest{Paths: []string{path}}))
		raw, err := chat.callLibraryTool(ctx, "library_import", args, id())
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	outside := filepath.Join(t.TempDir(), "outside.pdf")
	paper := filepath.Join(dir, "论文.pdf")
	for path, contents := range map[string][]byte{outside: testPDF(2), paper: testPDF(3), filepath.Join(dir, "book.epub"): sample(t, "the-art-of-reading.epub")} {
		if err := os.WriteFile(path, contents, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, path := range []string{outside, "../outside.pdf", "file:///etc/test.pdf"} {
		if !strings.Contains(call(path), "invalid_import_path") {
			t.Errorf("allowed %s", path)
		}
	}
	for name, link := range map[string]func(string, string) error{"symbolic.pdf": os.Symlink, "hard.pdf": os.Link} {
		t.Run(name, func(t *testing.T) {
			if err := link(outside, filepath.Join(dir, name)); err != nil {
				t.Skip(err)
			}
			if !strings.Contains(call(name), "workspace_file_unavailable") {
				t.Error("import accepted linked file")
			}
			if _, _, err := readWorkspaceText(root, name, 0); err == nil {
				t.Error("text reader accepted linked file")
			}
		})
	}
	chat.Libraries = []string{"books"}
	chat.DocumentIDs = []string{"doc"}
	if !strings.Contains(call(paper), "import_outside_document_scope") {
		t.Fatal("selected document scope bypassed")
	}
	chat.DocumentIDs, chat.Libraries = nil, nil
	for _, permission := range []string{workReadOnly, "", "invalid"} {
		chat.WorkPermission = permission
		if !strings.Contains(call(paper), "tool_not_allowed") {
			t.Fatal("import accepted permission", permission)
		}
	}
	chat.WorkPermission = workWorkspaceWrite
	chat.AutomationID = "scheduled"
	if !strings.Contains(call(paper), "tool_not_allowed") {
		t.Fatal("automation imported a file")
	}
	chat.AutomationID = ""
	if docs, err := s.Store.Documents(); err != nil || len(docs) != 0 {
		t.Fatal("rejection mutated library", docs, err)
	}
	for _, path := range []string{paper, "book.epub"} {
		if receipt := call(path); !strings.Contains(receipt, `"status":"imported"`) {
			t.Fatal(receipt)
		}
	}
	if receipt := call("论文.pdf"); !strings.Contains(receipt, `"status":"existing"`) {
		t.Fatal(receipt)
	}
	if docs, err := s.Store.Documents(); err != nil || len(docs) != 2 || docs[0].Library == docs[1].Library {
		t.Fatal(docs, err)
	}
}

func TestWorkspaceFileReplacement(t *testing.T) {
	dir := t.TempDir()
	root, err := openScopedWorkspace(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := root.WriteFile("a.pdf", testPDF(1), 0600); err != nil {
		t.Fatal(err)
	}
	f, err := openWorkspaceFile(root, "a.pdf")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := root.Rename("a.pdf", "original.pdf"); err != nil {
		t.Skip("filesystem prevents replacing an open file", err)
	}
	if err := root.WriteFile("a.pdf", testPDF(2), 0600); err != nil {
		t.Fatal(err)
	}
	if sameWorkspaceFile(root, "a.pdf", f) || !sameWorkspaceFile(root, "original.pdf", f) {
		t.Error("path replacement went unnoticed")
	}
}

func TestPiAutomationAndUnknownWorkspacePermission(t *testing.T) {
	piTestRuntime(t)
	localSkillTestHome(t)
	s := testServer(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Tools []struct{ Function struct{ Name string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		for _, tool := range payload.Tools {
			switch tool.Function.Name {
			case "bash", "powershell", "workspace_write", "workspace_edit", "workspace_curl", "library_import", "library_import_paper", "library_paper_guide":
				t.Error("automation received", tool.Function.Name)
			}
		}
		writeConversationReply(w, "read", "")
	}))
	defer upstream.Close()
	chat := &chatInput{server: s, SessionID: id(), WorkDirectory: t.TempDir(), Question: "查看文库"}
	for _, permission := range []string{"", "unknown", workReadOnly} {
		chat.WorkPermission = permission
		if permission == workReadOnly {
			chat.AutomationID = "job"
		}
		result, err := streamPiChat(t.Context(), APIConnection{URL: upstream.URL, Key: "fixture"}, completionRequest{Model: "test", Tools: true}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
		if permission == workReadOnly && (err != nil || result.Text != "read") || permission != workReadOnly && err == nil {
			t.Fatalf("permission %q: %v %v", permission, result.Text, err)
		}
	}
}

func TestWorkspaceCurlBoundaries(t *testing.T) {
	dir := t.TempDir()
	root, err := openScopedWorkspace(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, raw := range []string{"file:///etc/passwd", "http://127.0.0.1/", "http://localhost/", "http://[::1]/", "http://10.0.0.1/", "http://169.254.169.254/", "http://100.64.0.1/", "http://user:pass@127.0.0.1/", "http://[::ffff:127.0.0.1]/"} {
		if _, err := runScopedWorkspaceTool(t.Context(), root, workWorkspaceWrite, "workspace_curl", json.RawMessage(jsonText(map[string]string{"url": raw}))); err == nil {
			t.Error("accepted non-public URL", raw)
		}
	}
	if _, err := workspaceCurlArgs(t.Context(), "https://93.184.216.34/paper?access_token=fixture"); err == nil {
		t.Error("accepted a credential-bearing download")
	}
	for _, args := range []string{`{"url":"https://example.org","args":["--upload-file"]}`, `{"url":"https://example.org","path":"../outside"}`} {
		if _, err := runScopedWorkspaceTool(t.Context(), root, workWorkspaceWrite, "workspace_curl", json.RawMessage(args)); err == nil {
			t.Error("accepted arbitrary options")
		}
	}
	if _, err := runScopedWorkspaceTool(t.Context(), root, workReadOnly, "workspace_curl", json.RawMessage(`{"url":"https://example.org"}`)); err == nil {
		t.Error("read-only accepted download")
	}
	var buf bytes.Buffer
	limited := downloadWriter{out: &buf, left: 3}
	if _, err := limited.Write([]byte("123")); err != nil {
		t.Fatal(err)
	}
	if _, err := limited.Write([]byte("4")); err == nil || buf.String() != "123" {
		t.Fatal("stream exceeded hard limit")
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
		t.Fatal("partial downloads left behind", entries, err)
	}
}

// Only the local CONNECT fixture serves bytes. No external DNS or network.
const workspaceTestTarget = "http://93.184.216.34/"

func configureWorkspaceDownloadProxy(t *testing.T, workspace string, pdf []byte) {
	t.Helper()
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "CONNECT" || r.Host != "93.184.216.34:80" {
			t.Errorf("unexpected target: %s %s", r.Method, r.Host)
			w.WriteHeader(400)
			return
		}
		conn, rw, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		rw.WriteString("HTTP/1.1 200 Connection established\r\n\r\n")
		rw.Flush()
		get, err := http.ReadRequest(rw.Reader)
		if err != nil || get.Method != "GET" || get.Header.Get("Authorization") != "" || get.Header.Get("Cookie") != "" {
			t.Errorf("unexpected download request: %v %v", get, err)
			return
		}
		switch get.URL.Path {
		case "/bad":
			rw.WriteString("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1/private\r\nContent-Length: 0\r\n\r\n")
		case "/partial":
			rw.WriteString("HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\n%PDF-PRIVATE_BODY")
		case "/disconnect":
			return
		case "/denied":
			rw.WriteString("HTTP/1.1 403 Forbidden\r\nContent-Length: 12\r\n\r\nPRIVATE_BODY")
		case "/collision":
			// Simulate a file appearing between download and publication.
			entries, err := os.ReadDir(workspace)
			if err != nil || len(entries) != 1 || !strings.HasSuffix(entries[0].Name(), ".part") {
				t.Error("missing staging file", err)
				return
			}
			base := strings.TrimSuffix(strings.TrimPrefix(entries[0].Name(), "."), ".part")
			if err := os.WriteFile(filepath.Join(workspace, base+".pdf"), []byte("PRIVATE_EXISTING"), 0600); err != nil {
				t.Error(err)
				return
			}
			rw.WriteString("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n%PDF-PRIVATE_BODY")
		case "/paper":
			rw.WriteString("HTTP/1.1 302 Found\r\nLocation: /copy.pdf\r\nContent-Length: 3\r\n\r\nold")
		case "/copy.pdf":
			rw.WriteString("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n")
			rw.Write(pdf)
		default:
			t.Error("unexpected request", get.URL)
		}
		rw.Flush()
	}))
	t.Cleanup(proxy.Close)
	for _, key := range []string{"HTTP_PROXY", "http_proxy"} {
		t.Setenv(key, proxy.URL)
	}
	for _, key := range []string{"NO_PROXY", "no_proxy"} {
		t.Setenv(key, "")
	}
}

func TestWorkspaceDownloadDiagnostics(t *testing.T) {
	if systemCurl() == "" {
		t.Skip("system curl unavailable")
	}
	localSkillTestHome(t)
	workspace := t.TempDir()
	configureWorkspaceDownloadProxy(t, workspace, []byte("%PDF-PRIVATE_BODY"))
	for _, tc := range []struct {
		name, url, code, phase, reason, message string
	}{
		{"target", "http://127.0.0.1/PRIVATE_URL", "permission", "validate_target", "target_rejected", "只允许读取公开 HTTP(S) 网页"},
		{"credentials", workspaceTestTarget + "paper?token=PRIVATE_SECRET", "permission", "validate_target", "query_rejected", "仅接受无凭据的公开链接"},
		{"proxy", workspaceTestTarget + "paper", "configuration", "proxy", "unsupported_proxy", "当前代理不支持受控下载，请手动下载"},
		{"launch", workspaceTestTarget + "disconnect", "network", "curl", "curl_failed", "受控下载失败，请检查系统 curl、网络或文件大小"},
		{"transfer", workspaceTestTarget + "partial", "network", "download", "incomplete_body", "受控下载失败，请检查系统 curl、网络或文件大小"},
		{"response", workspaceTestTarget + "denied", "upstream", "response", "unexpected_status", "来源未返回完整文件，请检查公开链接或稍后再试"},
		{"stage", workspaceTestTarget + "paper", "save", "stage_file", "create_failed", "无法安全保存下载文件，请检查工作区权限和文件系统"},
		{"cancel", workspaceTestTarget + "paper", "canceled", "cancel", "context_canceled", ""},
		{"publish", workspaceTestTarget + "collision", "save", "publish_file", "link_failed", "无法安全保存下载文件，请检查工作区权限和文件系统"},
		{"success", workspaceTestTarget + "paper", "", "", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			logs, ctx := libraryToolTestLogs(t, s)
			chat := &chatInput{server: s, SessionID: id(), piRunID: "run-download", WorkDirectory: workspace}
			root, err := openScopedWorkspace(workspace)
			if err != nil {
				t.Fatal(err)
			}
			defer root.Close()
			status := "failed"
			switch tc.name {
			case "proxy":
				for _, key := range []string{"HTTP_PROXY", "http_proxy"} {
					t.Setenv(key, "http://user:PRIVATE_PROXY@127.0.0.1:1")
				}
			case "stage":
				root.Close()
			case "cancel":
				cancelled, stop := context.WithCancel(ctx)
				stop()
				ctx, status = cancelled, "cancelled"
			case "success":
				status = "completed"
			}
			args := json.RawMessage(jsonText(map[string]string{"url": tc.url}))
			out, err := chat.callScopedWorkspaceTool(ctx, root, workWorkspaceWrite, "workspace_curl", args, "run:download")
			if err != ctx.Err() || len(chat.Tools) != 1 || chat.Tools[0].Status != status {
				t.Fatalf("unexpected tool outcome: %+v %v", chat.Tools, err)
			}
			if status == "failed" && (chat.Tools[0].Detail != tc.message || !strings.Contains(jsonText(out), "workspace_tool_failed")) {
				t.Fatalf("changed user result: %+v", out)
			}
			events := libraryToolExportedEvents(t, logs, s.Store.Root, workspace, "PRIVATE_", "http://", "93.184.216.34", "download-", "exit status", "file already exists", "受控下载失败")
			count := 0
			for _, event := range events {
				if event["event"] != "chat.workspace.download" {
					continue
				}
				count++
				if event["status"] != status || event["requestId"] != "chat-request" || event["runId"] != chat.piRunID || event["permission"] != workWorkspaceWrite || event["durationMs"] == nil {
					t.Fatalf("missing download context: %+v", event)
				}
				if status == "completed" {
					if event["errorCode"] != nil || event["reasonCode"] != nil {
						t.Fatalf("false failure on success: %+v", event)
					}
				} else if event["errorCode"] != tc.code || event["phase"] != tc.phase || event["reasonCode"] != tc.reason {
					t.Fatalf("wrong download classification: %+v", event)
				}
			}
			if count != 1 {
				t.Fatalf("expected one terminal download event, got %d", count)
			}
		})
	}
}

func TestPiControlledWorkspaceImport(t *testing.T) {
	if systemCurl() == "" {
		t.Skip("system curl unavailable")
	}
	piTestRuntime(t)
	home := localSkillTestHome(t)
	writeLocalSkillTestFile(t, filepath.Join(home, ".curlrc"), "output = compromised\n")
	s := testServer(t)
	scholarFixture(t, s)
	pdf, err := examplePaper.ReadFile("example-paper/paper.pdf")
	if err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	const target = workspaceTestTarget
	configureWorkspaceDownloadProxy(t, workspace, pdf)
	root, err := openScopedWorkspace(workspace)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := downloadWorkspaceFile(cancelled, root, target+"paper"); err == nil {
		t.Fatal("cancelled download succeeded")
	}
	for _, suffix := range []string{"bad", "partial"} {
		if _, err := downloadWorkspaceFile(t.Context(), root, target+suffix); err == nil {
			t.Fatal("accepted", suffix)
		}
	}
	calls := 0
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Messages []toolCompletionMessage
			Tools    []struct{ Function struct{ Name string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			return
		}
		last, _ := payload.Messages[len(payload.Messages)-1].Content.(string)
		calls++
		switch calls {
		case 1:
			for _, tool := range payload.Tools {
				if tool.Function.Name == "bash" || tool.Function.Name == "powershell" {
					t.Error("workspace-write exposed a shell")
				}
			}
			writeToolReply(w, "library_import_paper", jsonText(map[string]string{"ref": s.scholar.Crossref + "missing"}))
		case 2:
			if !strings.Contains(jsonText(payload.Messages), "调用 workspace_curl") {
				t.Error("no controlled recovery after retrieval failure")
			}
			writeToolReply(w, "workspace_curl", jsonText(map[string]string{"url": target + "paper"}))
		case 3:
			var receipt struct{ Path string }
			if json.Unmarshal([]byte(last), &receipt) != nil || filepath.Ext(receipt.Path) != ".pdf" {
				t.Error("missing download receipt:", last)
				writeConversationReply(w, "failed", "")
				return
			}
			writeToolReply(w, "library_import", jsonText(libraryImportRequest{Paths: []string{receipt.Path}, Library: "papers"}))
		case 4:
			if !strings.Contains(last, `"status":"imported"`) {
				t.Error(last)
			}
			writeConversationReply(w, "done", "")
		default:
			t.Error("unexpected extra call")
			writeConversationReply(w, "failed", "")
		}
	}))
	defer model.Close()
	chat := &chatInput{server: s, SessionID: id(), WorkDirectory: workspace, WorkPermission: workWorkspaceWrite, Question: "导入论文"}
	result, err := streamPiChat(t.Context(), APIConnection{URL: model.URL, Key: "fixture"}, completionRequest{Model: "test", Tools: true}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	if err != nil || result.Text != "done" {
		t.Fatal(err, result.Text)
	}
	entries, err := os.ReadDir(workspace)
	if err != nil || len(entries) != 1 || filepath.Ext(entries[0].Name()) != ".pdf" {
		t.Fatal("unexpected workspace files", entries, err)
	}
	docs, err := s.Store.Documents()
	if err != nil || len(docs) != 1 || docs[0].Library != "papers" {
		t.Fatal(docs, err)
	}
	if saved, err := os.ReadFile(s.Store.File(docs[0])); err != nil || !bytes.Equal(saved, pdf) {
		t.Fatal("paper did not survive redirect and import", err)
	}
}
