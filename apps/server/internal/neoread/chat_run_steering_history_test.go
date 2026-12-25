package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestHistoricalInstructionsMatchEachQuestionFocus(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	questions := []Message{
		{ID: id(), SessionID: session.ID, Role: "user", DocumentID: "doc"},
		{ID: id(), SessionID: session.ID, Role: "user"},
		{ID: id(), SessionID: session.ID, Role: "user", DocumentID: "doc"},
	}
	for i, focus := range []string{"doc", "", ""} {
		run := ChatRun{ID: id(), SessionID: session.ID, UserMessageID: questions[i].ID, DocumentID: focus,
			Status: "completed", Instructions: []chatRunInstruction{{ID: id(), Text: questions[i].ID, Status: instructionApplied}}}
		if _, err := s.Store.DB.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", run.ID, session.ID, jsonText(run)); err != nil {
			t.Fatal(err)
		}
	}
	applied, err := s.Store.appliedChatInstructions(t.Context(), session.ID, questions)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.attachChatRuns(t.Context(), session.ID, questions); err != nil {
		t.Fatal(err)
	}
	for _, question := range questions[:2] {
		instructions := applied[question.ID]
		if len(instructions) != 1 || instructions[0] != question.ID || question.ChatRun == nil || question.ChatRun.DocumentID != question.DocumentID {
			t.Fatalf("lost run or instructions on a focus change: %+v %v", question, instructions)
		}
	}
	if questions[2].ChatRun != nil || len(applied[questions[2].ID]) != 0 {
		t.Fatal("mismatched run document supplied historical instructions")
	}
}

func TestManagedChatRebuildReplaysAppliedSteering(t *testing.T) {
	for _, tc := range []struct{ name, path string }{
		{"workbench_scope", workspaceGlobalChatsPath},
		{"document_model", workspaceDocChatsPath},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := prepareConversationFixture(t)
			session := createWorkspaceSessionTest(t, s, tc.path, "")
			other := createWorkspaceSessionTest(t, s, tc.path, "")
			var doc Document
			if session.DocumentID != "" {
				var err error
				doc, err = s.Store.Document(session.DocumentID)
				if err != nil {
					t.Fatal(err)
				}
			}

			saveMessage := func(role, content string) Message {
				m := Message{ID: id(), DocumentID: doc.ID, SessionID: session.ID, Role: role, Content: content}
				if err := s.Store.saveMessage(m); err != nil {
					t.Fatal(err)
				}
				return m
			}
			saveRun := func(sessionID, userID, status string, instructions ...chatRunInstruction) {
				run := chatRunRecord{ChatRun: ChatRun{ID: id(), DocumentID: doc.ID, SessionID: sessionID, UserMessageID: userID, Provider: "api", Status: status, Instructions: instructions},
					Events: []chatRunEvent{{"delta", json.RawMessage(`{"text":"STOPPED-JOURNAL-NOT-CONTEXT"}`)}}}
				if _, err := s.Store.DB.Exec("INSERT INTO chat_runs(id,session_id,body) VALUES(?,?,?)", run.ID, sessionID, jsonText(run)); err != nil {
					t.Fatal(err)
				}
			}
			instruction := func(text, status string) chatRunInstruction {
				return chatRunInstruction{ID: id(), Text: text, Status: status}
			}

			first := saveMessage("user", "FIRST-QUESTION")
			saveRun(session.ID, first.ID, "cancelled", instruction("SUPERSEDED-ATTEMPT", instructionApplied))
			saveRun(session.ID, first.ID, "completed")
			saveRun(other.ID, first.ID, "completed", instruction("OTHER-SESSION-INSTRUCTION", instructionApplied))
			saveMessage("assistant", "FIRST-ANSWER")
			original := saveMessage("user", "ORIGINAL-QUESTION")
			saveRun(session.ID, original.ID, "completed",
				instruction("APPLIED-ORIGINAL-STEERING", instructionApplied),
				instruction("QUEUED-STEERING", instructionQueued),
				instruction("REJECTED-STEERING", instructionNotApplied))
			saveMessage("assistant", "ORIGINAL-ANSWER")
			retry := saveMessage("user", "CURRENT-RETRY-QUESTION")
			saveRun(session.ID, retry.ID, "cancelled", instruction("UNFINISHED-CURRENT-STEERING", instructionApplied))

			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			releaseReply := make(chan struct{})
			upstream, requests := fakeAPI(t, func(int, apiCall) string {
				select {
				case <-releaseReply:
				case <-ctx.Done():
				}
				return "Saved answer"
			})
			config := AIConfig{Primary: "api", API: APIConnection{URL: upstream.URL + "/v1", Key: "sk-test"}, Models: map[string]string{"api": "plain"}, APIModels: []string{"plain", "deepseek-flash"}}
			passModels(&config, map[string]bool{"plain": false, "deepseek-flash": false})
			for key, cap := range config.Capabilities {
				cap.Tools, cap.ToolSchemaVersion = "passed", documentToolSchemaVersion
				config.Capabilities[key] = cap
			}
			if err := s.writeAIConfig(config); err != nil {
				t.Fatal(err)
			}
			turn := func(user Message) (string, string) {
				t.Helper()
				n := len(requests())
				run, status, err := s.startManagedSessionChat(ctx, ctx, session.ID, doc, s.aiConfig(), user, nil, "", nil, nil)
				if err != nil || status != http.StatusAccepted {
					t.Fatalf("could not start chat: %d %v", status, err)
				}
				s.chatMu.Lock()
				active := s.chatRuns[session.ID]
				s.chatMu.Unlock()
				if active == nil {
					t.Fatalf("run ended before requesting a reply: %+v", awaitRunTest(t, s, run).ChatRun)
				}
				select {
				case releaseReply <- struct{}{}:
				case <-active.ctx.Done():
				}
				<-active.ctx.Done()
				finished := awaitRunTest(t, s, run)
				calls := requests()
				if finished.Status != "completed" || len(calls) != n+1 {
					t.Fatalf("turn %s: %s %s, %d new requests", user.Content, finished.Status, finished.Error, len(calls)-n)
				}
				messages := calls[n].Messages
				return jsonText(messages), jsonText(messages[len(messages)-1].Content)
			}
			assertReplay := func(transcript string) {
				t.Helper()
				question := strings.Index(transcript, "ORIGINAL-QUESTION")
				steer := strings.Index(transcript, "APPLIED-ORIGINAL-STEERING")
				answer := strings.Index(transcript, "ORIGINAL-ANSWER")
				if question < 0 || steer <= question || answer <= steer || strings.Count(transcript, "APPLIED-ORIGINAL-STEERING") != 1 {
					t.Fatalf("steering is missing, duplicated, or associated with the wrong user turn: %s", transcript)
				}
				for _, marker := range []string{"SUPERSEDED-ATTEMPT", "OTHER-SESSION-INSTRUCTION", "QUEUED-STEERING", "REJECTED-STEERING", "UNFINISHED-CURRENT-STEERING", "STOPPED-JOURNAL-NOT-CONTEXT"} {
					if strings.Contains(transcript, marker) {
						t.Errorf("replayed %s", marker)
					}
				}
			}

			transcript, prompt := turn(retry)
			assertReplay(transcript)
			if strings.Count(prompt, retry.Content) != 1 {
				t.Fatalf("retry question was not sent exactly once: %s", prompt)
			}

			// A stopped turn is not committed to Pi, so it is a missed message
			// even with an unchanged continuation. Only its applied steering
			// should supplement the original question, not its stopped output.
			missed := saveMessage("user", "STOPPED-HISTORICAL-QUESTION")
			saveRun(session.ID, missed.ID, "cancelled", instruction("APPLIED-MISSED-STEERING", instructionApplied))
			transcript, prompt = turn(Message{Role: "user", DocumentID: doc.ID, Content: "FOLLOW-UP-SAME-CONTEXT"})
			assertReplay(transcript)
			if strings.Contains(prompt, "APPLIED-ORIGINAL-STEERING") {
				t.Fatal("steering already in native Pi entries was also added to the follow-up prompt")
			}
			if strings.Count(prompt, "APPLIED-MISSED-STEERING") != 1 || !strings.Contains(prompt, missed.Content) {
				t.Fatal("historical steering on an unsynchronized question was not replayed")
			}

			next := Message{Role: "user", DocumentID: doc.ID, Content: "FOLLOW-UP-CHANGED-CONTEXT"}
			if doc.ID == "" {
				next.DocumentIDs = []string{"doc"}
			} else {
				config.Models["api"] = "deepseek-flash"
				if err := s.writeAIConfig(config); err != nil {
					t.Fatal(err)
				}
			}
			transcript, prompt = turn(next)
			assertReplay(transcript)
			if !strings.Contains(prompt, "APPLIED-ORIGINAL-STEERING") || strings.Count(prompt, "APPLIED-MISSED-STEERING") != 1 {
				t.Fatal("steering was not rebuilt for the changed context")
			}
		})
	}
}
