package neoread

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"
)

func TestManualModelDetailPopulatesCatalogAndRequest(t *testing.T) {
	var details atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Header.Get("Authorization") != "Bearer test" {
			t.Errorf("unexpected model lookup %s", r.Method)
		}
		switch r.URL.EscapedPath() {
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"listed","effort":{"supported_levels":["a","b"]}}]}`)
		case "/v1/models/team%2Fmanual":
			details.Add(1)
			fmt.Fprint(w, `{"id":"team/manual","effort":{"supported_levels":["quick","deep","ultra"]}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	s := testServer(t)
	c := AIConfig{API: APIConnection{URL: upstream.URL + "/v1", Key: "test", Protocol: "responses"}, APIModels: []string{"team/manual", "listed"}, Models: map[string]string{"api": "team/manual"}}
	models, err := s.apiAgentModels(t.Context(), c)
	if err != nil || len(models) != 2 {
		t.Fatalf("models: %v %v", models, err)
	}
	info := models[1].EffortInfo
	if !slices.Equal(info.Available, []string{"quick", "deep", "ultra"}) || info.Default != "deep" {
		t.Fatal(info)
	}
	req, err := s.apiAgentAdapter(c, taskChat).resolve(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	wire, _, _ := newPiRequest(c.API, req)
	if wire.Payload["reasoning"].(map[string]string)["effort"] != "deep" || details.Load() != 1 {
		t.Fatalf("wire=%v lookups=%d", wire.Payload, details.Load())
	}
}

func TestManualEffortsWithoutModelDetails(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/models" {
			fmt.Fprint(w, `{"data":[{"id":"manual"}]}`)
			return
		}
		calls.Add(1)
		http.NotFound(w, r)
	}))
	defer upstream.Close()
	s := testServer(t)
	c := AIConfig{API: APIConnection{URL: upstream.URL}, APIModels: []string{"manual"}}
	models, err := s.apiAgentModels(t.Context(), c)
	if err != nil || len(models[0].EffortInfo.Available) != 0 {
		t.Fatalf("unexpected presets %v %v", models, err)
	}
	settings := APIModelSettingsMap{"manual": {ManualEfforts: []string{"fast", "normal", "ultra"}}}
	c.API.ModelSettings = &settings
	models, err = s.apiAgentModels(t.Context(), c)
	if err != nil || !slices.Equal(models[0].EffortInfo.Available, settings["manual"].ManualEfforts) || models[0].DetectedEffortInfo.Mode != "unknown" || calls.Load() != 1 {
		t.Fatalf("manual levels %v %v", models, err)
	}
	wire, _, _ := newPiRequest(c.API, completionRequest{Model: "manual", Effort: "ultra"})
	if wire.Payload["reasoning_effort"] != "ultra" {
		t.Fatal(wire.Payload)
	}
}

func TestNativeEffortMetadataFlags(t *testing.T) {
	rows, err := decodeAPIModels([]byte(`{"data":[{"id":"claude","capabilities":{"effort":{"supported":true,"max":{"supported":true},"xhigh":{"supported":false},"low":{"supported":true}}}}]}`))
	if err != nil || !slices.Equal(rows[0].SupportedEfforts, []string{"low", "max"}) {
		t.Fatal(rows, err)
	}
}
