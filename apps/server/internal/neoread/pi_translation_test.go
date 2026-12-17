package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func translationWire(protocol, text string) string {
	switch protocol {
	case "anthropic":
		var wire strings.Builder
		for _, line := range strings.Split(anthropicTestWire(text), "\n") {
			if data, ok := strings.CutPrefix(line, "data: "); ok {
				var event struct{ Type string }
				_ = json.Unmarshal([]byte(data), &event)
				fmt.Fprintf(&wire, "event: %s\n%s\n\n", event.Type, line)
			}
		}
		return wire.String()
	case "gemini":
		return geminiTestWire(text)
	case "responses":
		return `data: {"type":"response.created","response":{"id":"resp_fixture","status":"in_progress"}}` + "\n\n" + `data: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"msg_1","role":"assistant","content":[]}}` + "\n\n" + fmt.Sprintf(`data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"item_id":"msg_1","delta":%s}`+"\n\n", jsonText(text)) + fmt.Sprintf(`data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":"msg_1","role":"assistant","content":[{"type":"output_text","text":%s}]}}`+"\n\n", jsonText(text)) + `data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":10,"output_tokens":2,"total_tokens":12,"input_tokens_details":{"cached_tokens":4}}}}` + "\n\n"
	default:
		return fmt.Sprintf(`data: {"choices":[{"index":0,"delta":{"content":%s},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}`+"\n\ndata: [DONE]\n\n", jsonText(text))
	}
}

func TestPiTranslationProtocols(t *testing.T) {
	piTestRuntime(t)
	s := testServer(t)
	s.StartPiWorker(t.Context())
	worker := awaitResidentPi(t, &s.piWorker, nil)
	for _, tc := range []struct{ protocol, provider string }{{"openai", ""}, {"responses", ""}, {"anthropic", ""}, {"gemini", ""}, {"openai", "kimi-coding"}, {"anthropic", "anthropic"}, {"responses", "openai"}} {
		t.Run(tc.protocol+"-"+tc.provider, func(t *testing.T) {
			var calls atomic.Int32
			key := "fixture-" + tc.protocol + tc.provider
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				raw, err := io.ReadAll(r.Body)
				payload := string(raw)
				if err != nil || !strings.Contains(payload, "translate-sentinel") || !strings.Contains(payload, "system-sentinel") || strings.Contains(payload, `"tools"`) || strings.Contains(payload, "<cwd>") {
					t.Error("prompt or tool boundary")
				}
				if r.Header.Get("Authorization") != "Bearer "+key && r.Header.Get("X-Api-Key") != key && r.Header.Get("X-Goog-Api-Key") != key {
					t.Error("missing scoped authorization")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, translationWire(tc.protocol, "译文"))
			}))
			defer upstream.Close()
			c := APIConnection{URL: upstream.URL + "/v1", Protocol: tc.protocol, Key: key}
			if tc.provider != "" {
				path := filepath.Join(t.TempDir(), "auth.json")
				data := jsonText(map[string]any{tc.provider: map[string]any{"type": "oauth", "access": key, "refresh": "offline", "expires": time.Now().Add(time.Hour).UnixMilli()}})
				if err := os.WriteFile(path, []byte(data), 0600); err != nil {
					t.Fatal(err)
				}
				c.Key = ""
				c.pi = &piConnection{Provider: tc.provider, AuthPath: path}
			}
			var text strings.Builder
			var tokens *TokenCounts
			result, err := s.streamPiPrompt(t.Context(), c, completionRequest{Model: "test", MaxOutput: 2048}, AIInput{Prompt: "translate-sentinel", SystemPrompt: "system-sentinel"}, taskTranslation, func(e ProviderEvent) error {
				if e.Text != "" && e.awaitCompletion != (tc.protocol == "responses") {
					t.Error("wrong persistence barrier")
				}
				text.WriteString(e.Text)
				if len(e.Metrics) > 0 {
					tokens = e.Metrics[0].Tokens
				}
				return nil
			})
			if err != nil || calls.Load() != 1 || result.Text != "译文" || text.String() != result.Text || result.FinishReason != "stop" || tokens == nil || tokens.OutputTokens == 0 {
				t.Fatalf("stream or usage lost: calls=%d tokens=%+v err=%v", calls.Load(), tokens, err)
			}
			if tc.protocol == "responses" && (tokens.CachedInputTokens == nil || *tokens.CachedInputTokens != 4) {
				t.Fatal("cached tokens lost")
			}
		})
	}
	if s.piWorker.acquire() != worker {
		t.Fatal("translation replaced shared process")
	}
}

func TestPiTranslationCancellationAndOldResult(t *testing.T) {
	piTestRuntime(t)
	s, _, manifest := completedTranslationFixture(t)
	s.StartPiWorker(t.Context())
	worker := awaitResidentPi(t, &s.piWorker, nil)
	held := make(chan struct{})
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		calls.Add(1)
		if strings.Contains(string(raw), "other-sentinel") {
			writeAPIReply(w, "另一结果")
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		sendTranslationDelta(w, translationLine(manifest.Blocks[0]))
		close(held)
		select {
		case <-r.Context().Done():
		case <-time.After(8 * time.Second):
			t.Error("upstream not cancelled")
		}
	}))
	defer upstream.Close()
	configureTranslationTest(t, s, upstream.URL)
	forceTranslationBlock(t, s, manifest.Blocks[0].ID)
	p, err := s.Store.processing("doc")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- s.processTranslation(ctx, &p) }()
	select {
	case <-held:
	case <-time.After(5 * time.Second):
		t.Fatal("replacement did not start")
	}
	other := workspaceRequest(t, s, "POST", "/api/translate-selection", `{"text":"other-sentinel"}`, 200)
	if !strings.Contains(string(other), "另一结果") {
		t.Error("sibling translation did not finish")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("cancel stalled")
	}
	visible := visibleTranslationItems(t, s)
	if len(visible[0].Sentences) != 1 || visible[0].Sentences[0].Target != "旧译文" || s.piWorker.acquire() != worker || calls.Load() != 2 {
		t.Fatal("cancel replaced accepted data or worker")
	}
}
