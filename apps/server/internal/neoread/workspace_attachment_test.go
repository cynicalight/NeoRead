package neoread

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestWorkspaceAttachmentScopeAndPagination(t *testing.T) {
	s := scopedLibraryFixture(t)
	text := strings.Repeat("a", libraryAttachmentReadBytes-1) + "读到末尾"
	one := addedAttachment(t, s, "doc", "原件 $1", []byte(text))
	two := addedAttachment(t, s, "abcd-paper", "other.txt", []byte(text))
	chat := &chatInput{server: s, SessionID: "workbench", WorkPermission: workReadOnly}
	read := func(doc, attachment string, offset int64) (*workspaceAttachment, error) {
		t.Helper()
		args := jsonText(map[string]any{"documentId": doc, "attachmentId": attachment, "offset": offset})
		out, err := chat.runScopedWorkspaceTool(t.Context(), nil, false, "workspace_read", json.RawMessage(args))
		if err != nil {
			return nil, err
		}
		return out.(*workspaceAttachment), nil
	}
	deny := func(doc, attachment string, offset int64) {
		t.Helper()
		if _, err := read(doc, attachment, offset); err == nil {
			t.Fatal("unexpected attachment read", doc, offset)
		}
	}
	for _, item := range []PaperAttachment{one, two} {
		first, err := read(item.DocumentID, item.ID, 0)
		if err != nil || first.NextOffset != int64(len(first.Content)) || first.NextOffset == 0 {
			t.Fatal("missing continuation", err)
		}
		last, err := read(item.DocumentID, item.ID, first.NextOffset)
		if err != nil || last.NextOffset != 0 || first.Content+last.Content != text {
			t.Fatal("split UTF-8 page", err)
		}
	}
	deny("doc", one.ID, libraryAttachmentReadBytes)
	deny("doc", one.ID, int64(len(text)+1))
	deny("doc", two.ID, 0) // distinct grants, identical bytes
	deny("abcd", two.ID, 0)
	deny("doc", fmt.Sprintf("%x", sha256.Sum256([]byte(text))), 0)
	note := testNotePNG(t, 46)
	addTestNoteImage(t, s, "doc", note, "png")
	deny("doc", fmt.Sprintf("%x", sha256.Sum256(note)), 0)
	chat.DocumentIDs = []string{"doc"}
	deny(two.DocumentID, two.ID, 0)
	chat.DocumentIDs, chat.Libraries = nil, []string{"books"}
	deny("doc", one.ID, 0)
	chat.Libraries, chat.DocumentID = nil, "doc"
	deny(two.DocumentID, two.ID, 0)
	chat.DocumentID, chat.AutomationID = "", "automated"
	deny("doc", one.ID, 0)
	chat.AutomationID = ""
	chat.WorkDirectory, chat.WorkPermission = t.TempDir(), workWorkspaceWrite
	root, err := openScopedWorkspace(chat.WorkDirectory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	ref := map[string]string{"documentId": "doc", "attachmentId": one.ID}
	if _, err := chat.runScopedWorkspaceTool(t.Context(), root, false, "workspace_read", json.RawMessage(jsonText(ref))); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []struct{ tool, field, value string }{
		{"workspace_read", "path", "local.txt"}, {"workspace_read", "localPath", "/forged"},
		{"workspace_read", "attachmentId", "../neoread.sqlite"}, {"workspace_write", "content", "overwrite"},
		{"workspace_edit", "oldText", "read"}, {"workspace_list", "path", "."},
	} {
		args := map[string]string{"documentId": "doc", "attachmentId": one.ID}
		args[invalid.field] = invalid.value
		if _, err := chat.runScopedWorkspaceTool(t.Context(), root, false, invalid.tool, json.RawMessage(jsonText(args))); err == nil {
			t.Error("accepted invalid attachment selector", invalid)
		}
	}
	if _, err := s.Store.DB.Exec("UPDATE documents SET deleted_at='now' WHERE id='doc'"); err != nil {
		t.Fatal(err)
	}
	deny("doc", one.ID, libraryAttachmentReadBytes-1)
	if _, err := s.Store.DB.Exec("DELETE FROM paper_attachments WHERE id=?", two.ID); err != nil {
		t.Fatal(err)
	}
	deny(two.DocumentID, two.ID, 0)
}

func TestWorkspaceAttachmentFailures(t *testing.T) {
	s := textFixture(t)
	chat := &chatInput{server: s, DocumentID: "doc", SessionID: "reader"}
	check := func(item PaperAttachment, want string) {
		t.Helper()
		out, err := chat.readWorkspaceAttachment(t.Context(), workspaceFileArgs{DocumentID: "doc", AttachmentID: item.ID}, false)
		if err == nil || out != nil || !strings.Contains(err.Error(), want) || strings.Contains(err.Error(), s.Store.Root) {
			t.Errorf("expected %s without a local path, got %v", want, err)
		}
	}
	link := attachmentJSON(t, s, "/api/documents/doc/attachments", `{"url":"https://example.org/data"}`)
	check(decodeBody[PaperAttachment](t, link.Body.Bytes()), "链接")
	check(addedAttachment(t, s, "doc", "data.xlsx", []byte("PK\x03\x04\x00\x01")), "Office")
	check(addedAttachment(t, s, "doc", "fake.md", []byte("\x00\xff")), "二进制")
	check(addedAttachment(t, s, "doc", "photo.png", testNotePNG(t, 2)), "图片输入")
	check(addedAttachment(t, s, "doc", "fake.pdf", []byte("not a PDF")), "不是可识别")
	data := []byte("out of reach")
	item := addedAttachment(t, s, "doc", "file", data)
	blob := filepath.Join(s.Store.Root, "attachments", fmt.Sprintf("%x", sha256.Sum256(data)))
	if err := os.Remove(blob); err != nil {
		t.Fatal(err)
	}
	check(item, "尚未下载")
	outside := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(outside, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, blob); err == nil {
		check(item, "缺失")
	}
	if _, err := s.Store.DB.Exec("UPDATE paper_attachments SET sha256='../neoread.sqlite' WHERE id=?", item.ID); err != nil {
		t.Fatal(err)
	}
	check(item, "缺失")
	large := addedAttachment(t, s, "doc", "large.pdf", []byte("%PDF-1.7"))
	largePath := filepath.Join(s.Store.Root, "attachments", fmt.Sprintf("%x", sha256.Sum256([]byte("%PDF-1.7"))))
	if err := os.Truncate(largePath, (16<<20)+1); err != nil {
		t.Fatal(err)
	}
	check(large, "不完整")
	if _, err := s.Store.DB.Exec("UPDATE paper_attachments SET size=? WHERE id=?", (16<<20)+1, large.ID); err != nil {
		t.Fatal(err)
	}
	check(large, "16 MiB")
}

func TestPiWorkspaceReadAttachments(t *testing.T) {
	piTestRuntime(t)
	localSkillTestHome(t)
	processor, err := filepath.Abs("../../../processor/main.mjs")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_PROCESSOR", processor)
	t.Setenv("NEOREAD_AGENT_PDF", "")
	pdf, err := os.ReadFile("../../../web/public/samples/reading-notes.pdf")
	if err != nil {
		t.Fatal(err)
	}
	s := textFixture(t)
	picture := testNotePNG(t, 11)
	addedAttachment(t, s, "doc", "文字 (1).pdf", pdf)
	addedAttachment(t, s, "doc", "image", picture)
	noText := addedAttachment(t, s, "doc", "scan.pdf", visualPagesPDF())
	folder := registerWorkspaceTest(t, s, t.TempDir())
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, folder.ID)
	path := workspaceGlobalChatsPath + "/" + session.ID
	workspaceRequest(t, s, "PATCH", path, `{"workPermission":"read-only"}`, 200)
	outside := filepath.Join(t.TempDir(), "outside.txt")
	if err := os.WriteFile(outside, []byte("not-for-model"), 0600); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	var imageArgs string
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var payload struct {
			Messages []toolCompletionMessage
			Tools    []struct{ Function struct{ Name string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) == 0 {
			t.Error("invalid model request", err)
			w.WriteHeader(400)
			return
		}
		step := calls.Add(1)
		last, _ := payload.Messages[len(payload.Messages)-1].Content.(string)
		if strings.Contains(jsonText(payload.Messages), "not-for-model") {
			t.Error("arbitrary file leaked")
		}
		switch step {
		case 1, 6:
			var read, list bool
			for _, tool := range payload.Tools {
				switch tool.Function.Name {
				case "workspace_read":
					read = true
				case "workspace_list":
					list = true
				case "bash", "powershell", "read", "write", "edit", "workspace_write", "workspace_edit":
					t.Error("unexpected native or write access", tool.Function.Name)
				}
			}
			if !read || list != (step == 1) {
				t.Error("incorrect scoped tool catalog", step)
			}
			writeToolReply(w, "library_attachments", `{"document":"doc"}`)
		case 2, 7:
			var list struct{ Items []PaperAttachment }
			if json.Unmarshal([]byte(last), &list) != nil || len(list.Items) != 3 || strings.Contains(last, "localPath") {
				t.Error("missing or unsafe list")
				w.WriteHeader(400)
				return
			}
			var pdfArgs string
			for _, item := range list.Items {
				args := jsonText(map[string]string{"documentId": item.DocumentID, "attachmentId": item.ID})
				switch item.Filename {
				case "image":
					imageArgs = args
				case "文字 (1).pdf":
					pdfArgs = args
				}
			}
			writeToolReply(w, "workspace_read", pdfArgs)
		case 3, 8:
			if !strings.Contains(last, "Reading with a question") || strings.Contains(last, "%PDF-") {
				t.Error("expected extracted PDF text")
			}
			if step == 8 {
				writeConversationReply(w, "Read without a folder.", "")
			} else {
				writeToolReply(w, "workspace_read", imageArgs)
			}
		case 4:
			if !strings.Contains(jsonText(payload.Messages), "data:image/png;base64,"+base64.StdEncoding.EncodeToString(picture)) {
				t.Error("vision model did not receive the picture")
			}
			writeToolReply(w, "workspace_read", jsonText(map[string]string{"path": outside}))
		case 5:
			if !strings.Contains(last, "相对路径") {
				t.Error("absolute path was not rejected")
			}
			writeConversationReply(w, "Read the supplement.", "")
		default:
			t.Error("unexpected model call", step)
			w.WriteHeader(400)
		}
	}))
	defer model.Close()
	configureDocumentAPI(t, s, model.URL)
	config := s.aiConfig()
	capability := config.Capabilities["api:test"]
	capability.Vision = true
	config.Capabilities["api:test"] = capability
	if err := s.writeAIConfig(config); err != nil {
		t.Fatal(err)
	}
	body := jsonText(map[string]any{"provider": "api", "documentIds": []string{"doc"}, "prompt": "Read supplements", "context": "", "userMessageId": id()})
	raw := workspaceRequest(t, s, "POST", path+"/chat", body, 202)
	run := awaitRunTest(t, s, decodeBody[ChatRun](t, raw))
	if run.Status != "completed" || calls.Load() != 5 {
		t.Fatalf("step %d: %s %s", calls.Load(), run.Status, run.Error)
	}
	reader := &chatInput{server: s, DocumentID: "doc", SessionID: "no-directory", Question: "Read supplements"}
	if _, err := reader.readWorkspaceAttachment(t.Context(), workspaceFileArgs{DocumentID: "doc", AttachmentID: noText.ID}, false); err == nil || !strings.Contains(err.Error(), "OCR") {
		t.Error("image-only PDF did not explain the missing text layer", err)
	}
	result, err := streamPiChat(t.Context(), APIConnection{URL: model.URL, Key: "test"}, completionRequest{Model: "test", Tools: true}, AIInput{Chat: reader}, nil)
	if err != nil || calls.Load() != 8 || result.Text != "Read without a folder." {
		t.Fatal("no-directory read", calls.Load(), err)
	}
	if bytes.Contains([]byte(jsonText(reader.toolSnapshot())), []byte(s.Store.Root)) {
		t.Error("local library directory exposed in traces")
	}
}
