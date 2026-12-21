package neoread

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
)

func firecrawlSearch(ctx context.Context, query string, transport http.RoundTripper) (searchResponse, error) {
	payload, _ := json.Marshal(map[string]any{
		"query": query, "limit": 5, "sources": []map[string]string{{"type": "web"}},
	})
	newRequest := func(ctx context.Context) (*http.Request, error) {
		r, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.firecrawl.dev/v2/search", bytes.NewReader(payload))
		if err != nil {
			return nil, err
		}
		r.Header.Set("Content-Type", "application/json")
		return r, nil
	}
	body, err := sendWebRequest(ctx, "Firecrawl", "search", transport, newRequest, nil)
	if err != nil {
		return searchResponse{}, err
	}
	var response struct {
		Success bool `json:"success"`
		Data    struct {
			Web []struct {
				URL           string `json:"url"`
				Title         string `json:"title"`
				Description   string `json:"description"`
				Snippet       string `json:"snippet"`
				Date          string `json:"date"`
				PublishedDate string `json:"publishedDate"`
			} `json:"web"`
		} `json:"data"`
	}
	if !utf8.Valid(body) || json.Unmarshal(body, &response) != nil || !response.Success || response.Data.Web == nil {
		return searchResponse{}, generationError(ErrorProtocol, "Firecrawl 搜索响应格式无效")
	}
	results := make([]webSearchHit, 0, len(response.Data.Web))
	for _, item := range response.Data.Web {
		results = append(results, webSearchHit{
			URL:         strings.TrimSpace(item.URL),
			Title:       strings.TrimSpace(item.Title),
			Snippet:     cmp.Or(strings.TrimSpace(item.Description), strings.TrimSpace(item.Snippet)),
			PublishedAt: cmp.Or(strings.TrimSpace(item.PublishedDate), strings.TrimSpace(item.Date)),
		})
	}
	return searchResponse{Results: results}, nil
}

func duckDuckGoSearch(ctx context.Context, query string, transport http.RoundTripper) (searchResponse, error) {
	form := url.Values{"q": {query}, "kl": {duckDuckGoLocale(query)}}.Encode()
	newRequest := func(ctx context.Context) (*http.Request, error) {
		r, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://html.duckduckgo.com/html/", strings.NewReader(form))
		if err != nil {
			return nil, err
		}
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.Header.Set("Accept", "text/html")
		return r, nil
	}
	body, err := sendWebRequest(ctx, "DuckDuckGo", "search", transport, newRequest, nil)
	if err != nil {
		return searchResponse{}, err
	}
	if !utf8.Valid(body) {
		return searchResponse{}, generationError(ErrorProtocol, "DuckDuckGo 搜索响应格式无效")
	}
	doc, err := html.Parse(bytes.NewReader(body))
	if err != nil {
		return searchResponse{}, generationError(ErrorProtocol, "DuckDuckGo 搜索响应格式无效")
	}
	return duckDuckGoResults(doc)
}

func duckDuckGoLocale(query string) string {
	for term := range strings.FieldsSeq(query) {
		key, value, ok := strings.Cut(term, ":")
		if !ok || !strings.EqualFold(key, "lang") && !strings.EqualFold(key, "language") {
			continue
		}
		lang, _, _ := strings.Cut(value, ",")
		switch strings.ToLower(lang) {
		case "zh", "zh-cn", "zh-hans":
			return "cn-zh"
		case "zh-tw", "zh-hant":
			return "tw-tzh"
		case "zh-hk":
			return "hk-tzh"
		case "ja":
			return "jp-jp"
		case "ko":
			return "kr-kr"
		case "de", "es", "fr", "it", "nl", "pl", "pt", "ru", "tr":
			code := strings.ToLower(lang)
			return code + "-" + code
		}
	}
	return "us-en"
}

func duckDuckGoResults(doc *html.Node) (searchResponse, error) {
	results := []webSearchHit{}
	var current *webSearchHit
	var ad, empty bool
	for n := range doc.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		classes, id := duckDuckGoAttr(n, "class"), duckDuckGoAttr(n, "id")
		if strings.Contains(classes, "anomaly-modal") || id == "anomaly-modal" || id == "challenge-form" {
			return searchResponse{}, generationError(ErrorBusy, "DuckDuckGo 搜索需要验证")
		}
		for class := range strings.FieldsSeq(classes) {
			switch class {
			case "no-results", "result--no-result":
				empty = true
			case "result":
				// A malformed or sponsored card must not change the previous hit.
				current = nil
				ad = strings.Contains(classes, "result--ad")
			case "result__a":
				if n.Data != "a" || ad {
					continue
				}
				current = nil
				if target := duckDuckGoTarget(duckDuckGoAttr(n, "href")); target != "" {
					results = append(results, webSearchHit{URL: target, Title: duckDuckGoText(n)})
					current = &results[len(results)-1]
				}
			case "result__snippet":
				if current != nil {
					current.Snippet = duckDuckGoText(n)
				}
			}
		}
		if current == nil {
			continue
		}
		switch {
		case n.Data == "time":
			current.PublishedAt = strings.TrimSpace(duckDuckGoAttr(n, "datetime"))
			if current.PublishedAt == "" {
				current.PublishedAt = duckDuckGoText(n)
			}
		case n.Data == "span" && !strings.Contains(classes, "result__icon") && duckDuckGoClass(n.Parent, "result__extras__url"):
			current.PublishedAt = duckDuckGoText(n)
		}
	}
	if len(results) == 0 && !empty {
		return searchResponse{}, generationError(ErrorProtocol, "DuckDuckGo 搜索响应格式无效")
	}
	return searchResponse{Results: results}, nil
}

// Only unwrap DuckDuckGo's redirect endpoint. A target site's own uddg parameter
// is part of the destination, not an instruction to follow another redirect.
func duckDuckGoTarget(href string) string {
	href = strings.TrimSpace(href)
	u, err := url.Parse(href)
	if err != nil || u.User != nil || u.Scheme != "" && u.Scheme != "http" && u.Scheme != "https" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if host == "" || host == "duckduckgo.com" || strings.HasSuffix(host, ".duckduckgo.com") {
		if u.Path == "/l/" || u.Path == "/l" {
			return strings.TrimSpace(u.Query().Get("uddg"))
		}
		return ""
	}
	if u.Scheme == "" {
		return "https:" + href
	}
	return href
}

func duckDuckGoAttr(n *html.Node, key string) string {
	for _, attr := range n.Attr {
		if attr.Key == key {
			return attr.Val
		}
	}
	return ""
}

func duckDuckGoClass(n *html.Node, class string) bool {
	for token := range strings.FieldsSeq(duckDuckGoAttr(n, "class")) {
		if token == class {
			return true
		}
	}
	return false
}

func duckDuckGoText(n *html.Node) string {
	var text strings.Builder
	for child := range n.Descendants() {
		if child.Type == html.TextNode && child.Parent.Data != "script" && child.Parent.Data != "style" {
			text.WriteString(child.Data)
		} else if child.Type == html.ElementNode && child.Data == "br" {
			text.WriteByte(' ')
		}
	}
	return strings.Join(strings.Fields(text.String()), " ")
}
