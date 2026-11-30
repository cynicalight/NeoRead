package neoread

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func seedLibrarySource(t *testing.T, s *Server, id, format, text string, location json.RawMessage) {
	t.Helper()
	if _, err := s.Store.DB.Exec("INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES(?,?,?,'',8,?,?,'papers')", id, format, id, now(), now()); err != nil {
		t.Fatal(err)
	}
	doc, err := s.Store.Document(id)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(s.Store.File(doc), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if format == "epub" {
		cache := filepath.Join(s.Store.Root, "cache", id)
		if err = os.MkdirAll(cache, 0700); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(cache, "manifest.json"), []byte(`{"readingOrder":[]}`), 0600); err != nil {
			t.Fatal(err)
		}
	}
	fingerprint, err := s.corpusFingerprint(doc)
	if err != nil {
		t.Fatal(err)
	}
	corpus := documentCorpus{
		Revision: sourceKey(id),
		Coverage: corpusCoverage{Status: "ready", TotalUnits: 1, SearchableUnits: 1},
		Passages: []documentPassage{{ID: "block-1", Section: "section", Label: "Title", Text: text, Location: location, Precision: "block"}},
	}
	if _, err = s.Store.DB.Exec("INSERT INTO document_corpora(document_id,fingerprint,revision,body) VALUES(?,?,?,?)", id, fingerprint, corpus.Revision, jsonText(corpus)); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Store.DB.Exec("INSERT INTO document_passages_fts VALUES(?,?,?,?)", id, corpus.Revision, "block-1", text); err != nil {
		t.Fatal(err)
	}
}

func libraryCorpusTestAgent(t *testing.T, s *Server, ids ...string) *documentAgent {
	t.Helper()
	out := request(t, s, http.MethodPost, "/api/library/chat-sessions", strings.NewReader(jsonText(map[string]any{
		"provider": "api", "scope": libraryChatScope{Category: "研究", DocumentIDs: ids},
	})))
	var session libraryChatSession
	if out.Code != http.StatusCreated || json.Unmarshal(out.Body.Bytes(), &session) != nil {
		t.Fatal(out.Code, out.Body.String())
	}
	corpus, finish, err := s.libraryCorpus(t.Context(), session.ID, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(finish)
	chat := &chatInput{DocumentID: libraryChatOwner, SessionID: session.ID, Question: "Compare cobalt papers"}
	a := &documentAgent{server: s, corpus: corpus, ctx: t.Context(), sessionID: session.ID, ID: id(), chat: chat}
	chat.Agent = a
	if err = a.prepareReading(t.Context(), AIInput{Prompt: chat.Question, Chat: chat}); err != nil {
		t.Fatal(err)
	}
	return a
}

func TestLibraryCorpusScopesReadAndValidatesNativeLocations(t *testing.T) {
	s := testServer(t)
	pdf := json.RawMessage(`{"type":"pdf","page":1,"x":0.3,"y":0.5}`)
	epub := json.RawMessage(`{"type":"epub","href":"chapter.xhtml","blockId":"paragraph-4","start":5,"end":23}`)
	seedLibrarySource(t, s, "alpha", "pdf", "The cobalt packet belongs to Alpha.", pdf)
	seedLibrarySource(t, s, "beta", "epub", "The cobalt stream belongs to Beta.", epub)
	seedLibrarySource(t, s, "excluded", "pdf", "The cobalt evidence must remain outside scope.", pdf)
	a := libraryCorpusTestAgent(t, s, "alpha", "beta")
	if a.corpus.Coverage.Status != "ready" {
		t.Fatal(a.corpus.Coverage)
	}
	run := &chatRun{record: chatRunRecord{ChatRun: ChatRun{ID: "run", DocumentID: libraryChatOwner}}, ctx: t.Context(), changed: make(chan struct{})}
	s.chatRuns = map[string]*chatRun{a.sessionID: run}
	defer delete(s.chatRuns, a.sessionID)
	a.run = run
	a.resetAttempt("api")
	raw, err := a.call(t.Context(), "search_document", json.RawMessage(`{"query":"cobalt comparison"}`))
	if err != nil || !strings.Contains(string(raw), "alpha-block-1") || !strings.Contains(string(raw), "beta-block-1") || strings.Contains(string(raw), "excluded") {
		t.Fatal(string(raw), err)
	}
	raw, err = a.call(t.Context(), "search_document", json.RawMessage(`{"query":"cobalt","documentId":"beta"}`))
	if err != nil || !strings.Contains(string(raw), "beta-block-1") || strings.Contains(string(raw), "alpha") {
		t.Fatal(string(raw), err)
	}
	for _, args := range []string{`{"fromPage":1,"toPage":1}`, `{"documentId":"excluded","full":true}`} {
		raw, err = a.call(t.Context(), "read_passage", json.RawMessage(args))
		if err != nil || !strings.Contains(string(raw), "invalid_arguments") || len(a.Evidence) != 0 {
			t.Fatal(string(raw), err, a.Evidence)
		}
	}
	raw, err = a.call(t.Context(), "read_passage", json.RawMessage(`{"blockId":"alpha-block-1","after":3}`))
	if err != nil || len(a.Evidence) != 1 || strings.Contains(string(raw), "nextBlockId") {
		t.Fatal(err, a.Evidence, string(raw))
	}
	prefix := "/api/library/chat-sessions/" + a.sessionID
	live := request(t, s, http.MethodGet, prefix+"/runs/run/read-sources/"+a.ID+"/S1", nil)
	if live.Code != http.StatusOK || !strings.Contains(live.Body.String(), `"documentId":"alpha"`) || !strings.Contains(live.Body.String(), string(pdf)) {
		t.Fatal(live.Code, live.Body.String())
	}
	if err = s.saveDocumentAgentAnswer(t.Context(), a, "Alpha [S1]; Beta [beta-block-1].", "api"); err != nil {
		t.Fatal(err)
	}
	history, err := s.Store.chatHistory(libraryChatOwner, a.sessionID)
	if err != nil || len(history) != 1 {
		t.Fatal(history, err)
	}
	saved := prefix + "/messages/" + history[0].ID + "/sources/beta-block-1"
	resolved := request(t, s, http.MethodGet, saved, nil)
	if resolved.Code != http.StatusOK || !strings.Contains(resolved.Body.String(), `"documentId":"beta"`) || !strings.Contains(resolved.Body.String(), string(epub)) {
		t.Fatal(resolved.Code, resolved.Body.String())
	}
	if _, err = s.Store.DB.Exec("UPDATE document_corpora SET revision='changed' WHERE document_id='beta'"); err != nil {
		t.Fatal(err)
	}
	if out := request(t, s, http.MethodGet, saved, nil); out.Code != http.StatusConflict {
		t.Fatal(out.Code, out.Body.String())
	}
	if err = s.saveDocumentAgentAnswer(t.Context(), a, "Stale [S1]", "api"); errorKind(err) != ErrorProtocol {
		t.Fatal(err)
	}
}

func TestLibraryRetrievalReadsMatchesBeforeFallbackOpenings(t *testing.T) {
	s := testServer(t)
	pdf := json.RawMessage(`{"type":"pdf","page":1}`)
	seedLibrarySource(t, s, "alpha", "pdf", strings.Repeat("This opening introduces an unrelated approach. ", 4), pdf)
	seedLibrarySource(t, s, "beta", "pdf", "Cobalt is the focused study result.", pdf)
	seedLibrarySource(t, s, "gamma", "pdf", strings.Repeat("Cobalt evidence is entirely too large. ", 1000), pdf)
	a := libraryCorpusTestAgent(t, s, "alpha", "beta", "gamma")
	a.sourceTokens = estimateDocumentTokens(jsonText(modelDocumentEvidence(a.passageEvidence(1))))
	stats, err := a.preRetrieveLibrary(t.Context(), "Cobalt")
	if err != nil || stats.Hits != 2 || len(a.Evidence) != 1 || a.Evidence[0].DocumentID != "beta" || a.evidenceTokens > a.sourceTokens || a.readingStop == "" {
		t.Fatal(stats, a.Evidence, err)
	}
}
