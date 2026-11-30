package neoread

import (
	"context"
	"sync"
	"testing"
)

// drainConversions runs the image queue to completion the way the worker does:
// claim pending conversions, convert each, repeat until none is left. Workers
// above one overlap their provider calls.
func drainConversions(t *testing.T, s *Server, workers int) {
	t.Helper()
	drainConversionsCtx(t, t.Context(), s, workers)
}

// drainConversionsCtx drains until the queue is empty or ctx ends.
func drainConversionsCtx(t *testing.T, ctx context.Context, s *Server, workers int) {
	if workers < 1 {
		workers = 1
	}
	defer func() {
		// Interrupted rows go back to the queue, never a partial result.
		s.recoverConversions()
	}()
	for {
		slots := make(chan struct{}, workers)
		var wg sync.WaitGroup
		empty := true
		for ctx.Err() == nil {
			doc, block, row, ok := s.claimConversion(ctx, nil)
			if !ok {
				break
			}
			empty = false
			slots <- struct{}{}
			wg.Add(1)
			go func() {
				defer wg.Done()
				defer func() { <-slots }()
				s.convertImage(ctx, doc, block, row)
			}()
		}
		wg.Wait()
		if empty || ctx.Err() != nil {
			return
		}
	}
}

// conversionStatus reads a stored conversion row for a block.
func conversionStatus(t *testing.T, s *Server, block PDFBlock) TranslationBlock {
	t.Helper()
	row, ok := s.conversionRow("doc", block)
	if !ok {
		t.Fatalf("no conversion row for %s", block.ID)
	}
	return row
}

// Opening an older paper must not write: its conversions were never requested,
// its counts stay as they were, and nothing enters the image queue.
func TestLegacyPaperOpensWithoutConverting(t *testing.T) {
	s, p, m := formulaFixture(t)
	table := m.Blocks[1]
	// Rows exactly as a released version leaves them: text and formula only.
	text := newTranslation(m.Blocks[0])
	text.Status = "complete"
	if err := s.saveTranslation("doc", text); err != nil {
		t.Fatal(err)
	}
	caption := newTranslation(table)
	caption.Status, caption.Sentences = "complete", []TranslationSentence{{Source: table.Caption, Target: "表 5. 结果。"}}
	if err := s.saveTranslation("doc", caption); err != nil {
		t.Fatal(err)
	}
	before := databaseDigest(t, s)
	items, err := s.translations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	if items[0].Status != "complete" {
		t.Fatalf("formula row lost: %+v", items[0])
	}
	if got := items[1]; got.Status != "complete" || got.Table == nil || got.Table.Status != "idle" || got.Table.Markdown != "" {
		t.Fatalf("table was not left unrequested: %+v %+v", got, got.Table)
	}
	// The finished formula still counts as a conversion; the unrequested table
	// adds nothing.
	if done, total := conversionCounts(items); done != 1 || total != 1 {
		t.Fatalf("conversion counts %d/%d: %+v", done, total, items)
	}
	if after := databaseDigest(t, s); after != before {
		t.Fatal("opening an older paper wrote to the database")
	}
	// Nothing is pending, so the image queue has no work for it.
	if _, _, _, ok := s.claimConversion(t.Context(), nil); ok {
		t.Fatal("an unrequested conversion entered the queue")
	}
	_ = p
}

// databaseDigest snapshots every row that reading a document could touch.
func databaseDigest(t *testing.T, s *Server) string {
	t.Helper()
	var digest string
	if err := s.Store.DB.QueryRow(`SELECT COALESCE(group_concat(body||status,'|'),'') FROM (SELECT body,status FROM translations ORDER BY document_id,block_id,source_hash)`).Scan(&digest); err != nil {
		t.Fatal(err)
	}
	return digest
}
