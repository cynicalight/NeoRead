package neoread

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Exercise the real OAuth, discovery and inference workers. Redirect only the
// transport in the child process, never add an endpoint override to the app.
func TestKimiCodeDiscoveryAndGeneration(t *testing.T) {
	piTestRuntime(t)
	s := testServer(t)
	var mode atomic.Value
	mode.Store("initial")
	var catalogs, generations, refreshes atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/oauth/token" {
			if r.FormValue("grant_type") != "refresh_token" || r.FormValue("refresh_token") != "fixture-refresh" {
				t.Error("expected SDK refresh")
			}
			refreshes.Add(1)
			fmt.Fprint(w, `{"access_token":"fixture-A","refresh_token":"rotated","expires_in":3600}`)
			return
		}
		want := "Bearer fixture-A"
		if mode.Load() == "switch" {
			want = "Bearer fixture-B"
		}
		if r.Header.Get("Authorization") != want {
			t.Error("wrong OAuth credential")
		}
		switch r.URL.Path {
		case "/coding/v1/models":
			catalogs.Add(1)
			switch mode.Load() {
			case "initial":
				fmt.Fprint(w, `{"data":[{"id":"old-choice"}]}`)
			case "new":
				fmt.Fprint(w, `{"data":[{"id":"future-X","display_name":"Account model","context_length":96000,"supports_reasoning":true,"supports_image_in":false},{"id":"future-X","display_name":"Account model","context_length":96000,"supports_reasoning":true,"supports_image_in":false},{"id":"k3","supports_image_in":true}]}`)
			case "empty":
				fmt.Fprint(w, `{"data":[]}`)
			case "offline", "switch":
				w.WriteHeader(503)
			case "malformed":
				fmt.Fprint(w, `{"data":[{"id":" "}]}`)
			case "redirect":
				http.Redirect(w, r, "/unexpected", 302)
			case "revoked":
				http.Error(w, "fixture-A", 401)
			}
		case "/coding/v1/chat/completions":
			generations.Add(1)
			var body map[string]any
			if json.NewDecoder(r.Body).Decode(&body) != nil || body["model"] != "future-X" || body["reasoning_effort"] != nil {
				t.Error("lost selected ID or invented an effort")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, translationWire("openai", "success"))
		default:
			t.Error("unexpected request", r.URL.Path)
		}
	}))
	defer upstream.Close()
	preload := fmt.Sprintf(`const native = fetch;
	globalThis.fetch = (url, init) => {
	  const target = new URL(url instanceof Request ? url.url : url);
	  if (!['https://auth.kimi.com/api/oauth/token','https://api.kimi.com/coding/v1/models','https://api.kimi.com/coding/v1/chat/completions'].includes(target.href)) throw Error('untrusted request');
	  return native(%q + target.pathname, init);
	}`, upstream.URL)
	t.Setenv("NODE_OPTIONS", "--import=data:text/javascript;base64,"+base64.StdEncoding.EncodeToString([]byte(preload)))
	activate := func(account string, expires int64) {
		t.Helper()
		revision := strings.Repeat(strings.ToLower(account), 32)
		path := filepath.Join(s.piAuthDir("kimi"), revision, "auth.json")
		if err := atomicFile(path, []byte(fmt.Sprintf(`{"kimi-coding":{"type":"oauth","access":"fixture-%s","refresh":"fixture-refresh","expires":%d}}`, account, expires))); err != nil {
			t.Fatal(err)
		}
		if err := atomicFile(filepath.Join(s.piAuthDir("kimi"), "active"), []byte(revision)); err != nil {
			t.Fatal(err)
		}
	}
	activate("A", 0)
	list := func(query string, status int) []AgentModel {
		t.Helper()
		res := request(t, s, "GET", "/api/ai/models?provider=kimi"+query, nil)
		if res.Code != status || strings.Contains(res.Body.String(), "fixture-") {
			t.Fatalf("catalog status %d (want %d), or secret in response", res.Code, status)
		}
		var models []AgentModel
		if status == 200 && json.Unmarshal(res.Body.Bytes(), &models) != nil {
			t.Fatal("invalid catalog response")
		}
		return models
	}
	if got := list("", 200); len(got) != 1 || got[0].ID != "old-choice" || refreshes.Load() != 1 {
		t.Fatal(got)
	}
	mode.Store("new")
	if got := list("&refresh=true", 200); got[0].ID != "old-choice" || catalogs.Load() != 1 {
		t.Fatal(got)
	}
	force := "&force=true"
	got := list(force, 200)
	if len(got) != 2 || got[0].Name != "Account model" || got[0].ContextWindow != 96000 || got[0].EffortInfo.Mode != "fixed" || got[1].EffortInfo.Mappings["max"] != "max" {
		t.Fatal(got)
	}
	cfg := s.aiConfig()
	cfg.Models = map[string]string{"kimi": "old-choice"}
	adapter := piProviderAdapter{s, "kimi", cfg, taskChat}
	if _, _, err := adapter.resolve(t.Context(), false); errorKind(err) != ErrorModel {
		t.Fatal("removed ID silently substituted")
	}
	cfg.Models["kimi"] = "future-X"
	adapter.config.TranslationModels = map[string]string{"kimi": "future-X"}
	if _, _, err := adapter.resolve(t.Context(), true); errorKind(err) != ErrorModel {
		t.Fatal("image sent to text-only model")
	}
	for _, route := range []string{"chat", "work", "translation"} {
		if route == "translation" {
			adapter.task = taskTranslation
		}
		c, req, err := adapter.resolve(t.Context(), false)
		if err != nil || !req.Reasoning || req.Vision {
			t.Fatal(route, err, req)
		}
		turn, _, _ := newPiRequest(c, req)
		turn.Prompt, turn.System, turn.DisableRetry = "test", "reply", true
		turn.translation = route == "translation"
		if route == "work" {
			turn.Workspace = &piWorkspace{Directory: t.TempDir(), AgentDir: t.TempDir(), Permission: workFullAccess}
		}
		result, err := s.runPiGeneration(t.Context(), turn, func(piEvent) error { return nil }, nil)
		if err != nil || result.Text != "success" {
			t.Fatalf("%s: %v, %q", route, err, result.Text)
		}
	}
	if generations.Load() != 3 {
		t.Fatal("missing outbound requests")
	}
	for _, failure := range []string{"malformed", "redirect"} {
		mode.Store(failure)
		list(force, 502)
		mode.Store("offline")
		if got := list(force, 200); len(got) != 2 || got[0].ID != "future-X" {
			t.Fatal(got)
		}
	}
	for _, state := range []string{"empty", "offline"} {
		mode.Store(state)
		if got := list(force, 200); got == nil || len(got) != 0 {
			t.Fatal(got)
		}
	}
	mode.Store("revoked")
	list(force, 502)
	mode.Store("offline")
	list("", 502)
	mode.Store("switch")
	activate("B", time.Now().Add(time.Hour).UnixMilli())
	if got := list("", 200); len(got) == 0 || got[0].ID == "future-X" {
		t.Fatal(got)
	}
	if _, _, err := adapter.resolve(t.Context(), false); errorKind(err) != ErrorAuthentication {
		t.Fatal("stale account accepted")
	}
	if err := atomicFile(s.aiConfig().piConnections["kimi"].pi.AuthPath, []byte("{}")); err != nil {
		t.Fatal(err)
	}
	list("&cached=true", 502)
	if res := request(t, s, "DELETE", "/api/ai/auth/kimi", nil); res.Code != 204 {
		t.Fatal(res.Code)
	}
	list("&cached=true", 502)
	if _, err := os.Stat(filepath.Join(s.piAuthDir("kimi"), strings.Repeat("b", 32))); !os.IsNotExist(err) {
		t.Fatal("credential directory survived logout")
	}
}
