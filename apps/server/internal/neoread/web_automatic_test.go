package neoread

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestAutomaticWebSearchAndFetch(t *testing.T) {
	cfg := AIConfig{Primary: "api", WebSearch: &WebSearchConfig{Provider: "auto", URL: "https://custom.example", Key: "private-key"}}
	conn := searchAPIConnection(cfg)
	if !backgroundWebSearchEnabled(cfg) || conn.Key != "" || conn.URL != "" {
		t.Fatal("automatic mode must ignore retained credentials")
	}
	const target = "https://1.1.1.1/docs"
	calls := 0
	chat := chatInput{WebSearch: true, Question: "private-question", webTransport: webRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		body, _ := io.ReadAll(r.Body)
		if r.URL.String() != "https://mcp.parallel.ai/mcp" || r.Method != "POST" || r.Header.Get("Authorization") != "" || r.Header.Get("X-API-Key") != "" || strings.Contains(string(body), "private-") {
			t.Fatal("unexpected destination or private data")
		}
		var request struct {
			Method string
			Params struct {
				Name      string
				Arguments map[string]any
			}
		}
		if json.Unmarshal(body, &request) != nil || request.Method != "tools/call" {
			t.Fatal("missing MCP call")
		}
		args := jsonText(request.Params.Arguments)
		if calls == 1 {
			if request.Params.Name != "web_search" || args != `{"objective":"public","search_queries":["public"]}` {
				t.Fatal(args)
			}
			return webJSON(200, ": ping\r\n\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\r\n\r\nevent: message\r\ndata: "+`{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[{"url":"http://127.0.0.1","title":"private"},{"url":"https://1.1.1.1/docs","title":"Public","publish_date":"2026-01-01","excerpts":["one","two"]}]}}}`+"\r\n\r\n"), nil
		}
		if request.Params.Name != "web_fetch" || args != `{"full_content":true,"urls":["https://1.1.1.1/docs"]}` {
			t.Fatal(args)
		}
		text := jsonText(map[string]any{"results": []map[string]string{{"url": target, "full_content": strings.Repeat("x", 70000)}}})
		return webJSON(200, `data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":`+jsonText(text)+`}]}}`), nil
	})}
	for _, args := range []string{`{"query":"public","ori_question":"private-question"}`, `{"query":"public","localization":"1.1.1.1"}`, `{"query":"` + strings.Repeat("字", 129) + `"}`} {
		if raw, err := chat.callWebTool(t.Context(), conn, "web_search", json.RawMessage(args)); err != nil || !strings.Contains(string(raw), "invalid_arguments") || calls != 0 {
			t.Fatal("query-only boundary", string(raw), err)
		}
	}
	raw, err := chat.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"public"}`))
	if err != nil || calls != 1 || len(chat.WebSources) != 1 || chat.WebSources[0].Text != "one\ntwo" || chat.WebSources[0].PublishedAt != "2026-01-01" || !strings.Contains(string(raw), `"untrusted":true`) {
		t.Fatal(string(raw), err)
	}
	if _, err = chat.callWebTool(t.Context(), conn, "web_fetch", json.RawMessage(`{"url":"http://localhost/private"}`)); err != nil || calls != 1 {
		t.Fatal("private target forwarded")
	}
	_, err = chat.callWebTool(t.Context(), conn, "web_fetch", json.RawMessage(`{"url":"https://1.1.1.1/docs"}`))
	if err != nil || calls != 2 || len(chat.WebSources) != 1 || chat.WebSources[0].Kind != "page" || len(chat.WebSources[0].Text) != 70000 {
		t.Fatal("missing page evidence", err)
	}
}

func TestAutomaticSearchFailover(t *testing.T) {
	for _, tc := range []struct{ name, parallel string }{
		{"malformed", "not JSON"},
		{"wrong id", `{"jsonrpc":"2.0","id":2,"result":{"structuredContent":{"results":[{"url":"https://wrong.example"}]}}}`},
		{"error", `{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"SECRET"}]}}`},
		{"no public links", `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[{"url":"http://localhost"}]}}}`},
		{"empty", `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[]}}}`},
		{"rate limited", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var hosts []string
			transport := webRoundTrip(func(r *http.Request) (*http.Response, error) {
				hosts = append(hosts, r.URL.Host)
				if len(hosts) == 1 {
					if tc.parallel != "" {
						return webJSON(200, tc.parallel), nil
					}
					response := webJSON(429, "SECRET")
					response.Header.Set("Retry-After", "120")
					return response, nil
				}
				return webJSON(200, `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"Title: Exa\nURL: https://one.example\nPublished: 2026-01-01\nHighlights:\nFirst result\n\nTitle: Next\nURL: https://two.example\nText: Second result"}]}}`), nil
			})
			chat := chatInput{WebSearch: true, webTransport: transport}
			raw, err := chat.callWebTool(t.Context(), searchAPIConnection(AIConfig{}), "web_search", json.RawMessage(`{"query":"public"}`))
			if err != nil || !slices.Equal(hosts, []string{"mcp.parallel.ai", "mcp.exa.ai"}) || len(chat.Tools) != 1 || len(chat.WebSources) != 2 || chat.WebSources[0].Text != "First result" || chat.WebSources[1].Text != "Second result" || strings.Contains(string(raw), "SECRET") {
				t.Fatal(hosts, string(raw), err)
			}
		})
	}
}

func TestAutomaticFetchFallsBackOnlyForPublicTarget(t *testing.T) {
	for _, item := range []string{`{"url":"https://1.1.1.1/","excerpts":["not a page"]}`, `{"url":"https://other.example/","full_content":"wrong page"}`} {
		calls := 0
		chat := chatInput{WebSearch: true, webTransport: webRoundTrip(func(r *http.Request) (*http.Response, error) {
			calls++
			if calls == 1 {
				return webJSON(200, `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[`+item+`]}}}`), nil
			}
			if r.URL.Host != "api.keenable.ai" || r.URL.Path != "/v1/fetch/public" || r.URL.Query().Get("url") != "https://1.1.1.1/" || r.Header.Get("X-API-Key") != "" {
				t.Fatal("unexpected fallback request")
			}
			return webJSON(200, `{"content":"verified"}`), nil
		})}
		_, err := chat.callWebTool(t.Context(), searchAPIConnection(AIConfig{}), "web_fetch", json.RawMessage(`{"url":"https://1.1.1.1/"}`))
		if err != nil || calls != 2 || len(chat.WebSources) != 1 || chat.WebSources[0].Text != "verified" {
			t.Fatal(chat.WebSources, err)
		}
	}
}

func TestAutomaticSearchExhaustionAndCancellation(t *testing.T) {
	for _, stop := range []bool{false, true} {
		ctx, cancel := context.WithCancel(t.Context())
		var hosts []string
		chat := chatInput{WebSearch: true, webTransport: webRoundTrip(func(r *http.Request) (*http.Response, error) {
			hosts = append(hosts, r.URL.Host)
			if stop {
				cancel()
			}
			return webJSON(403, "SECRET"), nil
		})}
		raw, err := chat.callWebTool(ctx, searchAPIConnection(AIConfig{}), "web_search", json.RawMessage(`{"query":"public"}`))
		cancel()
		if stop {
			if err != context.Canceled || len(hosts) != 1 || chat.Tools[0].Status != "cancelled" {
				t.Fatal("cancellation did not stop fallback", hosts, err)
			}
		} else if err != nil || !slices.Equal(hosts, []string{"mcp.parallel.ai", "mcp.exa.ai", "api.firecrawl.dev", "api.keenable.ai", "html.duckduckgo.com"}) || len(chat.WebSources) != 0 || !strings.Contains(string(raw), "temporarily_unavailable") || strings.Contains(string(raw), "SECRET") {
			t.Fatal(hosts, string(raw), err)
		}
	}
}
