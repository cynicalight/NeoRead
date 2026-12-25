package neoread

import (
	"context"
	"crypto/sha256"
	"io"
	"os"
	"path/filepath"
	"sync"
)

// Keep only the readable projection, never PDF geometry or model input.
// The budget is shared by all concurrent searches in one open library.
const searchCacheBudget = 64 << 20

type searchTextEntry struct {
	key  [sha256.Size]byte
	text documentText
	size int
}

type librarySearchCache struct {
	mu      sync.Mutex
	entries map[string]searchTextEntry
	bytes   int
}

func (c *librarySearchCache) lookup(id string, key [sha256.Size]byte) (documentText, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[id]
	return entry.text, ok && entry.key == key
}

func (c *librarySearchCache) put(id string, key [sha256.Size]byte, text documentText) {
	// Include the backing array, each string's data and per-document overhead.
	size := 256 + len(id) + 8*cap(text.ParsedPages) + 96*cap(text.Blocks)
	for _, b := range text.Blocks {
		size += len(b.ID) + len(b.Href) + len(b.Label) + len(b.Text) + len(b.Translation)
	}
	if size > searchCacheBudget {
		return
	}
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

// Hash the actual input bytes: a reparse can replace a manifest with one of
// the same size, and a translation can change without touching the manifest.
func (s *Server) searchTextKey(ctx context.Context, id string) ([sha256.Size]byte, bool, error) {
	var key [sha256.Size]byte
	f, err := os.Open(filepath.Join(s.analysisDir(id), "manifest.json"))
	if err != nil {
		return key, false, err
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	// On Windows a reparse must be able to replace the file while SQLite is busy.
	f.Close()
	if err != nil {
		return key, false, err
	}
	rows, err := s.Store.DB.QueryContext(ctx, "SELECT body FROM translations WHERE document_id=? ORDER BY block_id,source_hash", id)
	if err != nil {
		return key, false, err
	}
	defer rows.Close()
	hasTranslations := false
	for rows.Next() {
		hasTranslations = true
		var body []byte
		if err := rows.Scan(&body); err != nil {
			return key, false, err
		}
		h.Write([]byte{0})
		h.Write(body)
	}
	h.Sum(key[:0])
	return key, hasTranslations, rows.Err()
}

func (s *Server) searchText(ctx context.Context, d Document) (documentText, error) {
	// EPUB chapters already have a separate cache with per-file invalidation.
	if d.Type != "pdf" {
		return s.readDocumentText(d, true)
	}
	key, translated, err := s.searchTextKey(ctx, d.ID)
	// A canceled translation query must not start another, uncancellable read.
	if canceled := ctx.Err(); canceled != nil {
		return documentText{}, canceled
	}
	if err != nil {
		return s.readDocumentText(d, true)
	}
	if text, ok := s.Store.searchCache.lookup(d.ID, key); ok {
		return text, nil
	}
	// An untranslated PDF needs neither translation hashes nor pending rows.
	text, err := s.readDocumentText(d, translated)
	if err == nil && text.Parsed && ctx.Err() == nil {
		// A background translation or reparse may have raced the read.
		if after, _, err := s.searchTextKey(ctx, d.ID); err == nil && after == key {
			s.Store.searchCache.put(d.ID, key, text)
		}
	}
	return text, err
}
