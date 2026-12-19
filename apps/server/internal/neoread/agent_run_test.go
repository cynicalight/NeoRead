package neoread

import (
	"bytes"
	"context"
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
				if !bytes.Contains(raw, []byte("read the test")) || bytes.Contains(raw, []byte("\"bash\"")) || bytes.Contains(raw, []byte("\"library_import\"")) || !bytes.Contains(raw, []byte("workspace_read")) {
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
	o.Permission = "workspace-native"
	o.Approval = "each"
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err == nil || calls.Load() != 0 {
		t.Fatal("implicit native authorization")
	}
	o.ConfirmWorkspace = o.Workspace
	o.LibraryOut = filepath.Join(t.TempDir(), "library")
	approvals := 0
	if err := RunAgent(t.Context(), o, "", &out, func(_ context.Context, question string) bool {
		approvals++
		return strings.Contains(question, "library_import")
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
