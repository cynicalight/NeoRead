package scholar

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCitationIdentifiers(t *testing.T) {
	for _, text := range []string{
		"doi: 10.48550/ARXIV.2506.01939.",
		"CoRR, abs/2506.01939, 2025.",
		"https://arxiv.org/abs/2506.01939v2",
		"arXiv preprint arXiv:2506.01939",
	} {
		if got := CitationIdentifiers(text); got.ArXiv != "2506.01939" && got.ArXiv != "2506.01939v2" {
			t.Fatalf("%q: %+v", text, got)
		}
	}
}

func TestLookupCitationValidatesTitleAndNeverDownloadsPDF(t *testing.T) {
	c, _ := newFixture(t)
	got, err := c.LookupCitation(t.Context(), "Petar Veličković et al. Graph Attention Networks. ICLR, 2018.")
	if err != nil || got.Title != "Graph Attention Networks" {
		t.Fatalf("%+v %v", got, err)
	}
	got, err = c.LookupCitation(t.Context(),
		"1. Veličković, P., Cucurull, G., and Bengio, Y. Graph Attention Networks. International Conference on Learning Representations, 2018.")
	if err != nil || got.Title != "Graph Attention Networks" {
		t.Fatalf("author initials at end of list: %+v %v", got, err)
	}
	// The fixture returns a plausible but unrelated paper; it must be rejected.
	if _, err := c.LookupCitation(t.Context(), "Alex Smith. Another Research Paper. 2025."); !errors.Is(err, ErrNotFound) {
		t.Fatalf("accepted unrelated title: %v", err)
	}
	if _, err := c.LookupCitation(t.Context(), "Alex Smith. An Introduction to Graph Attention Networks. 2025."); !errors.Is(err, ErrNotFound) {
		t.Fatalf("accepted a title contained in another title: %v", err)
	}
	got, err = c.LookupCitation(t.Context(), "Vaswani et al. Attention Is All You Need. arXiv:1706.03762.")
	if err != nil || got.Abstract == "" {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestLookupCitationRetainsSearchAbstractDuringDOIEnrichment(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/s2/search/match":
			_, _ = w.Write([]byte(`{"data":[{"title":"Graph Attention Networks","abstract":"Search abstract.","externalIds":{"DOI":"10.1234/graphs"},"authors":[{"name":"Petar Veličković"}]}]}`))
		case "/crossref/10.1234/graphs":
			_, _ = w.Write([]byte(`{"message":{"title":["Graph Attention Networks"],"container-title":["Published Venue"]}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	c := New(1 << 20)
	c.AllowPrivateHosts = true
	c.SemanticScholar, c.Crossref = upstream.URL+"/s2/", upstream.URL+"/crossref/"
	m, err := c.LookupCitation(t.Context(), "Veličković, P. Graph Attention Networks. ICLR, 2018.")
	if err != nil || m.Abstract != "Search abstract." || m.Venue != "Published Venue" ||
		m.DOI != "10.1234/graphs" || len(m.Creators) != 1 {
		t.Fatalf("enriched metadata: %+v, err=%v", m, err)
	}
}

func TestCitationTitle(t *testing.T) {
	for _, reference := range []string{
		"[1] Petar Veličković et al. Graph Attention Networks. ICLR, 2018.",
		"Veličković, P. (2018). Graph Attention Networks. ICLR.",
		"[1] P. Veličković, “Graph Attention Networks,” ICLR, 2018.",
	} {
		if title := CitationTitle(reference); title != "Graph Attention Networks" {
			t.Fatalf("%q: %q", reference, title)
		}
	}
}
