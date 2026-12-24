package neoread

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

type translationEvent struct {
	window  []TranslationBlock
	preview *TranslationBlock
	block   TranslationBlock
}

// Only staged rows are indexed here. The immutable pointer identifies the
// attempt that owns the preview; no preview ever enters the saved-row composer.
type translationPreviewKey struct{ document, block, hash string }

func (s *Server) previewTranslation(documentID string, item *TranslationBlock) {
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	if s.translationPreviews == nil {
		s.translationPreviews = make(map[translationPreviewKey]*TranslationBlock)
	}
	s.translationPreviews[translationPreviewKey{documentID, item.BlockID, item.SourceHash}] = item
	s.publishTranslationEvent(documentID, translationEvent{preview: item})
}

func (s *Server) withdrawTranslationPreviews(documentID string, staged []*TranslationBlock) {
	if len(staged) == 0 {
		return
	}
	s.translationMu.Lock()
	defer s.translationMu.Unlock()
	for _, item := range staged {
		key := translationPreviewKey{documentID, item.BlockID, item.SourceHash}
		if s.translationPreviews[key] != item {
			continue // Already committed or superseded.
		}
		delete(s.translationPreviews, key)
		s.publishTranslationEvent(documentID, translationEvent{preview: &TranslationBlock{
			BlockID: item.BlockID, SourceHash: item.SourceHash, Sentences: []TranslationSentence{},
		}})
	}
}

// translationMu makes the initial snapshot + subscription atomic with saves.
// A slow reader reconnects to a fresh snapshot instead of blocking generation.
func (s *Server) publishTranslation(documentID string, block TranslationBlock) {
	// The persisted text event replaces its preview in one render. An image
	// conversion can update the same block independently of its caption.
	delete(s.translationPreviews, translationPreviewKey{documentID, block.BlockID, block.SourceHash})
	s.publishTranslationEvent(documentID, translationEvent{block: block})
}
func (s *Server) publishTranslationEvent(documentID string, event translationEvent) {
	for ch := range s.translationSubscribers[documentID] {
		select {
		case ch <- event:
		default:
			delete(s.translationSubscribers[documentID], ch)
			close(ch)
		}
	}
}
func (s *Server) streamTranslations(w http.ResponseWriter, r *http.Request) {
	d, err := s.Store.Document(r.PathValue("id"))
	if err != nil || (d.Type != "pdf" && d.Type != "epub") {
		fail(w, 404, "文档不存在")
		return
	}
	hrefs := r.URL.Query()["href"]
	var m translationInput
	var sourceErr error
	scoped := d.Type == "epub" && len(hrefs) > 0
	if scoped {
		manifest, e := s.readerManifest(d.ID)
		valid := map[string]bool{}
		for _, link := range manifest.ReadingOrder {
			valid[link.Href] = true
		}
		for _, href := range hrefs {
			if e != nil || !valid[href] {
				fail(w, 404, "该章节不属于当前书籍")
				return
			}
		}
		seen := map[string]bool{}
		blocks := epubTranslationDocument{}
		for _, href := range hrefs {
			if seen[href] {
				continue
			}
			seen[href] = true
			_, chapter, err := s.readerChapter(d.ID, href)
			if err != nil {
				fail(w, 500, "无法读取 EPUB 章节")
				return
			}
			blocks = append(blocks, chapter...)
		}
		m = blocks
	} else {
		m, sourceErr = s.readTranslationSource(d.ID)
	}
	s.translationMu.Lock()
	if sourceErr != nil {
		m = layoutManifest{}
	}
	items, err := s.translationRecords(d.ID, m, true, scoped)
	if err != nil {
		s.translationMu.Unlock()
		fail(w, 500, "无法读取译文")
		return
	}
	// Each block owns a text row and, for images, a conversion row. Track both
	// by hash so a table's conversion and its caption each update the reader.
	expected := map[string]map[string]bool{}
	register := func(source translationInput) {
		for _, item := range source.translationItems() {
			if expected[item.BlockID] == nil {
				expected[item.BlockID] = map[string]bool{}
			}
			expected[item.BlockID][item.SourceHash] = true
		}
	}
	register(m)
	// Text and conversion rows of one block arrive separately; send each as
	// the block's complete entry.
	composer := newBlockComposer(m, items)
	ch := make(chan translationEvent, 64)
	if s.translationSubscribers == nil {
		s.translationSubscribers = make(map[string]map[chan translationEvent]struct{})
	}
	if s.translationSubscribers[d.ID] == nil {
		s.translationSubscribers[d.ID] = make(map[chan translationEvent]struct{})
	}
	s.translationSubscribers[d.ID][ch] = struct{}{}
	previews := r.URL.Query().Get("preview") == "1"
	var replay []*TranslationBlock
	if previews {
		for key, item := range s.translationPreviews {
			if key.document == d.ID && expected[key.block][key.hash] {
				replay = append(replay, item)
			}
		}
	}
	s.translationMu.Unlock()
	defer func() {
		s.translationMu.Lock()
		delete(s.translationSubscribers[d.ID], ch)
		if len(s.translationSubscribers[d.ID]) == 0 {
			delete(s.translationSubscribers, d.ID)
		}
		s.translationMu.Unlock()
	}()
	controller := http.NewResponseController(w)
	defer controller.SetWriteDeadline(time.Time{})
	send := func(event string, value any) error {
		_ = controller.SetWriteDeadline(time.Now().Add(10 * time.Second))
		data, err := json.Marshal(value)
		if err == nil {
			_, err = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
		}
		if err == nil {
			err = controller.Flush()
		}
		return err
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	if send("snapshot", items) != nil {
		return
	}
	// Sequence numbers are local to this subscription, never stored. Reconnect
	// starts with the durable snapshot followed by only still-live previews.
	var sequence uint64
	sendPreview := func(item *TranslationBlock) error {
		sequence++
		return send("preview", struct {
			BlockID    string                `json:"blockId"`
			SourceHash string                `json:"sourceHash"`
			Sentences  []TranslationSentence `json:"sentences"`
			Sequence   uint64                `json:"sequence"`
		}{item.BlockID, item.SourceHash, item.Sentences, sequence})
	}
	for _, item := range replay {
		if sendPreview(item) != nil {
			return
		}
	}
	// A PDF book can grow while this subscription is open. Discover the whole
	// added batch once, including both work units of a captioned table. Never
	// replace the source of an existing ID on an older layout subscription.
	accepts := func(block TranslationBlock) bool {
		if _, known := composer.blocks[block.BlockID]; !known && d.Type == "pdf" {
			layout, err := s.readLayout(d.ID)
			if err != nil {
				return false
			}
			added := layoutManifest{}
			for _, b := range layout.Blocks {
				if _, exists := composer.blocks[b.ID]; !exists {
					added.Blocks = append(added.Blocks, b)
				}
			}
			if len(added.Blocks) == 0 {
				return false
			}
			snapshot, err := s.translationRecords(d.ID, added, true, true)
			if err != nil {
				return false
			}
			composer.addLayout(added, snapshot)
			register(added)
		}
		return expected[block.BlockID][block.SourceHash]
	}
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case event, ok := <-ch:
			if !ok {
				return
			}
			if item := event.preview; item != nil {
				if previews && accepts(*item) && sendPreview(item) != nil {
					return
				}
				continue
			}
			if len(event.window) > 0 {
				updates := make([]TranslationBlock, 0, len(event.window))
				for _, row := range event.window {
					if !accepts(row) {
						return
					}
					updates = append(updates, composer.apply(row))
				}
				if previews {
					if send("window", updates) != nil {
						return
					}
				} else {
					for _, row := range updates {
						if send("translation", row) != nil {
							return
						}
					}
				}
				continue
			}
			block := event.block
			if !accepts(block) {
				continue
			}
			composed := composer.apply(block)
			var value any = composed
			if previews {
				sequence++
				value = struct {
					TranslationBlock
					Sequence       uint64 `json:"sequence"`
					ConversionOnly bool   `json:"conversionOnly,omitempty"`
				}{composed, sequence, block.Conversion != ""}
			}
			if send("translation", value) != nil {
				return
			}
		case <-heartbeat.C:
			if _, err = s.Store.Document(d.ID); err != nil {
				_ = send("error", map[string]string{"error": "文档不存在"})
				return
			}
			_ = controller.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if _, err = fmt.Fprint(w, ": keepalive\n\n"); err != nil {
				return
			}
			if controller.Flush() != nil {
				return
			}
		}
	}
}
