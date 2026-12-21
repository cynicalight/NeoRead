package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"
)

// These stateless MCP endpoints accept a single tools/call over HTTP. No
// model conversation, session identifiers, local tools or credentials are sent.
type webMCPResult struct {
	IsError bool `json:"isError"`
	Content []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
	Structured *struct {
		Results []parallelHit `json:"results"`
	} `json:"structuredContent"`
}

func callWebMCP(ctx context.Context, service, endpoint, tool string, args map[string]any, transport http.RoundTripper) (*webMCPResult, error) {
	payload, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": tool, "arguments": args},
	})
	newRequest := func(ctx context.Context) (*http.Request, error) {
		r, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
		if err != nil {
			return nil, err
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Accept", "application/json, text/event-stream")
		return r, nil
	}
	// Apply the search wire limit to both MCP methods, including full_content.
	data, err := sendWebRequest(ctx, service, "search", transport, newRequest, nil)
	if err != nil {
		return nil, err
	}
	if utf8.Valid(data) {
		for message := range webMCPMessages(data) {
			var rpc struct {
				Version string        `json:"jsonrpc"`
				ID      int           `json:"id"`
				Error   *struct{}     `json:"error"`
				Result  *webMCPResult `json:"result"`
			}
			if json.Unmarshal(message, &rpc) != nil || rpc.Version != "2.0" || rpc.ID != 1 {
				continue
			}
			if rpc.Error != nil || rpc.Result == nil || rpc.Result.IsError {
				return nil, generationError(ErrorUpstream, service+" 暂未取得结果")
			}
			return rpc.Result, nil
		}
	}
	return nil, generationError(ErrorProtocol, service+" 响应格式无效")
}

// A response can be JSON or a finite SSE stream containing notifications
// before the reply. Avoid Scanner's 64 KiB line limit for page bodies.
func webMCPMessages(data []byte) func(func([]byte) bool) {
	return func(yield func([]byte) bool) {
		data = bytes.TrimSpace(data)
		if len(data) > 0 && data[0] == '{' {
			yield(data)
			return
		}
		var event []byte
		for line := range bytes.Lines(data) {
			line = bytes.TrimRight(line, "\r\n")
			if len(line) == 0 && len(event) != 0 {
				if !yield(event) {
					return
				}
				event = nil
			} else if field, ok := bytes.CutPrefix(line, []byte("data:")); ok {
				if event == nil {
					event = field[:len(field):len(field)]
				} else {
					event = append(append(event, '\n'), field...)
				}
			}
		}
		if len(event) != 0 {
			yield(event)
		}
	}
}

type parallelHit struct {
	URL         string   `json:"url"`
	Title       string   `json:"title"`
	Published   string   `json:"publish_date"`
	Excerpts    []string `json:"excerpts"`
	FullContent string   `json:"full_content"`
}

func parallelResults(ctx context.Context, tool string, args map[string]any, transport http.RoundTripper) ([]parallelHit, error) {
	result, err := callWebMCP(ctx, "Parallel", "https://mcp.parallel.ai/mcp", tool, args, transport)
	if err != nil {
		return nil, err
	}
	if result.Structured == nil && len(result.Content) == 1 && result.Content[0].Type == "text" {
		if json.Unmarshal([]byte(result.Content[0].Text), &result.Structured) != nil {
			return nil, generationError(ErrorProtocol, "Parallel 响应格式无效")
		}
	}
	if result.Structured == nil || result.Structured.Results == nil {
		return nil, generationError(ErrorProtocol, "Parallel 缺少网页结果")
	}
	return result.Structured.Results, nil
}

func parallelSearch(ctx context.Context, query string, transport http.RoundTripper) (searchResponse, error) {
	results, err := parallelResults(ctx, "web_search", map[string]any{"objective": query, "search_queries": []string{query}}, transport)
	if err != nil {
		return searchResponse{}, err
	}
	response := searchResponse{Results: make([]webSearchHit, 0, len(results))}
	for _, hit := range results {
		response.Results = append(response.Results, webSearchHit{URL: hit.URL, Title: hit.Title, PublishedAt: hit.Published, Snippet: strings.Join(hit.Excerpts, "\n")})
	}
	return response, nil
}

func exaSearch(ctx context.Context, query string, transport http.RoundTripper) (searchResponse, error) {
	result, err := callWebMCP(ctx, "Exa", "https://mcp.exa.ai/mcp", "web_search_exa", map[string]any{"query": query, "numResults": 5}, transport)
	if err != nil {
		return searchResponse{}, err
	}
	// Exa returns labelled text, sometimes several records in one block.
	var response searchResponse
	for _, block := range result.Content {
		if block.Type != "text" {
			continue
		}
		text := strings.ReplaceAll(block.Text, "\r\n", "\n")
		for record := range strings.SplitSeq(strings.TrimPrefix(text, "Title: "), "\nTitle: ") {
			title, rest, ok := strings.Cut(record, "\nURL: ")
			if !ok || strings.Contains(title, "\n") {
				continue
			}
			link, rest, _ := strings.Cut(rest, "\n")
			hit := webSearchHit{Title: strings.TrimSpace(title), URL: strings.TrimSpace(link)}
			for rest != "" {
				var line string
				line, rest, _ = strings.Cut(rest, "\n")
				if date, found := strings.CutPrefix(line, "Published: "); found && date != "N/A" {
					hit.PublishedAt = date
				}
				if key, value, _ := strings.Cut(line, ":"); key == "Highlights" || key == "Text" {
					hit.Snippet = strings.TrimSpace(value + "\n" + rest)
					break
				}
			}
			response.Results = append(response.Results, hit)
		}
	}
	if len(response.Results) == 0 {
		return searchResponse{}, generationError(ErrorProtocol, "Exa 未返回网页结果")
	}
	return response, nil
}
