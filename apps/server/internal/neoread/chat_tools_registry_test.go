package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestRegistryToolSelection(t *testing.T) {
	for _, tc := range []struct {
		vision bool
		groups []agentToolGroup
		want   []string
	}{
		{false, []agentToolGroup{toolGroupReading}, []string{"get_outline", "search_document", "read_passage"}},
		{true, []agentToolGroup{toolGroupWeb}, []string{"web_search", "web_fetch"}},
		{true, []agentToolGroup{toolGroupReading, toolGroupWeb}, []string{"get_outline", "search_document", "read_passage", "read_pdf_pages", "web_search", "web_fetch"}},
		{true, []agentToolGroup{toolGroupWeb, toolGroupReading, toolGroupReading}, []string{"get_outline", "search_document", "read_passage", "read_pdf_pages", "web_search", "web_fetch"}},
		{true, []agentToolGroup{toolGroupProposal, toolGroupLibraryDiscovery}, []string{"propose_paper_edits", "propose_note_update", "propose_annotation", "list_library_taxonomy", "filter_papers"}},
		{true, nil, nil},
	} {
		selected := chatTools.selectTools(tc.vision, tc.groups...)
		var names []string
		for _, d := range selected.definitions() {
			names = append(names, d.Name)
			spec, ok := selected.lookup(d.Name)
			if !ok || spec.SupportsDocumentID != (spec.Group == toolGroupProposal) || !spec.SideEffectFree || spec.execute == nil {
				t.Fatalf("wrong capabilities for %s", d.Name)
			}
		}
		if !slices.Equal(names, tc.want) {
			t.Fatalf("groups %v, vision %t: %v, want %v", tc.groups, tc.vision, names, tc.want)
		}
	}
}

func TestRegistryTextToolSchemaVersion(t *testing.T) {
	// Hashes of the original serialized text tool definitions and probe key at c95428a5.
	if got := sourceKey(jsonText(documentTextToolDefinitions)); got != "bc2da538d4a0ff294ee8a8d86b9df84dc227be206b4a1f47a395cbcc414a53be" {
		t.Fatalf("text tool JSON changed: %s", got)
	}
	if documentToolSchemaVersion != "e01802125d46cd7d5d1618450501aa638c2c7a0d57305057cce8b95ffde2b693" {
		t.Fatalf("capability probe key changed: %s", documentToolSchemaVersion)
	}
}

func TestRegistryToolDispatch(t *testing.T) {
	_, agent := originalDocumentFixture(t)
	chat := &chatInput{WebSearch: true, WebAPI: APIConnection{URL: defaultSearchURL, Key: "test"}, webTransport: webRoundTrip(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/search") {
			return webJSON(200, `{"results":[]}`), nil
		}
		return webJSON(200, `{"title":"Page","content":"Text"}`), nil
	})}
	resources := agentToolContext{chat: chat, document: agent}
	for _, tc := range []struct{ tool, args, contains string }{
		{"get_outline", "{}", "firstBlockId"},
		{"search_document", `{"query":"cobalt"}`, "excerpt"},
		{"read_passage", `{"blockId":"` + agent.corpus.Passages[0].ID + `"}`, "sourceId"},
		{"read_pdf_pages", `{"pages":[1]}`, "vision_unavailable"},
		{"web_search", `{"query":"test"}`, "search_summaries"},
		{"web_fetch", `{"url":"https://1.1.1.1/page"}`, "Text"},
	} {
		raw, err := chatTools.dispatch(t.Context(), resources, tc.tool, json.RawMessage(tc.args))
		if err != nil || !strings.Contains(string(raw), tc.contains) {
			t.Fatalf("%s: %s, %v", tc.tool, raw, err)
		}
	}
	if len(agent.Traces) != 4 || len(agent.Evidence) != 1 || chat.webCalls != 2 || len(chat.Tools) != 2 {
		t.Fatal("dispatch lost trace, evidence or web call accounting")
	}
	if _, err := readingTools.dispatch(t.Context(), resources, "web_search", nil); err != errUnknownAgentTool {
		t.Fatalf("reading registry executed an out-of-group tool: %v", err)
	}
	raw, err := agent.call(t.Context(), "missing", json.RawMessage("{}"))
	if err != nil || string(raw) != `{"error":"unknown_tool"}` || len(agent.Traces) != 5 || agent.Traces[4].Tool != "missing" {
		t.Fatalf("unknown document tool: %s, %v", raw, err)
	}
}

func TestChatRequestOptionalFields(t *testing.T) {
	emptyContext := ""
	req := ChatRequest{Provider: "api", Prompt: "question", Context: &emptyContext}
	var fields map[string]any
	raw, err := json.Marshal(req)
	want := map[string]any{"provider": "api", "prompt": "question", "context": ""}
	if err != nil || json.Unmarshal(raw, &fields) != nil || !reflect.DeepEqual(fields, want) {
		t.Fatalf("invalid minimal request: %s, %v", raw, err)
	}
}

func TestChatMentionBounds(t *testing.T) {
	valid := ChatMention{Kind: "smart_category", Label: strings.Repeat("书", 256), ID: strings.Repeat("x", 256), Value: strings.Repeat("书", 512)}
	if !validChatMentions(slices.Repeat([]ChatMention{valid}, 32)) {
		t.Fatal("rejected valid maximum size")
	}
	s := testServer(t)
	for _, mentions := range [][]ChatMention{
		slices.Repeat([]ChatMention{valid}, 33),
		{{Kind: "unknown", Label: "book"}},
		{{Kind: "folder", Label: "  "}},
		{{Kind: "tag", Label: "bad\nlabel"}},
		{{Kind: "document", Label: valid.Label + "a"}},
		{{Kind: "document", Label: "valid", ID: valid.ID + "a"}},
		{{Kind: "tag", Label: "valid", Value: valid.Value + "a"}},
	} {
		body := jsonText(map[string]any{"provider": "api", "prompt": "q", "context": "", "mentions": mentions})
		out := request(t, s, "POST", "/api/documents/doc/chat", strings.NewReader(body))
		if out.Code != 400 || !strings.Contains(out.Body.String(), "提及") {
			t.Fatalf("invalid mentions reached chat admission: %d %s", out.Code, out.Body.String())
		}
	}
}

func testChatProposal() ActionProposal {
	return ActionProposal{ID: "p1", Kind: proposalNoteUpdate, Status: proposalPending, Title: "Note", CreatedAt: "2026-12-01T00:00:00Z",
		Items: []ActionProposalItem{{ID: "i1", DocumentID: "doc", Kind: proposalNoteUpdate, Status: proposalItemPending, Summary: "Update", Reason: "Clarify", Payload: json.RawMessage(`{"fields":["note"]}`), Before: json.RawMessage(`{"note":"old"}`), After: json.RawMessage(`{"note":"new"}`)}}}
}

func TestChatProposalAndMentionsSQLite(t *testing.T) {
	s, agent := originalDocumentFixture(t)
	mentions := []ChatMention{{Kind: "tag", Value: "physics", Label: "Physics"}, {Kind: "document", ID: "doc", Label: "Paper"}}
	user := Message{ID: "q", DocumentID: "doc", Role: "user", Content: "Question", Mentions: mentions}
	if err := s.Store.saveMessage(user); err != nil {
		t.Fatal(err)
	}
	chat := &chatInput{DocumentID: "doc", Mentions: mentions}
	proposal := testChatProposal()
	if err := chat.recordProposal(proposal); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.saveChatAnswer(t.Context(), chat, "text answer", ""); err != nil {
		t.Fatal(err)
	}
	proposal.Status, proposal.Error = proposalPartial, "some edits failed"
	proposal.AppliedAt = now()
	proposal.Items[0].Status, proposal.Items[0].Error = proposalItemFailed, "conflict"
	if chat.proposalSnapshot()[0].Items[0].Status != proposalItemPending {
		t.Fatal("the producer mutated an already published snapshot")
	}
	// A second saved answer owns its own proposal ID.
	proposal.ID = "p2"
	agent.chat = &chatInput{DocumentID: "doc"}
	if err := agent.chat.recordProposal(proposal); err != nil {
		t.Fatal(err)
	}
	if err := s.saveDocumentAgentAnswer(t.Context(), agent, "document answer", "api"); err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.DB.Close()
	history, err := store.chatHistory("doc")
	if err != nil || len(history) != 3 || !slices.Equal(history[0].Mentions, mentions) ||
		!reflect.DeepEqual(history[1].Proposals, []ActionProposal{testChatProposal()}) ||
		!reflect.DeepEqual(history[2].Proposals, []ActionProposal{proposal}) {
		t.Fatalf("SQLite round trip: %+v, %v", history, err)
	}
	if sameChatQuestion(history[0], Message{Content: user.Content}) {
		t.Fatal("regeneration silently dropped mentions")
	}
}

func TestChatStreamProposalWire(t *testing.T) {
	rec := httptest.NewRecorder()
	writer := &chatStreamWriter{w: rec}
	p := testChatProposal()
	chat := &chatInput{proposalEvent: writer.proposal}
	invalid := testChatProposal()
	invalid.Items[0].Payload = json.RawMessage(`[]`)
	if err := chat.recordProposal(invalid); errorKind(err) != ErrorProtocol || rec.Body.Len() > 0 || len(chat.proposalSnapshot()) != 0 {
		t.Fatal("invalid proposal escaped into the stream or the saved snapshot")
	}
	if err := chat.recordProposal(p); err != nil {
		t.Fatal(err)
	}
	if got, want := rec.Body.String(), "event: proposal\ndata: "+jsonText(p)+"\n\n"; got != want || !rec.Flushed {
		t.Fatalf("proposal wire: %q", got)
	}
	if err := writer.send("done", map[string]bool{"ok": true}); err != nil {
		t.Fatal(err)
	}
	p.ID = "late"
	if err := chat.recordProposal(p); err == nil || len(chat.proposalSnapshot()) != 1 {
		t.Fatal("late proposal accepted")
	}
	run := &chatRun{changed: make(chan struct{})}
	managed := &chatStreamWriter{w: run}
	if err := managed.proposal(p); err != nil || len(run.events) != 1 || run.events[0].Event != "proposal" || string(run.events[0].Data) != jsonText(p) {
		t.Fatalf("managed replay: %+v %v", run.events, err)
	}
}
