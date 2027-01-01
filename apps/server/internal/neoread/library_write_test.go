package neoread

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// Exercise the ordinary web subscription, not the CLI-only item projection.
func answerWorkApprovals(t *testing.T, s *Server, path string, turn ChatRun, decision string) []string {
	t.Helper()
	host := httptest.NewServer(s.Handler())
	defer host.Close()
	base := path + "/runs/" + turn.ID
	req, err := http.NewRequestWithContext(t.Context(), "GET", host.URL+base+"/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+s.Token)
	resp, err := host.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(nil, 4<<20)
	var kind string
	var calls []string
	var pending string
	for sc.Scan() {
		if event, ok := strings.CutPrefix(sc.Text(), "event: "); ok {
			kind = event
			continue
		}
		data, ok := strings.CutPrefix(sc.Text(), "data: ")
		if !ok || (kind != "approval" && kind != "approval_end") {
			continue
		}
		var v struct{ ID, Name string }
		if err := json.Unmarshal([]byte(data), &v); err != nil {
			t.Fatal(err)
		}
		if kind == "approval_end" {
			if pending != v.ID {
				t.Fatalf("wrong resolved approval %q instead of %q", v.ID, pending)
			}
			pending = ""
			continue
		}
		calls = append(calls, v.Name)
		pending = v.ID
		workspaceRequest(t, s, "POST", base+"/approvals/"+v.ID, jsonText(map[string]string{"decision": decision}), 200)
	}
	if sc.Err() != nil || pending != "" {
		t.Fatal(sc.Err(), pending)
	}
	return calls
}

func TestLibraryWriteAgentApproval(t *testing.T) {
	piTestRuntime(t)
	for _, decision := range []string{"approve", "deny"} {
		t.Run(decision, func(t *testing.T) {
			s := textFixture(t)
			steps := []struct{ name, args string }{
				{"library_note", `{"action":"append","document":"doc","body":"Saved paragraph"}`},
				{"library_tags", `{"action":"update","document":"doc","add":["reviewed"]}`},
				{"library_metadata", `{"action":"update","document":"doc","patch":{"shortTitle":"Updated short title"}}`},
				{"library_annotations", `{"action":"create","document":"doc","blockId":"p1-b2","quote":"transactions"}`},
			}
			if decision == "deny" {
				steps = steps[:1]
			}
			calls := 0
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					respond(w, 200, map[string]any{"data": []map[string]string{{"id": "test"}}})
					return
				}
				if calls < len(steps) {
					step := steps[calls]
					calls++
					writeToolReply(w, step.name, step.args)
					return
				}
				writeConversationReply(w, "Finished", "")
			}))
			defer upstream.Close()
			configureDocumentAPI(t, s, upstream.URL)
			session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
			path := workspaceGlobalChatsPath + "/" + session.ID
			run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", path+"/chat", `{"provider":"api","prompt":"Edit my paper","context":"","libraries":["papers"]}`, 202))
			approved := answerWorkApprovals(t, s, path, run, decision)
			result := awaitRunTest(t, s, run)
			if result.Status != "completed" || len(approved) != len(steps) {
				t.Fatalf("run=%+v approvals=%v", result.ChatRun, approved)
			}
			for i, step := range steps {
				if approved[i] != step.name {
					t.Fatalf("wrong approval order: %v", approved)
				}
			}
			note, err := s.Store.readDocumentNote(t.Context(), "doc")
			if err != nil {
				t.Fatal(err)
			}
			if decision == "deny" {
				if note.Body != "" {
					t.Fatal("denied append persisted")
				}
				return
			}
			d, err := s.Store.Document("doc")
			if err != nil || note.Body != "Saved paragraph" || d.Metadata.ShortTitle != "Updated short title" || !slices.Contains(d.Tags, "reviewed") || d.HighlightCount != 1 {
				t.Fatalf("approved writes missing: %v %q %q %v %d", err, note.Body, d.Metadata.ShortTitle, d.Tags, d.HighlightCount)
			}
		})
	}
}

func TestLibraryWriteCannotEscapeReadScope(t *testing.T) {
	s := textFixture(t)
	for _, c := range []*chatInput{
		{WorkPermission: workReadOnly}, {AutomationSession: true}, {AutomationID: "scheduled"}, {DocumentIDs: []string{"other"}},
	} {
		c.server, c.SessionID = s, "chat"
		run := &chatRun{ctx: t.Context(), changed: make(chan struct{}), record: chatRunRecord{ChatRun: ChatRun{ID: "turn", SessionID: "chat"}}}
		ctx := context.WithValue(t.Context(), chatSteerKey{}, &chatSteerBridge{run: run})
		if len(c.DocumentIDs) == 0 {
			for _, name := range []string{"library_annotations", "library_note", "library_tags", "library_metadata"} {
				raw, err := c.callLibraryTool(ctx, name, json.RawMessage(`{"action":"read","document":"doc"}`), id())
				if err != nil || !strings.Contains(string(raw), `"doc"`) {
					t.Fatalf("%s read blocked: %s %v", name, raw, err)
				}
			}
		}
		raw, err := c.callLibraryTool(ctx, "library_note", json.RawMessage(`{"action":"append","document":"doc","body":"blocked"}`), id())
		if err != nil || !strings.Contains(string(raw), `"error"`) || len(run.events) != 0 {
			t.Fatalf("out-of-scope write reached approval or execution: %s %v", raw, err)
		}
	}
}
