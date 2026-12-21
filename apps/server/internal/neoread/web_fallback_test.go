package neoread

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const publicSearchSuccess = `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[{"title":"Public","url":"https://1.1.1.1/docs","excerpts":["public proof"]}]}}}`
const publicFetchSuccess = `{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[{"url":"https://1.1.1.1/docs","full_content":"public page"}]}}}`

func TestLegacyWebSettingsUsePublicSearchFirst(t *testing.T) {
	for _, provider := range []string{"", "deepseek", "keenable"} {
		t.Run("legacy_"+provider, func(t *testing.T) {
			s := testServer(t)
			url := "https://custom.example/v1"
			if provider == "keenable" {
				url = keenableSearchURL
			}
			old := WebSearchConfig{Provider: provider, URL: url, Key: "retained-secret"}
			if err := os.WriteFile(filepath.Join(s.Store.Root, "ai-connections.json"), []byte(`{"config":{"webSearch":`+jsonText(old)+`}}`), 0600); err != nil {
				t.Fatal(err)
			}
			cfg := s.aiConfig()
			if !webSearchEnabled(cfg, "api") || cfg.WebSearch.Key != old.Key || cfg.WebSearch.URL != url || provider == "" && cfg.WebSearch.Provider != "auto" {
				t.Fatal("upgrade did not enable automatic search and retain settings")
			}
			calls := 0
			chat := chatInput{WebSearch: true, webTransport: webRoundTrip(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.URL.Host != "mcp.parallel.ai" || r.Header.Get("Authorization") != "" || r.Header.Get("X-API-Key") != "" {
					t.Fatal("used private service or credentials before public search")
				}
				if calls == 1 {
					return webJSON(200, publicSearchSuccess), nil
				}
				return webJSON(200, publicFetchSuccess), nil
			})}
			conn := searchAPIConnection(cfg)
			if raw, err := chat.callWebTool(t.Context(), conn, "web_search", json.RawMessage(`{"query":"docs"}`)); err != nil || !strings.Contains(string(raw), "public proof") {
				t.Fatal(string(raw), err)
			}
			if raw, err := chat.callWebTool(t.Context(), conn, "web_fetch", json.RawMessage(`{"url":"https://1.1.1.1/docs"}`)); err != nil || !strings.Contains(string(raw), "public page") || calls != 2 {
				t.Fatal(string(raw), calls, err)
			}
			settings := publicConfig(cfg).WebSearch
			settings.Provider = "off"
			w := request(t, s, "PUT", "/api/ai/config", strings.NewReader(`{"webSearch":`+jsonText(settings)+`}`))
			if w.Code != 200 || strings.Contains(w.Body.String(), old.Key) {
				t.Fatal("failed to opt out safely", w.Code)
			}
			reloaded := s.aiConfig()
			if reloaded.WebSearch.Provider != "off" || reloaded.WebSearch.Key != old.Key || webSearchEnabled(reloaded, "api") || backgroundWebSearchEnabled(reloaded) {
				t.Fatal("new opt-out was lost during reload")
			}
		})
	}
}

func TestWebCredentialsOnlyAfterPublicExhaustion(t *testing.T) {
	for _, provider := range []string{"deepseek", "keenable"} {
		t.Run(provider, func(t *testing.T) {
			cfg := AIConfig{Primary: "api", WebSearch: &WebSearchConfig{Provider: provider, URL: "https://custom.example", Key: "fallback-secret"}}
			conn := searchAPIConnection(cfg)
			var hosts []string
			chat := chatInput{WebSearch: true, webTransport: webRoundTrip(func(r *http.Request) (*http.Response, error) {
				keyed := r.Header.Get("Authorization") != "" || r.Header.Get("X-API-Key") != ""
				if !keyed {
					hosts = append(hosts, r.URL.Host)
					if r.Body != nil {
						body, _ := io.ReadAll(r.Body)
						if strings.Contains(string(body), "secret") || strings.Contains(string(body), "192.0.2.1") {
							t.Fatal("public service received fallback-only fields")
						}
					}
					if r.URL.Host == "api.keenable.ai" && r.Method == "POST" {
						return webJSON(200, `{"results":[]}`), nil
					}
					return webJSON(403, ""), nil
				}
				hosts = append(hosts, "fallback")
				if provider == "keenable" {
					if r.URL.Host != "api.keenable.ai" || strings.HasSuffix(r.URL.Path, "/public") || r.Header.Get("X-API-Key") != conn.Key {
						t.Fatal("wrong Keenable fallback endpoint")
					}
				} else if r.URL.Host != "custom.example" || r.Header.Get("Authorization") != "Bearer "+conn.Key {
					t.Fatal("wrong custom fallback endpoint")
				}
				if strings.HasSuffix(r.URL.Path, "/search") {
					return webJSON(200, `{"results":[{"url":"https://1.1.1.1/docs","summary":"fallback proof"}]}`), nil
				}
				return webJSON(200, `{"content":"fallback page"}`), nil
			})}
			args := `{"query":"docs"}`
			if provider == "deepseek" {
				args = `{"query":"docs","ori_question":"secret question","localization":"192.0.2.1"}`
			}
			raw, err := chat.callWebTool(t.Context(), conn, "web_search", json.RawMessage(args))
			if err != nil || !strings.Contains(string(raw), "fallback proof") || !slices.Equal(hosts, []string{"mcp.parallel.ai", "mcp.exa.ai", "api.firecrawl.dev", "api.keenable.ai", "html.duckduckgo.com", "fallback"}) {
				t.Fatal(hosts, string(raw), err)
			}
			hosts = nil
			raw, err = chat.callWebTool(t.Context(), conn, "web_fetch", json.RawMessage(`{"url":"https://1.1.1.1/docs"}`))
			if err != nil || !strings.Contains(string(raw), "fallback page") || !slices.Equal(hosts, []string{"mcp.parallel.ai", "api.keenable.ai", "fallback"}) || len(chat.Tools) != 2 {
				t.Fatal(hosts, string(raw), err)
			}
		})
	}
}

func TestPublicWebCancellationNeverConsumesFallback(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	calls := 0
	chat := chatInput{WebSearch: true, webTransport: webRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.Host != "mcp.parallel.ai" {
			t.Fatal("unexpected fallback")
		}
		cancel()
		return webJSON(403, ""), nil
	})}
	_, err := chat.callWebTool(ctx, APIConnection{URL: defaultSearchURL, Key: "private"}, "web_search", json.RawMessage(`{"query":"docs"}`))
	if err != context.Canceled || calls != 1 || chat.Tools[0].Status != "cancelled" {
		t.Fatal(err, calls, chat.Tools)
	}
}
