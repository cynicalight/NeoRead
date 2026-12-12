package neoread

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestUnknownAccountEffortsPersistAndReachWire(t *testing.T) {
	s := testServer(t)
	provider := "codex"
	dir := s.piAuthDir(provider)
	login := func(rev string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Join(dir, rev), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, rev, "auth.json"), []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "active"), []byte(rev), 0600); err != nil {
			t.Fatal(err)
		}
	}
	login(id())
	c := s.aiConfig()
	account := c.AccountEfforts[provider]
	if account.ConnectionID == "" {
		t.Fatal("no connection binding")
	}
	c.Primary = provider
	c.Models[provider] = "gpt-5.4"
	conn := c.piConnections[provider]
	raw := []AgentModel{{ID: "gpt-5.4"}, {ID: "fixed", SupportedEfforts: []string{}}, {ID: "reported", SupportedEfforts: []string{"low", "high", "max"}}}
	_, err := s.cachedCatalog(t.Context(), "pi:"+conn.pi.AuthPath, func(context.Context) ([]AgentModel, error) { return raw, nil })
	if err != nil {
		t.Fatal(err)
	}
	catalog, err := s.modelCatalog(t.Context(), provider, c)
	if err != nil || catalog[0].EffortInfo.Mode != "unknown" || catalog[1].EffortInfo.Mode != "fixed" {
		t.Fatal(catalog, err)
	}
	levels := []string{"quick", "deep", "ultra"}
	account.Models = map[string][]string{"gpt-5.4": levels, "fixed": levels, "reported": levels}
	c.AccountEfforts[provider] = account
	if w := request(t, s, "PUT", "/api/ai/config", configJSON(publicConfig(c))); w.Code != 200 {
		t.Fatal(w.Body)
	}
	c = s.aiConfig()
	catalog, err = s.modelCatalog(t.Context(), provider, c)
	if err != nil || catalog[0].DetectedEffortInfo.Mode != "unknown" || catalog[0].EffortInfo.Default != "deep" || !slices.Equal(catalog[0].EffortInfo.Available, levels) || catalog[1].EffortInfo.Mode != "fixed" || catalog[2].EffortInfo.Default != "high" {
		t.Fatal(catalog, err)
	}
	conn, req, err := (piProviderAdapter{s, provider, c, taskChat}).resolve(t.Context(), false)
	if err != nil {
		t.Fatal(err)
	}
	wire, _, _ := newPiRequest(conn, req)
	if wire.Payload["reasoning"].(map[string]string)["effort"] != "deep" {
		t.Fatal(wire.Payload)
	}
	oldClient := publicConfig(c)
	oldClient.AccountEfforts = nil
	if w := request(t, s, "PUT", "/api/ai/config", configJSON(oldClient)); w.Code != 200 || len(s.aiConfig().AccountEfforts[provider].Models) == 0 {
		t.Fatal("legacy save lost settings", w.Body)
	}
	rawJSON, _ := json.Marshal(publicConfig(c))
	login(id())
	if len(s.aiConfig().AccountEfforts[provider].Models) != 0 {
		t.Fatal("manual levels leaked across logins")
	}
	if w := request(t, s, "PUT", "/api/ai/config", bytes.NewReader(rawJSON)); w.Code == 200 {
		t.Fatal("stale settings accepted")
	}
}

func TestEffortSourceErrorsAreNotUnknown(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/models" {
			w.Write([]byte(`{"data":[{"id":"manual"}]}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer upstream.Close()
	s := testServer(t)
	c := AIConfig{API: APIConnection{URL: upstream.URL}, APIModels: []string{"manual"}}
	if _, err := s.modelCatalog(t.Context(), "api", c); err == nil {
		t.Fatal("auth failure became an editable missing capability")
	}
	for _, name := range []string{"codex", "kimi"} {
		spec := piProviders[name]
		conn := APIConnection{URL: spec.url, Protocol: spec.protocol, pi: &piConnection{Provider: spec.provider}}
		if got := conn.effortRuleFor(AgentModel{ID: "gpt-5.4"}).info().Mode; got != "unknown" {
			t.Fatalf("%s invented %s", name, got)
		}
	}
}
