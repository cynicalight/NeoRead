package neoread

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A batch import parses two papers at once on ordinary machines, one on small ones.
func TestPaperParsingRunsTwoDocumentsConcurrently(t *testing.T) {
	if lanes := processingLanes(8 << 30); len(lanes) != 2 {
		t.Fatalf("8 GB machine lanes: %v", lanes)
	}
	dir := t.TempDir()
	running, overlap := filepath.Join(dir, "running"), filepath.Join(dir, "overlap")
	if err := os.Mkdir(running, 0700); err != nil {
		t.Fatal(err)
	}
	// Each parse waits up to 3 s for a peer; serial workers never see one.
	script := filepath.Join(dir, "layout.sh")
	body := `touch "$FAKE_RUNNING/$$"
i=0; while [ $i -lt 30 ]; do
  [ $(ls "$FAKE_RUNNING" | wc -l) -ge 2 ] && echo "$$" >> "$FAKE_OVERLAP" && break
  sleep 0.1; i=$((i+1))
done
sleep 0.3; rm -f "$FAKE_RUNNING/$$"; exit 1
`
	if err := os.WriteFile(script, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", "/bin/sh")
	t.Setenv("NEOREAD_PROCESSOR", script)
	t.Setenv("FAKE_RUNNING", running)
	t.Setenv("FAKE_OVERLAP", overlap)
	s := testServer(t)
	s.Token = "test-secret"
	docs := []Document{paperDoc(t, s, testPDF(2)), paperDoc(t, s, testPDF(3))}
	ctx, cancel := context.WithCancel(context.Background())
	stop := s.StartProcessing(ctx)
	defer stop()
	defer cancel()
	deadline := time.Now().Add(20 * time.Second)
	for {
		done := 0
		for _, d := range docs {
			if p, err := s.Store.processing(d.ID); err == nil && p.Status == "failed" {
				done++
			}
		}
		if done == len(docs) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("parses did not finish")
		}
		time.Sleep(100 * time.Millisecond)
	}
	if raw, _ := os.ReadFile(overlap); len(raw) == 0 {
		t.Fatal("papers parsed one at a time")
	}
}
