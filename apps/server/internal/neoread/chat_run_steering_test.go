package neoread

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestWorkbenchSteerKeepsOneQuestionAndSavesRunDetails(t *testing.T) {
	s := testServer(t)
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, "")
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
