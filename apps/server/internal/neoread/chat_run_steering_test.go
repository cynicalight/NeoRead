package neoread

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestSteerRestoresCompletedDraftAcrossHistoryAndEventReplay(t *testing.T) {
	s := testServer(t)
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	question := Message{ID: id(), SessionID: session.ID, Role: "user", Content: "question", CreatedAt: now()}
	answer := Message{ID: id(), SessionID: session.ID, Role: "assistant", Content: "final", CreatedAt: now(),
		WorkTimeline: []WorkTimelinePart{{Kind: "commentary", Text: "after"}}}
	for _, m := range []Message{question, answer} {
		if err := s.Store.saveMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	input := chatRunInstruction{ID: id(), Text: "extra", Status: instructionApplied}
	record := chatRunRecord{ChatRun: ChatRun{ID: id(), SessionID: session.ID, UserMessageID: question.ID,
		Status: "completed", Instructions: []chatRunInstruction{input}}, Events: []chatRunEvent{
		{"status", json.RawMessage(`{"status":"reading","workTimeline":[]}`)},
		{"draft", json.RawMessage(`{"text":"before ","reset":false}`)},
		{"run_instruction", json.RawMessage(`{"status":"queued"}`)},
		{"draft", json.RawMessage(`{"text":"continued","reset":false}`)},
		{"item", json.RawMessage(`{"kind":"assistant","phase":"completed","status":"complete"}`)},
		{"run_instruction", json.RawMessage(jsonText(input))},
		{"draft", json.RawMessage(`{"reset":true,"text":""}`)},
		{"draft", json.RawMessage(`{"text":"after","reset":false}`)},
		{"draft", json.RawMessage(`{"reset":true,"text":"","keep":true}`)},
		{"draft", json.RawMessage(`{"text":"final","reset":false}`)},
		{"delta", json.RawMessage(`{"text":"final"}`)},
		{"done", json.RawMessage(`{"ok":true}`)},
	}}
	if _, err := s.Store.DB.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", record.ID, session.ID, jsonText(record)); err != nil {
		t.Fatal(err)
	}
	path := workspaceGlobalChatsPath + "/" + session.ID
	messages := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", path+"/messages", "", 200))
	got := messages[1]
	if got.Content != "final" || len(got.WorkTimeline) != 2 || got.WorkTimeline[0] != (WorkTimelinePart{Kind: "commentary", Text: "before continued"}) || got.WorkTimeline[1].Text != "after" || messages[0].ChatRun.StoppedOutput != nil {
		t.Fatalf("wrong steered history: %+v", messages)
	}
	wire := workspaceRequest(t, s, "GET", path+"/runs/"+record.ID+"/events", "", 200)
	if strings.Count(string(wire), `"keep":true`) != 2 {
		t.Fatalf("wrong timeline offsets: %s", wire)
	}
	for _, test := range []struct {
		at   int
		data string
	}{
		{4, `{"kind":"assistant","phase":"completed","status":"failed"}`},
		{5, `{"status":"not-applied"}`},
		{6, `{"text":"","reset":true,"keep":true}`},
	} {
		events := append([]chatRunEvent(nil), record.Events...)
		events[test.at].Data = json.RawMessage(test.data)
		var b steerBoundary
		replayChatOutput([]byte(jsonText(events)), &b)
		if b.repaired {
			t.Fatalf("incorrect repair: %s", test.data)
		}
	}
}

func TestWorkbenchSteerKeepsOneQuestionAndSavesRunDetails(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	other := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
	question := Message{ID: id(), SessionID: session.ID, Role: "user", Content: "原问题", CreatedAt: now()}
	if err := s.Store.saveMessage(question); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	run := &chatRun{
		ctx: ctx,
		record: chatRunRecord{ChatRun: ChatRun{
			ID: id(), SessionID: session.ID, UserMessageID: question.ID, Status: "running", StartedAt: now(),
		}},
		changed: make(chan struct{}),
		done:    make(chan struct{}),
		cancel:  cancel,
	}
	if _, err := s.Store.DB.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", run.record.ID, session.ID, jsonText(run.record)); err != nil {
		t.Fatal(err)
	}
	s.chatRuns = map[string]*chatRun{session.ID: run}
	path := workspaceGlobalChatsPath + "/" + session.ID + "/runs/" + run.record.ID
	first := map[string]string{"id": id(), "text": "补充比较数据集"}
	workspaceRequest(t, s, "POST", path+"/steer", jsonText(first), 409)
	bridge := &chatSteerBridge{run: run, store: s.Store}
	queue := bridge.attach(run.record.ID)
	if queue == nil {
		t.Fatal("running worker did not bind")
	}
	workspaceRequest(t, s, "POST", workspaceGlobalChatsPath+"/"+other.ID+"/runs/"+run.record.ID+"/steer", jsonText(first), 409)
	// The session is related to doc, but this run has no focus.
	workspaceRequest(t, s, "POST", workspaceDocChatsPath+"/"+session.ID+"/runs/"+run.record.ID+"/steer", jsonText(first), 409)
	if len(queue) != 0 {
		t.Fatal("document route steered a run from another focus")
	}
	var createdAt string
	for range 2 {
		result := decodeBody[chatRunInstruction](t, workspaceRequest(t, s, "POST", path+"/steer", jsonText(first), 202))
		if result.ID != first["id"] || result.Text != first["text"] || result.Status != instructionQueued {
			t.Fatalf("unexpected receipt: %+v", result)
		}
		if _, err := time.Parse(time.RFC3339Nano, result.CreatedAt); err != nil {
			t.Fatalf("receipt did not include the send time: %v", err)
		}
		if createdAt != "" && result.CreatedAt != createdAt {
			t.Fatalf("repeating the request changed the send time: %q → %q", createdAt, result.CreatedAt)
		}
		createdAt = result.CreatedAt
	}
	select {
	case sent := <-queue:
		if sent.ID != first["id"] {
			t.Fatalf("wrong instruction delivered: %+v", sent)
		}
	default:
		t.Fatal("worker did not receive the queued instruction")
	}
	select {
	case <-queue:
		t.Fatal("repeating the HTTP request queued another instruction")
	default:
	}
	// A durable checkpoint must record application even if the host restarts
	// before the worker can send its acknowledgement.
	checkpoint := &piCheckpoint{RunID: run.record.ID, CanContinue: true, Entries: json.RawMessage(jsonText([]any{
		map[string]any{"type": "custom_message", "customType": "neoread_steer", "content": first["text"], "details": map[string]string{"id": first["id"], "runId": run.record.ID}},
	}))}
	if err := s.checkpointChat(run, checkpoint); err != nil {
		t.Fatal(err)
	}
	stored, err := s.Store.readChatRun(session.ID, run.record.ID)
	if err != nil || len(stored.Instructions) != 1 || stored.Instructions[0].Status != instructionApplied {
		t.Fatalf("checkpoint and receipt were not persisted together: %+v, %v", stored.ChatRun, err)
	}
	if err := bridge.settle(ctx, first["id"], instructionApplied); err != nil {
		t.Fatal(err)
	}
	second := map[string]string{"id": id(), "text": "停止前尚未进入模型的指令"}
	workspaceRequest(t, s, "POST", path+"/steer", jsonText(second), 202)
	s.finishChatRun(ctx, run)
	workspaceRequest(t, s, "POST", path+"/steer", jsonText(second), 409)
	messages := decodeBody[[]Message](t, workspaceRequest(t, s, "GET", workspaceGlobalChatsPath+"/"+session.ID+"/messages", "", 200))
	if len(messages) != 1 || messages[0].ID != question.ID || messages[0].ChatRun == nil {
		t.Fatalf("instruction was not attached to the original question: %+v", messages)
	}
	saved := messages[0].ChatRun
	if saved.StartedAt == "" || saved.FinishedAt == "" || len(saved.Instructions) != 2 ||
		saved.Instructions[0].Status != instructionApplied || saved.Instructions[1].Status != instructionNotApplied ||
		saved.Instructions[0].CreatedAt != createdAt {
		t.Fatalf("run details were not settled: %+v", saved)
	}
	wire := string(workspaceRequest(t, s, "GET", path+"/events", "", 200))
	if strings.Count(wire, "event: run_instruction") != 4 || !strings.Contains(wire, "event: error") {
		t.Fatalf("replay did not deliver updates and terminal on the same stream: %s", wire)
	}
	if strings.Count(wire, `"createdAt":"`+createdAt+`"`) < 2 {
		t.Fatal("the event stream did not preserve the send time across acknowledgements")
	}
}
