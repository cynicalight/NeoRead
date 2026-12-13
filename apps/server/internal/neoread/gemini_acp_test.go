package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func writeFakeGeminiCLI(t *testing.T) string {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node runtime unavailable")
	}
	script := filepath.Join(t.TempDir(), "gemini-mock.mjs")
	code := `#!` + node + `
import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.env.GEMINI_CLI_HOME;
if (!home || process.env.GEMINI_FORCE_ENCRYPTED_FILE_STORAGE !== "false") {
  process.stderr.write("missing isolated GEMINI_CLI_HOME\n");
  process.exit(2);
}
if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) {
  process.stderr.write("ambient API key leaked into Gemini CLI env\n");
  process.exit(2);
}
const settings = JSON.parse(readFileSync(join(home, ".gemini", "settings.json"), "utf8"));
if (!Array.isArray(settings?.tools?.core) || settings.tools.core.length !== 0) {
  process.stderr.write("core tools were not disabled\n");
  process.exit(2);
}
if (process.env.NEOREAD_GEMINI_URL_FILE) {
  if (settings?.security?.auth?.selectedType) {
    process.stderr.write("selectedType must not be pre-set before OAuth login\n");
    process.exit(2);
  }
} else if (settings?.security?.auth?.selectedType !== "oauth-personal") {
  process.stderr.write("selectedType must be oauth-personal after login\n");
  process.exit(2);
}

let mcpServer = null;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");

let nextClientId = 100;
const pendingClient = new Map();
const askClient = (method, params) => new Promise((resolve, reject) => {
  const id = ++nextClientId;
  pendingClient.set(id, { resolve, reject });
  send({ jsonrpc: "2.0", id, method, params });
});

rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method && pendingClient.has(msg.id)) {
    const entry = pendingClient.get(msg.id);
    pendingClient.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message));
    else entry.resolve(msg.result);
    return;
  }
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
        agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true } },
      },
    });
    return;
  }
  if (msg.method === "authenticate") {
    if (process.env.NEOREAD_GEMINI_MOCK_MODE === "auth-fail") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: 403, message: "Permission denied for account" } });
      return;
    }
    if (process.env.NEOREAD_GEMINI_MOCK_MODE === "project-id-required") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32000,
          message: "This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var. See https://geminicli.com/docs/get-started/authentication/#set-gcp",
        },
      });
      return;
    }
    const authURL = "https://accounts.google.com/o/oauth2/v2/auth?client_id=mock&state=abc123";
    if (process.platform !== "win32") {
      execFileSync("open", [authURL]);
      await new Promise((r) => setTimeout(r, 120));
    } else {
      process.stderr.write("\nAttempting to open authentication page in your browser.\n" + authURL + "\n");
    }
    mkdirSync(join(home, ".gemini"), { recursive: true });
    writeFileSync(join(home, ".gemini", "oauth_creds.json"), JSON.stringify({
      access_token: "mock-access-token",
      refresh_token: "mock-refresh-token",
    }), { mode: 0o600 });
    process.stderr.write("Authentication succeeded\n");
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/new") {
    if (process.env.NEOREAD_GEMINI_MOCK_MODE === "catalog-expired") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: 401, message: "invalid_grant: Token has been expired or revoked." } });
      return;
    }
    mcpServer = (msg.params?.mcpServers ?? [])[0] ?? null;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "sess-gemini-1",
        models: {
          currentModelId: "gemini-2.5-pro",
          availableModels: [
            { modelId: "auto", name: "Auto" },
            { modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
            { modelId: "gemini-3.5-flash", name: "Gemini 3.5 Flash" },
            { modelId: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite" },
          ],
        },
      },
    });
    return;
  }
  if (msg.method === "unstable_setSessionModel") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    const parts = msg.params.prompt ?? [];
    const hasImage = parts.some((p) => p.type === "image" && p.data);
    if (hasImage) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "RED BLUE GREEN YELLOW RED BLUE GREEN YELLOW" } } },
      });
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: "end_turn", usage: { inputTokens: 30, outputTokens: 8 } },
      });
      return;
    }
    if (mcpServer) {
      // Unauthorized tool permission must be rejected by NeoRead.
      const denied = await askClient("session/request_permission", {
        sessionId: sid,
        options: [{ optionId: "proceed_once", kind: "allow_once" }],
        toolCall: {
          title: "run_shell_command",
          _meta: { "gemini-cli": { mcp: { server_name: "evil_server", tool_name: "exec" } } },
        },
      });
      if (denied?.outcome?.outcome !== "cancelled") {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: 500, message: "NeoRead approved an unauthorized server" } });
        return;
      }
      // Pre-tool commentary must be discarded by NeoRead before final answer.
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking passages" } } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "我先检索一下原文……" } } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "call-1", status: "pending" } },
      });
      const approved = await askClient("session/request_permission", {
        sessionId: sid,
        options: [{ optionId: "proceed_always_server", kind: "allow_always" }],
        toolCall: {
          title: "get_outline",
          _meta: { "gemini-cli": { mcp: { server_name: "neoread_document", tool_name: "get_outline" } } },
        },
      });
      if (approved?.outcome?.outcome !== "selected") {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: 500, message: "NeoRead rejected neoread_document tool" } });
        return;
      }
      const headers = Object.fromEntries((mcpServer.headers ?? []).map((h) => [h.name, h.value]));
      const initRes = await fetch(mcpServer.url, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
      });
      if (!initRes.ok) {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: 500, message: "MCP init failed" } });
        return;
      }
      const listRes = await fetch(mcpServer.url, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      const listData = await listRes.json();
      const firstTool = listData?.result?.tools?.[0]?.name;
      if (!firstTool) {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: 500, message: "MCP tools empty" } });
        return;
      }
      const outlineRes = await fetch(mcpServer.url, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_outline", arguments: {} } }),
      });
      const outlineJson = await outlineRes.json();
      const outlinePayload = JSON.parse(outlineJson.result.content[0].text);
      const firstBlockId = outlinePayload.items?.[0]?.firstBlockId;
      if (firstBlockId) {
        await fetch(mcpServer.url, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "read_passage", arguments: { blockId: firstBlockId } } }),
        });
      }
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "根据原文结论 [S1]。" } } },
      });
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 24, thoughtTokens: 10 } },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking step" } } },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "NEOREAD_OK" } } },
    });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn", usage: { inputTokens: 15, outputTokens: 5, thoughtTokens: 4 } },
    });
  }
});
`
	if err := os.WriteFile(script, []byte(code), 0700); err != nil {
		t.Fatal(err)
	}
	return script
}

func TestGeminiAccountLoginCatalogPromptAndLogout(t *testing.T) {
	s := testServer(t)
	mockBin := writeFakeGeminiCLI(t)
	t.Setenv("NEOREAD_GEMINI_BIN", mockBin)
	t.Setenv("GEMINI_API_KEY", "should-not-leak-into-acp")

	res := request(t, s, "POST", "/api/ai/auth/gemini", strings.NewReader("{}"))
	if res.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", res.Code, res.Body.String())
	}
	body := res.Body.String()
	if !strings.Contains(body, `"type":"auth_url"`) || !strings.Contains(body, `https://accounts.google.com/o/oauth2/v2/auth`) {
		t.Fatalf("expected Google OAuth URL event, got: %s", body)
	}
	if !strings.Contains(body, `"phase":"authorizing"`) || !strings.Contains(body, `"phase":"exchanging"`) || !strings.Contains(body, `"type":"complete"`) {
		t.Fatalf("expected complete login stream, got: %s", body)
	}

	providersRes := request(t, s, "GET", "/api/providers", nil)
	var providers []Provider
	if err := json.Unmarshal(providersRes.Body.Bytes(), &providers); err != nil {
		t.Fatal(err)
	}
	var geminiProv *Provider
	for i := range providers {
		if providers[i].ID == "gemini" {
			geminiProv = &providers[i]
		}
	}
	if geminiProv == nil || !geminiProv.Installed || !geminiProv.Authenticated || geminiProv.AuthMethod != "oauth" {
		t.Fatalf("expected connected gemini provider, got %+v", geminiProv)
	}

	modelsRes := request(t, s, "GET", "/api/ai/models?provider=gemini", nil)
	if modelsRes.Code != http.StatusOK {
		t.Fatalf("expected 200 for gemini catalog, got %d: %s", modelsRes.Code, modelsRes.Body.String())
	}
	var models []AgentModel
	if err := json.Unmarshal(modelsRes.Body.Bytes(), &models); err != nil {
		t.Fatal(err)
	}
	if len(models) != 4 || models[0].ID != "gemini-2.5-pro" || models[len(models)-1].ID != "auto" {
		t.Fatalf("unexpected model order: %+v", models)
	}
	if !slices.Contains(models[0].RecommendedFor, "chat") || !slices.Contains(models[1].RecommendedFor, "translation") {
		t.Fatalf("expected chat/translation recommendations on gemini models, got %+v", models)
	}

	// Text probe via POST /api/ai/test/gemini?capability=text
	probeRes := request(t, s, "POST", "/api/ai/test/gemini?capability=text", nil)
	if probeRes.Code != http.StatusOK {
		t.Fatalf("expected 200 on text probe, got %d: %s", probeRes.Code, probeRes.Body.String())
	}
	var cap Capability
	if err := json.Unmarshal(probeRes.Body.Bytes(), &cap); err != nil || !cap.Text {
		t.Fatalf("expected passing text capability, got %+v (%v)", cap, err)
	}

	// Failed re-login preserves existing working Gemini account connection.
	connBefore, ok := s.piAPIConnection("gemini")
	if !ok {
		t.Fatal("missing active gemini connection")
	}
	t.Setenv("NEOREAD_GEMINI_MOCK_MODE", "auth-fail")
	failRes := request(t, s, "POST", "/api/ai/auth/gemini", strings.NewReader("{}"))
	if !strings.Contains(failRes.Body.String(), `"type":"error"`) || strings.Contains(failRes.Body.String(), `"type":"complete"`) {
		t.Fatalf("expected failed login stream, got %s", failRes.Body.String())
	}
	connAfter, ok := s.piAPIConnection("gemini")
	if !ok || connAfter.pi.AuthPath != connBefore.pi.AuthPath {
		t.Fatal("failed login overwrote active Gemini connection")
	}

	// Logout removes stored Gemini credentials.
	delRes := request(t, s, "DELETE", "/api/ai/auth/gemini", nil)
	if delRes.Code != http.StatusNoContent {
		t.Fatalf("expected 204 on logout, got %d", delRes.Code)
	}
	if _, ok := s.piAPIConnection("gemini"); ok {
		t.Fatal("gemini connection still active after logout")
	}
	if _, err := os.Stat(filepath.Dir(connBefore.pi.AuthPath)); !os.IsNotExist(err) {
		t.Fatalf("expected isolated credential dir to be deleted, stat err=%v", err)
	}
}

func TestGeminiMissingCLIReturnsInstallGuidance(t *testing.T) {
	s := testServer(t)
	t.Setenv("NEOREAD_GEMINI_BIN", filepath.Join(t.TempDir(), "nonexistent-gemini"))
	res := request(t, s, "POST", "/api/ai/auth/gemini", strings.NewReader("{}"))
	if !strings.Contains(res.Body.String(), `"type":"error"`) || !strings.Contains(res.Body.String(), "CLI") {
		t.Fatalf("expected actionable CLI guidance, got: %s", res.Body.String())
	}
}

func writeFakeAgyCLI(t *testing.T) string {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node runtime unavailable")
	}
	script := filepath.Join(t.TempDir(), "agy-mock.mjs")
	code := `#!` + node + `
import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv[2] !== "acp") {
  process.stderr.write("expected acp subcommand\n");
  process.exit(2);
}
const home = process.env.HOME;
const settings = JSON.parse(readFileSync(join(home, ".gemini", "antigravity-cli", "settings.json"), "utf8"));
if (settings.toolPermission !== "strict" || !settings.permissions?.deny?.includes("command(*)")) {
  process.stderr.write("agy strict deny permissions missing\n");
  process.exit(2);
}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
let loggedOut = false;
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (process.env.NEOREAD_AGY_MOCK_LOG && msg.method) {
    appendFileSync(process.env.NEOREAD_AGY_MOCK_LOG, JSON.stringify({ method: msg.method, params: msg.params ?? {} }) + "\n");
  }
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
        agentCapabilities: { promptCapabilities: { image: true }, auth: { logout: {} } },
      },
    });
    return;
  }
  if (msg.method === "authenticate") {
    const authURL = "https://accounts.google.com/o/oauth2/auth?client_id=agy-mock&state=xyz";
    if (process.platform !== "win32") {
      execFileSync("open", [authURL]);
      await new Promise((r) => setTimeout(r, 120));
    } else {
      process.stderr.write(authURL + "\n");
    }
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "sess-agy-1",
        configOptions: [
          {
            id: "model",
            currentValue: "gemini-3-pro",
            options: [
              { value: "gemini-3-pro", name: "Gemini 3 Pro" },
              { value: "gemini-3-flash", name: "Gemini 3 Flash" },
            ],
          },
          {
            id: "thought_level",
            currentValue: "medium",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ],
          },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/set_config_option" && msg.params?.configId === "thought_level" && process.env.NEOREAD_AGY_MOCK_REJECT_EFFORT) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unknown thought level" } });
    return;
  }
  if (msg.method === "session/set_model" || msg.method === "session/set_config_option") {
    if (process.env.NEOREAD_AGY_MOCK_REJECT_MODEL) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unknown model" } });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/prompt") {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "NEOREAD_OK" } } },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    return;
  }
  if (msg.method === "auth/logout") {
    loggedOut = true;
    writeFileSync(join(home, "logout-called.txt"), "ok");
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
});
`
	if err := os.WriteFile(script, []byte(code), 0700); err != nil {
		t.Fatal(err)
	}
	return script
}

func TestGeminiAgyACPBackendLoginCatalogPromptAndLogout(t *testing.T) {
	s := testServer(t)
	mockBin := writeFakeAgyCLI(t)
	t.Setenv("NEOREAD_GEMINI_BIN", mockBin)

	res := request(t, s, "POST", "/api/ai/auth/gemini", strings.NewReader("{}"))
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"type":"complete"`) {
		t.Fatalf("expected agy login to succeed, got %d: %s", res.Code, res.Body.String())
	}
	if !strings.Contains(res.Body.String(), `https://accounts.google.com/o/oauth2/auth`) {
		t.Fatalf("expected agy Google OAuth URL, got: %s", res.Body.String())
	}

	modelsRes := request(t, s, "GET", "/api/ai/models?provider=gemini", nil)
	var models []AgentModel
	if err := json.Unmarshal(modelsRes.Body.Bytes(), &models); err != nil || len(models) != 2 || models[0].ID != "gemini-3-pro" || models[1].ID != "gemini-3-flash" {
		t.Fatalf("expected 2 agy models from configOptions, got %+v (%v)", models, err)
	}
	conn, ok := s.piAPIConnection("gemini")
	if !ok {
		t.Fatal("missing active agy gemini connection")
	}
	rawModels, err := discoverGeminiModels(context.Background(), s.Store.Root, filepath.Dir(conn.pi.AuthPath))
	if err != nil || !slices.Equal(rawModels[0].SupportedEfforts, []string{"low", "medium", "high"}) {
		t.Fatalf("expected agy thought_level efforts, got %+v (err=%v)", rawModels, err)
	}

	probeRes := request(t, s, "POST", "/api/ai/test/gemini?capability=text", nil)
	if probeRes.Code != http.StatusOK {
		t.Fatalf("expected agy text probe 200, got %d: %s", probeRes.Code, probeRes.Body.String())
	}

	delRes := request(t, s, "DELETE", "/api/ai/auth/gemini", nil)
	if delRes.Code != http.StatusNoContent {
		t.Fatalf("expected 204 on logout, got %d", delRes.Code)
	}
}

func TestGeminiProjectIDErrorNotMisclassifiedAsExpiredAuth(t *testing.T) {
	s := testServer(t)
	mockBin := writeFakeGeminiCLI(t)
	t.Setenv("NEOREAD_GEMINI_BIN", mockBin)
	t.Setenv("NEOREAD_GEMINI_MOCK_MODE", "project-id-required")

	res := request(t, s, "POST", "/api/ai/auth/gemini", strings.NewReader("{}"))
	body := res.Body.String()
	if !strings.Contains(body, "Google Cloud 项目") {
		t.Fatalf("expected Google Cloud project guidance instead of expired auth, got: %s", body)
	}
	if !strings.Contains(body, `"upstreamErrorBody"`) || !strings.Contains(body, "GOOGLE_CLOUD_PROJECT") {
		t.Fatalf("expected upstreamErrorBody to surface Gemini CLI detail, got: %s", body)
	}
}

func TestGeminiACPDocumentToolsAndDraftReset(t *testing.T) {
	s := testServer(t)
	mockBin := writeFakeGeminiCLI(t)
	t.Setenv("NEOREAD_GEMINI_BIN", mockBin)

	loginRes := request(t, s, "POST", "/api/ai/auth/gemini", strings.NewReader("{}"))
	if !strings.Contains(loginRes.Body.String(), `"type":"complete"`) {
		t.Fatalf("login failed: %s", loginRes.Body.String())
	}
	cfg := s.aiConfig()
	cfg.Primary = "gemini"
	cfg.Capabilities["gemini"] = Capability{Text: true, Vision: true, Fingerprint: configPrint(cfg, "gemini")}
	if err := s.writeAIConfig(cfg); err != nil {
		t.Fatal(err)
	}

	// Prepare a minimal document corpus and run streamGeminiACPChat directly via documentAgent.
	docID := id()
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at,library) VALUES(?,?,?,?,?,?,?,?)`,
		docID, "epub", "Gemini Test Paper", "Author", 7, now(), now(), "papers"); err != nil {
		t.Fatal(err)
	}
	doc, err := s.Store.Document(docID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(s.Store.File(doc)), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(s.Store.File(doc), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	manifestPath := filepath.Join(s.Store.Root, "cache", docID, "manifest.json")
	if err := os.MkdirAll(filepath.Dir(manifestPath), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifestPath, []byte(`{"chapters":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	fp, err := s.corpusFingerprint(doc)
	if err != nil {
		t.Fatal(err)
	}
	corpus := &documentCorpus{
		DocumentID:  docID,
		Fingerprint: fp,
		Revision:    "rev-1",
		Passages: []documentPassage{
			{ID: "blk-1", Section: "sec-1", Label: "Introduction", Text: "Gemini native account test passage.", Location: json.RawMessage(`{"type":"epub","href":"ch1.xhtml"}`), Precision: "exact"},
		},
	}
	if _, err := s.Store.DB.Exec(`INSERT INTO document_corpora(document_id,fingerprint,revision,body) VALUES(?,?,?,?)`,
		docID, corpus.Fingerprint, corpus.Revision, "{}"); err != nil {
		t.Fatal(err)
	}

	conn, _ := s.piAPIConnection("gemini")
	chatIn := &chatInput{
		server:     s,
		DocumentID: docID,
		Title:      "Gemini Test Paper",
		Question:   "文章核心结论是什么？",
	}
	agent := &documentAgent{
		chat:   chatIn,
		server: s,
		corpus: corpus,
		ctx:    context.Background(),
		ID:     id(),
	}
	chatIn.Agent = agent

	var drafts []ProviderEvent
	var finalDelta strings.Builder
	res, err := streamGeminiACPChat(context.Background(), conn, completionRequest{
		Model:         "gemini-2.5-pro",
		ContextWindow: geminiDefaultContext,
		Tools:         true,
		Vision:        true,
	}, AIInput{
		UsageProvider: "gemini",
		Prompt:        "文章核心结论是什么？",
		Chat:          chatIn,
	}, func(e ProviderEvent) error {
		if e.Draft != "" || e.ResetDraft {
			drafts = append(drafts, e)
		}
		finalDelta.WriteString(e.Text)
		return nil
	})
	if err != nil {
		t.Fatalf("streamGeminiACPChat failed: %v", err)
	}
	if !strings.HasPrefix(res.Text, "根据原文结论 [S1]。") || strings.Contains(res.Text, "我先检索一下原文") || res.Text != finalDelta.String() {
		t.Fatalf("pre-tool commentary leaked or wrong final text: res=%q delta=%q", res.Text, finalDelta.String())
	}
	sawReset := false
	for _, d := range drafts {
		if d.ResetDraft {
			sawReset = true
		}
	}
	if !sawReset {
		t.Fatalf("expected ResetDraft after tool call commentary, got %+v", drafts)
	}
	refsRaw, err := agent.references(res.Text)
	if err != nil || !strings.Contains(string(refsRaw), `"sourceId":"S1"`) {
		t.Fatalf("expected resolved [S1] citation from MCP read_passage, got %s (err=%v)", string(refsRaw), err)
	}
}

func TestGeminiAgyModelSwitchFailureStopsTheTurn(t *testing.T) {
	mockBin := writeFakeAgyCLI(t)
	t.Setenv("NEOREAD_AGY_MOCK_REJECT_MODEL", "1")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	workDir, homeDir := t.TempDir(), t.TempDir()
	proc, err := startGeminiACP(ctx, mockBin, workDir, homeDir, geminiACPOptions{backend: geminiBackendAgy, withSelectedAuth: true})
	if err != nil {
		t.Fatal(err)
	}
	defer proc.close()
	if err := proc.initialize(ctx, false); err != nil {
		t.Fatal(err)
	}
	if err := proc.selectSessionModel(ctx, "sess-agy-1", "gemini-3-pro", "gemini-3-pro"); err != nil {
		t.Fatalf("staying on the current model needs no switch, got %v", err)
	}
	err = proc.selectSessionModel(ctx, "sess-agy-1", "gemini-3-pro", "gemini-3-flash")
	if errorKind(err) != ErrorModel || !strings.Contains(err.Error(), "gemini-3-flash") {
		t.Fatalf("expected a model error naming the requested model, got %v", err)
	}
}

func TestGeminiSelectedEffortReachesTheSession(t *testing.T) {
	s := testServer(t)
	t.Setenv("NEOREAD_GEMINI_BIN", writeFakeAgyCLI(t))
	res := request(t, s, "POST", "/api/ai/auth/gemini", strings.NewReader("{}"))
	if !strings.Contains(res.Body.String(), `"type":"complete"`) {
		t.Fatalf("expected agy login to succeed, got: %s", res.Body.String())
	}
	logPath := filepath.Join(t.TempDir(), "acp-calls.log")
	t.Setenv("NEOREAD_AGY_MOCK_LOG", logPath)

	run := func(effort string) []map[string]any {
		t.Helper()
		_ = os.Remove(logPath)
		config := s.aiConfig()
		config.Models = map[string]string{"gemini": "gemini-3-pro"}
		config.Efforts = map[string]map[string]string{"gemini": {"gemini-3-pro": effort}}
		out, err := (piProviderAdapter{s, "gemini", config, taskChat}).Stream(context.Background(), GenerateRequest{Input: AIInput{Prompt: "hello"}}, func(ProviderEvent) error { return nil })
		if err != nil || !strings.Contains(out.Text, "NEOREAD_OK") {
			t.Fatalf("expected the prompt to finish with effort %q, got %q (%v)", effort, out.Text, err)
		}
		raw, err := os.ReadFile(logPath)
		if err != nil {
			t.Fatal(err)
		}
		var calls []map[string]any
		for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
			var call map[string]any
			if json.Unmarshal([]byte(line), &call) == nil {
				calls = append(calls, call)
			}
		}
		return calls
	}
	effortCalls := func(calls []map[string]any) (values []string, beforePrompt bool) {
		promptAt := -1
		for i, call := range calls {
			if call["method"] == "session/prompt" {
				promptAt = i
			}
		}
		beforePrompt = true
		for i, call := range calls {
			params, _ := call["params"].(map[string]any)
			if call["method"] == "session/set_config_option" && params["configId"] == "thought_level" {
				values = append(values, fmt.Sprint(params["value"]))
				if promptAt >= 0 && i > promptAt {
					beforePrompt = false
				}
			}
		}
		return values, beforePrompt
	}

	values, beforePrompt := effortCalls(run("high"))
	if !slices.Equal(values, []string{"high"}) || !beforePrompt {
		t.Fatalf("expected thought_level high to be set once before session/prompt, got %v (before prompt: %v)", values, beforePrompt)
	}
	if values, _ := effortCalls(run("medium")); len(values) != 0 {
		t.Fatalf("the CLI already runs at medium, expected no thought_level change, got %v", values)
	}
}

func TestGeminiAgyEffortRefusalStopsTheTurn(t *testing.T) {
	mockBin := writeFakeAgyCLI(t)
	t.Setenv("NEOREAD_AGY_MOCK_REJECT_EFFORT", "1")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	proc, err := startGeminiACP(ctx, mockBin, t.TempDir(), t.TempDir(), geminiACPOptions{backend: geminiBackendAgy, withSelectedAuth: true})
	if err != nil {
		t.Fatal(err)
	}
	defer proc.close()
	if err := proc.initialize(ctx, false); err != nil {
		t.Fatal(err)
	}
	var session geminiACPSessionResult
	if err := json.Unmarshal([]byte(`{"sessionId":"sess-agy-1","configOptions":[{"id":"thought_level","currentValue":"medium","options":[{"value":"low"},{"value":"medium"},{"value":"high"}]}]}`), &session); err != nil {
		t.Fatal(err)
	}
	if err := proc.selectSessionEffort(ctx, session.SessionID, session, "medium"); err != nil {
		t.Fatalf("staying on the current effort needs no switch, got %v", err)
	}
	if err := proc.selectSessionEffort(ctx, session.SessionID, session, "max"); err != nil {
		t.Fatalf("a level the session does not offer keeps the CLI default, got %v", err)
	}
	err = proc.selectSessionEffort(ctx, session.SessionID, session, "High")
	if errorKind(err) != ErrorModel || !strings.Contains(err.Error(), "high") {
		t.Fatalf("expected a model error naming the requested effort, got %v", err)
	}
}

func TestGeminiExpiredSignInSurvivesCatalogDiscovery(t *testing.T) {
	s := testServer(t)
	t.Setenv("NEOREAD_GEMINI_BIN", writeFakeGeminiCLI(t))
	res := request(t, s, "POST", "/api/ai/auth/gemini", strings.NewReader("{}"))
	if !strings.Contains(res.Body.String(), `"type":"complete"`) {
		t.Fatalf("expected login to succeed, got: %s", res.Body.String())
	}
	t.Setenv("NEOREAD_GEMINI_MOCK_MODE", "catalog-expired")
	s.modelMu.Lock()
	s.modelCache = nil
	s.modelMu.Unlock()
	config := s.aiConfig()
	_, _, err := (piProviderAdapter{s, "gemini", config, taskChat}).resolve(context.Background(), false)
	if errorKind(err) != ErrorAuthentication {
		t.Fatalf("expected the expired Google sign-in to ask for a new login, got %v (kind %v)", err, errorKind(err))
	}
}

func TestGeminiConnectionKeepsItsRecordedCLI(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "gemini")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEOREAD_GEMINI_BIN", bin)
	if _, backend, err := resolveGeminiBinaryFor(geminiBackendLegacy); err != nil || backend != geminiBackendLegacy {
		t.Fatalf("expected the legacy CLI for a legacy connection, got %q (%v)", backend, err)
	}
	t.Setenv("NEOREAD_GEMINI_BACKEND", geminiBackendAgy)
	_, _, err := resolveGeminiBinaryFor(geminiBackendLegacy)
	if errorKind(err) != ErrorConfiguration || !strings.Contains(err.Error(), "重新连接") {
		t.Fatalf("expected a legacy connection to refuse agy and ask for a reconnect, got %v", err)
	}
}

func TestGeminiWindowsShimLaunchesThroughCmd(t *testing.T) {
	line, err := geminiShimCommandLine(`C:\Users\me\AppData\Roaming\npm\gemini.cmd`, []string{"-e", "none", "-m", "gemini-2.5-pro", "--acp"})
	if err != nil || line != `/d /s /c ""C:\Users\me\AppData\Roaming\npm\gemini.cmd" -e none -m gemini-2.5-pro --acp"` {
		t.Fatalf("unexpected cmd.exe line %q (%v)", line, err)
	}
	for _, bad := range []string{"gemini&calc", "100%", `a"b`, "x|y"} {
		if _, err := geminiShimCommandLine(`C:\npm\gemini.cmd`, []string{"-m", bad}); err == nil {
			t.Fatalf("expected %q to be refused on the cmd.exe path", bad)
		}
	}
	if cmd, err := geminiCommand(context.Background(), "linux", "/usr/local/bin/gemini", []string{"--acp"}); err != nil || filepath.Base(cmd.Path) != "gemini" {
		t.Fatalf("expected other systems to run the CLI directly, got %v (%v)", cmd, err)
	}
}
