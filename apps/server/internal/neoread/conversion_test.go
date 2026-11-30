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
