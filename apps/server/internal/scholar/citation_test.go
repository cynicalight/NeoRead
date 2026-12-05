package scholar

import (
	"errors"
	"strings"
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

func TestCitationTitleQuery(t *testing.T) {
	for _, reference := range []string{
		"[1] Petar Veličković et al. Graph Attention Networks. ICLR, 2018.",
		"Veličković, P. (2018). Graph Attention Networks. ICLR.",
		"[1] P. Veličković, “Graph Attention Networks,” ICLR, 2018.",
	} {
		if title := strings.TrimSuffix(citationTitleQuery(reference), ","); title != "Graph Attention Networks" {
			t.Fatalf("%q: %q", reference, title)
		}
	}
}
