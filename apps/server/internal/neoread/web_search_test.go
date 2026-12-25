package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type webRoundTrip func(*http.Request) (*http.Response, error)

func (f webRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func webJSON(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}
}

func rejectWebRequest(r *http.Request) (*http.Response, error) {
	if r.Body != nil {
		r.Body.Close()
	}
	return webJSON(http.StatusForbidden, "{}"), nil
}

// Simulate an outage of the public chain without counting those attempts as
// requests to the configured provider or interfering with local test servers.
func fallbackOnlyTransport(next webRoundTrip) webRoundTrip {
	return func(r *http.Request) (*http.Response, error) {
		switch r.URL.Hostname() {
		case "mcp.parallel.ai", "mcp.exa.ai", "api.firecrawl.dev", "html.duckduckgo.com":
			return rejectWebRequest(r)
		case "api.keenable.ai":
			if r.URL.Path != "/v1/search" && r.URL.Path != "/v1/fetch" {
				return rejectWebRequest(r)
			}
		}
		return next(r)
	}
}

func publicKeenableTransport(next webRoundTrip) webRoundTrip {
	return func(r *http.Request) (*http.Response, error) {
		if r.URL.Host == "api.keenable.ai" && (r.URL.Path == "/v1/search/public" || r.URL.Path == "/v1/fetch/public") {
			return next(r)
		}
		return rejectWebRequest(r)
	}
}

func failPublicWebRequests(t *testing.T) {
	t.Helper()
	previous := http.DefaultTransport
	http.DefaultTransport = fallbackOnlyTransport(previous.RoundTrip)
	t.Cleanup(func() { http.DefaultTransport = previous })
}

func TestDeepSeekWebPermissionSourcesAndFailure(t *testing.T) {
	conn := APIConnection{URL: "https://api.deepseek.com/v1", Key: "test-secret"}
	calls := 0
	c := &chatInput{WebSearch: true, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.String() != "https://api.deepseek.com/v1/tools/search" || r.Header.Get("Authorization") != "Bearer test-secret" {
			t.Fatal("wrong destination or credential")
		}
		data, _ := io.ReadAll(r.Body)
		if strings.Contains(string(data), "ori_question") || strings.Contains(string(data), "PRIVATE_DOCUMENT") {
			t.Fatal("private context sent")
		}
		return webJSON(200, `{"results":[{"title":"Official","url":"https://example.com/article","summary":"Search summary","date":"2026-10-23"},{"title":"local","url":"http://127.0.0.1/private"}]}`), nil
	})}
	raw, err := c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"official documentation"}`))
	if err != nil || !strings.Contains(string(raw), "search_summaries") {
		t.Fatal(string(raw), err)
	}
	if calls != 1 || len(c.WebSources) != 1 || c.WebSources[0].Kind != "search" || c.WebSources[0].RetrievedAt == "" || c.Tools[0].Status != "completed" {
		t.Fatal(c.WebSources, c.Tools)
	}
	c.WebSearch = false
	if _, err = c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"x"}`)); errorKind(err) != ErrorPermission || calls != 1 {
		t.Fatal("disabled tool made a request", err)
	}
	c.WebSearch = true
	c.webTransport = fallbackOnlyTransport(func(*http.Request) (*http.Response, error) { return webJSON(429, `{"error":"PRIVATE_SECRET"}`), nil })
	raw, err = c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"x"}`))
	if err != nil || !strings.Contains(string(raw), "temporarily_unavailable") || strings.Contains(string(raw), "PRIVATE_SECRET") || c.Tools[1].Status != "deferred" {
		t.Fatal(string(raw), err, c.Tools)
	}
	c.webCalls = webToolCalls
	if raw, err = c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"x"}`)); err != nil || !strings.Contains(string(raw), `"budgetNotice"`) {
		t.Fatal(string(raw), err)
	}
}
func TestDeepSeekWebFetchBoundsAndCancel(t *testing.T) {
	conn := APIConnection{URL: "https://api.deepseek.com", Key: "test"}
	c := &chatInput{WebSearch: true, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		return webJSON(200, jsonText(map[string]string{"title": "Page", "content": strings.Repeat("a", 9000)})), nil
	})}
	raw, err := c.callWebTool(t.Context(), conn, "web_fetch", json.RawMessage(`{"url":"https://1.1.1.1/page"}`))
	if err != nil || len(c.WebSources) != 1 || len(c.WebSources[0].Text) != 9000 || c.WebSources[0].Kind != "page" {
		t.Fatal(err, string(raw))
	}
	for _, url := range []string{"file:///etc/passwd", "http://127.0.0.1/", "http://[::1]/", "http://192.168.1.1/", "http://169.254.169.254/", "https://user:pass@example.com/"} {
		if err := validateWebTarget(t.Context(), url); errorKind(err) != ErrorPermission {
			t.Fatal(url, err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	c.webTransport = fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) { return nil, r.Context().Err() })
	if _, err = c.callWebTool(ctx, conn, "web_search", json.RawMessage(`{"query":"x"}`)); err == nil || c.Tools[len(c.Tools)-1].Status != "cancelled" {
		t.Fatal(err, c.Tools)
	}
}
func TestWebFetchURLCharacterLimit(t *testing.T) {
	const base = "https://1.1.1.1/"
	atLimit := base + strings.Repeat("文", webURLMaxLength-len(base))
	calls := 0
	conn := APIConnection{URL: "https://api.deepseek.com", Key: "test"}
	chat := &chatInput{WebSearch: true, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		var payload struct{ URL string }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.URL != atLimit {
			t.Fatalf("expected the original long URL, bytes=%d, error=%v", len(payload.URL), err)
		}
		return webJSON(200, `{"title":"Page","content":"Verified public page text"}`), nil
	})}
	call := func(target string) (json.RawMessage, error) {
		return chat.callWebTool(t.Context(), conn, "web_fetch", json.RawMessage(jsonText(map[string]string{"url": target})))
	}
	if raw, err := call(atLimit); err != nil || !strings.Contains(string(raw), "Verified public page text") || calls != 1 {
		t.Fatalf("valid URL rejected: calls=%d, error=%v", calls, err)
	}
	if raw, err := call(atLimit + "字"); err != nil || !strings.Contains(string(raw), "invalid_arguments") || calls != 1 {
		t.Fatalf("oversized URL reached the fetch service: calls=%d, error=%v", calls, err)
	}
}

func TestKeenableWebSearchKeylessAndKeyed(t *testing.T) {
	conn := APIConnection{Protocol: "keenable", URL: keenableSearchURL}
	requests := []string{}
	transport := webRoundTrip(func(r *http.Request) (*http.Response, error) {
		requests = append(requests, r.Method+" "+r.URL.String())
		if r.Header.Get("X-Keenable-Title") != "NeoRead" || r.Header.Get("Authorization") != "" || r.Header.Get("X-API-Key") != conn.Key {
			t.Fatal("wrong Keenable headers", r.Header)
		}
		if r.Method == "GET" {
			return webJSON(200, `{"url":"https://1.1.1.1/page","title":"Page","content":"Public page text"}`), nil
		}
		data, _ := io.ReadAll(r.Body)
		if string(data) != `{"max_results":5,"query":"official documentation"}` {
			t.Fatal("unexpected search payload", string(data))
		}
		return webJSON(200, `{"results":[{"title":"Official","url":"https://example.com/article","description":"","snippet":"Search snippet","published_at":"2026-10-23T00:00:00Z"},{"title":"No date","url":"https://example.com/other","snippet":"Other","published_at":null}]}`), nil
	})
	c := &chatInput{WebSearch: true, webTransport: publicKeenableTransport(transport)}
	raw, err := c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"official documentation"}`))
	if err != nil || !strings.Contains(string(raw), "search_summaries") || len(c.WebSources) != 2 || c.WebSources[0].Text != "Search snippet" || c.WebSources[0].PublishedAt != "2026-10-23T00:00:00Z" {
		t.Fatal(string(raw), err, c.WebSources)
	}
	if raw, err = c.callWebTool(t.Context(), conn, "web_fetch", json.RawMessage(`{"url":"https://1.1.1.1/page"}`)); err != nil || c.WebSources[2].Kind != "page" || c.WebSources[2].Text != "Public page text" {
		t.Fatal(string(raw), err, c.WebSources)
	}
	conn.Key = "keenable-secret"
	c.webTransport = fallbackOnlyTransport(transport)
	if _, err = c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"official documentation"}`)); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"POST https://api.keenable.ai/v1/search/public",
		"GET https://api.keenable.ai/v1/fetch/public?url=https%3A%2F%2F1.1.1.1%2Fpage",
		"POST https://api.keenable.ai/v1/search",
	}
	if strings.Join(requests, "\n") != strings.Join(want, "\n") {
		t.Fatal(requests)
	}
	c.webTransport = fallbackOnlyTransport(func(*http.Request) (*http.Response, error) { return webJSON(401, `{"error":"PRIVATE_SECRET"}`), nil })
	if raw, err = c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"x"}`)); err != nil || !strings.Contains(string(raw), "Keenable Key 无效") || strings.Contains(string(raw), "PRIVATE_SECRET") || c.Tools[len(c.Tools)-1].Status != "failed" {
		t.Fatal(string(raw), err)
	}
	if validSearchConnection(APIConnection{Protocol: "keenable", URL: "https://other.example"}) {
		t.Fatal("Keenable connection accepted another address")
	}
}
func TestWebConnectionAndRedirectBoundaries(t *testing.T) {
	for _, raw := range []string{"https://api.deepseek.com.evil.test", "http://api.deepseek.com", "https://api.deepseek.com:8443", "https://u:p@api.deepseek.com", "https://api.deepseek.com/v1?token=x"} {
		if deepSeekSearchConnection(APIConnection{URL: raw, Key: "key"}) {
			t.Fatal(raw)
		}
	}
	transport := webRoundTrip(func(*http.Request) (*http.Response, error) {
		r := webJSON(302, "")
		r.Header.Set("Location", "https://other.example/leak")
		return r, nil
	})
	if _, err := deepSeekWebRequest(t.Context(), APIConnection{URL: defaultSearchURL, Key: "secret"}, "search", map[string]string{"query": "x"}, transport); err == nil {
		t.Fatal("redirect accepted")
	}
	for _, path := range []string{"search", "fetch"} {
		if _, err := keenableWebRequest(t.Context(), APIConnection{Protocol: "keenable", URL: keenableSearchURL, Key: "secret"}, path, "https://1.1.1.1/page", transport); err == nil {
			t.Fatal("Keenable redirect accepted", path)
		}
	}
	if got := displayWebURL("https://example.com/page?token=private&q=reader#secret"); strings.Contains(got, "private") || strings.Contains(got, "secret") || !strings.Contains(got, "q=reader") {
		t.Fatal(got)
	}
}
func TestPiDeepSeekWebToolsBridge(t *testing.T) {
	piTestRuntime(t)
	s, a := originalDocumentFixture(t)
	preload := filepath.Join(t.TempDir(), "mock-model.cjs")
	pageURL := "https://1.1.1.1/docs?q="
	pageURL += strings.Repeat("x", webURLMaxLength-len(pageURL))
	script := `const pageURL = ` + jsonText(pageURL) + `;
globalThis.fetch=async function(url,init){
 if(new Headers(init.headers).get('authorization')!=='Bearer model-secret')throw new Error('model credential missing');
 const p=JSON.parse(init.body),tools=p.messages.filter(m=>m.role==='tool');
 if(init.body.includes('search-secret'))throw new Error('search key leaked to model');
 if(!p.tools?.some(t=>t.function.name==='web_search'))throw new Error('web tool missing');
 const call=tools.length===0?{name:'web_search',arguments:JSON.stringify({query:'official docs'})}:tools.length===1?{name:'web_fetch',arguments:JSON.stringify({url:pageURL})}:null;
 const delta=call?{tool_calls:[{index:0,id:'tool-'+tools.length,type:'function',function:call}]}:{content:'See [Official](https://1.1.1.1/docs).'};
 let out='';for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:call?'tool_calls':'stop'}])out+='data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:'test',choices:[{index:0,...choice}]})+'\n\n';
 return new Response(out+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 };`
	if err := os.WriteFile(preload, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODE_OPTIONS", "--require="+preload)
	calls := []string{}
	chat := &chatInput{server: s, DocumentID: "doc", SessionID: "", Question: "Find official docs", Agent: a, WebSearch: true, WebAPI: APIConnection{URL: "https://search.example/gateway/v1", Key: "search-secret"}, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "search.example" || !strings.HasPrefix(r.URL.Path, "/gateway/v1/tools/") || r.Header.Get("Authorization") != "Bearer search-secret" {
			t.Fatal("search connection was mixed with the model connection")
		}
		calls = append(calls, r.URL.Path)
		if strings.HasSuffix(r.URL.Path, "search") {
			return webJSON(200, `{"results":[{"title":"Official","url":`+jsonText(pageURL)+`,"summary":"Search candidate"}]}`), nil
		}
		var payload struct{ URL string }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.URL != pageURL {
			t.Fatalf("the complete fetch URL did not reach the search service: bytes=%d, error=%v", len(payload.URL), err)
		}
		return webJSON(200, `{"title":"Official","content":"Verified public page text"}`), nil
	})}
	result, err := streamPiChat(t.Context(), APIConnection{URL: "https://model.example/v1", Key: "model-secret"}, completionRequest{Model: "test", Tools: true, ContextWindow: 64000}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	if err != nil || !strings.Contains(result.Text, "https://1.1.1.1/docs") || len(calls) != 2 || len(chat.Tools) != 2 || len(chat.WebSources) != 1 || chat.WebSources[0].Kind != "page" || chat.WebSources[0].Text != "Verified public page text" {
		t.Fatal(err, result.Text, calls, chat.Tools, chat.WebSources)
	}
	if err = s.saveDocumentAgentAnswer(t.Context(), a, result.Text, "api"); err != nil {
		t.Fatal(err)
	}
	history, err := s.Store.chatHistory("doc")
	if err != nil || len(history) != 1 || len(history[0].WebSources) != 1 || len(history[0].Tools) != 2 {
		t.Fatal(err, history)
	}
}

func TestUnresolvedWebCitationsKeepDocumentValidationAndStreaming(t *testing.T) {
	c := &chatInput{WebSearch: true}
	text := "Before citeturn0search0S2 after"
	want := "Before 〔网页引用未解析，见执行记录〕[S2] after"
	stream := webCitationStream{normalize: c.normalizeWebCitations}
	out := ""
	for _, r := range text {
		out += stream.feed(string(r))
	}
	out += stream.finish()
	if out != want {
		t.Fatal(out)
	}
	ids, err := documentCitationSources(out)
	if err != nil || len(ids) != 1 || ids[0] != "S2" {
		t.Fatal(ids, err)
	}
	if got := c.normalizeWebCitations("citeturn1view0"); !strings.Contains(got, "引用未解析") {
		t.Fatal(got)
	}
	if sources, err := documentCitationSources(c.normalizeWebCitations("citeunknown")); err != nil || len(sources) != 0 {
		t.Fatalf("unknown web citation produced document evidence: %v %v", sources, err)
	}
	c.WebSearch = false
	if c.normalizeWebCitations(text) != text {
		t.Fatal("disabled mode changed validation")
	}
}

func TestSourceRefreshPreservesFullSnapshot(t *testing.T) {
	c := &chatInput{}
	first := c.addWebSource(WebSource{URL: "https://example.com/", Title: "Original", Text: "Summary", Kind: "search"})
	next := c.addWebSource(WebSource{URL: first.URL, Title: strings.Repeat("x", 500), Text: strings.Repeat("原文", 8000), Kind: "page"})
	if next.ID != first.ID || next.Truncated || next.Text != strings.Repeat("原文", 8000) || next.Title != strings.Repeat("x", 500) || next.RetrievedAt == "" {
		t.Fatal(next.ID, next.Truncated, len(next.Text), len([]rune(next.Title)))
	}
	c.recordTool(ToolActivity{ID: "x", Kind: "tool", Title: "Read", Status: "completed"})
	c.recordTool(ToolActivity{ID: "x", Kind: "tool", Title: "Read", Status: "running"})
	if c.Tools[0].Status != "completed" {
		t.Fatal("late start reverted completion")
	}
}

func TestToolCompletionRetainsActualTargetAndProgress(t *testing.T) {
	c := &chatInput{}
	c.recordTool(ToolActivity{ID: "m", Kind: "tool", Tool: "reader/read_passage", Title: "调用工具", Target: "read_passage", Status: "running"})
	step := c.Tools[0]
	step.Target = "正在读取第 7 页"
	c.recordTool(step)
	_ = c.recordTool(ToolActivity{ID: "m", Detail: "已读取第 7 页", Status: "running"})
	_ = c.recordTool(ToolActivity{ID: "m", Kind: "tool", Tool: "read_passage", Status: "completed"})
	if c.Tools[0].Target != "正在读取第 7 页" || c.Tools[0].Detail != "已读取第 7 页" || c.Tools[0].Status != "completed" {
		t.Fatal(c.Tools)
	}
	s, a := originalDocumentFixture(t)
	a.chat = c
	if err := s.saveDocumentAgentAnswer(t.Context(), a, "Summary", "codex"); err != nil {
		t.Fatal(err)
	}
	messages, err := s.Store.chatHistory("doc")
	if err != nil || messages[0].Tools[0].Target != c.Tools[0].Target || messages[0].Tools[0].Detail != c.Tools[0].Detail {
		t.Fatal(messages, err)
	}
}
func TestWebSourcesBeyondFormerLimitDoNotBlockNewRequests(t *testing.T) {
	c := &chatInput{WebSearch: true}
	for i := 0; i < 1005; i++ {
		c.addWebSource(WebSource{URL: fmt.Sprintf("https://example.com/%d", i), Title: "Existing", Kind: "search"})
	}
	count := 0
	c.webTransport = fallbackOnlyTransport(func(*http.Request) (*http.Response, error) {
		count++
		return webJSON(200, `{"results":[{"title":"A","url":"https://example.com/a"},{"title":"B","url":"https://example.com/b"}]}`), nil
	})
	conn := APIConnection{URL: "https://api.deepseek.com", Key: "dummy"}
	raw, err := c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"new docs"}`))
	if err != nil || len(c.WebSources) != 1007 || strings.Contains(string(raw), "budgetExhausted") || c.Tools[0].Status != "completed" {
		t.Fatal(string(raw), c.Tools, err)
	}
	raw, err = c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"other docs"}`))
	if err != nil || strings.Contains(string(raw), "budgetNotice") || count != 2 || c.Tools[1].Status != "completed" {
		t.Fatal(string(raw), c.Tools, err, count)
	}

}

func TestPiWebBudgetLetsModelFinish(t *testing.T) {
	piTestRuntime(t)
	s, a := originalDocumentFixture(t)
	preload := filepath.Join(t.TempDir(), "mock-model.cjs")
	script := `globalThis.fetch=async function(url,init){
 if(new Headers(init.headers).get('authorization')!=='Bearer model-secret')throw new Error('model credential missing');
 const p=JSON.parse(init.body),tools=p.messages.filter(m=>m.role==='tool');
 if(init.body.includes('search-secret'))throw new Error('search key leaked to model');
 if(!p.tools?.some(t=>t.function.name==='web_search'))throw new Error('web tool missing');
 if(tools.length && !tools.at(-1).content.includes('budgetNotice'))throw new Error('missing budget notice');
 const call=tools.length===0?{name:'web_search',arguments:JSON.stringify({query:'official docs'})}:null;
 const delta=call?{tool_calls:[{index:0,id:'tool-'+tools.length,type:'function',function:call}]}:{content:'See [Official](https://1.1.1.1/docs).'};
 let out='';for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:call?'tool_calls':'stop'}])out+='data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:'test',choices:[{index:0,...choice}]})+'\n\n';
 return new Response(out+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 };`
	if err := os.WriteFile(preload, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODE_OPTIONS", "--require="+preload)
	calls := []string{}
	chat := &chatInput{server: s, DocumentID: "doc", SessionID: "", Question: "Find official docs", Agent: a, WebSearch: true, webCalls: 200, WebAPI: APIConnection{URL: "https://search.example/gateway/v1", Key: "search-secret"}, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "search.example" || !strings.HasPrefix(r.URL.Path, "/gateway/v1/tools/") || r.Header.Get("Authorization") != "Bearer search-secret" {
			t.Fatal("search connection was mixed with the model connection")
		}
		calls = append(calls, r.URL.Path)
		if strings.HasSuffix(r.URL.Path, "search") {
			return webJSON(200, `{"results":[{"title":"Official","url":"https://1.1.1.1/docs","summary":"Search candidate"}]}`), nil
		}
		return webJSON(200, `{"title":"Official","content":"Verified public page text"}`), nil
	})}
	result, err := streamPiChat(t.Context(), APIConnection{URL: "https://model.example/v1", Key: "model-secret"}, completionRequest{Model: "test", Tools: true, ContextWindow: 64000}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	if err != nil || !strings.Contains(result.Text, "https://1.1.1.1/docs") || len(calls) != 1 {
		t.Fatal("model should finish after receiving budget notice", err, result.Text, calls)
	}
	if err := s.saveDocumentAgentAnswer(t.Context(), a, result.Text, "api"); err != nil {
		t.Fatal("final answer was not saved", err)
	}
	history, err := s.Store.chatHistory("doc")
	if err != nil || len(history) != 1 || !strings.Contains(history[0].Content, "Official") {
		t.Fatal("completed answer missing from history", history, err)
	}
}

func TestWebBudgetAllows200Requests(t *testing.T) {
	requests := 0
	c := &chatInput{WebSearch: true, webTransport: fallbackOnlyTransport(func(*http.Request) (*http.Response, error) {
		requests++
		return webJSON(200, `{"results":[{"title":"A","url":"https://example.com/a"}]}`), nil
	})}
	conn := APIConnection{URL: "https://api.deepseek.com", Key: "test"}
	for i := 0; i < webToolCalls+1; i++ {
		raw, err := c.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"test"}`))
		if err != nil || (i == webToolCalls && !strings.Contains(string(raw), `"budgetNotice"`)) {
			t.Fatalf("call %d: %s %v", i+1, raw, err)
		}
	}
	if requests != webToolCalls+1 {
		t.Fatalf("got %d upstream requests, want %d", requests, webToolCalls+1)
	}
}

func TestToolActivityBudgetDoesNotInterrupt(t *testing.T) {
	c := &chatInput{}
	for i := 0; i < 300; i++ {
		activity := ToolActivity{ID: fmt.Sprint(i), Title: "搜索网页", Status: "running"}
		if err := c.recordTool(activity); err != nil {
			t.Fatal(i, err)
		}
		activity.Status = "completed"
		if err := c.recordTool(activity); err != nil {
			t.Fatal(i, err)
		}
	}
	if len(c.Tools) != 300 {
		t.Fatal("tool activity history was truncated", len(c.Tools))
	}
	for i, activity := range c.Tools {
		if activity.ID != fmt.Sprint(i) || activity.Status != "completed" {
			t.Fatalf("activity %d lost its identity or completion state: %+v", i, activity)
		}
	}
}

func TestPiToolRoundsFinishWithoutInterruption(t *testing.T) {
	piTestRuntime(t)
	s, a := originalDocumentFixture(t)
	preload := filepath.Join(t.TempDir(), "mock-model.cjs")
	script := `globalThis.fetch=async function(url,init){
 if(new Headers(init.headers).get('authorization')!=='Bearer model-secret')throw new Error('model credential missing');
 const p=JSON.parse(init.body),tools=p.messages.filter(m=>m.role==='tool');
 if(init.body.includes('search-secret'))throw new Error('search key leaked to model');
 if(!p.tools?.some(t=>t.function.name==='web_search'))throw new Error('web tool missing');
 const call=tools.length<64?{name:'web_search',arguments:JSON.stringify({query:'official docs'})}:null;
 const delta=call?{tool_calls:[{index:0,id:'tool-'+tools.length,type:'function',function:call}]}:{content:'See [Official](https://1.1.1.1/docs).'};
 let out='';for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:call?'tool_calls':'stop'}])out+='data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:'test',choices:[{index:0,...choice}]})+'\n\n';
 return new Response(out+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 };`
	if err := os.WriteFile(preload, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODE_OPTIONS", "--require="+preload)
	calls := []string{}
	chat := &chatInput{server: s, DocumentID: "doc", SessionID: "", Question: "Find official docs", Agent: a, WebSearch: true, WebAPI: APIConnection{URL: "https://search.example/gateway/v1", Key: "search-secret"}, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "search.example" || !strings.HasPrefix(r.URL.Path, "/gateway/v1/tools/") || r.Header.Get("Authorization") != "Bearer search-secret" {
			t.Fatal("search connection was mixed with the model connection")
		}
		calls = append(calls, r.URL.Path)
		if strings.HasSuffix(r.URL.Path, "search") {
			return webJSON(200, `{"results":[{"title":"Official","url":"https://1.1.1.1/docs","summary":"Search candidate"}]}`), nil
		}
		return webJSON(200, `{"title":"Official","content":"Verified public page text"}`), nil
	})}
	result, err := streamPiChat(t.Context(), APIConnection{URL: "https://model.example/v1", Key: "model-secret"}, completionRequest{Model: "test", Tools: true, ContextWindow: 64000}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	if err != nil || !strings.Contains(result.Text, "https://1.1.1.1/docs") || len(calls) != 64 {
		t.Fatal("model should finish after receiving budget notice", err, result.Text, calls)
	}
	if err := s.saveDocumentAgentAnswer(t.Context(), a, result.Text, "api"); err != nil {
		t.Fatal("final answer was not saved", err)
	}
	history, err := s.Store.chatHistory("doc")
	if err != nil || len(history) != 1 || !strings.Contains(history[0].Content, "Official") {
		t.Fatal("completed answer missing from history", history, err)
	}
}

func TestPiRoundBudgetWarnsWithoutDisablingTools(t *testing.T) {
	piTestRuntime(t)
	s, a := originalDocumentFixture(t)
	preload := filepath.Join(t.TempDir(), "mock-model.cjs")
	script := `let round=0; globalThis.fetch=async function(url,init){
 if(new Headers(init.headers).get('authorization')!=='Bearer model-secret')throw new Error('model credential missing');
 const p=JSON.parse(init.body),tools=p.messages.filter(m=>m.role==='tool');
 if(init.body.includes('search-secret'))throw new Error('search key leaked to model');
 round++; if(round===256 && (!p.tools?.length || !JSON.stringify(p.messages).includes('预算')))throw new Error('tools disabled or budget warning missing');
 const call=round<=256?{name:'web_search',arguments:JSON.stringify({query:'official docs'})}:null;
 const delta=call?{tool_calls:[{index:0,id:'tool-'+tools.length,type:'function',function:call}]}:{content:'See [Official](https://1.1.1.1/docs).'};
 let out='';for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:call?'tool_calls':'stop'}])out+='data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:'test',choices:[{index:0,...choice}]})+'\n\n';
 return new Response(out+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 };`
	if err := os.WriteFile(preload, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODE_OPTIONS", "--require="+preload)
	calls := []string{}
	chat := &chatInput{server: s, DocumentID: "doc", SessionID: "", Question: "Find official docs", Agent: a, WebSearch: true, WebAPI: APIConnection{URL: "https://search.example/gateway/v1", Key: "search-secret"}, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "search.example" || !strings.HasPrefix(r.URL.Path, "/gateway/v1/tools/") || r.Header.Get("Authorization") != "Bearer search-secret" {
			t.Fatal("search connection was mixed with the model connection")
		}
		calls = append(calls, r.URL.Path)
		if strings.HasSuffix(r.URL.Path, "search") {
			return webJSON(200, `{"results":[{"title":"Official","url":"https://1.1.1.1/docs","summary":"Search candidate"}]}`), nil
		}
		return webJSON(200, `{"title":"Official","content":"Verified public page text"}`), nil
	})}
	result, err := streamPiChat(t.Context(), APIConnection{URL: "https://model.example/v1", Key: "model-secret"}, completionRequest{Model: "test", Tools: true, ContextWindow: 64000}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	if err != nil || !strings.Contains(result.Text, "https://1.1.1.1/docs") || len(calls) != 256 {
		t.Fatal("model should finish after receiving budget notice", err, result.Text, calls)
	}
	if err := s.saveDocumentAgentAnswer(t.Context(), a, result.Text, "api"); err != nil {
		t.Fatal("final answer was not saved", err)
	}
	history, err := s.Store.chatHistory("doc")
	if err != nil || len(history) != 1 || !strings.Contains(history[0].Content, "Official") {
		t.Fatal("completed answer missing from history", history, err)
	}
}

func TestPiWebProtocolErrorLetsModelFinish(t *testing.T) {
	piTestRuntime(t)
	s, a := originalDocumentFixture(t)
	preload := filepath.Join(t.TempDir(), "mock-model.cjs")
	script := `globalThis.fetch=async function(url,init){
 if(new Headers(init.headers).get('authorization')!=='Bearer model-secret')throw new Error('model credential missing');
 const p=JSON.parse(init.body),tools=p.messages.filter(m=>m.role==='tool');
 if(init.body.includes('search-secret'))throw new Error('search key leaked to model');
 if(!p.tools?.some(t=>t.function.name==='web_search'))throw new Error('web tool missing');
 if(tools.length){const result=JSON.parse(tools.at(-1).content);if(result.status!=='temporarily_unavailable'||result.reason!=='invalid_response')throw new Error('missing recoverable failure result');}
 const call=tools.length===0?{name:'web_search',arguments:JSON.stringify({query:'official docs'})}:null;
 const delta=call?{tool_calls:[{index:0,id:'tool-'+tools.length,type:'function',function:call}]}:{content:'See [Official](https://1.1.1.1/docs).'};
 let out='';for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:call?'tool_calls':'stop'}])out+='data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:'test',choices:[{index:0,...choice}]})+'\n\n';
 return new Response(out+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 };`
	if err := os.WriteFile(preload, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODE_OPTIONS", "--require="+preload)
	calls := []string{}
	chat := &chatInput{server: s, DocumentID: "doc", SessionID: "", Question: "Find official docs", Agent: a, WebSearch: true, WebAPI: APIConnection{URL: "https://search.example/gateway/v1", Key: "search-secret"}, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "search.example" || !strings.HasPrefix(r.URL.Path, "/gateway/v1/tools/") || r.Header.Get("Authorization") != "Bearer search-secret" {
			t.Fatal("search connection was mixed with the model connection")
		}
		calls = append(calls, r.URL.Path)
		if strings.HasSuffix(r.URL.Path, "search") {
			return webJSON(200, `{}`), nil
		}
		return webJSON(200, `{"title":"Official","content":"Verified public page text"}`), nil
	})}
	result, err := streamPiChat(t.Context(), APIConnection{URL: "https://model.example/v1", Key: "model-secret"}, completionRequest{Model: "test", Tools: true, ContextWindow: 64000}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	if err != nil || !strings.Contains(result.Text, "https://1.1.1.1/docs") || len(calls) != 1 {
		t.Fatal("model should finish after receiving recoverable failure", err, result.Text, calls)
	}
	if err := s.saveDocumentAgentAnswer(t.Context(), a, result.Text, "api"); err != nil {
		t.Fatal("final answer was not saved", err)
	}
	history, err := s.Store.chatHistory("doc")
	if err != nil || len(history) != 1 || !strings.Contains(history[0].Content, "Official") {
		t.Fatal("completed answer missing from history", history, err)
	}
}

func TestWebToolUsesExtendedDeadline(t *testing.T) {
	c := &chatInput{WebSearch: true, webTransport: fallbackOnlyTransport(func(r *http.Request) (*http.Response, error) {
		deadline, ok := r.Context().Deadline()
		if !ok || time.Until(deadline) < 119*time.Second || time.Until(deadline) > 2*time.Minute {
			t.Errorf("unexpected web deadline %v", deadline)
		}
		return webJSON(200, `{"results":[]}`), nil
	})}
	if _, err := c.callWebTool(context.Background(), APIConnection{URL: "https://api.deepseek.com", Key: "test"}, "web_search", json.RawMessage(`{"query":"test"}`)); err != nil {
		t.Fatal(err)
	}
}

func TestPiOversizedToolArgumentsLetModelFinish(t *testing.T) {
	piTestRuntime(t)
	s, a := originalDocumentFixture(t)
	preload := filepath.Join(t.TempDir(), "mock-model.cjs")
	script := `globalThis.fetch=async function(url,init){
 if(new Headers(init.headers).get('authorization')!=='Bearer model-secret')throw new Error('model credential missing');
 const p=JSON.parse(init.body),tools=p.messages.filter(m=>m.role==='tool');
 if(init.body.includes('search-secret'))throw new Error('search key leaked to model');
 if(!p.tools?.some(t=>t.function.name==='web_search'))throw new Error('web tool missing');
 if(tools.length && !/validation|invalid|error/i.test(tools.at(-1).content))throw new Error('missing budget notice');
 const call=tools.length===0?{name:'web_search',arguments:JSON.stringify({query:'x'.repeat(10001)})}:null;
 const delta=call?{tool_calls:[{index:0,id:'tool-'+tools.length,type:'function',function:call}]}:{content:'See [Official](https://1.1.1.1/docs).'};
 let out='';for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:call?'tool_calls':'stop'}])out+='data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',model:'test',choices:[{index:0,...choice}]})+'\n\n';
 return new Response(out+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 };`
	if err := os.WriteFile(preload, []byte(script), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NODE_OPTIONS", "--require="+preload)
	calls := []string{}
	chat := &chatInput{server: s, DocumentID: "doc", SessionID: "", Question: "Find official docs", Agent: a, WebSearch: true, WebAPI: APIConnection{URL: "https://search.example/gateway/v1", Key: "search-secret"}, webTransport: webRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "search.example" || !strings.HasPrefix(r.URL.Path, "/gateway/v1/tools/") || r.Header.Get("Authorization") != "Bearer search-secret" {
			t.Fatal("search connection was mixed with the model connection")
		}
		calls = append(calls, r.URL.Path)
		if strings.HasSuffix(r.URL.Path, "search") {
			return webJSON(200, `{}`), nil
		}
		return webJSON(200, `{"title":"Official","content":"Verified public page text"}`), nil
	})}
	result, err := streamPiChat(t.Context(), APIConnection{URL: "https://model.example/v1", Key: "model-secret"}, completionRequest{Model: "test", Tools: true, ContextWindow: 64000}, AIInput{Prompt: chat.Question, Chat: chat}, nil)
	if err != nil || !strings.Contains(result.Text, "https://1.1.1.1/docs") || len(calls) != 0 {
		t.Fatal("model should finish after receiving budget notice", err, result.Text, calls)
	}
	if err := s.saveDocumentAgentAnswer(t.Context(), a, result.Text, "api"); err != nil {
		t.Fatal("final answer was not saved", err)
	}
	history, err := s.Store.chatHistory("doc")
	if err != nil || len(history) != 1 || !strings.Contains(history[0].Content, "Official") {
		t.Fatal("completed answer missing from history", history, err)
	}
}
