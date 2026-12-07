package neoread

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
)

func TestCustomModelWireSettings(t *testing.T) {
	var profile APIProfile
	if err := json.Unmarshal([]byte(`{"id":"local","url":"http://localhost:8000/v1","protocol":"openai","modelSettings":{"qwen":{"contextWindow":1000000,"maxOutput":256000,"thinkingLevelMap":{"off":null,"minimal":null,"low":"low","medium":null,"high":"high","xhigh":"xhigh","max":null}}}}`), &profile); err != nil {
		t.Fatal(err)
	}
	c := profile.connection()
	if err := c.validateModelSettings(); err != nil {
		t.Fatal(err)
	}
	rule := c.effortRuleFor(AgentModel{ID: "qwen"})
	if got := rule.info().Available; !slices.Equal(got, []string{"low", "high", "xhigh"}) {
		t.Fatalf("available levels %v", got)
	}
	if got := rule.resolve("medium"); got != "high" {
		t.Fatalf("unavailable selection should use middle slider stop, got %q", got)
	}
	adapter := apiAgentAdapter{conn: c, text: taskModelChoice{"qwen", "xhigh"}, catalog: func(ctx context.Context) ([]AgentModel, error) { return nil, errors.New("offline") }}
	req, err := adapter.resolve(t.Context(), false)
	if err != nil {
		t.Fatal(err)
	}
	wire, _, window := newPiRequest(c, req)
	if wire.Payload["reasoning_effort"] != "xhigh" || window != 1000000 || wire.Payload["max_tokens"] != 256000 {
		t.Fatalf("window=%d payload=%v", window, wire.Payload)
	}
	c.Protocol = "responses"
	wire, _, _ = newPiRequest(c, req)
	if wire.Payload["reasoning"].(map[string]string)["effort"] != "xhigh" || wire.Payload["max_output_tokens"] != 256000 {
		t.Fatal(wire.Payload)
	}
	if got := c.effortRuleFor(AgentModel{ID: "other"}).resolve("max"); got != "" {
		t.Fatalf("another model changed: %q", got)
	}
}

func TestAPIModelSettingsSavedPerProfile(t *testing.T) {
	s := testServer(t)
	value := "xhigh"
	custom := APIModelSettingsMap{"qwen": {ContextWindow: 64000, MaxOutput: 12000, ThinkingLevelMap: map[string]*string{"medium": nil, "high": &value}}}
	config := AIConfig{Primary: "api", ActiveAPIProfile: "first", APIProfiles: []APIProfile{
		{ID: "first", Name: "First", URL: "http://localhost:8000/v1", Protocol: "openai", ModelSettings: &custom},
		{ID: "second", Name: "Second", URL: "http://localhost:8001/v1", Protocol: "openai"},
	}}
	putAPIProfiles(t, s, config, 200)
	saved := publicConfig(s.aiConfig())
	if saved.API.effortRuleFor(AgentModel{ID: "qwen"}).resolve("high") != "xhigh" {
		t.Fatal("saved override lost")
	}
	saved.ActiveAPIProfile = "second"
	putAPIProfiles(t, s, saved, 200)
	second := s.aiConfig()
	if second.API.effortRuleFor(AgentModel{ID: "qwen"}).resolve("high") != "" {
		t.Fatal("override leaked across profiles")
	}
	second.ActiveAPIProfile = "first"
	putAPIProfiles(t, s, publicConfig(second), 200)
	cleared := publicConfig(s.aiConfig())
	empty := APIModelSettingsMap{}
	cleared.APIProfiles[0].ModelSettings = &empty
	putAPIProfiles(t, s, cleared, 200)
	if s.aiConfig().API.effortRuleFor(AgentModel{ID: "qwen"}).resolve("high") != "" {
		t.Fatal("restore auto failed")
	}
}

func TestEnabledAPILevelsReachWire(t *testing.T) {
	overrides := map[string]*string{"xhigh": new("xhigh"), "max": new("max")}
	settings := APIModelSettingsMap{"qwen": {ThinkingLevelMap: overrides}}
	c := APIConnection{URL: "http://localhost:8000/v1", ModelSettings: &settings}
	for _, protocol := range []string{"openai", "responses", "anthropic", "gemini"} {
		c.Protocol = protocol
		rule := c.effortRuleFor(AgentModel{ID: "qwen"})
		if !slices.Equal(rule.info().Available, []string{"xhigh", "max"}) {
			t.Fatalf("missing enabled stops: %v", rule.info())
		}
		for _, level := range []string{"xhigh", "max"} {
			wire, _, _ := newPiRequest(c, completionRequest{Model: "qwen", Effort: level})
			var got any
			switch protocol {
			case "openai":
				got = wire.Payload["reasoning_effort"]
			case "responses":
				got = wire.Payload["reasoning"].(map[string]string)["effort"]
			case "anthropic":
				got = wire.Payload["output_config"].(map[string]string)["effort"]
			case "gemini":
				got = strings.ToLower(wire.Payload["generationConfig"].(map[string]any)["thinkingConfig"].(map[string]any)["thinkingLevel"].(string))
			}
			if got != level {
				t.Fatalf("%s %s: got %v", protocol, level, got)
			}
		}
	}
}
