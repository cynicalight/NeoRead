package neoread

import (
	"context"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Only fixed, credential-free endpoints participate. In particular an outage
// must not opt the user into billed model tools or reuse a saved search key.
var automaticEngines = []struct {
	name   string
	search func(context.Context, string, http.RoundTripper) (searchResponse, error)
}{
	{"Parallel", parallelSearch},
	{"Exa", exaSearch},
	{"Firecrawl", firecrawlSearch},
	{"Keenable", func(ctx context.Context, query string, transport http.RoundTripper) (searchResponse, error) {
		return readSearchResponse(keenableWebRequest(ctx, APIConnection{}, "search", query, transport))
	}},
	{"DuckDuckGo", duckDuckGoSearch},
}

func automaticSearch(ctx context.Context, query string, transport http.RoundTripper) (searchResponse, error) {
	empty := false
	for _, engine := range automaticEngines {
		if ctx.Err() != nil {
			return searchResponse{}, ctx.Err()
		}
		attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
		response, err := engine.search(attempt, query, transport)
		cancel()
		if ctx.Err() != nil {
			return searchResponse{}, ctx.Err()
		}
		var reason string
		switch {
		case err != nil:
			reason = string(errorKind(err))
		case len(response.Results) == 0:
			empty = true
			reason = "empty"
		default:
			response.Results = slices.DeleteFunc(response.Results, func(hit webSearchHit) bool { return publicWebURL(hit.URL) == "" })
			if len(response.Results) > 0 {
				return response, nil
			}
			reason = "invalid_links"
		}
		slog.InfoContext(ctx, "web.tool.candidate_skipped", "requestId", requestID(ctx), "tool", "web_search", "service", engine.name, "reason", reason)
	}
	if empty {
		return searchResponse{}, nil
	}
	return searchResponse{}, generationError(ErrorUpstream, "自动搜索服务暂不可用")
}

func automaticFetch(ctx context.Context, target string, transport http.RoundTripper) (webPage, error) {
	attempt, cancel := context.WithTimeout(ctx, 12*time.Second)
	results, err := parallelResults(attempt, "web_fetch", map[string]any{"urls": []string{target}, "full_content": true}, transport)
	cancel()
	if ctx.Err() != nil {
		return webPage{}, ctx.Err()
	}
	if err == nil {
		// Excerpts are summaries, not evidence that the full page was read.
		if len(results) == 1 && publicWebURL(results[0].URL) == publicWebURL(target) && strings.TrimSpace(results[0].FullContent) != "" {
			return webPage{Title: results[0].Title, Content: results[0].FullContent}, nil
		}
		err = generationError(ErrorProtocol, "网页服务未返回指定网页正文")
	}
	slog.InfoContext(ctx, "web.tool.candidate_skipped", "requestId", requestID(ctx), "tool", "web_fetch", "service", "Parallel", "reason", errorKind(err))
	page, err := readWebPage(keenableWebRequest(ctx, APIConnection{}, "fetch", target, transport))
	if err != nil {
		switch errorKind(err) {
		case ErrorAuthentication, ErrorBilling:
			return webPage{}, generationError(ErrorUpstream, "自动网页读取服务暂不可用")
		}
	}
	return page, err
}
