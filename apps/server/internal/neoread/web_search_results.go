package neoread

import (
	"encoding/json"
	"unicode/utf8"
)

// Wire data stays independent of the model budget. Accept sparse legacy results.
type webSearchHit struct {
	Title       string   `json:"title"`
	URL         string   `json:"url"`
	Summary     string   `json:"summary"`
	Snippet     string   `json:"snippet"`
	Content     string   `json:"content"`
	Site        *string  `json:"site_name"`
	Icon        *string  `json:"site_icon"`
	Date        *string  `json:"date"`
	Score       *float64 `json:"rerank_score"`
	Authority   *int     `json:"authority"`
	PublishedAt string   `json:"published_at,omitempty"` // Keenable
	Truncated   bool     `json:"truncated,omitempty"`
}

type searchResponse struct {
	Results   []webSearchHit `json:"results"`
	Truncated bool           `json:"truncated"`
}

func readSearchResponse(data []byte, err error) (searchResponse, error) {
	if err != nil {
		return searchResponse{}, err
	}
	return decodeSearch(data)
}

func decodeSearch(data []byte) (searchResponse, error) {
	var response searchResponse
	if !utf8.Valid(data) || json.Unmarshal(data, &response) != nil || response.Results == nil {
		return searchResponse{}, generationError(ErrorProtocol, "搜索响应格式无效")
	}
	return response, nil
}

type searchCandidate struct {
	WebSource
	Site      string   `json:"site_name,omitempty"`
	Score     *float64 `json:"rerank_score,omitempty"`
	Authority *int     `json:"authority,omitempty"`
	Content   string   `json:"content,omitempty"`
}

type searchReply struct {
	Kind      string            `json:"kind"`
	Status    string            `json:"status"`
	Untrusted bool              `json:"untrusted"`
	Sources   []searchCandidate `json:"sources"`
	Truncated bool              `json:"truncated"`
	Omitted   int               `json:"omitted,omitempty"`
	Message   string            `json:"message,omitempty"`
}

const searchResultBytes = 64 << 10

// Bound the escaped JSON string without splitting UTF-8 or allocating a copy
// of the potentially very large page. Account for encoding/json HTML escaping.
func webSearchExcerpt(s string, budget int, truncated *bool) string {
	for i, r := range s {
		switch {
		case r == '"' || r == '\\':
			budget -= 2
		case r < ' ' || r == '<' || r == '>' || r == '&' || r == '\u2028' || r == '\u2029':
			budget -= 6
		default:
			budget -= utf8.RuneLen(r)
		}
		if budget < 0 {
			*truncated = true
			return s[:i]
		}
	}
	return s
}

func (c *chatInput) searchResults(response searchResponse, q searchOptions) (searchReply, error) {
	hits := response.Results[:min(q.Count, len(response.Results))]
	reply := searchReply{Kind: "search_summaries", Status: "completed", Untrusted: true, Truncated: response.Truncated, Sources: make([]searchCandidate, 0, len(hits))}
	// Preserve provider ranking. Reserve complete links and metadata before
	// sharing text space, including room for the envelope and budget warning.
	remaining := searchResultBytes - 1024
	for i, h := range hits {
		text := h.Summary
		if text == "" {
			text = h.Snippet
		}
		date := h.PublishedAt
		if h.Date != nil && *h.Date != "" {
			date = *h.Date
		}
		s := c.addWebSource(WebSource{URL: h.URL, Title: h.Title, Text: text, Kind: "search", PublishedAt: date, Truncated: h.Truncated})
		if s.ID == "" {
			continue
		}
		item := searchCandidate{WebSource: s, Score: h.Score, Authority: h.Authority}
		item.Text = ""
		item.Title = webSearchExcerpt(item.Title, 384, &item.Truncated)
		item.PublishedAt = webSearchExcerpt(date, 64, &item.Truncated)
		if h.Site != nil {
			item.Site = webSearchExcerpt(*h.Site, 128, &item.Truncated)
		}
		// Include punctuation and optional text/content/truncated property names.
		cost := len(jsonText(item)) + 64
		if cost > remaining-512*(len(hits)-i-1) {
			continue
		}
		remaining -= cost
		item.Text = text
		if q.Content {
			item.Content = h.Content
		}
		reply.Sources = append(reply.Sources, item)
	}
	if len(response.Results) > 0 && len(reply.Sources) == 0 {
		return searchReply{}, generationError(ErrorProtocol, "搜索响应没有有效公开链接")
	}
	reply.Omitted = len(response.Results) - len(reply.Sources)
	reply.Truncated = reply.Truncated || reply.Omitted > 0
	for i := range reply.Sources {
		item := &reply.Sources[i]
		share := remaining / len(reply.Sources)
		summary := share
		if item.Content != "" {
			summary = min(share/2, 3200)
			item.Content = webSearchExcerpt(item.Content, share-summary, &item.Truncated)
		}
		item.Text = webSearchExcerpt(item.Text, summary, &item.Truncated)
		reply.Truncated = reply.Truncated || item.Truncated
	}
	if len(response.Results) == 0 {
		reply.Status = "empty"
		reply.Message = "No matches. Change terms or sources instead of repeating the query."
	} else if reply.Truncated || q.Content {
		reply.Message = "Search excerpts may be incomplete or unavailable. Use web_fetch for the relevant public URL before relying on details."
	}
	return reply, nil
}

// Only controlled reason codes and local text reach the model, never HTTP
// bodies, request URLs, diagnostic identifiers or credentials.
func webFailureReason(kind ErrorKind) (string, string) {
	switch kind {
	case ErrorBusy:
		return "rate_limited", "网页服务限流，请稍后再试。"
	case ErrorTimeout:
		return "timeout", "网页请求超时，请改用其他来源或稍后再试。"
	case ErrorProtocol:
		return "invalid_response", "网页响应无效，请改用其他来源或检查服务兼容性。"
	case ErrorLimit:
		return "response_too_large", "响应过大，请减少条数、省略正文或更换来源。"
	case ErrorNetwork:
		return "network_error", "网页连接失败，请检查网络或改用已有资料。"
	default:
		return "service_unavailable", "网页服务暂不可用，请改用其他来源或稍后再试。"
	}
}
