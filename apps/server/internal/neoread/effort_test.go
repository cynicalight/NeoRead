package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"testing"
)

func TestModelScopedEffortPersistsAndRejectsMalformedIDs(t *testing.T) {
	s := testServer(t)
	c := AIConfig{Primary: "codex", Models: map[string]string{"codex": "model"}, Efforts: map[string]map[string]string{"codex": {"model": "max"}}}
	if r := request(t, s, "PUT", "/api/ai/config", configJSON(c)); r.Code != 200 {
		t.Fatal(r.Body)
	}
	if got := s.aiConfig().Efforts["codex"]["model"]; got != "max" {
		t.Fatal(got)
	}
	// An older settings client omitting the optional field must not erase it.
	c.Efforts = nil
	if r := request(t, s, "PUT", "/api/ai/config", configJSON(c)); r.Code != 200 {
		t.Fatal(r.Body)
	}
	if got := s.aiConfig().Efforts["codex"]["model"]; got != "max" {
		t.Fatal("effort lost", got)
	}
	for _, value := range []string{"xhigh", "native-extreme"} {
		c.Efforts = map[string]map[string]string{"codex": {"model": value}}
		if r := request(t, s, "PUT", "/api/ai/config", configJSON(c)); r.Code != 200 || s.aiConfig().Efforts["codex"]["model"] != value {
			t.Fatalf("lost %s: %s", value, r.Body)
		}
	}
	for _, value := range []string{"", "has spaces", "bad/newline\n"} {
		c.Efforts = map[string]map[string]string{"codex": {"model": value}}
		if r := request(t, s, "PUT", "/api/ai/config", configJSON(c)); r.Code != 400 {
			t.Fatalf("accepted %s: %s", value, r.Body)
		}
	}
}

func configJSON(c AIConfig) *bytes.Reader { b, _ := json.Marshal(c); return bytes.NewReader(b) }

func TestCatalogEffortMatchesConnectedRequest(t *testing.T) {
	for _, tt := range []struct {
		provider, model string
		levels          []string
		effort          string
		wire, thinking  string
	}{
		{"codex", "gpt-6.2-sol", []string{"low", "high", "max"}, "max", "max", ""},
		{"kimi", "kimi-for-coding", []string{"low", "high", "max"}, "max", "max", ""},
		{"claude", "claude-opus-4-6", []string{"low", "medium", "high", "max"}, "max", "max", "adaptive"},
		{"claude", "claude-sonnet-4-5", nil, "max", "16384", "budget"},
	} {
		t.Run(tt.provider+"/"+tt.model, func(t *testing.T) {
			s := &Server{}
			spec := piProviders[tt.provider]
			c := APIConnection{URL: spec.url, Protocol: spec.protocol, pi: &piConnection{Provider: spec.provider, AuthPath: "fixture"}}
			model := AgentModel{ID: tt.model, SupportedEfforts: tt.levels, ThinkingMode: tt.thinking}
			model.EffortInfo = c.effortRuleFor(model).info()
			if _, err := s.cachedCatalog(t.Context(), "pi:fixture", func(context.Context) ([]AgentModel, error) { return []AgentModel{model}, nil }); err != nil {
				t.Fatal(err)
			}
			cfg := AIConfig{piConnections: map[string]APIConnection{tt.provider: c}, Efforts: map[string]map[string]string{tt.provider: {"": tt.effort, tt.model: "low"}}}
			_, req, err := (piProviderAdapter{s, tt.provider, cfg, taskChat}).resolve(t.Context(), false)
			if err != nil || req.Effort != tt.effort || !slices.Contains(model.EffortInfo.Available, req.Effort) || model.EffortInfo.Mappings[req.Effort] != tt.wire {
				t.Fatalf("model=%+v req=%+v err=%v", model.EffortInfo, req, err)
			}
			payload, _, _ := newPiRequest(c, req)
			switch spec.protocol {
			case "openai":
				if payload.Payload["reasoning_effort"] != tt.wire {
					t.Fatal(payload.Payload)
				}
			case "responses":
				if payload.Payload["reasoning"].(map[string]string)["effort"] != tt.wire {
					t.Fatal(payload.Payload)
				}
			case "anthropic":
				if model.EffortInfo.Mode == "budget" {
					if payload.Payload["thinking"].(map[string]any)["budget_tokens"] != 16384 {
						t.Fatal(payload.Payload)
					}
				} else if payload.Payload["output_config"].(map[string]string)["effort"] != tt.wire {
					t.Fatal(payload.Payload)
				}
			}
		})
	}
}

func TestEffortCatalogMedianAndOpaqueValues(t *testing.T) {
	c := APIConnection{URL: "https://example.test/v1", Protocol: "responses"}
	model := AgentModel{ID: "local", SupportedEfforts: []string{"low", "high", "ultra"}}
	rule := c.effortRuleFor(model)
	info := rule.info()
	if info.Default != "high" || info.selection("max") != "high" || rule.resolve("ultra") != "ultra" {
		t.Fatal(info)
	}
	req := completionRequest{Model: model.ID, SupportedEfforts: model.SupportedEfforts, Effort: "ultra"}
	wire, _, _ := newPiRequest(c, req)
	if wire.Payload["reasoning"].(map[string]string)["effort"] != "ultra" {
		t.Fatal(wire.Payload)
	}
	for _, protocol := range []string{"responses", "anthropic"} {
		c.Protocol = protocol
		r := c.effortRuleFor(AgentModel{ID: "no-reasoning", SupportedEfforts: []string{}})
		if r.info().Mode != "fixed" || len(r.info().Available) > 0 || r.resolve("ultra") != "" {
			t.Fatal(r.info())
		}
	}
}

func TestDeclaredThinkingModeFromModelMetadata(t *testing.T) {
	rows, err := decodeAPIModels([]byte(`{"data":[{"id":"arbitrary","capabilities":{"effort":{"supported":false},"thinking":{"types":{"enabled":{"supported":true},"adaptive":{"supported":false}}}}}]}`))
	if err != nil || len(rows) != 1 || rows[0].ThinkingMode != "budget" {
		t.Fatal(rows, err)
	}
	rule := discoveredRule(APIConnection{Protocol: "anthropic"}, rows[0])
	if rule.Mode != "budget" || rule.resolve("high") != "8192" {
		t.Fatal(rule)
	}
}
func TestCustomBudgetPreservesNativeThinkingMode(t *testing.T) {
	settings := APIModelSettingsMap{"claude-sonnet-4-5": {ThinkingLevelMap: map[string]*string{"medium": nil, "xhigh": new("12000")}}}
	c := APIConnection{URL: "https://api.anthropic.com/v1", Protocol: "anthropic", ModelSettings: &settings}
	r := c.effortRuleFor(AgentModel{ID: "claude-sonnet-4-5", ThinkingMode: "budget"})
	info := r.info()
	if info.Mode != "budget" || info.Mappings["xhigh"] != "12000" || slices.Contains(info.Available, "medium") || info.BudgetPresets["max"] != 16384 {
		t.Fatal(info)
	}
	wire, _, _ := newPiRequest(c, completionRequest{Model: "claude-sonnet-4-5", ThinkingMode: "budget", Effort: "xhigh"})
	if wire.Payload["thinking"].(map[string]any)["budget_tokens"] != 12000 || wire.Payload["output_config"] != nil || wire.Payload["max_tokens"] != 32768 {
		t.Fatal(wire.Payload)
	}
}

func TestBudgetCatalogAccountsForModelOutputLimit(t *testing.T) {
	c := APIConnection{URL: "https://api.anthropic.com/v1", Protocol: "anthropic"}
	model := AgentModel{ID: "claude-sonnet-4-5", ThinkingMode: "budget", MaxOutputTokens: 8192}
	info := c.effortRuleFor(model).info()
	if !slices.Equal(info.Available, []string{"low", "medium"}) {
		t.Fatal(info)
	}
	wire, _, _ := newPiRequest(c, completionRequest{Model: model.ID, MaxOutput: model.MaxOutputTokens, ThinkingMode: model.ThinkingMode, Effort: "max"})
	if wire.Payload["thinking"].(map[string]any)["budget_tokens"] != 1024 {
		t.Fatal(wire.Payload)
	}
}

func TestPruneUnavailableEfforts(t *testing.T) {
	s := testServer(t)
	c := s.aiConfig()
	c.Efforts = map[string]map[string]string{"api": {"old": "max", "valid": "high", "absent": "max", "unknown": "max", "": "max"}, "claude": {"old": "max"}}
	if err := s.writeAIConfig(c); err != nil {
		t.Fatal(err)
	}
	c = s.aiConfig()
	info := &ModelEffortInfo{Mode: "levels", Available: []string{"low", "high", "xhigh"}, Default: "high"}
	models := []AgentModel{{ID: "old", EffortInfo: info, RecommendedFor: []string{"chat"}}, {ID: "valid", EffortInfo: info}, {ID: "unknown", EffortInfo: &ModelEffortInfo{Mode: "unknown"}}}
	if err := s.pruneUnavailableEfforts(c, "api", models); err != nil {
		t.Fatal(err)
	}
	got := s.aiConfig()
	if len(got.Efforts["api"]) != 3 || got.Efforts["api"]["valid"] != "high" || got.Efforts["api"]["absent"] != "max" || got.Efforts["api"]["unknown"] != "max" || got.Efforts["claude"]["old"] != "max" {
		t.Fatal(got.Efforts)
	}
	// A late catalog response cannot overwrite a newer selection.
	got.Efforts["api"]["old"] = "low"
	if err := s.writeAIConfig(got); err != nil {
		t.Fatal(err)
	}
	if err := s.pruneUnavailableEfforts(c, "api", models); err != nil || s.aiConfig().Efforts["api"]["old"] != "low" {
		t.Fatal("stale snapshot changed a newer selection", err)
	}
}
