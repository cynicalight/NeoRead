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
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestLibraryAttachmentPathBoundaries(t *testing.T) {
	s := scopedLibraryFixture(t)
	data := []byte{'P', 'K', 3, 4, 0, 0xff}
	file := addedAttachment(t, s, "doc", "补充 '$(echo x); [1].xlsx", data)
	otherData := []byte{0x89, 'P', 'N', 'G', 0}
	other := addedAttachment(t, s, "abcd-paper", "other.png", otherData)
	if w := attachmentJSON(t, s, "/api/documents/doc/attachments", `{"url":"https://example.org/data"}`); w.Code != 201 {
		t.Fatal(w.Code)
	}
	root, err := filepath.EvalSymlinks(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	blob := filepath.Join(root, "attachments", fmt.Sprintf("%x", sha256.Sum256(data)))
	chat := &chatInput{server: s, SessionID: "reader", DocumentID: "doc", WorkDirectory: t.TempDir(), WorkPermission: workFullAccess}
	list := func(args string, wantPath bool) {
		t.Helper()
		raw := callScopedLibraryTool(t, chat, "library_attachments", args)
		result := decodeBody[struct{ Items []map[string]any }](t, raw)
		expected, expectedPath := file, blob
		if args == `{"document":"abcd-paper"}` {
			expected = other
			expectedPath = filepath.Join(root, "attachments", fmt.Sprintf("%x", sha256.Sum256(otherData)))
		}
		if !bytes.Contains(raw, []byte(expected.ID)) {
			t.Fatalf("expected file metadata: %s", raw)
		}
		for _, item := range result.Items {
			path, present := item["localPath"]
			if wantPath && item["id"] == expected.ID {
				if path != expectedPath || item["filename"] != expected.Filename || item["size"] != float64(expected.Size) || item["mediaType"] != expected.MediaType {
					t.Fatalf("wrong file metadata: %v", item)
				}
			} else if present {
				t.Fatalf("unexpected localPath for %v", item["id"])
			}
		}
	}
	list(`{}`, true)
	if strings.Contains(jsonText(chat.toolSnapshot()), filepath.Base(blob)) {
		t.Fatal("attachment trace exposed the private path")
	}
	if raw := workspaceRequest(t, s, "GET", "/api/documents/doc/attachments", "", 200); bytes.Contains(raw, []byte("localPath")) || bytes.Contains(raw, []byte(filepath.Base(blob))) {
		t.Fatal("public attachment metadata includes a path or hash")
	}
	chat.WorkPermission = workDefault
	list(`{"document":"abcd-paper"}`, true)
	chat.Libraries = []string{"books"}
	expectScopedLibraryRejection(t, chat, "library_attachments", `{"document":"abcd-paper"}`, "document_not_found")
	chat.Libraries = nil
	expectScopedLibraryRejection(t, chat, "library_attachments", jsonText(map[string]string{"attachment": other.ID}), "attachment_not_found")
	chat.DocumentID, chat.DocumentIDs = "", []string{"doc"}
	expectScopedLibraryRejection(t, chat, "library_attachments", `{"document":"abcd-paper"}`, "document_not_found")
	expectScopedLibraryRejection(t, chat, "library_attachments", `{"document":"doc","localPath":"/forged"}`, "invalid_attachment_arguments")
	const args = `{"document":"doc"}`
	chat.AutomationID = "task"
	list(args, false)
	chat.AutomationID = ""
	chat.AutomationSession = true
	list(args, false)
	chat.AutomationSession = false
	for _, mode := range []string{workReadOnly, workWorkspaceWrite, ""} {
		chat.WorkPermission = mode
		list(args, false)
	}
	chat.WorkPermission, chat.WorkDirectory = workFullAccess, ""
	list(args, false)
	chat.WorkDirectory = t.TempDir()
	list(args, true)
	if err := os.Remove(blob); err != nil {
		t.Fatal(err)
	}
	list(args, false)
	if _, err := s.Store.DB.Exec("UPDATE paper_attachments SET sha256='../neoread.sqlite' WHERE id=?", file.ID); err != nil {
		t.Fatal(err)
	}
	list(args, false)
}

func TestLibraryAttachmentRejectsSymlinks(t *testing.T) {
	s := textFixture(t)
	data := []byte("sample")
	item := addedAttachment(t, s, "doc", "sample", data)
	dir := filepath.Join(s.Store.Root, "attachments")
	name := fmt.Sprintf("%x", sha256.Sum256(data))
	outside := filepath.Join(s.Store.Root, "originals")
	if err := os.Rename(dir, outside); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, dir); err != nil {
		if runtime.GOOS == "windows" {
			t.Skip("directory symlinks unavailable", err)
		}
		t.Fatal(err)
	}
	chat := &chatInput{server: s, SessionID: "reader", DocumentID: "doc", WorkDirectory: t.TempDir(), WorkPermission: workFullAccess}
	check := func() {
		t.Helper()
		raw := callScopedLibraryTool(t, chat, "library_attachments", `{}`)
		if !bytes.Contains(raw, []byte(item.ID)) || bytes.Contains(raw, []byte("localPath")) {
			t.Fatal("symlink was followed or metadata was lost")
		}
		expectScopedLibraryRejection(t, chat, "library_attachments", jsonText(map[string]string{"attachment": item.ID}), "attachment_file_missing")
	}
	check()
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, name), filepath.Join(dir, name)); err != nil {
		t.Fatal(err)
	}
	check()
}

func TestPiAttachmentPathAndRevocation(t *testing.T) {
	piTestRuntime(t)
	localSkillTestHome(t)
	for _, tc := range []struct{ name, sessions, permission, args string }{
		{"reader", workspaceDocChatsPath, workFullAccess, `{}`},
		{"workbench", workspaceGlobalChatsPath, workFullAccess, `{"document":"doc"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := textFixture(t)
			workspace := registerWorkspaceTest(t, s, t.TempDir())
			session := createWorkspaceSessionTest(t, s, tc.sessions, workspace.ID)
			path := tc.sessions + "/" + session.ID
			grant := map[string]string{"workPermission": tc.permission, "trustedDirectory": workspace.Directory}
			workspaceRequest(t, s, "PATCH", path, jsonText(grant), 200)
			data := append(testPDF(1), '%', 0xff, 0, '\n')
			file := addedAttachment(t, s, "doc", "补充 $(false) '1'.pdf", data)
			root, err := filepath.EvalSymlinks(s.Store.Root)
			if err != nil {
				t.Fatal(err)
			}
			blob := filepath.Join(root, "attachments", fmt.Sprintf("%x", sha256.Sum256(data)))
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
					return
				}
				var input struct {
					Messages []toolCompletionMessage
					Tools    []struct {
						Function struct{ Name, Description string }
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&input); err != nil || len(input.Messages) == 0 {
					t.Error("invalid model request", err)
					w.WriteHeader(400)
					return
				}
				step := calls.Add(1)
				last, _ := input.Messages[len(input.Messages)-1].Content.(string)
				switch step {
				case 1, 4:
					var shell, paths bool
					for _, tool := range input.Tools {
						switch tool.Function.Name {
						case "bash", "powershell":
							shell = true
						case "library_attachments":
							paths = strings.Contains(tool.Function.Description, "localPath")
						}
					}
					if shell != (step == 1) || paths != shell || strings.Contains(jsonText(input.Messages), filepath.Base(blob)) {
						t.Error("unexpected native tools, path instructions or replayed path", step)
					}
					writeToolReply(w, "library_attachments", tc.args)
				case 2:
					var result struct {
						Items []struct{ ID, Filename, LocalPath string }
					}
					if json.Unmarshal([]byte(last), &result) != nil || len(result.Items) != 1 || result.Items[0].ID != file.ID || result.Items[0].Filename != file.Filename || result.Items[0].LocalPath != blob {
						t.Error("model did not receive the original extensionless path")
						w.WriteHeader(400)
						return
					}
					local := result.Items[0].LocalPath
					shell, cmd := "bash", "base64 < '"+strings.ReplaceAll(local, "'", "'\\''")+"' | tr -d '\\r\\n'"
					if runtime.GOOS == "windows" {
						shell, cmd = "powershell", "[Convert]::ToBase64String([IO.File]::ReadAllBytes('"+strings.ReplaceAll(local, "'", "''")+"'))"
					}
					writeToolReply(w, shell, jsonText(map[string]string{"command": cmd}))
				case 3:
					if !strings.Contains(last, base64.StdEncoding.EncodeToString(data)) {
						t.Error("native tool did not return the binary fixture")
					}
					writeConversationReply(w, "Read the sample.", "")
				case 5:
					if !strings.Contains(last, file.ID) || strings.Contains(last, "localPath") || strings.Contains(jsonText(input.Messages), filepath.Base(blob)) {
						t.Error("read-only turn lost metadata or retained native path")
					}
					writeConversationReply(w, "Metadata only.", "")
				default:
					t.Errorf("unexpected provider request %d", step)
					w.WriteHeader(400)
				}
			}))
			defer upstream.Close()
			configureDocumentAPI(t, s, upstream.URL)
			send := func(want int32) {
				t.Helper()
				body := map[string]any{"provider": "api", "prompt": "Inspect the supplement", "context": "", "userMessageId": id()}
				if tc.sessions == workspaceGlobalChatsPath {
					body["documentIds"] = []string{"doc"}
				}
				raw := workspaceRequest(t, s, "POST", path+"/chat", jsonText(body), 202)
				run := awaitRunTest(t, s, decodeBody[ChatRun](t, raw))
				if run.Status != "completed" || calls.Load() != want {
					t.Fatalf("step %d: %s %s", calls.Load(), run.Status, run.Error)
				}
			}
			send(3)
			workspaceRequest(t, s, "PATCH", path, `{"workPermission":"read-only"}`, 200)
			send(5)
			if got, err := os.ReadFile(blob); err != nil || !bytes.Equal(got, data) {
				t.Fatal("original changed", err)
			}
		})
	}
}
