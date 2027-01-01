package neoread

import (
	"context"
	"crypto/sha256"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Keep only the readable projection, never PDF geometry or model input.
// The budget is shared by all concurrent searches in one open library.
const searchCacheBudget = 64 << 20

type searchTextKey struct {
	layout, translations [sha256.Size]byte
}

type searchTextEntry struct {
	key  searchTextKey
	text documentText
	size int
}

type librarySearchCache struct {
	mu      sync.Mutex
	entries map[string]searchTextEntry
	bytes   int
}

func (c *librarySearchCache) lookup(id string, key searchTextKey) (documentText, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[id]
	return entry.text, ok && entry.key == key
}

func (c *librarySearchCache) put(id string, key searchTextKey, text documentText) {
	// Include the backing array, each string's data and per-document overhead.
	size := 320 + len(id) + 8*cap(text.ParsedPages) + 96*cap(text.Blocks)
	for _, b := range text.Blocks {
		size += len(b.ID) + len(b.Href) + len(b.Label) + len(b.Text) + len(b.Translation)
	}
	if size > searchCacheBudget {
		return
	}
	// TrimSpace can retain a much larger string. Detach it and drop any
	// filtered table blocks before sharing this projection with readers.
	for i := range text.Blocks {
		b := &text.Blocks[i]
		b.Text = strings.Clone(b.Text)
		b.Translation = strings.Clone(b.Translation)
	}
	clear(text.Blocks[len(text.Blocks):cap(text.Blocks)])
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = make(map[string]searchTextEntry)
	}
	c.bytes -= c.entries[id].size
	delete(c.entries, id)
	// Avoid cycling through the entire cache in lockstep on sequential full scans.
	for old, entry := range c.entries {
		if c.bytes+size <= searchCacheBudget {
			break
		}
		delete(c.entries, old)
		c.bytes -= entry.size
	}
	c.entries[id] = searchTextEntry{key, text, size}
	c.bytes += size
}

// The empty digest is reserved for a PDF without saved translations.
func (s *Server) searchTranslationKey(ctx context.Context, id string) ([sha256.Size]byte, error) {
	var key [sha256.Size]byte
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT body FROM translations WHERE document_id=? ORDER BY block_id,source_hash", id)
	if err != nil {
		return key, err
	}
	defer rows.Close()
	h := sha256.New()
	var anyRows bool
	for rows.Next() {
		anyRows = true
		var body []byte
		if err := rows.Scan(&body); err != nil {
			return key, err
		}
		h.Write([]byte{0})
		h.Write(body)
	}
	if anyRows {
		h.Sum(key[:0])
	}
	return key, rows.Err()
}

func (s *Server) searchText(ctx context.Context, d Document, coverage *librarySearchCoverage) (documentText, error) {
	// EPUB chapters already have a separate cache with per-file invalidation.
	if d.Type != "pdf" {
		return s.readDocumentTextContext(ctx, d, true)
	}
	// Hash and parse the same snapshot, even if a reparse replaces the
	// manifest with one of identical size and modification time.
	out := documentText{DocumentID: d.ID, Type: d.Type}
	data, err := os.ReadFile(filepath.Join(s.analysisDir(d.ID), "manifest.json"))
	if err != nil {
		return out, pdfLayoutReadError(err)
	}
	translations, queryErr := s.searchTranslationKey(ctx, d.ID)
	if err := ctx.Err(); err != nil {
		return out, err
	}
	key := searchTextKey{layout: sha256.Sum256(data), translations: translations}
	if queryErr == nil {
		if text, ok := s.Store.searchCache.lookup(d.ID, key); ok {
			if coverage != nil {
				coverage.cacheHits++
			}
			return text, nil
		}
	}
	m, err := parseValidatedLayout(data)
	if err != nil {
		return out, pdfLayoutReadError(err)
	}
	// A failed fingerprint query must still take the usual read path so
	// agents retain source hits and the CLI preserves its failure behavior.
	translated := translations != [sha256.Size]byte{}
	text, err := s.projectDocumentText(ctx, out, m, translated || queryErr != nil)
	if err != nil || queryErr != nil || ctx.Err() != nil {
		return text, err
	}
	// Only translated PDFs read SQLite a second time to compose the text.
	if translated {
		if after, err := s.searchTranslationKey(ctx, d.ID); err != nil || after != translations {
			return text, nil
		}
	}
	s.Store.searchCache.put(d.ID, key, text)
	return text, nil
}
