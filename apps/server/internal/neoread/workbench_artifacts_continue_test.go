package neoread

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestWorkbenchFileArtifactsSurviveContinue(t *testing.T) {
	piTestRuntime(t)
	const (
		firstName  = "evidence.txt"
		secondName = "notes.md"
		firstText  = "original bytes"
		secondText = "# Notes\n\nSupporting material"
		report     = "# Summary\n\nThe requested report."
		answer     = "已提交文件与报告。"
	)
	for _, scenario := range []struct {
		name    string
		replace func(string) error
		failure error
		cancel  bool
	}{
		{name: "unchanged"},
		{name: "cancelled after staging", cancel: true},
		{name: "changed with same size and mtime", failure: errWorkbenchArtifactChanged, replace: func(filename string) error {
			info, err := os.Stat(filename)
			if err != nil {
				return err
			}
			if err := os.WriteFile(filename, []byte(strings.Replace(secondText, "Notes", "Other", 1)), 0600); err != nil {
				return err
			}
			return os.Chtimes(filename, info.ModTime(), info.ModTime())
		}},
		{name: "missing", failure: errWorkbenchArtifactMissing, replace: os.Remove},
		{name: "symlink", failure: errWorkbenchArtifactMissing, replace: func(filename string) error {
			target := filename + ".same"
			if err := os.Rename(filename, target); err != nil {
				return err
			}
			return os.Symlink(filepath.Base(target), filename)
		}},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			s, _ := prepareConversationFixture(t)
			workspace := registerWorkspaceTest(t, s, t.TempDir())
			for name, text := range map[string]string{firstName: firstText, secondName: secondText} {
				if err := os.WriteFile(filepath.Join(workspace.Directory, name), []byte(text), 0600); err != nil {
					t.Fatal(err)
				}
			}
			stamp := time.Unix(1_700_000_000, 0)
			if err := os.Chtimes(filepath.Join(workspace.Directory, secondName), stamp, stamp); err != nil {
				t.Fatal(err)
			}
			var calls, continuedCalls atomic.Int32
			var continuing atomic.Bool
			modelStarted := make(chan struct{}, 1)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if continueTestModels(w, r) {
					return
				}
				raw, err := io.ReadAll(r.Body)
				if err != nil {
					return
				}
				switch calls.Add(1) {
				case 1:
					writeToolReply(w, workbenchArtifactToolName, jsonText(map[string]string{"title": "Evidence", "path": firstName}))
					return
				case 2:
					writeToolReply(w, workbenchArtifactToolName, jsonText(map[string]any{"title": "Summary", "markdown": report, "publish": true}))
					return
				case 3:
					writeToolReply(w, workbenchArtifactToolName, jsonText(map[string]string{"title": "Notes", "path": secondName}))
					return
				}
				if !continuing.Load() {
					if scenario.cancel {
						select {
						case modelStarted <- struct{}{}:
						default:
						}
						<-r.Context().Done()
						return
					}
					w.WriteHeader(http.StatusBadGateway)
					return
				}
				if continuedCalls.Add(1) != 1 || strings.Count(string(raw), "staged") != 3 {
					t.Error("continued model did not receive exactly the original tool results")
				}
				// A source can change even after the continuation has been admitted.
				if scenario.replace != nil {
					if err := scenario.replace(filepath.Join(workspace.Directory, secondName)); err != nil {
						t.Errorf("changing the staged source: %v", err)
						return
					}
				}
				writeAPIReply(w, answer)
			}))
			defer upstream.Close()
			defer upstream.CloseClientConnections()
			configureDocumentAPI(t, s, upstream.URL)
			session := decodeBody[ChatSession](t, workspaceRequest(t, s, "POST", workspaceGlobalChatsPath,
				jsonText(map[string]string{"provider": "api", "workspaceId": workspace.ID}), 201))
			thread := workspaceGlobalChatsPath + "/" + session.ID
			run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", thread+"/chat",
				`{"provider":"api","prompt":"Present both files and publish a summary","context":""}`, 202))
			runPath := thread + "/runs/" + run.ID
			wantStatus := "failed"
			if scenario.cancel {
				select {
				case <-modelStarted:
				case <-time.After(10 * time.Second):
					t.Fatal("model did not reach the post-tool checkpoint")
				}
				workspaceRequest(t, s, "POST", runPath+"/cancel", "", 200)
				wantStatus = "cancelled"
			}
			failed := awaitRunTest(t, s, run)
			if failed.Status != wantStatus || !failed.Resumable || failed.Checkpoint == nil {
				t.Fatalf("run did not leave a continuation: %+v", failed.ChatRun)
			}
			files := failed.Checkpoint.FileArtifacts
			if len(files) != 2 || files[0].RelativePath != firstName || files[1].RelativePath != secondName {
				t.Fatalf("persisted files were missing or out of order: %+v", files)
			}
			outputs := func() []workbenchArtifact {
				return decodeBody[[]workbenchArtifact](t, workspaceRequest(t, s, "GET", workbenchArtifactTestPath, "", 200))
			}
			if artifacts := outputs(); len(artifacts) != 0 {
				t.Fatalf("failed run published staged artifacts: %+v", artifacts)
			}
			continuing.Store(true)
			workspaceRequest(t, s, "POST", runPath+"/continue", "", 202)
			done := awaitRunTest(t, s, run)
			if continuedCalls.Load() != 1 {
				t.Fatalf("expected exactly one resumed model request, got %d", continuedCalls.Load())
			}
			messages := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", thread+"/messages", "", 200))
			artifacts := outputs()
			if scenario.failure != nil {
				if done.Status != "failed" || done.Resumable || !strings.Contains(done.Error, scenario.failure.Error()) || strings.Contains(done.Error, secondName) {
					t.Fatalf("stale file did not fail safely: %+v", done.ChatRun)
				}
				if len(messages) != 1 || len(artifacts) != 0 {
					t.Fatalf("stale file left a partial answer or artifacts: messages=%+v outputs=%+v", messages, artifacts)
				}
				workspaceRequest(t, s, "POST", runPath+"/continue", "", 409)
				return
			}
			if done.Status != "completed" || done.Resumable || len(messages) != 2 || messages[1].Content != answer || len(artifacts) != 3 {
				t.Fatalf("continuation did not publish the full answer: run=%+v messages=%+v outputs=%+v", done.ChatRun, messages, artifacts)
			}
			for _, a := range artifacts {
				if a.ChatRunID != run.ID || a.WorkspaceID != workspace.ID || a.MessageID != messages[1].ID {
					t.Fatalf("artifact lost its origin: %+v", a)
				}
				artifactPath := workbenchArtifactTestPath + "/" + a.ID
				var want, media, title string
				switch a.Filename {
				case firstName:
					want, media, title = firstText, "text/plain", "Evidence"
				case secondName:
					want, media, title = secondText, "text/markdown", "Notes"
				default:
					detail := decodeBody[workbenchArtifactDetail](t, workspaceRequest(t, s, "GET", artifactPath, "", 200))
					if a.Kind != "markdown" || a.Title != "Summary" || detail.Content != report {
						t.Fatalf("Markdown report or publish intent not restored: %+v", detail)
					}
					continue
				}
				if a.Kind != "file" || a.MediaType != media || a.Title != title || a.Size == nil || *a.Size != int64(len(want)) {
					t.Fatalf("file metadata lost on continuation: %+v", a)
				}
				if got := string(workspaceRequest(t, s, "GET", artifactPath+"/file", "", 200)); got != want {
					t.Fatalf("file contents differ: got %q, want %q", got, want)
				}
			}
		})
	}
}
