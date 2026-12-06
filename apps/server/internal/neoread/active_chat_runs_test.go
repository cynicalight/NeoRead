package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestActiveChatRunsListAndStop(t *testing.T) {
	s, corpus, _ := libraryFixture(t)
	doc, err := s.Store.Document(corpus.DocumentID)
	if err != nil {
		t.Fatal(err)
	}
	var docSession ChatSession
	out := request(t, s, "POST", "/api/documents/"+doc.ID+"/chat-sessions", strings.NewReader(`{"title":"单篇问答","provider":"codex"}`))
	if out.Code != 201 || json.Unmarshal(out.Body.Bytes(), &docSession) != nil {
		t.Fatal(out.Code, out.Body.String())
	}
	libSession := createLibraryTest(t, s, `{"title":"跨论文对比","scope":{"mode":"all"}}`)

	docCtx, docCancel := context.WithCancel(context.Background())
	docDone := make(chan struct{})
	go func() {
		<-docCtx.Done()
		close(docDone)
	}()
	libCtx, libCancel := context.WithCancel(context.Background())
	defer libCancel()
	libDone := make(chan struct{})
	defer close(libDone)

	docRun := &chatRun{
		ctx:    docCtx,
		cancel: docCancel,
		done:   docDone,
		record: chatRunRecord{
			ChatRun: ChatRun{
				ID:         "run-doc-1",
				SessionID:  docSession.ID,
				DocumentID: doc.ID,
				Provider:   "codex",
				Status:     "running",
				StartedAt:  "2026-12-01T10:00:00Z",
			},
		},
	}
	libRun := &chatRun{
		library: true,
		ctx:     libCtx,
		cancel:  libCancel,
		done:    libDone,
		record: chatRunRecord{
			ChatRun: ChatRun{
				ID:        "run-lib-1",
				SessionID: libSession.ID,
				Provider:  "claude",
				Status:    "running",
				StartedAt: "2026-12-01T10:01:00Z",
			},
		},
	}

	s.chatMu.Lock()
	s.chatRuns = map[string]*chatRun{
		docSession.ID: docRun,
		libSession.ID: libRun,
	}
	s.chatMu.Unlock()
	t.Cleanup(func() {
		s.chatMu.Lock()
		s.chatRuns = nil
		s.chatMu.Unlock()
	})

	rec := request(t, s, "GET", "/api/chat-runs/active", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var payload struct {
		MaxConcurrency int             `json:"maxConcurrency"`
		Runs           []ActiveChatRun `json:"runs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.MaxConcurrency != maxConcurrentChats || len(payload.Runs) != 2 {
		t.Fatalf("unexpected active runs: %+v", payload)
	}
	if payload.Runs[0].Kind != "document" || payload.Runs[0].SessionTitle != "单篇问答" || payload.Runs[0].DocumentTitle != doc.Title {
		t.Fatalf("unexpected document run: %+v", payload.Runs[0])
	}
	if payload.Runs[1].Kind != "library" || payload.Runs[1].SessionTitle != "跨论文对比" {
		t.Fatalf("unexpected library run: %+v", payload.Runs[1])
	}

	stopRec := request(t, s, "POST", "/api/chat-runs/run-doc-1/stop", nil)
	if stopRec.Code != http.StatusOK {
		t.Fatalf("stop status=%d body=%s", stopRec.Code, stopRec.Body.String())
	}
	if docCtx.Err() == nil {
		t.Fatal("expected document run context to be canceled")
	}
}
