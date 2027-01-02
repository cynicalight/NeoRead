package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func waitPreparedCorpus(t *testing.T, s *Server, documentID string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		var count int
		if s.Store.DB.QueryRow("SELECT count(*) FROM document_corpora WHERE document_id=?", documentID).Scan(&count) == nil && count == 1 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("imported original text was not indexed before chat")
}

func TestCorpusWorkerDrainsImportsBetweenPolls(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := testServer(t)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go s.corpusWorker(ctx)
		synctest.Wait()
		for i := range 5 {
			w := upload(t, s, "book.epub", append(sample(t, "the-art-of-reading.epub"), byte(i)))
			if w.Code != 201 {
				t.Fatal(w.Body.String())
			}
		}
		time.Sleep(220 * time.Millisecond)
		synctest.Wait()
		var first int
		if err := s.Store.DB.QueryRow("SELECT count(*) FROM document_corpora").Scan(&first); err != nil || first != 1 {
			t.Fatalf("expected a yield after the first import, ready=%d err=%v", first, err)
		}
		time.Sleep(500 * time.Millisecond)
		synctest.Wait()
		var ready, pending int
		if err := s.Store.DB.QueryRow(`SELECT (SELECT count(*) FROM document_corpora), (SELECT count(*) FROM document_corpus_jobs)`).Scan(&ready, &pending); err != nil || ready != 5 || pending != 0 {
			t.Fatalf("ready=%d pending=%d err=%v", ready, pending, err)
		}
	})
}

func TestCorpusWorkerBacksOffWhileReaderOwnsGate(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s, _ := epubRangeFixture(t, nil)
		if err := s.corpusGate.Acquire(t.Context(), 1); err != nil {
			t.Fatal(err)
		}
		if err := s.Store.queueDocumentCorpus("doc"); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go s.corpusWorker(ctx)
		synctest.Wait()
		s.corpusGate.Release(1)
		if err := s.Store.queueDocumentCorpus("doc"); err != nil {
			t.Fatal(err)
		}
		time.Sleep(500 * time.Millisecond)
		synctest.Wait()
		var status string
		if err := s.Store.DB.QueryRow("SELECT status FROM document_corpus_jobs WHERE document_id='doc'").Scan(&status); err != nil || status != "queued" {
			t.Fatalf("enqueue bypassed backoff: %q %v", status, err)
		}
		time.Sleep(time.Second)
		synctest.Wait()
		var count int
		if err := s.Store.DB.QueryRow("SELECT count(*) FROM document_corpora WHERE document_id='doc'").Scan(&count); err != nil || count != 1 {
			t.Fatalf("indexing did not recover: %d %v", count, err)
		}
	})
}

func TestDocumentCorpusPreparedAfterImportWithoutChat(t *testing.T) {
	s := testServer(t)
	w := upload(t, s, "the-art-of-reading.epub", sample(t, "the-art-of-reading.epub"))
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	var d Document
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	var status string
	if err := s.Store.DB.QueryRow("SELECT status FROM document_corpus_jobs WHERE document_id=?", d.ID).Scan(&status); err != nil || status != "queued" {
		t.Fatalf("import did not queue indexing: %s %v", status, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	stop := s.StartProcessing(ctx)
	defer func() { cancel(); stop() }()
	waitPreparedCorpus(t, s, d.ID)
	corpus, err := s.documentCorpus(t.Context(), d.ID, func() error {
		t.Error("cached import index displayed a preparation activity")
		return nil
	})
	if err != nil || len(corpus.Passages) == 0 {
		t.Fatalf("imported original text unavailable: %v", err)
	}
}

func TestDocumentCorpusPreparedDuringPDFParsing(t *testing.T) {
	s, p := processingFixture(t)
	t.Setenv("NEOREAD_NODE", "/nonexistent-node")
	t.Setenv("NEOREAD_CORPUS_PROCESSOR", "/nonexistent-worker")
	if err := s.learnPDF(t.Context(), &p); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := s.Store.DB.QueryRow("SELECT count(*) FROM document_corpora WHERE document_id='doc'").Scan(&count); err != nil || count != 1 {
		t.Fatal("PDF parsing did not publish its original-text index", err)
	}
	// An unrelated import preparing its index must not block a cached document.
	if err := s.corpusGate.Acquire(t.Context(), 1); err != nil {
		t.Fatal(err)
	}
	defer s.corpusGate.Release(1)
	if _, err := s.documentCorpus(t.Context(), "doc", func() error {
		t.Error("cached PDF displayed preparation or attempted to rebuild")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestChatWaitsForCorpusAndCanCancel(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	for _, stop := range []bool{true, false} {
		if err := s.corpusGate.Acquire(t.Context(), 1); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		preparing := make(chan struct{})
		result := make(chan error, 1)
		go func() {
			_, err := s.documentCorpus(ctx, "doc", func() error {
				close(preparing)
				return nil
			})
			result <- err
		}()
		select {
		case <-preparing:
		case err := <-result:
			cancel()
			t.Fatalf("did not wait for indexing: %v", err)
		}
		if stop {
			cancel()
		} else {
			s.corpusGate.Release(1)
		}
		select {
		case err := <-result:
			cancel()
			if stop && !errors.Is(err, context.Canceled) || !stop && err != nil {
				t.Fatalf("cancel=%v: %v", stop, err)
			}
		case <-time.After(2 * time.Second):
			cancel()
			t.Fatal("index wait did not finish")
		}
		if stop {
			s.corpusGate.Release(1)
		}
	}
}

func TestDocumentCorpusRecoveryAndJobDeletion(t *testing.T) {
	s, _ := epubRangeFixture(t, nil)
	if err := s.Store.queueDocumentCorpus("doc"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec("UPDATE document_corpus_jobs SET status='running' WHERE document_id='doc'"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	s.StartProcessing(ctx)()
	var status string
	if err := s.Store.DB.QueryRow("SELECT status FROM document_corpus_jobs WHERE document_id='doc'").Scan(&status); err != nil || status != "queued" {
		t.Fatalf("interrupted indexing not recovered: %s %v", status, err)
	}
	if code, message := s.purgeDocument(t.Context(), "doc"); code != 204 {
		t.Fatal(code, message)
	}
	var count int
	s.Store.DB.QueryRow("SELECT count(*) FROM document_corpus_jobs").Scan(&count)
	if count != 0 {
		t.Fatal("document deletion left an indexing job")
	}
}
