package neoread

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestPiReaderPaperSkillPerTurn(t *testing.T) {
	piTestRuntime(t)
	localSkillTestHome(t)
	t.Chdir(t.TempDir())
	s, _ := prepareConversationFixture(t)
	var calls atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		var request struct {
			Messages []toolCompletionMessage
			Tools    []struct{ Function struct{ Name string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		turn := calls.Add(1)
		messages := jsonText(request.Messages)
		if strings.Count(messages, "/abs/") != int(turn%2) || strings.Contains(messages, "curl") != (turn == 1) {
			t.Errorf("turn %d leaked or omitted guidance: %s", turn, messages)
		}
		if turn == 3 {
			for _, tool := range request.Tools {
				switch tool.Function.Name {
				case "bash", "powershell", "library_import", "library_import_paper", "library_paper_guide":
					t.Errorf("reader selection expanded permission: %s", tool.Function.Name)
				}
			}
		}
		writeConversationReply(w, "ok", "")
	}))
	defer model.Close()
	configureDocumentAPI(t, s, model.URL)
	session := createSessionTest(t, s)
	path := "/api/documents/doc/chat-sessions/" + session.ID
	workspace := t.TempDir()
	for i, permission := range []string{workFullAccess, "", workReadOnly} {
		if permission != "" {
			patch := jsonText(map[string]string{"mode": "work", "workDirectory": workspace, "workPermission": permission})
			if out := request(t, s, "PATCH", path, strings.NewReader(patch)); out.Code != 200 {
				t.Fatal(out.Code, out.Body.String())
			}
		}
		input := map[string]string{"provider": "api", "context": "", "prompt": "解释摘要", "userMessageId": id()}
		if i != 1 {
			input["skill"] = "paper-acquisition"
		}
		out := request(t, s, "POST", path+"/chat", strings.NewReader(jsonText(input)))
		if out.Code != 202 {
			t.Fatal(out.Code, out.Body.String())
		}
		result := awaitRunTest(t, s, decodeBody[ChatRun](t, out.Body.Bytes()))
		if result.Status != "completed" || int(calls.Load()) != i+1 {
			t.Fatal(result.Status, result.Error, calls.Load())
		}
	}
}

func TestPiPaperSkillLocalFallback(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Bash fixture")
	}
	if _, err := exec.LookPath("curl"); err != nil {
		t.Skip("curl unavailable")
	}
	piTestRuntime(t)
	localSkillTestHome(t)
	s := testServer(t)
	scholarFixture(t, s)
	pdf, err := examplePaper.ReadFile("example-paper/paper.pdf")
	if err != nil {
		t.Fatal(err)
	}
	// Loopback fixture only: never contact an external publisher from tests.
	var downloads atomic.Int32
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		downloads.Add(1)
		w.Header().Set("Content-Type", "application/pdf")
		w.Write(pdf)
	}))
	defer source.Close()
	workspace := t.TempDir()
	file := filepath.Join(workspace, "copy.pdf")
	args := jsonText(libraryImportRequest{Paths: []string{file}, Library: "papers"})
	var calls atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Messages []toolCompletionMessage }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
			return
		}
		last, _ := payload.Messages[len(payload.Messages)-1].Content.(string)
		switch calls.Add(1) {
		case 1:
			writeToolReply(w, "library_import_paper", jsonText(map[string]string{"ref": s.scholar.Crossref + "missing"}))
		case 2:
			if !strings.Contains(last, "resolve_paper") || !strings.Contains(jsonText(payload.Messages), "curl") {
				t.Error("missing download path after acquisition failure")
			}
			writeToolReply(w, "bash", jsonText(map[string]string{"command": "curl -q -gfSs --max-time 10 --max-filesize 536870912 -o copy.pdf -- " + source.URL}))
		case 3:
			data, err := os.ReadFile(file)
			if err != nil || !bytes.HasPrefix(data, []byte("%PDF-")) || !bytes.Equal(data, pdf) {
				t.Errorf("wrong paper: %v %s", err, last)
				writeConversationReply(w, "failed", "")
				return
			}
			writeToolReply(w, "library_import", args)
		case 4:
			var receipt libraryImportResult
			if json.Unmarshal([]byte(last), &receipt) != nil || len(receipt.Items) != 1 || receipt.Items[0].Status != "imported" {
				t.Errorf("missing imported receipt: %s", last)
			}
			writeToolReply(w, "bash", `{"command":"rm -- copy.pdf"}`)
		case 5:
			writeConversationReply(w, "done", "")
		default:
			t.Error("unexpected extra call")
			writeConversationReply(w, "failed", "")
		}
	}))
	defer model.Close()
	chat := &chatInput{server: s, SessionID: id(), WorkDirectory: workspace, WorkPermission: workFullAccess, Question: "导入论文"}
	result, err := streamPiChat(t.Context(), APIConnection{URL: model.URL, Key: "fixture"}, completionRequest{Model: "test", Tools: true}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	if err != nil || result.Text != "done" || downloads.Load() != 1 {
		t.Fatal(err, result.Text, downloads.Load())
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("temporary copy not removed")
	}
	// An independent re-import must return the same paper without a download.
	if err := os.WriteFile(file, pdf, 0600); err != nil {
		t.Fatal(err)
	}
	duplicate, err := s.importChatFiles(t.Context(), json.RawMessage(args), &libraryToolReport{})
	if err != nil || len(duplicate.Items) != 1 || duplicate.Items[0].Status != "existing" {
		t.Fatalf("duplicate receipt: %+v %v", duplicate, err)
	}
	docs, err := s.Store.Documents()
	if err != nil || len(docs) != 1 || docs[0].Library != "papers" || docs[0].ID != duplicate.Items[0].Document.ID {
		t.Fatalf("unexpected library: %v %v", docs, err)
	}
}
