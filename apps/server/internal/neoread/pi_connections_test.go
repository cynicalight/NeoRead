package neoread

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"neoread.local/server/internal/diagnostics"
)

func fakePiConnection(t *testing.T, s *Server, provider, mode string) {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(t.TempDir(), "pi.mjs")
	if err := os.WriteFile(worker, []byte(`
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const lines = createInterface({input: process.stdin});
lines.once("line", (line) => {
  const { type, input } = JSON.parse(line);
  const send = (event) => process.stdout.write(JSON.stringify({version: 1, runId: input.runId, ...event}) + "\n");
  if (type === "login") {
    send({type: "auth_url", url: ({
        openai: "https://auth.openai.com/api/accounts/authorize?state=fixture",
        anthropic: "https://claude.ai/oauth/authorize?state=fixture",
        "kimi-coding": "https://auth.kimi.com/device"
      })[input.connection.provider]});
    send({type: "progress", phase: "exchanging"});
    const forbidden = "login-forbidden:";
    if (process.env.NEOREAD_PI_FIXTURE.startsWith(forbidden)) {
      send({type: "diagnostic", diagnostic: {kind: "request", stage: "error_body", operation: "token_exchange", upstreamStatus: 403, upstreamErrorBody: process.env.NEOREAD_PI_FIXTURE.slice(forbidden.length)}});
      send({type: "error", errorCode: "permission", upstreamStatus: 403});
      lines.close();
      process.stdin.destroy();
      return;
    }
    if (["login-failure", "login-network-after-upstream"].includes(process.env.NEOREAD_PI_FIXTURE)) {
      send({type: "diagnostic", diagnostic: {kind: "callback", stage: "listen_failed", reasonCode: "address_in_use", systemCode: "EADDRINUSE", errorType: "Error", callbackPort: 1455, addressFamily: "ipv4"}});
      send({type: "diagnostic", diagnostic: {kind: "request", stage: "response", operation: "token_exchange", upstreamStatus: 400, upstreamErrorBody: '  {"error":{"message":"Denied: https://auth.example/?state=raw-body-state","code":"invalid_grant"},"access_token":"raw-body-token"}\n'}});
      if (process.env.NEOREAD_PI_FIXTURE === "login-network-after-upstream") {
        send({type: "diagnostic", diagnostic: {kind: "request", stage: "start"}});
        send({type: "diagnostic", diagnostic: {kind: "request", stage: "failed", reasonCode: "connection_reset", systemCode: "ECONNRESET"}});
        send({type: "error", errorCode: "network", upstreamStatus: 400});
      } else {
        send({type: "error", errorCode: "upstream", upstreamStatus: 400, reasonCode: "token_exchange_failed", errorType: "Error", message: "fixture-private-code-and-token"});
      }
      lines.close();
      process.stdin.destroy();
      return;
    }
    writeFileSync(input.connection.authPath, JSON.stringify({type: "oauth"}), {mode: 0o600});
    send({type: "complete"});
  } else if (type === "catalog") {
    send({type: "complete", models: [{id: "fixture", name: "Fixture"}]});
  } else {
    const text = process.env.NEOREAD_PI_FIXTURE === "check-compact" && input.compactBeforeSend ? "compact-requested" : "测试回答";
    send({type: "draft", text});
    if (process.env.NEOREAD_PI_FIXTURE === "cancel") return;
    send({type: "usage", model: input.model.id, usage: {input: 20, output: 10}});
    send({type: "complete", text, entries: [{type: "session"}]});
  }
  lines.close();
  process.stdin.destroy();
});
`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_NODE", node)
	t.Setenv("NEOREAD_AGENT", worker)
	t.Setenv("NEOREAD_PI_FIXTURE", mode)
	if provider == "" {
		return
	}
	connectPiFixture(t, s, provider)
	config := s.aiConfig()
	config.Primary = provider
	config.Capabilities[provider] = Capability{Text: true, Vision: true, Fingerprint: configPrint(config, provider)}
	if err := s.writeAIConfig(config); err != nil {
		t.Fatal(err)
	}
}

func connectPiFixture(t *testing.T, s *Server, provider string) {
	t.Helper()
	response := request(t, s, "POST", "/api/ai/auth/"+provider, strings.NewReader("{}"))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"type":"complete"`) {
		t.Fatal(response.Code, response.Body.String())
	}
}

func TestPiConnectionReplacementInvalidatesOldChecks(t *testing.T) {
	s := testServer(t)
	fakePiConnection(t, s, "codex", "")
	initial := s.aiConfig()
	initial.API = APIConnection{URL: "https://api.example/v1", Key: "fixture-api-key"}
	if err := s.writeAIConfig(initial); err != nil {
		t.Fatal(err)
	}
	old := initial.piConnections["codex"].pi.AuthPath
	if !capable(initial, "codex", false) {
		t.Fatal("initial capability unavailable")
	}
	connectPiFixture(t, s, "codex")
	replaced := s.aiConfig()
	if replaced.piConnections["codex"].pi.AuthPath == old || capable(replaced, "codex", false) {
		t.Fatal("old account or checks survived replacement")
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("old credential was not removed", err)
	}
	res := request(t, s, "GET", "/api/providers", nil)
	var providers []Provider
	if err := json.Unmarshal(res.Body.Bytes(), &providers); err != nil || !providers[0].Authenticated {
		t.Fatal(res.Code, res.Body.String())
	}
	res = request(t, s, "DELETE", "/api/ai/auth/codex", nil)
	if res.Code != http.StatusNoContent {
		t.Fatal(res.Code, res.Body.String())
	}
	if _, ok := s.piAPIConnection("codex"); ok {
		t.Fatal("credential still active")
	}
	if s.aiConfig().API != initial.API {
		t.Fatal("disconnecting OAuth also removed the API key")
	}
}

func TestRetiredKimiCodeKeyIsNotOffered(t *testing.T) {
	s := testServer(t)
	if err := s.writeAIConfig(AIConfig{Primary: retiredKimiCodeKey}); err != nil {
		t.Fatal(err)
	}
	if config := s.aiConfig(); config.Primary != "" || config.API.URL != "" {
		t.Fatal("retired Kimi Code key remained selected or was migrated")
	}
	providers := request(t, s, "GET", "/api/providers", nil)
	if providers.Code != 200 || strings.Contains(providers.Body.String(), retiredKimiCodeKey) {
		t.Fatal("retired Kimi Code key was listed")
	}
	response := request(t, s, "POST", "/api/ai/auth/"+retiredKimiCodeKey, strings.NewReader(`{"key":"test-secret-key"}`))
	if response.Code != http.StatusNotFound {
		t.Fatal("retired Kimi Code key authorization is still accepted", response.Code)
	}
}

func TestPiBrowserExchangeFailureKeepsExistingConnectionAndSafeDiagnostics(t *testing.T) {
	s := testServer(t)
	fakePiConnection(t, s, "claude", "")
	old, _ := s.piAPIConnection("claude")
	logs, err := diagnostics.New(filepath.Join(s.Store.Root, "logs"), "login-test")
	if err != nil {
		t.Fatal(err)
	}
	s.SetDiagnostics(logs)
	t.Setenv("NEOREAD_PI_FIXTURE", "login-failure")
	response := request(t, s, "POST", "/api/ai/auth/claude", strings.NewReader("{}"))
	if !strings.Contains(response.Body.String(), `"phase":"exchanging"`) || !strings.Contains(response.Body.String(), `"type":"error"`) || strings.Contains(response.Body.String(), `"type":"complete"`) {
		t.Fatal("failed exchange was not reported as a failure", response.Body.String())
	}
	current, ok := s.piAPIConnection("claude")
	if !ok || current.pi.AuthPath != old.pi.AuthPath {
		t.Fatal("failed login replaced the previously working connection")
	}
	files, err := os.ReadDir(logs.Dir)
	if err != nil {
		t.Fatal(err)
	}
	found, foundBody, foundCallback := false, false, false
	for _, file := range files {
		data, err := os.ReadFile(filepath.Join(logs.Dir, file.Name()))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), "fixture-private-code-and-token") || strings.Contains(string(data), "state=fixture") {
			t.Fatal("authorization details leaked into diagnostics")
		}
		for _, line := range strings.Split(string(data), "\n") {
			var event map[string]any
			if json.Unmarshal([]byte(line), &event) == nil && event["event"] == "ai.connection.finish" {
				found = event["phase"] == "exchanging" && event["upstreamStatus"] == float64(400) && event["status"] == "failed" && event["reasonCode"] == "token_exchange_failed"
			}
			if event["event"] == "ai.connection.request" {
				foundBody = event["upstreamErrorBody"] == `  {"error":{"message":"Denied: https://auth.example/?state=raw-body-state","code":"invalid_grant"},"access_token":"raw-body-token"}`+"\n"
			}
			if event["event"] == "ai.connection.callback" {
				foundCallback = event["stage"] == "listen_failed" && event["systemCode"] == "EADDRINUSE" && event["callbackPort"] == float64(1455)
			}
		}
	}
	if !found || !foundBody || !foundCallback {
		t.Fatalf("missing failure, full upstream body or callback diagnostics: %v %v %v", found, foundBody, foundCallback)
	}
}

func TestPiLoginUsesConfiguredProxy(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node runtime is unavailable")
	}
	help, err := exec.Command(node, "--help").Output()
	if err != nil || !strings.Contains(string(help), "--use-env-proxy") {
		t.Skip("Node runtime does not support environment proxies")
	}
	var calls atomic.Int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodConnect {
			if strings.TrimSuffix(r.Host, ":80") != "pi-oauth-fixture.invalid" {
				t.Error("unexpected proxy tunnel destination")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			conn, rw, err := http.NewResponseController(w).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
			_, _ = rw.WriteString("HTTP/1.1 200 Connection Established\r\n\r\n")
			if err := rw.Flush(); err != nil {
				t.Error(err)
				return
			}
			tokenRequest, err := http.ReadRequest(rw.Reader)
			if err != nil || tokenRequest.Method != http.MethodPost || tokenRequest.URL.Path != "/token" {
				t.Error("missing token request in proxy tunnel")
				return
			}
			_ = tokenRequest.Body.Close()
			calls.Add(1)
			_, _ = rw.WriteString("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
			_ = rw.Flush()
			return
		}
		if r.Method != http.MethodPost || r.URL.Host != "pi-oauth-fixture.invalid" || r.URL.Path != "/token" {
			t.Error("unexpected request sent to proxy")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		calls.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer proxy.Close()
	for _, name := range []string{"HTTP_PROXY", "http_proxy"} {
		t.Setenv(name, proxy.URL)
	}
	for _, name := range []string{"NO_PROXY", "no_proxy"} {
		t.Setenv(name, "127.0.0.1,localhost")
	}
	t.Setenv("NODE_USE_ENV_PROXY", "0")
	worker := filepath.Join(t.TempDir(), "login.mjs")
	if err := os.WriteFile(worker, []byte(`
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const lines = createInterface({input: process.stdin});
lines.once("line", async (line) => {
  const { input } = JSON.parse(line);
  const send = (event) => process.stdout.write(JSON.stringify({version: 1, runId: input.runId, ...event}) + "\n");
  send({type: "auth_url", url: "https://auth.openai.com/api/accounts/authorize?state=fixture"});
  try {
    const response = await fetch("http://pi-oauth-fixture.invalid/token", {
      method: "POST", signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error("OAuth exchange failed");
    writeFileSync(input.connection.authPath, "{}");
    send({type: "complete"});
  } catch {
    send({type: "error"});
  } finally {
    lines.close();
    process.stdin.destroy();
  }
});
`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_AGENT", worker)
	s := testServer(t)
	response := request(t, s, "POST", "/api/ai/auth/codex", strings.NewReader("{}"))
	if !strings.Contains(response.Body.String(), `"type":"auth_url"`) {
		t.Fatal("missing OAuth start event")
	}
	if calls.Load() != 1 || !strings.Contains(response.Body.String(), `"type":"complete"`) {
		t.Fatalf("login did not finish through the configured proxy (proxy calls: %d)", calls.Load())
	}
	initial, ok := s.piAPIConnection("codex")
	if !ok {
		t.Fatal("completed login was not activated")
	}

	t.Setenv("no_proxy", "*")
	response = request(t, s, "POST", "/api/ai/auth/codex", strings.NewReader("{}"))
	if calls.Load() != 1 || !strings.Contains(response.Body.String(), `"type":"error"`) {
		t.Fatal("NO_PROXY=* did not disable proxying")
	}
	current, ok := s.piAPIConnection("codex")
	if !ok || current.pi.AuthPath != initial.pi.AuthPath {
		t.Fatal("a failed reconnect replaced the previous credential")
	}
}

func TestPiLoginFailureReturnsFullUpstreamBody(t *testing.T) {
	s := testServer(t)
	fakePiConnection(t, s, "", "login-failure")
	response := request(t, s, "POST", "/api/ai/auth/codex", strings.NewReader("{}"))
	var terminal map[string]any
	for _, line := range strings.Split(response.Body.String(), "\n") {
		var event map[string]any
		if json.Unmarshal([]byte(line), &event) == nil && event["type"] == "error" {
			terminal = event
		}
	}
	expected := `  {"error":{"message":"Denied: https://auth.example/?state=raw-body-state","code":"invalid_grant"},"access_token":"raw-body-token"}` + "\n"
	if terminal["upstreamStatus"] != float64(400) || terminal["upstreamErrorBody"] != expected {
		t.Fatal("login error did not preserve upstream status and full body")
	}
	if strings.Contains(response.Body.String(), "fixture-private-code-and-token") {
		t.Fatal("worker exception text was forwarded")
	}
}

func TestPiLoginForbiddenMessageUsesUpstreamErrorCode(t *testing.T) {
	for _, tt := range []struct {
		name, body, message string
	}{
		{"unsupported region", `{"error":{"code":"unsupported_country_region_territory","message":"Country, region, or territory not supported","param":null,"type":"request_forbidden"}}`, "授权服务拒绝了你的 IP 位置，请检查代理后重试"},
		{"other code", `{"error":{"code":"access_denied","message":"unsupported_country_region_territory"}}`, "授权服务拒绝了请求，请检查账号权限后重试"},
		{"non-JSON body", `upstream rejected unsupported_country_region_territory`, "授权服务拒绝了请求，请检查账号权限后重试"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := testServer(t)
			fakePiConnection(t, s, "", "login-forbidden:"+tt.body)
			response := request(t, s, "POST", "/api/ai/auth/codex", strings.NewReader("{}"))
			var terminal map[string]any
			for _, line := range strings.Split(response.Body.String(), "\n") {
				var event map[string]any
				if json.Unmarshal([]byte(line), &event) == nil && event["type"] == "error" {
					terminal = event
				}
			}
			if terminal["error"] != tt.message || terminal["upstreamStatus"] != float64(403) || terminal["upstreamErrorBody"] != tt.body {
				t.Fatalf("unexpected terminal login error: %v", terminal)
			}
		})
	}
}

func TestPiLoginNetworkFailureDoesNotReturnAnEarlierUpstreamResponse(t *testing.T) {
	s := testServer(t)
	fakePiConnection(t, s, "", "login-network-after-upstream")
	response := request(t, s, "POST", "/api/ai/auth/codex", strings.NewReader("{}"))
	var terminal map[string]any
	for _, line := range strings.Split(response.Body.String(), "\n") {
		var event map[string]any
		if json.Unmarshal([]byte(line), &event) == nil && event["type"] == "error" {
			terminal = event
		}
	}
	if terminal == nil {
		t.Fatal("missing terminal login error")
	}
	if terminal["upstreamStatus"] != nil || terminal["upstreamErrorBody"] != nil {
		t.Fatal("an earlier response survived the failed retry")
	}
}

func TestChatWithFileForwardsCompaction(t *testing.T) {
	for _, collection := range []string{"/api/chat-sessions", "/api/documents/doc/chat-sessions"} {
		t.Run(collection, func(t *testing.T) {
			s := textFixture(t)
			fakePiConnection(t, s, "codex", "check-compact")
			created := request(t, s, "POST", collection, strings.NewReader(`{"provider":"codex"}`))
			var session ChatSession
			if created.Code != 201 || json.Unmarshal(created.Body.Bytes(), &session) != nil {
				t.Fatal(created.Body.String())
			}
			path := collection + "/" + session.ID
			posted := postChatFiles(t, s, path, `{"provider":"codex","prompt":"explain","context":"","compactBeforeSend":true}`, chatUpload{"notes.md", []byte("source")})
			var run ChatRun
			if posted.Code != 202 || json.Unmarshal(posted.Body.Bytes(), &run) != nil {
				t.Fatal(posted.Code, posted.Body.String())
			}
			out := request(t, s, "GET", path+"/runs/"+run.ID+"/events", nil)
			if !strings.Contains(out.Body.String(), "compact-requested") || !strings.Contains(out.Body.String(), "event: done") {
				t.Fatal(out.Body.String())
			}
		})
	}
}

func TestSessionlessChatForwardsCompaction(t *testing.T) {
	s := textFixture(t)
	fakePiConnection(t, s, "codex", "check-compact")
	out := request(t, s, "POST", "/api/documents/doc/chat", strings.NewReader(`{"provider":"codex","prompt":"explain","context":"","compactBeforeSend":true}`))
	if !strings.Contains(out.Body.String(), "compact-requested") || !strings.Contains(out.Body.String(), "event: done") {
		t.Fatal(out.Body.String())
	}
}
