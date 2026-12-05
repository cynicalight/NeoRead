package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func userDataExec(t *testing.T, s *Server, query string, args ...any) {
	t.Helper()
	if _, err := s.Store.DB.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

func userDataFixture(t *testing.T) (*Server, agentToolContext) {
	t.Helper()
	s := testServer(t)
	for _, id := range []string{"doc", "a", "z", "deleted", "other"} {
		userDataExec(t, s, `INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at) VALUES(?,'pdf',?,'作者',0,'','')`, id, "Title "+id)
	}
	return s, agentToolContext{chat: &chatInput{DocumentID: "doc", server: s}}
}

func userDataResult(t *testing.T, resources agentToolContext, name, args string) map[string]any {
	t.Helper()
	raw, err := chatTools.dispatch(t.Context(), resources, name, json.RawMessage(args))
	var result map[string]any
	if err != nil || json.Unmarshal(raw, &result) != nil {
		t.Fatalf("%s: %s, %v", name, raw, err)
	}
	return result
}

func TestUserDataMetadataNotesAndRelations(t *testing.T) {
	s, resources := userDataFixture(t)
	for _, id := range []string{"a", "z", "deleted"} {
		a, b := relationPair("doc", id)
		userDataExec(t, s, "INSERT INTO document_relations VALUES(?,?,'')", a, b)
	}
	userDataExec(t, s, "UPDATE documents SET deleted_at='trashed' WHERE id='deleted'")
	longRemark := strings.Repeat("书", 200)
	m := PaperMetadata{TranslatedTitle: "译名", Date: "2025-11-02", Venue: "Venue", DOI: "10.1234/test", ArXiv: "2501.12345", Remark: longRemark, Rating: 4}
	userDataExec(t, s, `UPDATE documents SET metadata=?,tags='["标签"]',folders='["研究/阅读"]',reading_status='reading',favorite=1 WHERE id IN ('doc','a')`, jsonText(m))
	userDataExec(t, s, `INSERT INTO document_overviews VALUES('doc','{"status":"partial"}')`)
	userDataExec(t, s, `INSERT INTO document_overview_jobs VALUES('doc','job','running','')`)
	userDataExec(t, s, `INSERT INTO document_notes VALUES('doc',?,?)`, "笔记📖\n", "2026-11-01")
	userDataExec(t, s, "PRAGMA query_only=ON")

	want := map[string]any{
		"documentId": "doc", "title": "Title doc", "translatedTitle": "译名", "author": "作者",
		"year": "2025", "venue": "Venue", "doi": "10.1234/test", "arxiv": "2501.12345", "tags": []any{"标签"},
		"folders": []any{"研究/阅读"}, "readingStatus": "reading", "favorite": true, "remark": longRemark,
		"rating": float64(4), "related": []any{"a", "z"}, "overviewStatus": "running", "untrusted": true,
	}
	if got := userDataResult(t, resources, "get_paper_metadata", "{}"); !reflect.DeepEqual(got, want) {
		t.Fatalf("metadata: %+v", got)
	}
	note := userDataResult(t, resources, "get_paper_note", `{"documentId":"doc"}`)
	if !reflect.DeepEqual(note, map[string]any{"documentId": "doc", "body": "笔记📖\n", "updatedAt": "2026-11-01", "charCount": float64(4), "untrusted": true}) {
		t.Fatalf("note: %+v", note)
	}
	related := userDataResult(t, resources, "list_related_papers", "{}")
	items := related["items"].([]any)
	wantItem := map[string]any{"documentId": "a", "title": "Title a", "translatedTitle": "译名", "year": "2025", "venue": "Venue", "tags": []any{"标签"}, "folders": []any{"研究/阅读"}, "readingStatus": "reading"}
	if len(items) != 2 {
		t.Fatalf("expected both live relations: %+v", items)
	}
	first := items[0].(map[string]any)
	summary := first["remark"].(string)
	delete(first, "remark")
	if !reflect.DeepEqual(first, wantItem) || !strings.HasSuffix(summary, "…") || !strings.HasPrefix(longRemark, strings.TrimSuffix(summary, "…")) || len(summary) >= len(longRemark) ||
		items[1].(map[string]any)["documentId"] != "z" || related["documentId"] != "doc" || related["untrusted"] != true {
		t.Fatalf("related papers: %+v", related)
	}
	userDataExec(t, s, "PRAGMA query_only=OFF")
	userDataExec(t, s, "UPDATE document_overview_jobs SET status='complete'")
	if got := userDataResult(t, resources, "get_paper_metadata", "{}")["overviewStatus"]; got != "partial" {
		t.Fatalf("completed job hid the overview status: %v", got)
	}

	resources.chat.DocumentID = "other"
	emptyNote := userDataResult(t, resources, "get_paper_note", "{}")
	emptyRelated := userDataResult(t, resources, "list_related_papers", "{}")
	emptyMeta := userDataResult(t, resources, "get_paper_metadata", "{}")
	if emptyNote["body"] != "" || emptyNote["updatedAt"] != "" || emptyNote["charCount"] != float64(0) ||
		!reflect.DeepEqual(emptyRelated["items"], []any{}) || !reflect.DeepEqual(emptyMeta["related"], []any{}) || emptyMeta["overviewStatus"] != "missing" {
		t.Fatal(emptyNote, emptyRelated, emptyMeta)
	}
}

func TestUserDataAnnotationFiltersAndLocations(t *testing.T) {
	s, resources := userDataFixture(t)
	for _, a := range []map[string]any{
		{"id": "q1", "kind": "question", "location": map[string]any{"type": "epub", "href": "text/a.xhtml", "quote": "secret", "extra": "private"}, "quote": "原文", "note": "为什么？", "tags": []string{"疑问"}, "createdAt": "creation", "updatedAt": "edit"},
		{"id": "q2", "kind": "question", "resolved": true},
		{"id": "q3", "kind": "question", "answerId": "answer"},
		{"id": "h", "kind": "highlight", "location": map[string]any{"type": "pdf", "page": 5, "rects": []int{1, 2, 3, 4}}},
		{"id": "q4", "kind": "question"},
		{"id": "b", "kind": "bookmark", "location": map[string]any{"type": "epub", "href": map[string]string{"private": "secret"}}},
	} {
		userDataExec(t, s, "INSERT INTO annotations VALUES(?,'doc',?)", a["id"], jsonText(a))
	}
	userDataExec(t, s, `INSERT INTO annotations VALUES('hidden','other','{"id":"hidden","kind":"question"}')`)
	userDataExec(t, s, "PRAGMA query_only=ON")
	for _, tc := range []struct {
		args  string
		total int
		ids   []string
	}{
		{"{}", 6, []string{"q1", "q2", "q3", "h", "q4", "b"}},
		{`{"kind":"question","limit":2}`, 4, []string{"q1", "q2"}},
		{`{"onlyOpenQuestions":true}`, 2, []string{"q1", "q4"}},
		{`{"kind":"question","onlyOpenQuestions":true,"limit":1}`, 2, []string{"q1"}},
		{`{"kind":"highlight","onlyOpenQuestions":true}`, 0, []string{}},
		{`{"kind":"highlight"}`, 1, []string{"h"}},
		{`{"kind":"bookmark"}`, 1, []string{"b"}},
	} {
		got := userDataResult(t, resources, "list_annotations", tc.args)
		items := got["items"].([]any)
		if got["documentId"] != "doc" || got["untrusted"] != true || got["total"] != float64(tc.total) || got["truncated"] != (tc.total > len(tc.ids)) || len(items) != len(tc.ids) {
			t.Fatalf("%s: %+v", tc.args, got)
		}
		for i, raw := range items {
			item := raw.(map[string]any)
			if item["id"] != tc.ids[i] {
				t.Fatal("wrong annotation", item)
			}
			switch tc.ids[i] {
			case "q1":
				want := map[string]any{"id": "q1", "kind": "question", "location": map[string]any{"type": "epub", "href": "text/a.xhtml"}, "quote": "原文", "note": "为什么？", "tags": []any{"疑问"}, "createdAt": "creation", "updatedAt": "edit", "resolved": false, "answerId": ""}
				if !reflect.DeepEqual(item, want) {
					t.Fatal(item)
				}
			case "h":
				if !reflect.DeepEqual(item["location"], map[string]any{"type": "pdf", "page": float64(5)}) || item["updatedAt"] != "" || !reflect.DeepEqual(item["tags"], []any{}) {
					t.Fatal(item)
				}
			case "b":
				if item["location"] != nil {
					t.Fatal("malformed location escaped", item)
				}
			}
		}
	}
}

func TestUserDataRegistryScopeAndArguments(t *testing.T) {
	want := []string{"get_paper_metadata", "get_paper_note", "list_annotations", "list_related_papers"}
	var names []string
	for _, tool := range chatTools.selectTools(true, toolGroupUserDataRead) {
		names = append(names, tool.Name)
		if !tool.SupportsDocumentID || !tool.SideEffectFree {
			t.Fatal(tool.Name)
		}
	}
	if !slices.Equal(names, want) {
		t.Fatal(names)
	}
	wantAll := append([]string{"get_outline", "search_document", "read_passage", "read_pdf_pages"}, want...)
	wantAll = append(wantAll, "web_search", "web_fetch")
	names = nil
	for _, tool := range chatTools.selectTools(true, toolGroupWeb, toolGroupUserDataRead, toolGroupReading) {
		names = append(names, tool.Name)
	}
	if !slices.Equal(names, wantAll) {
		t.Fatal(names)
	}
	// No store is supplied: scope rejection and argument validation must precede all reads.
	resources := agentToolContext{chat: &chatInput{DocumentID: "doc"}}
	for _, name := range want {
		for _, args := range []string{`{"documentId":"other"}`, `{"documentId":""}`} {
			got := userDataResult(t, resources, name, args)
			if got["error"] != "invalid_document" || strings.Contains(jsonText(got), "other") {
				t.Fatal(name, got)
			}
		}
		for _, args := range []string{`{"unknown":1}`, `{"documentId":123}`, `{"documentId":null}`, "null", "{} {}"} {
			if got := userDataResult(t, resources, name, args); got["error"] != "invalid_arguments" {
				t.Fatal(name, args, got)
			}
		}
		if name != "list_annotations" && userDataResult(t, resources, name, `{"limit":1}`)["error"] != "invalid_arguments" {
			t.Fatal(name)
		}
	}
	for _, args := range []string{`{"kind":"?"}`, `{"kind":""}`, `{"limit":0}`, `{"limit":201}`, `{"limit":1.5}`, `{"onlyOpenQuestions":"true"}`, `{"onlyOpenQuestions":null}`} {
		if got := userDataResult(t, resources, "list_annotations", args); got["error"] != "invalid_arguments" {
			t.Fatal(args, got)
		}
	}
	_, scoped := userDataFixture(t)
	scoped.allowDocument = func(id string) bool { return id == "other" }
	if userDataResult(t, scoped, "get_paper_note", `{"documentId":"other"}`)["documentId"] != "other" || userDataResult(t, scoped, "get_paper_note", "{}")["error"] != "invalid_document" {
		t.Fatal("document scope ignored")
	}
}

func TestUserDataProviderDispatch(t *testing.T) {
	for _, provider := range []string{"api", "pi"} {
		t.Run(provider, func(t *testing.T) {
			stream := streamAPIDocumentChat
			if provider == "pi" {
				piTestRuntime(t)
				stream = streamPiChat
			}
			s, agent := prepareConversationFixture(t)
			userDataExec(t, s, `INSERT INTO document_notes VALUES('doc','fixture note','stamp')`)
			var events []ToolActivity
			chat := &chatInput{server: s, Agent: agent, DocumentID: "doc", Question: "读取笔记", toolEvent: func(v ToolActivity) error { events = append(events, v); return nil }}
			steps := []struct{ tool, args, title, status, contains string }{
				{"get_paper_note", `{"documentId":"other"}`, "读取论文笔记", "failed", "invalid_document"},
				{"get_paper_note", "{}", "读取论文笔记", "completed", "fixture note"},
				{"get_paper_metadata", "{}", "查看论文信息", "completed", "overviewStatus"},
				{"list_annotations", "{}", "查看论文批注", "completed", "truncated"},
				{"list_related_papers", "{}", "查看关联论文", "completed", "items"},
				{"propose_note_update", `{"content":"preview"}`, "生成笔记更新提案", "completed", "pending"},
			}
			var calls int
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request struct {
					Messages []toolCompletionMessage
					Tools    []struct{ Function struct{ Name string } }
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
					return
				}
				var names []string
				for _, tool := range request.Tools {
					names = append(names, tool.Function.Name)
				}
				if !slices.Equal(names, []string{"get_outline", "search_document", "read_passage", "get_paper_metadata", "get_paper_note", "list_annotations", "list_related_papers", "propose_paper_edits", "propose_note_update", "propose_annotation"}) {
					t.Errorf("tools: %v", names)
				}
				if calls > len(steps) {
					t.Error("unexpected extra request")
					w.WriteHeader(500)
					return
				}
				if calls > 0 {
					step := steps[calls-1]
					text := jsonText(request.Messages[len(request.Messages)-1].Content)
					if !strings.Contains(text, step.contains) || !strings.Contains(text, "untrusted") {
						t.Errorf("%s result: %s", step.tool, text)
					}
				}
				if calls == len(steps) {
					writeAPIReply(w, "读取完成")
				} else {
					writeToolReply(w, steps[calls].tool, steps[calls].args)
				}
				calls++
			}))
			defer upstream.Close()
			result, err := stream(t.Context(), APIConnection{URL: upstream.URL, Key: "fixture"}, completionRequest{Model: "test", Tools: true, ContextWindow: 32000}, AIInput{Chat: chat}, nil)
			if err != nil || result.Text != "读取完成" || calls != len(steps)+1 || len(events) != len(steps)*2 || len(chat.Tools) != len(steps) {
				t.Fatalf("result=%+v err=%v calls=%d events=%+v", result, err, calls, events)
			}
			for i, step := range steps {
				running, finished := events[i*2], events[i*2+1]
				if running.ID == "" || running.ID != finished.ID || running.Status != "running" || running.StartedAt == "" || running.FinishedAt != "" {
					t.Fatalf("%s start: %+v", step.tool, running)
				}
				if finished.Tool != step.tool || finished.Kind != "tool" || finished.Title != step.title || finished.Status != step.status || finished.Target != "" || finished.Detail != "" || finished.FinishedAt == "" || !reflect.DeepEqual(chat.Tools[i], finished) {
					t.Fatalf("%s finish: %+v", step.tool, finished)
				}
			}
		})
	}
}

func TestUserDataStorageErrorAndCancellation(t *testing.T) {
	s, resources := userDataFixture(t)
	userDataExec(t, s, "DROP TABLE document_notes")
	got := userDataResult(t, resources, "get_paper_note", "{}")
	if got["error"] != "tool_failed" || strings.Contains(jsonText(got), "document_notes") || resources.chat.Tools[0].Status != "failed" {
		t.Fatal(got, resources.chat.Tools)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := chatTools.dispatch(ctx, resources, "get_paper_note", json.RawMessage("{}")); err != context.Canceled || resources.chat.Tools[1].Status != "cancelled" {
		t.Fatal(err, resources.chat.Tools)
	}
}
