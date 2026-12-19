package neoread

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// These are new, synthetic requests, not a reconstruction of the user’s input.
func TestTranslationResponsesOutcomes(t *testing.T) {
	piTestRuntime(t)
	const unknown = "event: response.safety.notice\r\ndata: {\"type\":\"response.future.event\",\"delta\":{\"ignored\":true}}\r\n\r\n"
	for _, tc := range []struct {
		name, terminal string
		kind           ErrorKind
		repeat         int
	}{
		{"unknown_then_eof", "", ErrorIncomplete, 12},
		{"http_policy", `{"error":{"code":"content_policy_violation","message":"PRIVATE"}}`, ErrorContent, 1},
		{"json_policy", `{"status":"incomplete","incomplete_details":{"reason":"content_filter"}}`, ErrorContent, 1},
		{"json_refusal", `{"status":"completed","output":[{"content":[{"type":"refusal","refusal":"PRIVATE"}]}]}`, ErrorRefusal, 1},
		{"rate", `{"type":"error","code":"rate_limit_exceeded"}`, ErrorLimit, 1},
		{"unknown_then_success", `{"type":"response.completed","response":{"status":"completed"}}`, "", 1},
		{"filtered", `{"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"content_filter"}}}`, ErrorContent, 1},
		{"failed_policy", `{"type":"response.failed","response":{"status":"failed","error":{"code":"content_policy_violation","message":"PRIVATE"}}}`, ErrorContent, 1},
		{"refused", `{"type":"response.refusal.delta","delta":"PRIVATE"}`, ErrorRefusal, 1},
		{"limit", `{"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}`, ErrorOutput, 1},
		{"failed", `{"type":"response.failed","response":{"status":"failed","error":{"code":"server_error","message":"PRIVATE"}}}`, ErrorUpstream, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			s, p, m := translationFixture(t)
			delays := instantTranslationRetries(t)
			text := translationLine(m.Blocks[0]) + translationLine(m.Blocks[1])
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if tc.name == "http_policy" || strings.HasPrefix(tc.name, "json_") {
					w.Header().Set("Content-Type", "application/json")
					if tc.name == "http_policy" {
						w.WriteHeader(400)
					}
					io.WriteString(w, tc.terminal)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_fixture\",\"status\":\"in_progress\"}}\n\n")
				io.WriteString(w, `data: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"msg_1","role":"assistant","content":[]}}`+"\n\n")
				fmt.Fprintf(w, "data: {\"type\":\"response.output_text.delta\",\"output_index\":0,\"content_index\":0,\"item_id\":\"msg_1\",\"delta\":%s}\n\n", jsonText(text))
				fmt.Fprintf(w, "data: {\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":{\"type\":\"message\",\"id\":\"msg_1\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":%s}]}}\n\n", jsonText(text))
				io.WriteString(w, unknown)
				if tc.terminal != "" {
					fmt.Fprintf(w, "data: %s\n\n", tc.terminal)
				}
			}))
			defer provider.Close()
			config := AIConfig{Primary: "codex", TextAPI: APIConnection{Protocol: "responses", URL: provider.URL, Model: "test"}, Capabilities: map[string]Capability{}}
			config.Capabilities["text-api"] = Capability{Text: true, Fingerprint: configPrint(config, "text-api")}
			if err := s.writeAIConfig(config); err != nil {
				t.Fatal(err)
			}
			doc, err := s.Store.Document(p.DocumentID)
			if err != nil {
				t.Fatal(err)
			}
			service := s.taskGenerationService(s.aiConfig(), taskTranslation)
			for i := 1; i <= tc.repeat; i++ {
				if err := s.translateBatch(t.Context(), doc, m, translationBatch{Paragraphs: m.translationParagraphs()}, service, func() {}); err != nil {
					t.Fatal(err)
				}
				if calls.Load() != int32(i) || len(*delays) != 0 {
					t.Fatalf("attempt %d made %d calls, waits=%v", i, calls.Load(), *delays)
				}
				for _, item := range translationRetryItems(t, s, m) {
					if tc.kind == "" {
						if item.Status != "complete" || len(item.Sentences) == 0 {
							t.Fatalf("normal completion lost: %+v", item)
						}
						continue
					}
					if item.Status != "failed" || len(item.Sentences) != 0 || item.Error != translationFailure(generationError(tc.kind, "")) {
						t.Fatalf("attempt %d: unexpected saved result %+v", i, item)
					}
				}
			}
			logs, _ := filepath.Glob(filepath.Join(s.Store.Root, "cache", doc.ID, "translation-failures", "*.txt"))
			for _, path := range logs {
				b, err := os.ReadFile(path)
				if err != nil || strings.Contains(string(b), "First sentence") || strings.Contains(string(b), "PRIVATE") || strings.Contains(string(b), "译文。") {
					t.Fatal("unsafe failure record")
				}
			}
		})
	}
}

func TestTranslationPolicyDoesNotFallBack(t *testing.T) {
	for _, kind := range []ErrorKind{ErrorContent, ErrorRefusal} {
		calls := 0
		adapter := adapterFunc(func(context.Context, GenerateRequest, func(ProviderEvent) error) (GenerateResult, error) {
			calls++
			return GenerateResult{}, generationError(kind, "PRIVATE")
		})
		conn := generationConnection{Adapter: adapter, VerifiedText: true}
		g := &GenerationService{primary: "api", connections: map[string]generationConnection{"api": conn, "text-api": conn}}
		if _, err := g.Generate(t.Context(), AIInput{}, false, nil); errorKind(err) != kind || calls != 1 {
			t.Fatalf("%s: err=%v calls=%d", kind, err, calls)
		}
	}
}

func TestTranslationJSONFailure(t *testing.T) {
	for _, v := range []struct {
		protocol, body string
		kind           ErrorKind
	}{
		{"responses", `{"status":"incomplete","incomplete_details":{"reason":"content_filter"}}`, ErrorContent},
		{"responses", `{"status":"completed","output":[{"content":[{"type":"refusal"}]}]}`, ErrorRefusal},
		{"openai", `{"choices":[{"finish_reason":"content_filter"}]}`, ErrorContent},
		{"openai", `{"choices":[{"message":{"refusal":"PRIVATE"}}]}`, ErrorRefusal},
		{"openai", `{"error":{"code":"rate_limit_exceeded"}}`, ErrorLimit},
		{"gemini", `{"promptFeedback":{"blockReason":"OTHER"}}`, ErrorRefusal},
		{"anthropic", `{"stop_reason":"refusal"}`, ErrorRefusal},
	} {
		err := jsonGenerationFailure(t.Context(), APIConnection{Protocol: v.protocol}, []byte(v.body))
		if err == nil || errorKind(err) != v.kind || strings.Contains(err.Error(), "PRIVATE") {
			t.Fatalf("%s: %v", v.protocol, err)
		}
	}
}
