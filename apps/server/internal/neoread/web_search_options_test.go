package neoread

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestWebSearchContract(t *testing.T) {
	const query = `  "exact phrase" site:a.org OR site:b.org -site:c.org -ads -"sales pitch" lang:zh,en after:2025 before:2026-02-01  `
	conn := APIConnection{URL: defaultSearchURL, Key: "fixture"}
	long := strings.Repeat("𠮷", 10000)
	for _, tc := range []struct {
		args         string
		count        int
		question, ip string
		content      bool
	}{
		{jsonText(map[string]string{"query": query}), 10, "", "", false},
		{`{"query":"x","count":1,"ori_question":null,"localization":""}`, 1, "", "", false},
		{`{"query":"x","count":50,"ori_question":"q","localization":"2001:db8::1","need_content":true}`, 50, "q", "2001:db8::1", true},
		{`{"query":"` + strings.Repeat(`\ud842\udfb7`, 10000) + `","ori_question":"` + strings.Repeat(`\ud842\udfb7`, 10000) + `"}`, 10, long, "", false},
	} {
		calls := 0
		c := chatInput{Question: "PRIVATE", WebSearch: true, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
			calls++
			var fields map[string]any
			var input map[string]any
			if json.NewDecoder(r.Body).Decode(&fields) != nil || json.Unmarshal([]byte(tc.args), &input) != nil {
				t.Fatal("bad request")
			}
			if fields["query"] != input["query"] || fields["count"] != float64(tc.count) || fields["need_content"] != tc.content || fields["model"] != nil || strings.Contains(jsonText(fields), "PRIVATE") {
				t.Fatal("unexpected search payload")
			}
			for key, v := range map[string]string{"ori_question": tc.question, "localization": tc.ip} {
				if v == "" && fields[key] != nil || v != "" && fields[key] != v {
					t.Errorf("wrong %s", key)
				}
			}
			return webJSON(200, `{"results":[{"url":"https://example.org/","snippet":"excerpt","content":"body-marker","authority":0,"rerank_score":0}]}`), nil
		})}
		raw, err := c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(tc.args))
		if err != nil || calls != 1 || strings.Contains(string(raw), "body-marker") != tc.content || !strings.Contains(string(raw), `"authority":0`) || !strings.Contains(string(raw), `"rerank_score":0`) || !strings.Contains(string(raw), `"text":"excerpt"`) {
			t.Fatalf("invalid result %s %v", raw, err)
		}
	}
	c := chatInput{WebSearch: true, webTransport: webRoundTrip(func(*http.Request) (*http.Response, error) { t.Fatal("unexpected upstream request"); return nil, nil })}
	for _, bad := range []string{`"query":" "`, `"query":"` + long + `x"`, `"query":"x","ori_question":"` + long + `x"`, `"query":"x","ori_question":" "`, `"query":"x","count":0`, `"query":"x","count":51`, `"query":"x","count":null`, `"query":"x","count":1.5`, `"query":"x","count":"10"`, `"query":"x","need_content":null`, `"query":"x","need_content":"false"`, `"query":"x","localization":"fe80::1%en0"`, `"query":"x","localization":"host"`, `"query":"x","url":""`, `"query":"x","other":1`} {
		raw, err := c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{`+bad+`}`))
		if err != nil || !strings.Contains(string(raw), "invalid_arguments") {
			t.Fatalf("bad arguments not rejected: %v %s", err, raw)
		}
	}
	raw, err := c.callWebTool(t.Context(), APIConnection{Protocol: "keenable", URL: keenableSearchURL}, "web_search", json.RawMessage(`{"query":"x","count":5}`))
	if err != nil || !strings.Contains(string(raw), "invalid_arguments") {
		t.Fatal("Keenable accepted unsupported options")
	}
}

func TestWebSearchWireAndBudget(t *testing.T) {
	page := strings.Repeat("𠮷&\n", 700000)
	data := []byte(`{"results":[{"title":"","url":"https://example.org/1","summary":"","snippet":"short","content":` + jsonText(page) + `,"site_name":null,"site_icon":"","date":null,"authority":-1,"rerank_score":0},{"url":"https://example.org/2","site_icon":null,"site_name":"","date":""}]}`)
	wire, err := decodeSearch(data)
	if err != nil || len(wire.Results) != 2 {
		t.Fatal("missing search data", err)
	}
	a, b := wire.Results[0], wire.Results[1]
	if a.Content != page || a.Site != nil || a.Icon == nil || *a.Icon != "" || a.Date != nil || a.Authority == nil || *a.Authority != -1 || a.Score == nil || *a.Score != 0 || b.Score != nil || b.Authority != nil || b.Icon != nil || b.Site == nil || *b.Site != "" || b.Date == nil || *b.Date != "" {
		t.Fatal("lossy transport")
	}
	c := chatInput{}
	reply, err := c.searchResults(wire, searchOptions{Count: 2, Content: true})
	if err != nil || !reply.Truncated || len(jsonText(reply)) > searchResultBytes || !strings.HasPrefix(page, reply.Sources[0].Content) || reply.Sources[0].Content == "" || strings.Contains(jsonText(reply.Sources[1]), `"authority"`) {
		t.Fatal("incorrect model projection", err)
	}
}

func TestWebSearchFailures(t *testing.T) {
	for _, tc := range []struct {
		status     int
		body, want string
	}{
		{200, `{"results":[]}`, `"status":"empty"`}, {200, `{"results":null}`, "invalid_response"}, {200, `{"results":[{}]}`, "invalid_response"}, {200, `{"error":"PRIVATE"}`, "invalid_response"},
		{400, "", "configuration"}, {401, "", "authentication"}, {402, "", "billing"}, {403, "", "permission"}, {429, "", "rate_limited"}, {503, "", "service_unavailable"}, {504, "", "timeout"},
	} {
		calls := 0
		c := chatInput{WebSearch: true, webTransport: fallbackOnlyTransport(func(*http.Request) (*http.Response, error) {
			calls++
			body := tc.body
			if body == "" {
				body = "PRIVATE"
			}
			res := webJSON(tc.status, body)
			res.Header.Set("Retry-After", "3600")
			return res, nil
		})}
		raw, err := c.callWebTool(t.Context(), APIConnection{URL: defaultSearchURL, Key: "PRIVATE"}, "web_search", json.RawMessage(`{"query":"PRIVATE"}`))
		if err != nil || calls != 1 || strings.Contains(string(raw), "PRIVATE") || !strings.Contains(string(raw), tc.want) {
			t.Errorf("%d: calls=%d err=%v raw=%s", tc.status, calls, err, raw)
		}
	}
}

// Run both entry points through Pi. Examine the actual search request and the
// tool result carried by the next model request, not an activity preview.
func TestWebSearchWorkbenchAndCLI(t *testing.T) {
	piTestRuntime(t)
	failPublicWebRequests(t)
	var calls, searches atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			respond(w, 200, map[string]any{"data": []any{map[string]string{"id": "test"}}})
			return
		}
		if r.URL.Path == "/v1/tools/search" {
			searches.Add(1)
			var body map[string]any
			if json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 5 || body["query"] != "public" || body["ori_question"] != "original" || body["count"] != float64(50) || body["need_content"] != true || body["localization"] != "192.0.2.1" || r.Header.Get("Authorization") != "Bearer search-fixture" {
				t.Error("search contract mismatch")
			}
			rows := make([]map[string]any, 50)
			for i := range rows {
				rows[i] = map[string]any{"title": fmt.Sprintf("Title %d", i), "url": fmt.Sprintf("https://example.org/%d", i), "site_name": "publisher", "date": "2026-01-01", "summary": strings.Repeat("摘<&", 900), "content": strings.Repeat("page", 3000), "rerank_score": 0, "authority": -1}
			}
			respond(w, 200, map[string]any{"results": rows})
			return
		}
		var request struct {
			Messages []struct {
				Role    string
				Content any
			}
			Tools []struct {
				Function struct {
					Name       string
					Parameters json.RawMessage
				}
			}
		}
		if json.NewDecoder(r.Body).Decode(&request) != nil {
			t.Error("invalid model payload")
			w.WriteHeader(400)
			return
		}
		var last string
		for _, m := range request.Messages {
			if m.Role == "tool" {
				last, _ = m.Content.(string)
			}
		}
		switch calls.Add(1) % 3 {
		case 1:
			var schema string
			for _, tool := range request.Tools {
				if tool.Function.Name == "web_search" {
					schema = string(tool.Function.Parameters)
				}
			}
			for _, key := range []string{"count", "ori_question", "localization", "need_content", "10000"} {
				if !strings.Contains(schema, key) {
					t.Errorf("missing %s in model schema", key)
				}
			}
			writeToolReply(w, "web_search", `{"query":"PRIVATE_MARKER","count":"50"}`)
		case 2:
			if !strings.Contains(last, "invalid_arguments") || strings.Contains(last, "PRIVATE_MARKER") {
				t.Error("unsafe Pi validation")
			}
			writeToolReply(w, "web_search", `{"query":"public","ori_question":"original","count":50,"need_content":true,"localization":"192.0.2.1"}`)
		case 0:
			var result searchReply
			if json.Unmarshal([]byte(last), &result) != nil || !result.Untrusted || !result.Truncated || len(last) > searchResultBytes || len(result.Sources) != 50 || strings.Contains(last, "search-fixture") {
				t.Errorf("bad model projection: %d bytes, %d links", len(last), len(result.Sources))
			} else {
				tail := result.Sources[49]
				if tail.URL != "https://example.org/49" || tail.Title != "Title 49" || tail.Site != "publisher" || tail.PublishedAt != "2026-01-01" || tail.Text == "" || tail.Content == "" || !tail.Truncated || tail.Score == nil || *tail.Score != 0 || tail.Authority == nil || *tail.Authority != -1 {
					t.Error("missing tail metadata")
				}
				t.Logf("Pi tool result: %d bytes, %d sources, last=%s, truncated=%v", len(last), len(result.Sources), tail.URL, result.Truncated)
			}
			writeAPIReply(w, "done")
		}
	}))
	defer upstream.Close()
	s, _ := prepareConversationFixture(t)
	configureDocumentAPI(t, s, upstream.URL)
	cfg := s.aiConfig()
	cfg.WebSearch = &WebSearchConfig{Provider: "deepseek", URL: upstream.URL, Key: "search-fixture"}
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}
	o := agentAPIOptions(t, upstream.URL)
	o.SearchProvider = "deepseek"
	o.SearchURL = upstream.URL
	o.SearchKey = "search-fixture"
	enabled := true
	o.WebSearch = &enabled
	ws := registerWorkspaceTest(t, s, o.Workspace)
	session := createWorkspaceSessionTest(t, s, workspaceGlobalChatsPath, ws.ID)
	path := workspaceGlobalChatsPath + "/" + session.ID
	input := map[string]any{"provider": "api", "context": "", "prompt": o.Prompts[0], "libraries": []string{"papers"}, "webSearch": true}
	run := decodeBody[ChatRun](t, workspaceRequest(t, s, "POST", path+"/chat", jsonText(input), 202))
	events := workspaceRequest(t, s, "GET", path+"/runs/"+run.ID+"/events", "", 200)
	if !bytes.Contains(events, []byte("event: done")) || searches.Load() != 1 {
		t.Fatal("workbench failed")
	}
	var out bytes.Buffer
	if err := RunAgent(t.Context(), o, "", &out, nil); err != nil || calls.Load() != 6 || searches.Load() != 2 {
		t.Fatalf("CLI failed: %v, %d model %d search", err, calls.Load(), searches.Load())
	}
}
