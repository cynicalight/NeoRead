package neoread

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestStoppedOutputReloadsFromRunJournal(t *testing.T) {
	root := t.TempDir()
	open := func(t *testing.T) *Server {
		t.Helper()
		store, err := OpenStore(root)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { store.DB.Close() })
		server := NewServer(store, "test-secret", "")
		t.Cleanup(server.Close)
		return server
	}
	var session ChatSession
	var workID, plainID string
	if !t.Run("save", func(t *testing.T) {
		s := open(t)
		session = createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
		saveMessage := func(role, content string) string {
			t.Helper()
			m := Message{ID: id(), SessionID: session.ID, Role: role, Content: content, CreatedAt: now()}
			if err := s.Store.saveMessage(m); err != nil {
				t.Fatal(err)
			}
			return m.ID
		}
		saveRun := func(question string, stopped bool, events ...chatRunEvent) string {
			t.Helper()
			run := &chatRun{
				record: chatRunRecord{ChatRun: ChatRun{
					ID: id(), SessionID: session.ID, UserMessageID: question, Status: "running", StartedAt: now(),
				}},
				changed: make(chan struct{}), done: make(chan struct{}), stoppedByUser: stopped,
			}
			if _, err := s.Store.DB.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", run.record.ID, session.ID, jsonText(run.record)); err != nil {
				t.Fatal(err)
			}
			for _, event := range events {
				if err := run.send(event.Event, event.Data); err != nil {
					t.Fatal(err)
				}
			}
			s.finishChatRun(t.Context(), run)
			return run.record.ID
		}
		work := saveMessage("user", "Use tools")
		saveRun(work, true, chatRunEvent{"delta", json.RawMessage(`{"text":"superseded attempt"}`)})
		workID = saveRun(work, true,
			chatRunEvent{"status", json.RawMessage(`{"workTimeline":[{"kind":"reasoning","text":"Checkpoint reasoning"},{"kind":"tool","toolId":"seed"}]}`)},
			chatRunEvent{"tool", json.RawMessage(`{"id":"seed","title":"Read prior file","status":"completed"}`)},
			chatRunEvent{"reasoning", json.RawMessage(`{"text":"Plan "}`)},
			chatRunEvent{"reasoning", json.RawMessage(`{"text":"next action"}`)},
			chatRunEvent{"draft", json.RawMessage(`{"text":"Check another file."}`)},
			chatRunEvent{"draft", json.RawMessage(`{"reset":true,"keep":true}`)},
			chatRunEvent{"tool", json.RawMessage(`{"id":"read","title":"Read file","status":"running","work":{"engine":"pi","request":"notes.txt"}}`)},
			chatRunEvent{"reasoning", json.RawMessage(`{"text":"Compare findings"}`)},
			chatRunEvent{"draft", json.RawMessage(`{"text":"discarded draft"}`)},
			chatRunEvent{"draft", json.RawMessage(`{"reset":true}`)},
			chatRunEvent{"read_sources", json.RawMessage(`{"keys":["private-grant-key"]}`)},
			chatRunEvent{"draft", json.RawMessage(`{"text":"replaced draft"}`)},
			chatRunEvent{"delta", json.RawMessage(`{"text":"Stopped "}`)},
			chatRunEvent{"delta", json.RawMessage(`{"text":"answer"}`)},
			chatRunEvent{"tool", json.RawMessage(`{"id":"read","title":"Read file","status":"cancelled","work":{"engine":"pi","request":"notes.txt","output":"first lines"}}`)},
		)
		plain := saveMessage("user", "Draft a comparison")
		plainID = saveRun(plain, true,
			chatRunEvent{"reasoning", json.RawMessage(`{"text":"Outline"}`)},
			chatRunEvent{"draft", json.RawMessage(`{"text":"discarded draft"}`)},
			chatRunEvent{"draft", json.RawMessage(`{"reset":true}`)},
			chatRunEvent{"draft", json.RawMessage(`{"text":"Unfinished "}`)},
			chatRunEvent{"draft", json.RawMessage(`{"text":"paragraph"}`)},
		)
		completed := saveMessage("user", "Save a full answer")
		saveRun(completed, true, chatRunEvent{"delta", json.RawMessage(`{"text":"superseded attempt"}`)})
		saveMessage("assistant", "Saved answer")
		saveRun(completed, false,
			chatRunEvent{"delta", json.RawMessage(`{"text":"completed journal"}`)},
			chatRunEvent{"done", json.RawMessage(`{"ok":true}`)},
		)
	}) {
		return
	}

	s := open(t)
	wire := workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/"+session.ID+"/messages", "", 200)
	for _, excluded := range []string{`"events"`, `"read_sources"`, "private-grant-key", "superseded attempt", "completed journal", "discarded draft", "replaced draft"} {
		if strings.Contains(string(wire), excluded) {
			t.Fatalf("history leaked %q: %s", excluded, wire)
		}
	}
	messages := decodeBody[[]Message](t, wire)
	if len(messages) != 4 || messages[0].Role != "user" || messages[1].Role != "user" || messages[2].Role != "user" ||
		messages[3].Role != "assistant" || messages[3].Content != "Saved answer" {
		t.Fatalf("stopped output changed the saved transcript: %+v", messages)
	}
	work, plain, completed := messages[0].ChatRun, messages[1].ChatRun, messages[2].ChatRun
	if work == nil || work.ID != workID || work.Status != "cancelled" || work.StoppedOutput == nil ||
		plain == nil || plain.ID != plainID || plain.Status != "cancelled" || plain.StoppedOutput == nil ||
		completed == nil || completed.Status != "completed" || completed.StoppedOutput != nil {
		t.Fatalf("history did not project the latest cancelled runs only: %+v %+v %+v", work, plain, completed)
	}
	if output := work.StoppedOutput; output.Content != "Stopped answer" || !slices.Equal(output.WorkTimeline, []WorkTimelinePart{
		{Kind: "reasoning", Text: "Checkpoint reasoning"},
		{Kind: "tool", ToolID: "seed"},
		{Kind: "reasoning", Text: "Plan next action"},
		{Kind: "commentary", Text: "Check another file."},
		{Kind: "tool", ToolID: "read"},
		{Kind: "reasoning", Text: "Compare findings"},
	}) || len(output.Tools) != 2 || output.Tools[0].ID != "seed" || output.Tools[0].Status != "completed" ||
		output.Tools[1].ID != "read" || output.Tools[1].Status != "cancelled" || output.Tools[1].Work == nil ||
		output.Tools[1].Work.Request != "notes.txt" || output.Tools[1].Work.Output != "first lines" {
		t.Fatalf("Work output lost journal order, text, or tool snapshots: %+v", output)
	}
	if output := plain.StoppedOutput; output.Content != "Unfinished paragraph" || output.Reasoning != "Outline" {
		t.Fatalf("plain output did not keep its unfinished draft and reasoning: %+v", output)
	}
	history, err := s.Store.chatHistory(session.DocumentID, session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(history) != len(messages) || history[0].ChatRun != nil || history[1].ChatRun != nil {
		t.Fatalf("stopped output entered the model transcript: %+v", history)
	}
}
