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
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func agentAPIOptions(t *testing.T, url string) AgentOptions {
	t.Helper()
	directory, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return AgentOptions{Provider: "api", Model: "test", Prompt: "read the test", Workspace: directory, Permission: "read-only", Approval: "default", Library: "papers", APIURL: url, APITools: true}
}

func TestAgentCLIFocusBoundaries(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("model contacted without valid focus, scope and index")
		w.WriteHeader(400)
	}))
	defer server.Close()
	t.Setenv("NEOREAD_CORPUS_PROCESSOR", "")
	t.Setenv("NEOREAD_PROCESSOR", "")
	base := agentAPIOptions(t, server.URL)
	base.Permission = workDefault
	base.Library = "books"
	const pdf, book = "reading-notes.pdf", "the-art-of-reading.epub"
	agentSample(t, base.Workspace, pdf)
	agentSample(t, base.Workspace, book)
	for _, tc := range []struct {
		focus, href string
		page        int
		documents   []string
		want        string
	}{
		{"../outside.pdf", "", 0, nil, "工作区内"},
		{"papers:" + pdf, "", 0, nil, "书库范围"},
		{book, "", 0, []string{pdf}, "--document"},
		{book, "EPUB/missing.xhtml", 0, nil, "--href"},
		{pdf, "", 8, nil, "--page"},
		{pdf, "", 2, nil, "全文检索"},
	} {
		o := base
		o.FocusDocument, o.Href, o.Page, o.Documents = tc.focus, tc.href, tc.page, tc.documents
		var out bytes.Buffer
		err := RunAgent(t.Context(), o, "", &out, nil)
		if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(out.String(), `"event":"done"`) {
			t.Fatalf("focus %q: expected %q, got %v, %s", tc.focus, tc.want, err, out.String())
		}
	}
}

func TestAgentCLIAPI(t *testing.T) {
	piTestRuntime(t)
	for _, protocol := range []string{"openai", "responses", "anthropic", "gemini"} {
		t.Run(protocol, func(t *testing.T) {
			const key = "fixture-private-auth"
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				calls.Add(1)
				if r.Header.Get("Authorization") != "Bearer "+key && r.Header.Get("X-Api-Key") != key && r.Header.Get("X-Goog-Api-Key") != key {
					t.Error("missing key")
				}
				if !bytes.Contains(raw, []byte("read the test")) || bytes.Contains(raw, []byte("\"bash\"")) || bytes.Contains(raw, []byte("\"library_import\"")) || !bytes.Contains(raw, []byte(`"read"`)) {
					t.Error("wrong prompt or permission")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, translationWire(protocol, "completed"))
			}))
			defer upstream.Close()
			o := agentAPIOptions(t, upstream.URL)
			o.Protocol = protocol
			var out bytes.Buffer
			err := RunAgent(t.Context(), o, key, &out, nil)
			if err != nil || calls.Load() != 1 || !strings.Contains(out.String(), `"event":"done"`) || !strings.Contains(out.String(), `"text":"completed"`) || !strings.Contains(out.String(), `"totalTokens":`) || strings.Contains(out.String(), key) {
				t.Fatalf("%v calls=%d output=%s", err, calls.Load(), out.String())
			}
		})
	}
}
func TestAgentCLIImportRequiresApprovalAndDeduplicates(t *testing.T) {
	piTestRuntime(t)
	src, err := filepath.Abs("../../../web/public/samples/reading-notes.pdf")
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		switch calls.Add(1) {
		case 1, 2:
			writeToolReply(w, "library_import", jsonText(libraryImportRequest{Library: "papers", Paths: []string{src}}))
		case 3:
			if !bytes.Contains(raw, []byte("imported")) || !bytes.Contains(raw, []byte("existing")) {
				t.Error("tool results were not preserved")
			}
			writeAPIReply(w, "imported once")
		default:
			t.Error("unexpected replay")
			w.WriteHeader(400)
		}
	}))
	defer upstream.Close()
	o := agentAPIOptions(t, upstream.URL)
	o.Permission = workFullAccess
	o.TrustExtensions = true
	o.Approval = "each"
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err == nil || calls.Load() != 0 {
		t.Fatal("implicit native authorization")
	}
	o.ConfirmWorkspace = o.Workspace
	o.LibraryOut = filepath.Join(t.TempDir(), "library")
	approvals := 0
	if err := RunAgent(t.Context(), o, "", &out, func(_ context.Context, question string, canRemember bool) string {
		approvals++
		if !strings.Contains(question, "library_import") || canRemember {
			t.Fatal("incorrect per-call approval")
		}
		return "approve"
	}); err != nil {
		t.Fatal(err, out.String())
	}
	if approvals != 2 || calls.Load() != 3 || !strings.Contains(out.String(), `"name":"library_import"`) {
		t.Fatal("expected exactly two authorized imports", out.String())
	}
	store, err := OpenStore(o.LibraryOut)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	var grants int
	if err := store.DB.QueryRow("SELECT COUNT(*) FROM chat_work_permissions").Scan(&grants); err != nil || grants != 0 {
		t.Fatal("exported library retained work or extension grants", err)
	}
	docs, err := store.Documents()
	if err != nil || len(docs) != 1 {
		t.Fatal("expected one document", err)
	}
	expected, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	actual, err := os.ReadFile(store.File(docs[0]))
	if err != nil || !bytes.Equal(actual, expected) {
		t.Fatal("wrong file")
	}
}
func TestAgentCLICancellationAndFailure(t *testing.T) {
	piTestRuntime(t)
	for _, interrupt := range []bool{true, false} {
		var calls atomic.Int32
		ctx, cancel := context.WithCancel(t.Context())
		var out bytes.Buffer
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			if !interrupt {
				http.Error(w, "fixture-private-body", 503)
				return
			}
			cancel()
			select {
			case <-r.Context().Done():
			case <-time.After(2 * time.Second):
			}
		}))
		o := agentAPIOptions(t, upstream.URL)
		err := RunAgent(ctx, o, "", &out, nil)
		cancel()
		upstream.Close()
		if err == nil || calls.Load() != 1 || strings.Contains(out.String(), `"event":"done"`) || strings.Contains(err.Error(), "fixture-private-body") {
			t.Fatal("incorrect failure or replay", err, calls.Load())
		}
	}
}

func TestAgentCLITemporaryWorkspace(t *testing.T) {
	piTestRuntime(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeAPIReply(w, "finished")
	}))
	defer server.Close()
	o := agentAPIOptions(t, server.URL)
	o.Permission, o.Workspace = workDefault, ""
	o.LibraryOut = filepath.Join(t.TempDir(), "library")
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err != nil {
		t.Fatal(err)
	}
	var started struct{ SessionID, Workspace string }
	if err := json.NewDecoder(&out).Decode(&started); err != nil || started.Workspace == "" {
		t.Fatal("missing temporary workspace", err)
	}
	if _, err := os.Stat(started.Workspace); !os.IsNotExist(err) {
		t.Fatal("temporary workspace not removed", err)
	}
	store, err := OpenStore(o.LibraryOut)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	session, err := store.chatSession("", started.SessionID)
	if err != nil || session.WorkDirectory != "" || session.WorkPermission != workReadOnly || session.WorkExtensions {
		t.Fatal("exported session retained a temporary workspace or permissions", err)
	}
	var registered bool
	if err := store.DB.QueryRow("SELECT EXISTS(SELECT 1 FROM chat_workspace_registry WHERE directory=?)", started.Workspace).Scan(&registered); err != nil || registered {
		t.Fatal("deleted workspace still registered", err)
	}
}

func TestAgentCLIScriptedApprovalScope(t *testing.T) {
	piTestRuntime(t)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch calls.Add(1) {
		case 1, 2:
			writeToolReply(w, "write", `{"path":"note.md","content":"allowed"}`)
		case 3:
			writeToolReply(w, "write", `{"path":"note.md","content":"not-approved"}`)
		default:
			writeAPIReply(w, "finished")
		}
	}))
	defer server.Close()
	o := agentAPIOptions(t, server.URL)
	o.Permission = workDefault
	o.ApprovalAnswers = []string{"session"}
	note := filepath.Join(o.Workspace, "note.md")
	if err := os.WriteFile(note, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	err := RunAgent(t.Context(), o, "", &out, func(context.Context, string, bool) string {
		t.Fatal("scripted answers must never fall through to a terminal prompt")
		return "approve"
	})
	if err != nil || calls.Load() != 4 {
		t.Fatal("scripted run did not finish", err)
	}
	data, err := os.ReadFile(note)
	if err != nil || string(data) != "allowed" {
		t.Fatal("session approval escaped its exact arguments", err)
	}
	events := out.String()
	if strings.Count(events, `"event":"approval_end"`) != 2 || !strings.Contains(events, `"decision":"session"`) || !strings.Contains(events, `"decision":"deny"`) || strings.Contains(events, "not-approved") {
		t.Fatal("incorrect or unsafe approval projection")
	}
}

func TestAgentCLIDenialPreventsNativeExecution(t *testing.T) {
	piTestRuntime(t)
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			writeToolReply(w, "bash", `{"command":"printf blocked > denied.txt"}`)
			return
		}
		writeAPIReply(w, "blocked")
	}))
	defer upstream.Close()
	o := agentAPIOptions(t, upstream.URL)
	o.ConfirmWorkspace = o.Workspace
	o.Permission = "full-access"
	o.Approval = "each"
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(o.Workspace, "denied.txt")); !os.IsNotExist(err) || !strings.Contains(out.String(), `"decision":"deny"`) {
		t.Fatal("approval was not denied")
	}
}
