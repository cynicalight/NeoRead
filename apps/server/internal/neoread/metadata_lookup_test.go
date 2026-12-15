package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"neoread.local/server/internal/scholar"
)

const lookupAtom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/1706.03762v7</id>
<published>2017-06-12T00:00:00Z</published><title>Attention Is All You Need</title><summary>Abstract text.</summary>
<author><name>Ashish Vaswani</name></author></entry></feed>`

// scholarFixture serves an arXiv entry and its PDF; it counts requests.
func scholarFixture(t *testing.T, s *Server, pageCounts ...int) *atomic.Int32 {
	t.Helper()
	var hits atomic.Int32
	pages := 3
	if len(pageCounts) > 0 {
		pages = pageCounts[0]
	}
	pdf := testPDF(pages)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		switch {
		case strings.HasPrefix(r.URL.Path, "/api"):
			w.Write([]byte(lookupAtom))
		case strings.HasPrefix(r.URL.Path, "/pdf/"):
			w.Write(pdf)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	c := scholar.New(maxImportBytes)
	c.AllowPrivateHosts = true
	c.ArXivAPI, c.ArXivPDF = server.URL+"/api", server.URL+"/pdf/"
	c.Crossref, c.SemanticScholar = server.URL+"/none/", server.URL+"/none/"
	s.scholar = c
	return &hits
}
func TestResolveImportsPaperWithMetadata(t *testing.T) {
	s := testServer(t)
	scholarFixture(t, s)
	w := request(t, s, "POST", "/api/documents/resolve", strings.NewReader(`{"ref":"arXiv:1706.03762"}`))
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	if d.Library != "papers" || d.Title != "Attention Is All You Need" || d.Author != "Ashish Vaswani" || d.Metadata.ArXiv != "1706.03762" || d.Metadata.Lookup != "pending" || d.Metadata.Sources["title"] != "lookup" {
		t.Fatalf("resolved: %+v", d)
	}
	// Resolving again returns the same document without duplicating it.
	if w = request(t, s, "POST", "/api/documents/resolve", strings.NewReader(`{"ref":"1706.03762"}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w = request(t, s, "POST", "/api/documents/resolve", strings.NewReader(`{"ref":"x"}`)); w.Code != 400 {
		t.Fatalf("bad reference: %d %s", w.Code, w.Body.String())
	}
}

func TestOnlinePaperImportOutcomes(t *testing.T) {
	s := testServer(t)
	logs, ctx := libraryToolTestLogs(t, s)
	chat := &chatInput{server: s, SessionID: "session", piRunID: "run", WorkDirectory: t.TempDir()}
	s.scholar = scholar.New(maxImportBytes)
	s.scholar.HTTP.Transport = apiRoundTripper(func(r *http.Request) (*http.Response, error) {
		status, body := 200, ""
		switch r.URL.Path {
		case "/pdf/2401.00001", "/doi/10.1145/1234567", "/denied":
			status = 403
		case "/pdf/2401.00002":
			return nil, context.DeadlineExceeded
		case "/graph/v1/paper/ARXIV:2401.00001":
			body = `{"title":"Example","externalIds":{"ArXiv":"2401.00001"},"openAccessPdf":{"url":"https://example.org/open.pdf"}}`
		case "/graph/v1/paper/ARXIV:2401.00002":
			body = `{"title":"Unrelated","externalIds":{"ArXiv":"2401.99999"},"openAccessPdf":{"url":"https://example.org/wrong.pdf"}}`
		case "/graph/v1/paper/DOI:10.1145/1234567":
			body = `{"title":"Example","externalIds":{"DOI":"10.1145/1234567"},"openAccessPdf":{"url":"https://example.org/open.pdf"}}`
		case "/open.pdf":
			body = string(testPDF(2))
		case "/pdf/2401.00003":
			body = string(testPDF(3))
		case "/api/query":
			if r.URL.Query().Get("id_list") != "2401.00003" {
				t.Error("optional metadata lookup ran for an unavailable PDF")
			}
			status = 404
		case "/limited":
			status = 429
		case "/page":
			body = `<meta name="citation_title" content="PRIVATE_TITLE"><meta name="citation_pdf_url" content="/limited">`
		case "/closed":
			body = `<meta name="citation_title" content="PRIVATE_TITLE">`
		case "/graph/v1/paper/search/match":
			status = 404
		default:
			t.Errorf("unexpected request: %s", r.URL)
			status = 404
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})
	cases := []struct {
		ref, want string
		count     int
	}{
		{"https://arxiv.org/abs/2401.00002", "paper_timeout", 0},
		{"https://example.org/denied", "paper_access_denied", 0},
		{"https://example.org/page", "paper_rate_limited", 0},
		{"https://example.org/closed", "paper_no_public_pdf", 0},
		{"Example", "paper_reference_too_short", 0},
		{"An unmatched paper title", "paper_not_found", 0},
		{"https://arxiv.org/abs/2401.00001", "imported", 1},
		{"https://example.org/denied", "paper_access_denied", 1},
		{"https://dl.acm.org/doi/10.1145/1234567", "existing", 1},
		{"https://example.org/open.pdf", "existing", 1},
		{"2401.00003", "imported", 2},
	}
	for i, tc := range cases {
		raw, err := chat.callLibraryTool(ctx, "library_import_paper", json.RawMessage(jsonText(map[string]string{"ref": tc.ref})), fmt.Sprint(i))
		if err != nil || len(chat.Tools) != i+1 {
			t.Fatalf("call %d: tools=%d err=%v", i, len(chat.Tools), err)
		}
		activity := chat.Tools[i]
		if activity.Work == nil || activity.Work.Result == "" {
			t.Fatalf("call %d: missing workbench result", i)
		}
		docs, err := s.Store.Documents()
		if err != nil || len(docs) != tc.count {
			t.Fatalf("call %d: documents=%d err=%v", i, len(docs), err)
		}
		if strings.HasPrefix(tc.want, "paper_") {
			failure := decodeBody[libraryToolError](t, raw)
			wantGuide := tc.want != "paper_rate_limited" && tc.want != "paper_reference_too_short"
			if (failure.Skill == "paper-acquisition") != wantGuide {
				t.Fatalf("call %d: unexpected recovery for %s: %+v", i, tc.want, failure)
			}
			if failure.Phase != "resolve_paper" || failure.Reason != tc.want || activity.Status != "failed" ||
				activity.Detail != failure.Message || strings.Contains(string(raw), "PRIVATE_") || strings.Contains(string(raw), "example.org") {
				t.Fatalf("call %d: failure=%s activity=%+v", i, raw, activity)
			}
		} else {
			result := decodeBody[libraryImportResult](t, raw)
			if activity.Status != "completed" || result.Failed != 0 || len(result.Items) != 1 || result.Items[0].Status != tc.want ||
				result.Items[0].Document == nil || result.Items[0].Document.Library != "papers" {
				t.Fatalf("call %d: result=%s activity=%+v", i, raw, activity)
			}
			doc, err := s.Store.Document(result.Items[0].Document.ID)
			if err != nil || doc.Library != "papers" || tc.ref == "2401.00003" && doc.Metadata.ArXiv != tc.ref {
				t.Fatalf("call %d: wrong persisted document: %+v err=%v", i, doc, err)
			}
		}
	}
	finished := 0
	for _, event := range libraryToolExportedEvents(t, logs, s.Store.Root, "PRIVATE_", "example.org", "2401.00002") {
		if event["event"] != "chat.library_tool.finish" {
			continue
		}
		want := cases[finished].want
		if strings.HasPrefix(want, "paper_") && (event["reasonCode"] != want || event["status"] != "failed") {
			t.Fatalf("call %d: diagnostic=%v", finished, event)
		}
		finished++
	}
	if finished != len(cases) {
		t.Fatalf("got %d terminal events, want %d", finished, len(cases))
	}
}

func TestLookupReplacesExistingValuesAndKeepsMissingFields(t *testing.T) {
	s := testServer(t)
	scholarFixture(t, s)
	published := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("query") != "" {
			_, _ = w.Write([]byte(`{"data":[{"title":"Attention Is All You Need","venue":"Published Venue","publicationDate":"2017-06-12","abstract":"Abstract text.","authors":[{"name":"Ashish Vaswani"}]}]}`))
			return
		}
		_, _ = w.Write([]byte(strings.Replace(lookupAtom, "</entry>", `<journal_ref xmlns="http://arxiv.org/schemas/atom">Published Venue</journal_ref></entry>`, 1)))
	}))
	defer published.Close()
	s.scholar.ArXivAPI = published.URL
	s.scholar.SemanticScholar = published.URL + "/titles/"
	w := uploadTo(t, s, "papers", "paper.pdf", testPDF(2))
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	if d.Metadata.Lookup != "pending" {
		t.Fatalf("file import not queued for lookup: %+v", d.Metadata)
	}
	request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"title":"attention is all you need","metadata":{"arxiv":"1706.03762","date":"2016","venue":"Previous Venue","venueShort":"OLD","publisher":"My publisher","remark":"My note","creators":[{"name":"My Author"}]}}`))
	if w = request(t, s, "POST", "/api/documents/"+d.ID+"/metadata/lookup", nil); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	got, _ := s.Store.Document(d.ID)
	if got.Title != "Attention Is All You Need" || got.Metadata.Date != "2017-06-12" || got.Metadata.Venue != "Published Venue" || got.Metadata.VenueShort != "" || got.Metadata.Publisher != "My publisher" || got.Metadata.Remark != "My note" || got.Metadata.Abstract != "Abstract text." || got.Author != "Ashish Vaswani" || got.Metadata.Lookup != "done" {
		t.Fatalf("lookup: %+v", got)
	}
}
func TestLookupDetectsIdentifierOnFirstPage(t *testing.T) {
	s := testServer(t)
	hits := scholarFixture(t, s)
	w := uploadTo(t, s, "papers", "paper.pdf", testPDF(2))
	var d Document
	_ = json.Unmarshal(w.Body.Bytes(), &d)
	if _, err := s.lookupDocument(context.Background(), d.ID, false); err != errNoIdentifier || hits.Load() != 0 {
		t.Fatalf("lookup without identifiers: %v hits=%d", err, hits.Load())
	}
	dir := s.analysisDir(d.ID)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	manifest := `{"pages":2,"metadata":{"Title":"Microsoft Word - draft.docx"},"blocks":[{"id":"p1-b1","page":1,"label":"text","bounds":{"x":0.1,"y":0.1,"width":0.5,"height":0.1},"text":"arXiv:1706.03762v7 [cs.CL] 2 Aug 2023"}]}`
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(manifest), 0600); err != nil {
		t.Fatal(err)
	}
	got, err := s.lookupDocument(context.Background(), d.ID, false)
	if err != nil || got.Title != "Attention Is All You Need" || got.Metadata.ArXiv != "1706.03762v7" {
		t.Fatalf("detected lookup: %+v %v", got, err)
	}
}

func TestLookupTimeoutAndCancellationState(t *testing.T) {
	for _, tc := range []struct {
		name, state string
		cause       error
	}{
		{"timeout fails", "failed", context.DeadlineExceeded},
		{"shutdown cancellation stays pending", "pending", context.Canceled},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testServer(t)
			metadata := PaperMetadata{
				Lookup: "pending", LookedUpAt: "2024-01-01T00:00:00Z",
				Venue: "Existing Venue", VenueShort: "EV", Date: "2024",
				Remark:  "Keep my note",
				Sources: map[string]string{"venue": "manual", "venueShort": "lookup"},
			}
			d := venueTestDocument(t, s, metadata)
			var ctx context.Context
			var cancel context.CancelFunc
			if tc.cause == context.DeadlineExceeded {
				ctx, cancel = context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
			} else {
				ctx, cancel = context.WithCancel(context.Background())
				cancel()
			}
			defer cancel()
			got, err := s.lookupDocument(ctx, d.ID, false)
			if !errors.Is(err, tc.cause) {
				t.Fatalf("expected %v, got %v", tc.cause, err)
			}
			saved, err := s.Store.Document(d.ID)
			if err != nil {
				t.Fatal(err)
			}
			for _, result := range []Document{got, saved} {
				want := metadata
				want.Lookup = tc.state
				if tc.state == "failed" {
					if result.Metadata.LookedUpAt == "" || result.Metadata.LookedUpAt == metadata.LookedUpAt {
						t.Fatal("timed-out lookup did not record its completion time")
					}
					want.LookedUpAt = result.Metadata.LookedUpAt
				}
				if result.Title != d.Title || jsonText(result.Metadata) != jsonText(want) {
					t.Fatalf("lookup terminal state changed existing metadata: %+v", result)
				}
			}
		})
	}
}
func TestFileTitleOnlyFillsAPlainTitle(t *testing.T) {
	for title, want := range map[string]string{
		"Microsoft Word - paper.docx": "",
		"untitled document":           "",
		"main":                        "",
		"  Learning   Transferable Visual Models": "Learning Transferable Visual Models",
	} {
		if got := fileTitle(layoutManifest{Metadata: map[string]any{"Title": title}}); got != want {
			t.Errorf("%q: %q", title, got)
		}
	}
}
func TestAutoLookupPreference(t *testing.T) {
	s := testServer(t)
	scholarFixture(t, s)
	if !s.autoLookupEnabled() {
		t.Fatal("automatic lookup should default on")
	}
	request(t, s, "PUT", "/api/preferences/library", strings.NewReader(`{"papers":{"autoLookup":false}}`))
	if s.autoLookupEnabled() {
		t.Fatal("preference ignored")
	}
	w := request(t, s, "POST", "/api/documents/resolve", strings.NewReader(`{"ref":"arXiv:1706.03762"}`))
	var d Document
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &d) != nil {
		t.Fatal(w.Code, w.Body.String())
	}
	if d.Metadata.Lookup != "done" || d.Title != "Attention Is All You Need" || d.Metadata.ArXiv != "1706.03762" {
		t.Fatalf("disabled automatic lookup left completed import pending: %+v", d)
	}
}

func TestResolveLargePaperConfirmation(t *testing.T) {
	lowerLargePaperBytes(t)
	for _, library := range []string{"papers", "books"} {
		t.Run(library, func(t *testing.T) {
			s := testServer(t)
			scholarFixture(t, s, 160)
			w := request(t, s, "POST", "/api/documents/resolve", strings.NewReader(`{"ref":"1706.03762"}`))
			if w.Code != 409 || !strings.Contains(w.Body.String(), "large-paper") {
				t.Fatalf("missing confirmation: %d %s", w.Code, w.Body.String())
			}
			w = request(t, s, "POST", "/api/documents/resolve", strings.NewReader(`{"ref":"1706.03762","allowLarge":true,"library":"`+library+`"}`))
			var d Document
			if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &d) != nil || d.Library != library {
				t.Fatalf("confirmed destination: %d %s", w.Code, w.Body.String())
			}
		})
	}
}

func TestCrossrefEmailPreferences(t *testing.T) {
	s := testServer(t)
	initial := s.scholarClient()
	for _, email := range []string{" reader+papers@example.com ", ""} {
		body, _ := json.Marshal(map[string]any{"crossrefEmail": email, "papers": map[string]bool{"autoLookup": false}})
		w := request(t, s, "PUT", "/api/preferences/library", strings.NewReader(string(body)))
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		if got := s.scholarClient().CrossrefEmail; got != strings.TrimSpace(email) {
			t.Fatalf("email = %q", got)
		}
		w = request(t, s, "GET", "/api/preferences/library", nil)
		if !strings.Contains(w.Body.String(), `"autoLookup":false`) {
			t.Fatal("other preferences lost")
		}
	}
	if initial.CrossrefEmail != "" {
		t.Fatal("mutated an in-flight client")
	}
	for _, value := range []string{`"bad"`, `"Name <a@example.com>"`, `123`, `null`, `"a@example.com\r\nBcc:b@example.com"`} {
		w := request(t, s, "PUT", "/api/preferences/library", strings.NewReader(`{"crossrefEmail":`+value+`}`))
		if w.Code != 400 {
			t.Fatalf("accepted %s: %d", value, w.Code)
		}
	}
}

func TestRetryPaperLookup(t *testing.T) {
	t.Run("stops on success", func(t *testing.T) {
		calls := 0
		result, attempts, err := retryPaperLookup(context.Background(), time.Millisecond, func(context.Context) (scholar.Metadata, error) {
			calls++
			if calls < 3 {
				return scholar.Metadata{}, scholar.ErrNotFound
			}
			return scholar.Metadata{Title: "Found"}, nil
		})
		if err != nil || attempts != 3 || calls != 3 || result.Title != "Found" {
			t.Fatalf("result=%+v attempts=%d calls=%d err=%v", result, attempts, calls, err)
		}
	})
	t.Run("exhaustion", func(t *testing.T) {
		calls := 0
		_, attempts, err := retryPaperLookup(context.Background(), time.Millisecond, func(context.Context) (scholar.Metadata, error) {
			calls++
			return scholar.Metadata{}, scholar.ErrNotFound
		})
		if !errors.Is(err, scholar.ErrNotFound) || attempts != 10 || calls != 10 {
			t.Fatalf("attempts=%d calls=%d err=%v", attempts, calls, err)
		}
	})
	t.Run("cancellation", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		calls := 0
		_, attempts, err := retryPaperLookup(ctx, time.Second, func(context.Context) (scholar.Metadata, error) {
			calls++
			cancel()
			return scholar.Metadata{}, scholar.ErrNotFound
		})
		if !errors.Is(err, context.Canceled) || attempts != 1 || calls != 1 {
			t.Fatalf("attempts=%d calls=%d err=%v", attempts, calls, err)
		}
	})
}

func TestManualLookupUsesCurrentTitle(t *testing.T) {
	s := testServer(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("query") != "A Reliable Paper Title" {
			t.Errorf("expected title query, got %s", r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"data":[{"title":"A Reliable Paper Title","venue":"Example Journal"}]}`))
	}))
	defer upstream.Close()
	c := scholar.New(maxImportBytes)
	c.AllowPrivateHosts = true
	c.SemanticScholar = upstream.URL + "/"
	s.scholar = c
	w := uploadTo(t, s, "papers", "random.pdf", testPDF(1))
	var d Document
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	w = request(t, s, "PATCH", "/api/documents/"+d.ID, strings.NewReader(`{"title":"A Reliable Paper Title","metadata":{"arxiv":"1706.03762"}}`))
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	w = request(t, s, "POST", "/api/documents/"+d.ID+"/metadata/lookup", nil)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	got, _ := s.Store.Document(d.ID)
	if got.Metadata.Venue != "Example Journal" {
		t.Fatalf("metadata: %+v", got.Metadata)
	}
}
