package neoread

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// Paragraphs the previous primary agent failed (for example on a network
// error) stayed failed after the user switched to a working agent, so only
// image conversions appeared.
func TestSwitchingPrimaryAgentRequeuesFailedParagraphs(t *testing.T) {
	for _, tc := range []struct {
		name    string
		primary string
		enabled bool
		retried bool
	}{
		{"new agent", "codex", true, true},
		{"same agent", "claude", true, false},
		{"paused paper", "codex", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, p, m := translationFixture(t)
			if err := s.writeAIConfig(AIConfig{Primary: "claude"}); err != nil {
				t.Fatal(err)
			}
			failed := newTranslation(m.Blocks[0])
			failed.Status, failed.Error = "failed", "网络连接失败"
			done := newTranslation(m.Blocks[1])
			done.Status = "complete"
			done.Sentences = []TranslationSentence{{Source: "Another paragraph.", Target: "另一段。"}}
			for _, item := range []TranslationBlock{failed, done} {
				if err := s.saveTranslation("doc", item); err != nil {
					t.Fatal(err)
				}
			}
			p.Enabled = tc.enabled
			p.Phase, p.Status, p.Detail = "ready", "complete", "正文翻译已就绪"
			p.Translating = &ProcessingStage{Status: "complete"}
			if !tc.enabled {
				p.Status = "paused"
			}
			if err := s.Store.saveProcessing(p); err != nil {
				t.Fatal(err)
			}
			if out := request(t, s, "PUT", "/api/ai/config", strings.NewReader(jsonText(AIConfig{Primary: tc.primary}))); out.Code != 200 {
				t.Fatal(out.Code, out.Body.String())
			}
			items, err := s.textTranslations("doc", m)
			if err != nil {
				t.Fatal(err)
			}
			status := map[string]string{}
			for _, item := range items {
				status[item.BlockID] = item.Status
			}
			if status[m.Blocks[1].ID] != "complete" {
				t.Fatalf("completed paragraph changed: %v", status)
			}
			saved, err := s.Store.processing("doc")
			if err != nil {
				t.Fatal(err)
			}
			if tc.retried {
				if status[m.Blocks[0].ID] != "pending" {
					t.Fatalf("failed paragraph not requeued: %v", status)
				}
				if saved.Phase != "translating" || saved.Translating == nil || saved.Translating.Status != "queued" {
					t.Fatalf("translation not queued: %+v %+v", saved, saved.Translating)
				}
				return
			}
			if status[m.Blocks[0].ID] != "failed" {
				t.Fatalf("failed paragraph retried without an agent switch: %v", status)
			}
			if saved.Translating == nil || saved.Translating.Status != "complete" {
				t.Fatalf("translation requeued: %+v", saved.Translating)
			}
		})
	}
}

// Text and image work must agree on whether the primary agent can serve them;
// the paragraph queue used to keep its own copy of the routing check.
func TestTextAndImageReadinessShareRouting(t *testing.T) {
	s, _, _ := translationFixture(t)
	ready := AIConfig{Primary: "codex", Models: map[string]string{}, Capabilities: map[string]Capability{}}
	ready.Capabilities["codex"] = Capability{Text: true, Vision: true, Fingerprint: configPrint(ready, "codex")}
	if !s.translationAgentReady(ready) || !s.formulaAgentReady(ready) {
		t.Fatal("tested primary agent not ready for text and images")
	}
	untested := AIConfig{Primary: "codex", Models: map[string]string{}, Capabilities: map[string]Capability{}}
	if s.translationAgentReady(untested) || s.formulaAgentReady(untested) {
		t.Fatal("untested primary agent treated as ready")
	}
	none := AIConfig{Models: map[string]string{}, Capabilities: map[string]Capability{}}
	if s.translationAgentReady(none) || s.formulaAgentReady(none) {
		t.Fatal("missing primary agent treated as ready")
	}
}

// A round already running on the previous agent can fail its paragraphs after
// the switch's own requeue; the same run hands them to the new agent.
func TestRoundFailingAfterAgentSwitchRetriesWithNewAgent(t *testing.T) {
	s, p, m := translationFixture(t)
	var calls atomic.Int32
	var switched AIConfig
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			if err := s.writeAIConfig(switched); err != nil {
				t.Error(err)
			}
			http.Error(w, "upstream unavailable", http.StatusBadGateway)
			return
		}
		writeAPIReply(w, translationLine(m.Blocks[0])+translationLine(m.Blocks[1]))
	}))
	defer provider.Close()
	config := func(primary string) AIConfig {
		c := AIConfig{Primary: primary, Models: map[string]string{}, TextAPI: APIConnection{URL: provider.URL, Model: "fallback"}, Capabilities: map[string]Capability{}}
		c.Capabilities["text-api"] = Capability{Text: true, Fingerprint: configPrint(c, "text-api")}
		return c
	}
	switched = config("claude")
	if err := s.writeAIConfig(config("codex")); err != nil {
		t.Fatal(err)
	}
	if err := s.processTranslation(context.Background(), &p); err != nil {
		t.Fatal(err)
	}
	items, err := s.textTranslations("doc", m)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.Status != "complete" {
			t.Fatalf("paragraph failed by the previous agent was not retried: calls=%d %+v", calls.Load(), item)
		}
	}
}
