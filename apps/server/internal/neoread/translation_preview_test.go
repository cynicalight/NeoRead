package neoread

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPiResponsesPreview(t *testing.T) {
	piTestRuntime(t)
	testResponsesPreview(t, func(s *Server, upstream *httptest.Server) {
		c := AIConfig{Primary: "codex", TextAPI: APIConnection{Protocol: "responses", URL: upstream.URL, Model: "test"}, Capabilities: map[string]Capability{}}
		c.Capabilities["text-api"] = Capability{Text: true, Fingerprint: configPrint(c, "text-api")}
		if err := s.writeAIConfig(c); err != nil {
			t.Fatal(err)
		}
	})
}

// Hold the same HTTP response open across both paragraph boundaries and the
// provider terminal. Reading the subscription is the gate, not a timer.
func testResponsesPreview(t *testing.T, configure func(*Server, *httptest.Server)) {
	t.Helper()
	s, _, m := translationFixture(t)
	doc, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	first, second := translationLine(m.Blocks[0]), translationLine(m.Blocks[1])
	rest, terminal := make(chan struct{}), make(chan struct{})
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		wire := translationWire("responses", first+second)
		start, tail, ok := strings.Cut(wire, `data: {"type":"response.output_text.delta"`)
		if !ok {
			t.Error("missing test delta")
			return
		}
		io.WriteString(w, start)
		delta := func(text string) {
			fmt.Fprintf(w, `data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"item_id":"msg_1","delta":%s}`+"\n\n", jsonText(text))
			w.(http.Flusher).Flush()
		}
		delta(first[:12])
		delta(first[12:])
		select {
		case <-rest:
		case <-ctx.Done():
			return
		}
		delta(second)
		select {
		case <-terminal:
		case <-ctx.Done():
			return
		}
		_, end, _ := strings.Cut(tail, "\n\n")
		io.WriteString(w, "data: {\"type\":\"response.future.event\"}\n\n"+end)
	}))
	t.Cleanup(upstream.Close)
	configure(s, upstream)
	server := httptest.NewServer(s.Handler())
	t.Cleanup(server.Close)
	subscribe := func() *bufio.Scanner {
		_, scan := openReparseTranslationStream(t, server, "?preview=1")
		if snapshot := nextReparseStreamData(t, scan); strings.Contains(snapshot, "译文。") || strings.Contains(snapshot, `"complete"`) {
			t.Fatal("preview leaked into snapshot", snapshot)
		}
		return scan
	}
	scan := subscribe()
	var progress atomic.Int32
	done := make(chan error, 1)
	go func() {
		done <- s.translateBatch(ctx, doc, m, translationBatch{Paragraphs: m.translationParagraphs()}, s.taskGenerationService(s.aiConfig(), taskTranslation), func() { progress.Add(1) })
	}()
	check := func(scan *bufio.Scanner, index int, status string) {
		t.Helper()
		var row TranslationBlock
		if err := json.Unmarshal([]byte(nextReparseStreamData(t, scan)), &row); err != nil || row.Status != status || row.BlockID != m.Blocks[index].ID || len(row.Sentences) != 1 || row.Sentences[0].Target != "译文。" {
			t.Fatal("unexpected row", row, err)
		}
	}
	check(scan, 0, "")
	reconnected := subscribe()
	check(reconnected, 0, "")
	close(rest)
	check(scan, 1, "")
	if progress.Load() != 0 {
		t.Fatal("preview advanced progress")
	}
	for _, row := range translationRetryItems(t, s, m) {
		if row.Status == "complete" || len(row.Sentences) > 0 {
			t.Fatal("provisional row saved", row)
		}
	}
	close(terminal)
	var committed []TranslationBlock
	if err := json.Unmarshal([]byte(nextReparseStreamData(t, scan)), &committed); err != nil || len(committed) != 2 || committed[0].Status != "complete" || committed[1].Status != "complete" {
		t.Fatal("missing atomic window", err, committed)
	}
	if err := <-done; err != nil || progress.Load() != 1 {
		t.Fatal(err, progress.Load())
	}
	for _, row := range translationRetryItems(t, s, m) {
		if row.Status != "complete" || len(row.Sentences) != 1 {
			t.Fatal("commit missing", row)
		}
	}
}

func TestTranslationPreviewConcurrentBatches(t *testing.T) {
	s, _, m := translationFixture(t)
	doc, _ := s.Store.Document("doc")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	server := httptest.NewServer(s.Handler())
	t.Cleanup(server.Close)
	_, scan := openReparseTranslationStream(t, server, "?preview=1")
	nextReparseStreamData(t, scan)
	release := [2]chan struct{}{make(chan struct{}), make(chan struct{})}
	done := make(chan error, 2)
	for i := range release {
		adapter := retranslationTestAdapter(func(emit func(ProviderEvent) error) (GenerateResult, error) {
			line := strings.Replace(translationLine(m.Blocks[i]), "译文。", fmt.Sprintf("第%d行译文。", i+1), 1)
			if err := emit(ProviderEvent{Text: line, awaitCompletion: true}); err != nil {
				return GenerateResult{}, err
			}
			select {
			case <-release[i]:
			case <-ctx.Done():
				return GenerateResult{}, ctx.Err()
			}
			if i == 0 {
				return GenerateResult{}, generationError(ErrorIncomplete, "truncated")
			}
			return GenerateResult{Text: line, FinishReason: "stop"}, nil
		})
		g := &GenerationService{primary: "codex", connections: map[string]generationConnection{"codex": {VerifiedText: true, Incremental: true, Adapter: adapter}}}
		batch := translationBatch{Paragraphs: m.translationParagraphs()[i : i+1]}
		go func() { done <- s.translateBatch(ctx, doc, m, batch, g, func() {}) }()
		if row := nextReparseStreamData(t, scan); !strings.Contains(row, m.Blocks[i].ID) || !strings.Contains(row, "译文。") || strings.Contains(row, "status") {
			t.Fatal("missing preview", row)
		}
	}
	close(release[0])
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if row := nextReparseStreamData(t, scan); !strings.Contains(row, m.Blocks[0].ID) || !strings.Contains(row, `"sentences":[]`) {
		t.Fatal("wrong withdrawal", row)
	}
	_, replay := openReparseTranslationStream(t, server, "?preview=1")
	if snapshot := nextReparseStreamData(t, replay); strings.Contains(snapshot, "译文。") {
		t.Fatal("snapshot leaked preview", snapshot)
	}
	if row := nextReparseStreamData(t, replay); !strings.Contains(row, m.Blocks[1].ID) || !strings.Contains(row, "译文。") {
		t.Fatal("other batch lost on reconnect", row)
	}
	if w := request(t, s, "GET", "/api/documents/doc/translations/export", nil); w.Code != 409 {
		t.Fatal("preview exported", w.Code)
	}
	close(release[1])
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if row := nextReparseStreamData(t, replay); !strings.Contains(row, m.Blocks[1].ID) || !strings.Contains(row, `"complete"`) {
		t.Fatal("lost independent commit", row)
	}
	if w := request(t, s, "GET", "/api/documents/doc/translations/export", nil); w.Code != 200 || !strings.Contains(w.Body.String(), "第2行译文。") || strings.Contains(w.Body.String(), "第1行译文。") {
		t.Fatal("wrong export after commit", w.Code, w.Body.String())
	}
}

func TestTranslationPreviewRollbackAndRetry(t *testing.T) {
	for _, kind := range []ErrorKind{ErrorRefusal, ErrorIncomplete, ErrorNetwork, ErrorCanceled} {
		t.Run(string(kind), func(t *testing.T) {
			s, _, m := translationFixture(t)
			instantTranslationRetries(t)
			doc, _ := s.Store.Document("doc")
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			events := make(chan translationEvent, 16)
			s.translationSubscribers = map[string]map[chan translationEvent]struct{}{"doc": {events: {}}}
			line := translationLine(m.Blocks[0])
			attempts := 0
			read := func(target string) {
				t.Helper()
				select {
				case event := <-events:
					item := event.preview
					if item == nil || item.BlockID != m.Blocks[0].ID || (target == "" && len(item.Sentences) != 0) || (target != "" && (len(item.Sentences) != 1 || item.Sentences[0].Target != target)) {
						t.Fatal("wrong preview", item)
					}
				default:
					t.Fatal("preview event missing")
				}
			}
			adapter := retranslationTestAdapter(func(emit func(ProviderEvent) error) (GenerateResult, error) {
				attempts++
				if attempts == 2 {
					read("") // The failed request must withdraw before retry begins.
					fresh := strings.ReplaceAll(line, "译文。", "重试成功")
					if err := emit(ProviderEvent{Text: fresh, awaitCompletion: true}); err != nil {
						t.Fatal(err)
					}
					read("重试成功")
					return GenerateResult{Text: fresh, FinishReason: "stop"}, nil
				}
				invalid := strings.ReplaceAll(line, m.Blocks[0].Text, "unrelated") + strings.ReplaceAll(line, "译文。", "") + translationLine(m.Blocks[1])
				if err := emit(ProviderEvent{Text: invalid + line[:12], awaitCompletion: true}); err != nil {
					t.Fatal(err)
				}
				if len(events) != 0 {
					t.Fatal("invalid, unrelated or partial row reached the reader")
				}
				if err := emit(ProviderEvent{Text: line[12:] + line, awaitCompletion: true}); err != nil {
					t.Fatal(err)
				}
				read("译文。")
				if kind == ErrorCanceled {
					cancel()
					return GenerateResult{}, context.Canceled
				}
				return GenerateResult{}, generationError(kind, "test")
			})
			g := &GenerationService{primary: "codex", connections: map[string]generationConnection{"codex": {VerifiedText: true, Incremental: true, Adapter: adapter}}}
			err := s.translateBatch(ctx, doc, m, translationBatch{Paragraphs: m.translationParagraphs()[:1]}, g, func() {})
			if err != ctx.Err() {
				t.Fatal(err)
			}
			if kind != ErrorNetwork {
				read("")
			}
			item := translationRetryItems(t, s, m)[0]
			if kind == ErrorNetwork {
				if attempts != 2 || item.Status != "complete" || item.Sentences[0].Target != "重试成功" {
					t.Fatal("retry failed", item)
				}
			} else if item.Status == "complete" || len(item.Sentences) != 0 {
				t.Fatal("failed preview persisted", item)
			}
			if len(s.translationPreviews) != 0 || len(events) != 1 || (<-events).preview != nil {
				t.Fatal("stale preview after resolution")
			}
		})
	}
}
