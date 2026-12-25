package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestFirecrawlSearchPublicWebOnly(t *testing.T) {
	const query = `site:example.org "A & B" 中文`
	transport := webRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodPost || r.URL.String() != "https://api.firecrawl.dev/v2/search" || r.Header.Get("Content-Type") != "application/json" {
			t.Fatal("unexpected Firecrawl request")
		}
		if r.Header.Get("Authorization") != "" || r.Header.Get("X-API-Key") != "" || r.Header.Get("Cookie") != "" {
			t.Fatal("unexpected Firecrawl credentials")
		}
		var payload struct {
			Query   string
			Limit   int
			Sources []struct{ Type string }
		}
		d := json.NewDecoder(r.Body)
		d.DisallowUnknownFields()
		if err := d.Decode(&payload); err != nil || payload.Query != query || payload.Limit != 5 || len(payload.Sources) != 1 || payload.Sources[0].Type != "web" {
			t.Fatal("unexpected search parameters", payload, err)
		}
		return webJSON(200, `{"success":true,"data":{"web":[
			{"url":" https://example.org/a ","title":" A & B ","description":" Search excerpt ","date":"2026-12-01"},
			{"url":"https://example.org/b","title":"中文","description":"  ","snippet":"备用摘要","publishedDate":"2026-11-30"}
		],"news":[{"url":"https://example.org/news"}]}}`), nil
	})
	reply, err := firecrawlSearch(t.Context(), query, transport)
	if err != nil || len(reply.Results) != 2 {
		t.Fatal(reply, err)
	}
	a, b := reply.Results[0], reply.Results[1]
	if a.URL != "https://example.org/a" || a.Title != "A & B" || a.Snippet != "Search excerpt" || a.PublishedAt != "2026-12-01" || b.Snippet != "备用摘要" || b.PublishedAt != "2026-11-30" {
		t.Fatal(reply.Results)
	}
}

func TestDuckDuckGoSearchHTML(t *testing.T) {
	const query = `"C++ & Go" 示例`
	transport := webRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodPost || r.URL.String() != "https://html.duckduckgo.com/html/" || r.Header.Get("Content-Type") != "application/x-www-form-urlencoded" {
			t.Fatal("unexpected DuckDuckGo request")
		}
		if r.Header.Get("Authorization") != "" || r.Header.Get("X-API-Key") != "" || r.Header.Get("Cookie") != "" {
			t.Fatal("unexpected DuckDuckGo credentials")
		}
		if err := r.ParseForm(); err != nil || len(r.PostForm) != 2 || r.PostForm.Get("q") != query || r.PostForm.Get("kl") != "us-en" {
			t.Fatal("unexpected form", r.PostForm, err)
		}
		return webJSON(200, `<a href="https://example.org/nav">Not a result</a>
			<div class="result result--ad"><a class="result__a" href="https://example.org/ad">Ad</a></div>
			<div class="result web-result">
			  <h2><a class="link result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Farticle%3Fq%3DC%252B%252B%26v%3D1&amp;rut=ignored">C++ &amp; <b>Go</b></a></h2>
			  <div class="result__extras__url"><span class="result__icon"></span><span>&nbsp;2026-12-10</span></div>
			  <a class="result__snippet"> A <b>nested</b><br>示例&nbsp; &amp; text. </a>
			</div>
			<div class="result"><a class="result__a" href="/l/?rut=missing">Broken</a><div class="result__snippet">Wrong snippet</div></div>
			<div class="result"><a class="result__a" href="javascript:void(0)">Invalid</a></div>
			<div class="result"><a class="result__a" href="https://example.com/l/?uddg=other">Direct</a></div>
			<div class="result"><a class="result__a" href="/l/?uddg=http%3A%2F%2Fexample.net%2F">Relative redirect</a><time datetime="2026-11-01"></time></div>`), nil
	})
	reply, err := duckDuckGoSearch(t.Context(), query, transport)
	if err != nil || len(reply.Results) != 3 {
		t.Fatal(reply, err)
	}
	a, b, c := reply.Results[0], reply.Results[1], reply.Results[2]
	if a.URL != "https://example.org/article?q=C%2B%2B&v=1" || a.Title != "C++ & Go" || a.Snippet != "A nested 示例 & text." || a.PublishedAt != "2026-12-10" {
		t.Fatal(a)
	}
	if b.URL != "https://example.com/l/?uddg=other" || b.Snippet != "" || b.PublishedAt != "" || c.URL != "http://example.net/" || c.PublishedAt != "2026-11-01" {
		t.Fatal(b, c)
	}
}

func TestBackupSearchEmptyAndInvalidResponses(t *testing.T) {
	for _, tc := range []struct {
		name   string
		search func(context.Context, string, http.RoundTripper) (searchResponse, error)
		body   string
		kind   ErrorKind
	}{
		{"firecrawl empty", firecrawlSearch, `{"success":true,"data":{"web":[]}}`, ""},
		{"firecrawl error", firecrawlSearch, `{"success":false,"error":"PRIVATE","data":{"web":[{"url":"https://example.org"}]}}`, ErrorProtocol},
		{"firecrawl wrong shape", firecrawlSearch, `{"success":true,"data":{"web":"PRIVATE"}}`, ErrorProtocol},
		{"duckduckgo empty", duckDuckGoSearch, `<div class="no-results">No results</div>`, ""},
		{"duckduckgo challenge", duckDuckGoSearch, `<div class="anomaly-modal__modal">PRIVATE</div><a class="result__a" href="https://example.org">Wrong</a>`, ErrorBusy},
		{"duckduckgo wrong page", duckDuckGoSearch, `<html><a href="https://example.org">PRIVATE</a></html>`, ErrorProtocol},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reply, err := tc.search(t.Context(), "示例 lang:zh", webRoundTrip(func(r *http.Request) (*http.Response, error) {
				if r.URL.Host == "html.duckduckgo.com" && r.PostFormValue("kl") != "cn-zh" {
					t.Fatal("expected Chinese search locale")
				}
				return webJSON(200, tc.body), nil
			}))
			if len(reply.Results) != 0 || (err == nil) != (tc.kind == "") || err != nil && (errorKind(err) != tc.kind || strings.Contains(err.Error(), "PRIVATE")) {
				t.Fatal(reply, err)
			}
		})
	}
}
