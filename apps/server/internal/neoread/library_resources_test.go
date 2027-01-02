package neoread

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLibraryResourceLinksResolvePDFEPUBAndStaleBlocks(t *testing.T) {
	s := textFixture(t)
	chat := &chatInput{server: s, DocumentID: "doc"}
	call := func(name, arguments string) []LibraryResource {
		t.Helper()
		result, err := chat.callLibraryTool(t.Context(), name, json.RawMessage(arguments), id())
		if err != nil {
			t.Fatal(err)
		}
		resources := decodeBody[struct{ Resources []LibraryResource }](t, result).Resources
		if len(resources) != 1 {
			t.Fatalf("%s: expected one reference, got %s", name, result)
		}
		return resources
	}
	doc := call("library_list", `{"limit":1}`)[0]
	if doc.ID != "R1" || doc.Kind != "document" || doc.DocumentID != "doc" || call("library_metadata", `{}`)[0].ID != doc.ID {
		t.Fatal(doc)
	}
	pdf := call("library_search", `{"query":"长事务"}`)[0]
	read := call("library_read", `{"side":"translation"}`)[0]
	if pdf.ID != "R2" || read.ID != pdf.ID || pdf.Page != 1 || pdf.BlockID != "p1-b2" || pdf.Href != "" {
		t.Fatal(pdf, read)
	}
	resolve := func(r LibraryResource) *strings.Reader {
		return strings.NewReader(jsonText(map[string]any{"blockId": r.BlockID, "page": r.Page, "href": r.Href, "contentHash": r.ContentHash}))
	}
	res := request(t, s, "POST", "/api/documents/doc/library-passage", resolve(pdf))
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"y":0.3`) {
		t.Fatal(res.Code, res.Body.String())
	}
	m, err := s.readLayout("doc")
	if err != nil {
		t.Fatal(err)
	}
	m.Blocks[1].Text = "Changed after the search."
	if err := os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(m)), 0600); err != nil {
		t.Fatal(err)
	}
	if stale := request(t, s, "POST", "/api/documents/doc/library-passage", resolve(pdf)); stale.Code != http.StatusConflict {
		t.Fatal(stale.Code, stale.Body.String())
	}

	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES('book','epub','Example','',1,?,?,'books')`, now(), now()); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(s.Store.Root, "cache", "book")
	if err := os.MkdirAll(filepath.Join(root, "EPUB"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "manifest.json"), []byte(`{"readingOrder":[{"href":"EPUB/chapter.xhtml","type":"application/xhtml+xml"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	chapter := filepath.Join(root, "EPUB", "chapter.xhtml")
	if err := os.WriteFile(chapter, []byte(`<html><body><p>Unique chapter passage.</p></body></html>`), 0600); err != nil {
		t.Fatal(err)
	}
	epub := call("library_search", `{"query":"Unique passage","document":"book"}`)[0]
	res = request(t, s, "POST", "/api/documents/book/library-passage", resolve(epub))
	if res.Code != http.StatusOK {
		t.Fatal(res.Code, res.Body.String())
	}
	position := decodeBody[EPUBReadingLocation](t, res.Body.Bytes())
	if epub.Href != "EPUB/chapter.xhtml" || epub.Page != 0 || position.Href != epub.Href || position.BlockID != epub.BlockID || position.End <= position.Start {
		t.Fatal(epub, position)
	}
	if missing := request(t, s, "POST", "/api/documents/missing/library-passage", resolve(epub)); missing.Code != http.StatusNotFound {
		t.Fatal(missing.Code, missing.Body.String())
	}
}

// Pi keeps earlier tool results in the model context, so a later turn must not
// reissue R1 for a different resource.
func TestLibraryResourceIDsContinueAcrossSessionTurns(t *testing.T) {
	s := textFixture(t)
	first := &chatInput{server: s, DocumentID: "doc"}
	call := func(chat *chatInput, name, arguments string) LibraryResource {
		t.Helper()
		result, err := chat.callLibraryTool(t.Context(), name, json.RawMessage(arguments), id())
		if err != nil {
			t.Fatal(err)
		}
		resources := decodeBody[struct{ Resources []LibraryResource }](t, result).Resources
		if len(resources) != 1 {
			t.Fatalf("%s: expected one reference, got %s", name, result)
		}
		return resources[0]
	}
	doc := call(first, "library_list", `{"limit":1}`)
	earlier := LibraryResource{ID: "R5", Kind: "annotation", DocumentID: "other", AnnotationID: "note"}
	second := &chatInput{server: s, DocumentID: "doc", History: []Message{
		{Role: "user", Content: "first question"},
		{Role: "assistant", Tools: []ToolActivity{{ID: "run:1", Title: "library_list", Resources: []LibraryResource{doc, earlier}}}},
	}}
	if again := call(second, "library_list", `{"limit":1}`); again.ID != doc.ID {
		t.Fatalf("the same document got %s, want %s", again.ID, doc.ID)
	}
	if passage := call(second, "library_search", `{"query":"长事务"}`); passage.ID != "R6" {
		t.Fatalf("a new resource got %s, want R6 after the session's R5", passage.ID)
	}
}

func TestLibraryResourceIDsRecoverLegacyCollision(t *testing.T) {
	first := LibraryResource{ID: "R1", Kind: "document", DocumentID: "first", Title: "Previous title"}
	second := LibraryResource{ID: "R1", Kind: "document", DocumentID: "second"}
	highest := LibraryResource{ID: "R8", Kind: "document", DocumentID: "eighth"}
	history := []Message{
		{Tools: []ToolActivity{{Resources: []LibraryResource{first}}}},
		{Tools: []ToolActivity{{Resources: []LibraryResource{second, highest}}}},
	}
	items := []LibraryResource{second, first, highest, {Kind: "document", DocumentID: "new"}}
	items[1].Title = "Current title"
	assertIDs := func(resources []LibraryResource) {
		t.Helper()
		want := []string{"R9", "R1", "R8", "R10"}
		if len(resources) != len(want) {
			t.Fatalf("expected four citations, got %+v", resources)
		}
		for i, r := range resources {
			if r.ID != want[i] || r.DocumentID != items[i].DocumentID || r.Title != items[i].Title {
				t.Fatalf("citation %d = %+v, want %s for %+v", i, r, want[i], items[i])
			}
		}
	}
	manual := &chatInput{History: history}
	resources := manual.registerLibraryResources(items)
	assertIDs(resources)
	resumed := &chatInput{History: history, Tools: []ToolActivity{{Resources: resources[:1]}}}
	assertIDs(resumed.registerLibraryResources(items))
}

func TestWorkbenchAutomationReuseKeepsLibraryIDsWithoutHistory(t *testing.T) {
	piTestRuntime(t)
	s := textFixture(t)
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library)
		VALUES('manual-paper','pdf','Manual paper title','',1,?,?,'papers'),
		      ('second-paper','pdf','Second paper title','',1,?,?,'papers')`, now(), now(), now(), now()); err != nil {
		t.Fatal(err)
	}
	type turn struct{ prompt, answer, doc, ref string }
	first := turn{"FIRST_AUTOMATION_PROMPT", "FIRST_AUTOMATION_ANSWER", "doc", "R1"}
	manual := turn{"MANUAL_ONLY_PROMPT", "MANUAL_ONLY_ANSWER", "manual-paper", "R2"}
	second := turn{"SECOND_AUTOMATION_PROMPT", "SECOND_AUTOMATION_ANSWER", "second-paper", "R3"}
	started := make(chan struct{}, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		body, err := io.ReadAll(r.Body)
		var payload struct {
			Messages []toolCompletionMessage `json:"messages"`
		}
		if err != nil || json.Unmarshal(body, &payload) != nil || len(payload.Messages) == 0 {
			t.Error("invalid model request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		wire := string(body)
		current := first
		switch {
		case strings.Contains(wire, second.prompt):
			current = second
			for _, prior := range []string{first.prompt, first.answer, manual.prompt, manual.answer, "Concurrency Control", "Manual paper title"} {
				if strings.Contains(wire, prior) {
					t.Errorf("automation leaked prior turn context %q", prior)
				}
			}
		case strings.Contains(wire, manual.prompt):
			current = manual
			if !strings.Contains(wire, first.answer) {
				t.Error("manual follow-up lost the previous automation answer")
			}
		case !strings.Contains(wire, first.prompt):
			t.Error("model did not receive the current automation prompt")
		}
		last := payload.Messages[len(payload.Messages)-1]
		if last.Role != "tool" {
			if current != manual {
				select {
				case started <- struct{}{}:
				default:
				}
			}
			writeToolReply(w, "library_metadata", jsonText(map[string]string{"document": current.doc}))
			return
		}
		content, _ := last.Content.(string)
		var result struct{ Resources []LibraryResource }
		if err := json.Unmarshal([]byte(content), &result); err != nil ||
			len(result.Resources) != 1 || result.Resources[0].ID != current.ref || result.Resources[0].DocumentID != current.doc {
			t.Errorf("tool for %s should return %s for %s, got %s", current.prompt, current.ref, current.doc, content)
		}
		writeConversationReply(w, current.answer+" ["+current.ref+"]", "")
	}))
	defer upstream.Close()
	configureDocumentAPI(t, s, upstream.URL)
	stop := s.StartWorkbenchAutomations(t.Context())
	defer stop()
	send := func(method, path, body string, status int) []byte {
		t.Helper()
		res := request(t, s, method, path, strings.NewReader(body))
		if res.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, res.Code, status, res.Body.String())
		}
		return res.Body.Bytes()
	}
	complete := func(sessionID, runID string) {
		t.Helper()
		wire := send("GET", "/api/chat-sessions/"+sessionID+"/runs/"+runID+"/events", "", 200)
		if !strings.Contains(string(wire), "event: done\n") {
			t.Fatalf("run did not complete: %s", wire)
		}
		waitFor(t, func() bool {
			s.chatMu.Lock()
			defer s.chatMu.Unlock()
			return s.chatRuns[sessionID] == nil
		})
	}
	const automations = "/api/workbench/automations"
	task := decodeBody[workbenchAutomation](t, send("POST", automations, jsonText(map[string]any{
		"name": "书库引用", "prompt": first.prompt, "provider": "api", "model": "test",
		"libraries": []string{"papers"}, "target": "reuse",
		"rule": map[string]string{"kind": "once", "timeZone": "UTC", "at": "2099-01-01T12:00"},
	}), 201))
	taskPath := automations + "/" + task.ID
	runAutomation := func() string {
		t.Helper()
		queued := decodeBody[workbenchAutomationRun](t, send("POST", taskPath+"/run", "", 202))
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatal("automation did not reach the model")
		}
		runs := decodeBody[[]workbenchAutomationRun](t, send("GET", taskPath+"/runs", "", 200))
		if len(runs) == 0 || runs[0].ID != queued.ID || runs[0].SessionID == "" || runs[0].ChatRunID == "" {
			t.Fatalf("automation did not link the expected chat run: %+v", runs)
		}
		complete(runs[0].SessionID, runs[0].ChatRunID)
		return runs[0].SessionID
	}
	session := runAutomation()
	manualRun := decodeBody[ChatRun](t, send("POST", "/api/chat-sessions/"+session+"/chat",
		jsonText(map[string]any{"provider": "api", "prompt": manual.prompt, "context": "", "libraries": []string{"papers"}}), 202))
	complete(session, manualRun.ID)
	send("PATCH", taskPath, jsonText(map[string]string{"prompt": second.prompt}), 200)
	if got := runAutomation(); got != session {
		t.Fatalf("automation used session %s, want %s", got, session)
	}
	messages, err := s.Store.chatHistory("", session)
	if err != nil {
		t.Fatal(err)
	}
	var saved []LibraryResource
	for _, m := range messages {
		for _, tool := range m.Tools {
			saved = append(saved, tool.Resources...)
		}
	}
	if len(saved) != 3 {
		t.Fatalf("expected three saved citations, got %+v", saved)
	}
	for i, current := range []turn{first, manual, second} {
		if saved[i].DocumentID != current.doc || saved[i].ID != current.ref {
			t.Fatalf("saved citation %d = %+v, want %s for %s", i, saved[i], current.ref, current.doc)
		}
	}
}
