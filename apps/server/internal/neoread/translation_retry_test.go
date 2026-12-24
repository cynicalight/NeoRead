package neoread

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func instantTranslationRetries(t *testing.T) *[]time.Duration {
	t.Helper()
	old := translationRetryDelay
	var delays []time.Duration
	translationRetryDelay = func(retry int) time.Duration {
		delays = append(delays, old(retry))
		return 0
	}
	t.Cleanup(func() { translationRetryDelay = old })
	return &delays
}

// cutTranslationStream sends text as a delta and drops the connection before
// the stream reaches its terminal event.
func cutTranslationStream(w http.ResponseWriter, text string) {
	w.Header().Set("Content-Type", "text/event-stream")
	fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":%q},\"finish_reason\":null}]}\n\n", text)
	w.(http.Flusher).Flush()
	panic(http.ErrAbortHandler)
}

func translationRetryItems(t *testing.T, s *Server, m layoutManifest) []TranslationBlock {
	t.Helper()
	items, err := s.translations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	return items
}

func TestTranslationRetriesNetworkInterruption(t *testing.T) {
	s, p, m := translationFixture(t)
	delays := instantTranslationRetries(t)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		batch := readTranslationInput(t, r).Batch
		switch calls.Add(1) {
		case 1: // The first paragraph arrives before the connection drops.
			cutTranslationStream(w, translationLine(m.Blocks[0]))
		case 2:
			if len(batch.Paragraphs) != 2 || batch.Paragraphs[0].BlockID != m.Blocks[0].ID || batch.Paragraphs[1].BlockID != m.Blocks[1].ID {
				t.Errorf("split retry window: %+v", batch.Paragraphs)
			}
			cutTranslationStream(w, `{"blockId":`)
		default:
			writeAPIReply(w, translationLine(m.Blocks[0])+translationLine(m.Blocks[1]))
		}
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.processTranslation(context.Background(), &p); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 3 || p.TranslationsDone != 2 || p.Status != "complete" {
		t.Fatalf("interruption was not retried to completion: calls=%d %+v", calls.Load(), p)
	}
	for _, item := range translationRetryItems(t, s, m) {
		if item.Status != "complete" || item.Error != "" {
			t.Fatalf("recovered paragraph kept a failure: %+v", item)
		}
	}
	if len(*delays) != 2 {
		t.Fatalf("expected two backoff waits: %v", *delays)
	}
	for i, d := range *delays {
		base := time.Second << (i + 1)
		if d < base/2 || d >= base*3/2 {
			t.Fatalf("retry %d delay %v outside jittered backoff", i+1, d)
		}
	}
}

func TestTranslationNetworkRetriesAreBounded(t *testing.T) {
	s, p, m := translationFixture(t)
	instantTranslationRetries(t)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		cutTranslationStream(w, `{"blockId":`)
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.processTranslation(context.Background(), &p); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1+translationNetworkRetries {
		t.Fatalf("retries not bounded: calls=%d", calls.Load())
	}
	for _, item := range translationRetryItems(t, s, m) {
		if item.Status != "failed" || item.Error != "自动重试 2 次后仍失败："+piNetworkMessage {
			t.Fatalf("wrong failure after retries: %+v", item)
		}
	}
}

func TestTranslationDoesNotRetryProviderRejection(t *testing.T) {
	s, p, m := translationFixture(t)
	delays := instantTranslationRetries(t)
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		http.Error(w, `{"error":{"message":"bad request"}}`, http.StatusBadRequest)
	}))
	defer provider.Close()
	configureTranslationTest(t, s, provider.URL)
	if err := s.processTranslation(context.Background(), &p); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 || len(*delays) != 0 {
		t.Fatalf("non-network failure was retried: calls=%d delays=%v", calls.Load(), *delays)
	}
	for _, item := range translationRetryItems(t, s, m) {
		if item.Status != "failed" || strings.Contains(item.Error, "自动重试") {
			t.Fatalf("wrong failure: %+v", item)
		}
	}
}
