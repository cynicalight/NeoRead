package neoread

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestForkAndCompactDocumentChatSession(t *testing.T) {
	s, corpus, _ := libraryFixture(t)
	var session ChatSession
	out := request(t, s, "POST", "/api/documents/"+corpus.DocumentID+"/chat-sessions", strings.NewReader(`{"title":"精读会话","provider":"codex"}`))
	if out.Code != 201 || json.Unmarshal(out.Body.Bytes(), &session) != nil {
		t.Fatal(out.Code, out.Body.String())
	}

	msgs := []Message{
		{ID: "u1", DocumentID: corpus.DocumentID, SessionID: session.ID, Role: "user", Content: "第一问", CreatedAt: "2026-12-01T00:00:01Z"},
		{ID: "a1", DocumentID: corpus.DocumentID, SessionID: session.ID, Role: "assistant", Content: "第一答" + strings.Repeat("细节内容", 40), CreatedAt: "2026-12-01T00:00:02Z", Proposals: []ActionProposal{{
			ID: "prop-orig-1", Kind: proposalPaperEdits, Status: proposalPending, CreatedAt: "2026-12-01T00:00:02Z",
			Items: []ActionProposalItem{{ID: "i1", DocumentID: corpus.DocumentID, Kind: proposalPaperEdits, Summary: "加标签", Payload: json.RawMessage(`{"addTags":["RAG"]}`)}},
		}}},
		{ID: "u2", DocumentID: corpus.DocumentID, SessionID: session.ID, Role: "user", Content: "第二问", CreatedAt: "2026-12-01T00:00:03Z"},
		{ID: "a2", DocumentID: corpus.DocumentID, SessionID: session.ID, Role: "assistant", Content: "第二答", CreatedAt: "2026-12-01T00:00:04Z"},
	}
	for _, m := range msgs {
		if _, err := s.Store.DB.Exec("INSERT INTO messages VALUES(?,?,?,?)", m.ID, m.DocumentID, jsonText(m), m.CreatedAt); err != nil {
			t.Fatal(err)
		}
	}
	// Seed a verbose PiEntries conversation to verify compaction shrinks it cleanly.
	conv := documentConversation{
		ID:            "conv-1",
		ConnectionKey: "k1",
		LastMessageID: "a2",
		PiEntries:     json.RawMessage(`[{"type":"message","text":"` + strings.Repeat("verbose tool output ", 120) + `"}]`),
	}
	if err := saveDocumentConversation(t.Context(), s.Store.DB, corpus.DocumentID, "session:"+session.ID+":codex", conv); err != nil {
		t.Fatal(err)
	}

	// Fork up to u2 excluding u2 (Edit & Rerun path): copies u1 + a1 with fresh proposal ID.
	forkResp := request(t, s, "POST", "/api/documents/"+corpus.DocumentID+"/chat-sessions/"+session.ID+"/fork", strings.NewReader(`{"upToMessageId":"u2","excludeMessage":true}`))
	if forkResp.Code != http.StatusCreated {
		t.Fatalf("fork status=%d body=%s", forkResp.Code, forkResp.Body.String())
	}
	var forked ChatSession
	if err := json.Unmarshal(forkResp.Body.Bytes(), &forked); err != nil {
		t.Fatal(err)
	}
	forkedMsgs, err := s.Store.chatHistory(corpus.DocumentID, forked.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(forkedMsgs) != 2 || forkedMsgs[0].Content != "第一问" || forkedMsgs[1].ID == "a1" {
		t.Fatalf("unexpected forked messages: %+v", forkedMsgs)
	}
	if len(forkedMsgs[1].Proposals) != 1 || forkedMsgs[1].Proposals[0].ID == "prop-orig-1" {
		t.Fatalf("expected cloned proposal with new ID, got %+v", forkedMsgs[1].Proposals)
	}

	// Manual compact reduces token count and clears verbose PiEntries.
	compactResp := request(t, s, "POST", "/api/documents/"+corpus.DocumentID+"/chat-sessions/"+session.ID+"/compact", nil)
	if compactResp.Code != http.StatusOK {
		t.Fatalf("compact status=%d body=%s", compactResp.Code, compactResp.Body.String())
	}
	var compacted compactSessionResponse
	if err := json.Unmarshal(compactResp.Body.Bytes(), &compacted); err != nil {
		t.Fatal(err)
	}
	if !compacted.OK || compacted.BeforeTokens <= compacted.AfterTokens || compacted.SavedTokens <= 0 || compacted.CompactedTurns != 2 {
		t.Fatalf("unexpected compact result: %+v", compacted)
	}
	stored, err := s.Store.documentConversation(t.Context(), corpus.DocumentID, "session:"+session.ID+":codex", "k1")
	if err != nil {
		t.Fatal(err)
	}
	if len(stored.PiEntries) != 0 || stored.LastMessageID != "a1" || !strings.Contains(stored.CompactedSummary, "第一问") || stored.Compactions != 1 {
		t.Fatalf("unexpected stored compacted conversation: %+v", stored)
	}
}

func TestForkKeepsWorkSettings(t *testing.T) {
	s, _ := prepareConversationFixture(t)
	session := createSessionTest(t, s)
	path := "/api/documents/doc/chat-sessions/" + session.ID
	for _, settings := range []map[string]string{
		{"mode": "work", "workDirectory": t.TempDir(), "workPermission": workReadOnly},
		{"mode": "chat"},
	} {
		var source, fork ChatSession
		updated := request(t, s, "PATCH", path, strings.NewReader(jsonText(settings)))
		if updated.Code != http.StatusOK || json.Unmarshal(updated.Body.Bytes(), &source) != nil {
			t.Fatal(updated.Code, updated.Body.String())
		}
		out := request(t, s, "POST", path+"/fork", nil)
		if out.Code != http.StatusCreated || json.Unmarshal(out.Body.Bytes(), &fork) != nil {
			t.Fatal(out.Code, out.Body.String())
		}
		stored, err := s.Store.chatSession("doc", fork.ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, got := range []ChatSession{fork, stored} {
			if got.Mode != source.Mode || got.WorkDirectory != source.WorkDirectory || got.WorkPermission != workReadOnly {
				t.Fatalf("fork of %s lost source settings: %+v", source.Mode, got)
			}
		}
	}
}

func TestForkAndCompactLibraryChatSession(t *testing.T) {
	s, _, _ := libraryFixture(t)
	lib := createLibraryTest(t, s, `{"title":"书库对比","scope":{"mode":"all"}}`)
	for i, text := range []string{"问1", "答1", "问2", "答2"} {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		m := Message{ID: "lm" + string(rune('1'+i)), SessionID: lib.ID, Role: role, Content: text + strings.Repeat("长上下文", 30), CreatedAt: "2026-12-01T00:00:0" + string(rune('1'+i)) + "Z"}
		if _, err := s.Store.DB.Exec("INSERT INTO library_chat_messages VALUES(?,?,?,?)", m.ID, lib.ID, jsonText(m), m.CreatedAt); err != nil {
			t.Fatal(err)
		}
	}

	forkResp := request(t, s, "POST", "/api/library/chat-sessions/"+lib.ID+"/fork", strings.NewReader(`{"upToMessageId":"lm2"}`))
	if forkResp.Code != http.StatusCreated {
		t.Fatalf("library fork status=%d body=%s", forkResp.Code, forkResp.Body.String())
	}
	var forked LibraryChatSession
	if err := json.Unmarshal(forkResp.Body.Bytes(), &forked); err != nil {
		t.Fatal(err)
	}
	msgs, err := s.Store.libraryHistory(t.Context(), forked.ID)
	if err != nil || len(msgs) != 2 {
		t.Fatalf("expected 2 forked library messages, got %d err=%v", len(msgs), err)
	}

	compactResp := request(t, s, "POST", "/api/library/chat-sessions/"+lib.ID+"/compact", nil)
	if compactResp.Code != http.StatusOK {
		t.Fatalf("library compact status=%d body=%s", compactResp.Code, compactResp.Body.String())
	}
	var compacted compactSessionResponse
	if err := json.Unmarshal(compactResp.Body.Bytes(), &compacted); err != nil {
		t.Fatal(err)
	}
	if !compacted.OK || compacted.CompactedTurns != 0 || compacted.SavedTokens != 0 {
		t.Fatalf("unexpected library compact result: %+v", compacted)
	}
}

func TestCompactedFullForkReplaysHistoryToProvider(t *testing.T) {
	piTestRuntime(t)
	for _, kind := range []string{"document", "library"} {
		t.Run(kind, func(t *testing.T) {
			s, _, _ := libraryFixture(t)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if continueTestModels(w, r) {
					return
				}
				raw, err := io.ReadAll(r.Body)
				if err != nil {
					t.Error(err)
				}
				payload := string(raw)
				if strings.Contains(payload, "BRANCH-PROBE") {
					expected := []string{"SOURCE-FIRST", "ANSWER-FIRST"}
					if strings.Contains(payload, "BRANCH-PROBE-TWO") {
						expected = append(expected, "早期对话摘要", "SOURCE-SECOND", "ANSWER-SECOND")
					}
					for _, text := range expected {
						if count := strings.Count(payload, text); count != 1 {
							t.Errorf("expected %q once in branch provider input, found %d", text, count)
						}
					}
				}
				answer := "ANSWER-FIRST"
				if strings.Contains(payload, "SOURCE-SECOND") {
					answer = "ANSWER-SECOND"
				}
				writeConversationReply(w, answer, "")
			}))
			defer upstream.Close()
			configureContinueTestAPI(t, s, upstream.URL)
			path := "/api/documents/doc/chat-sessions/"
			var source string
			if kind == "library" {
				path = librarySessionsPath + "/"
				source = createLibraryTest(t, s, "{}").ID
			} else {
				source = createSessionTest(t, s).ID
			}
			send := func(sessionID, prompt string) {
				t.Helper()
				if kind == "document" {
					result := awaitRunTest(t, s, startSessionTest(t, s, ChatSession{ID: sessionID}, prompt))
					if result.Status != "completed" {
						t.Fatal(result.Error)
					}
					return
				}
				out := request(t, s, "POST", path+sessionID+"/chat", strings.NewReader(jsonText(map[string]string{"question": prompt})))
				if !strings.Contains(out.Body.String(), "event: done") {
					t.Fatal(out.Code, out.Body.String())
				}
			}
			for _, turn := range []struct{ question, probe string }{
				{"SOURCE-FIRST", "BRANCH-PROBE-ONE"},
				{"SOURCE-SECOND", "BRANCH-PROBE-TWO"},
			} {
				send(source, turn.question)
				compacted := request(t, s, "POST", path+source+"/compact", nil)
				if compacted.Code != http.StatusOK {
					t.Fatal(compacted.Code, compacted.Body.String())
				}
				forked := request(t, s, "POST", path+source+"/fork", nil)
				var fork struct{ ID string }
				if forked.Code != http.StatusCreated || json.Unmarshal(forked.Body.Bytes(), &fork) != nil || fork.ID == "" {
					t.Fatal(forked.Code, forked.Body.String())
				}
				send(fork.ID, turn.probe)
			}
		})
	}
}

func TestLibraryCompactionKeepsOnlyCurrentScopeHistory(t *testing.T) {
	s, _, _ := libraryFixture(t)
	lib := createLibraryTest(t, s, "{}")
	for i, text := range []string{"REMOVED_FROM_SCOPE", "old answer", "Current first", "Current answer", "Current latest", "Latest answer"} {
		scope := "current"
		if i < 2 {
			scope = "old"
		}
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		m := Message{ID: id(), SessionID: lib.ID, Role: role, LibraryScopeKey: scope, Content: text, CreatedAt: now()}
		userDataExec(t, s, "INSERT INTO library_chat_messages VALUES(?,?,?,?)", m.ID, lib.ID, jsonText(m), m.CreatedAt)
	}
	c := documentConversation{ID: id(), ConnectionKey: "conn", LibraryScopeKey: "current", PiEntries: json.RawMessage(`[{"type":"message"}]`)}
	userDataExec(t, s, "INSERT INTO library_chat_conversations VALUES(?,?,?)", lib.ID, "conn", jsonText(c))
	out := request(t, s, "POST", librarySessionsPath+"/"+lib.ID+"/compact", nil)
	if out.Code != http.StatusOK {
		t.Fatal(out.Code, out.Body.String())
	}
	var raw string
	if err := s.Store.DB.QueryRow("SELECT body FROM library_chat_conversations WHERE session_id=? AND connection_key='conn'", lib.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(c.CompactedSummary, "REMOVED_FROM_SCOPE") || !strings.Contains(c.CompactedSummary, "Current first") {
		t.Fatal(c.CompactedSummary)
	}
}
