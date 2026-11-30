package neoread

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image/color"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func fakeAntigravity(t *testing.T, mode string) string {
	t.Helper()
	dir := t.TempDir()
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	name := "agy"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	target := filepath.Join(dir, name)
	if runtime.GOOS == "windows" || os.Link(binary, target) != nil {
		data, err := os.ReadFile(binary)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(target, data, 0700); err != nil {
			t.Fatal(err)
		}
	}
	ack := filepath.Join(dir, "received")
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("NEOREAD_AGY_TEST_MODE", mode)
	t.Setenv("NEOREAD_AGY_TEST_ACK", ack)
	return ack
}

func runAntigravityTestProcess(mode string) {
	enc := json.NewEncoder(os.Stdout)
	send := func(v any) { _ = enc.Encode(v) }
	gate := func() {
		if mode != "gated" {
			return
		}
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			if _, err := os.Stat(os.Getenv("NEOREAD_AGY_TEST_ACK")); err == nil {
				return
			}
			time.Sleep(time.Millisecond)
		}
		os.Exit(12)
	}
	profile, err := os.ReadFile(filepath.Join(".agents", "agents", "neoread-reader", "agent.md"))
	args := strings.Join(os.Args[1:], " ")
	if err != nil || !strings.Contains(string(profile), "tools: []") ||
		!strings.Contains(args, "acp --agent neoread-reader --sandbox --include-default-customizations=false") {
		os.Exit(20)
	}
	model := "gemini-flash"
	config := func() []any {
		return []any{
			map[string]any{"id": "model-choice", "category": "model", "currentValue": model, "options": []any{
				map[string]string{"value": "gemini-flash", "name": "Gemini Flash"},
				map[string]string{"value": "gemini-pro", "name": "Gemini Pro"},
			}},
			map[string]any{"id": "reasoning-choice", "category": "thought_level", "currentValue": "high", "options": []any{
				map[string]string{"value": "high"}, map[string]string{"value": "extra"},
			}},
		}
	}
	dec := json.NewDecoder(os.Stdin)
	selectedEffort := ""
	for {
		var req struct {
			ID     int    `json:"id"`
			Method string `json:"method"`
			Params struct {
				CWD        string `json:"cwd"`
				ConfigID   string `json:"configId"`
				Value      string `json:"value"`
				SessionID  string `json:"sessionId"`
				MCPServers []any  `json:"mcpServers"`
				Prompt     []struct {
					Type, Text, Data, MimeType string
				} `json:"prompt"`
			} `json:"params"`
		}
		if dec.Decode(&req) != nil {
			return
		}
		respond := func(value any) {
			send(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": value})
		}
		update := func(session, kind, text string) {
			send(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{
				"sessionId": session, "update": map[string]any{
					"sessionUpdate": kind, "content": map[string]string{"type": "text", "text": text},
				},
			}})
		}
		switch req.Method {
		case "initialize":
			respond(map[string]any{"protocolVersion": 1, "agentCapabilities": map[string]any{
				"promptCapabilities": map[string]bool{"image": true},
			}})
		case "session/new":
			if req.Params.CWD == "" || req.Params.MCPServers == nil || len(req.Params.MCPServers) != 0 {
				os.Exit(21)
			}
			if mode == "auth" {
				send(map[string]any{"jsonrpc": "2.0", "id": req.ID, "error": map[string]any{"code": -32000, "message": "Authentication required"}})
				return
			}
			respond(map[string]any{"sessionId": "reader", "configOptions": config()})
		case "session/set_config_option":
			switch req.Params.ConfigID {
			case "model-choice":
				model = req.Params.Value
			case "reasoning-choice":
				selectedEffort = req.Params.Value
			default:
				os.Exit(22)
			}
			respond(map[string]any{"configOptions": config()})
		case "session/prompt":
			if req.Params.SessionID != "reader" || len(req.Params.Prompt) == 0 {
				os.Exit(23)
			}
			if mode == "license" {
				update("reader", "agent_message_chunk", "\n⚠ You do not have a valid license of this product. Please contact your administrator to request a license. If you are not an enterprise user and believe you are receiving this message as an error, please try using the latest version and logging in again. (#3501)\n")
				respond(map[string]string{"stopReason": "end_turn"})
				return
			}
			if mode == "ok" && strings.Contains(req.Params.Prompt[0].Text, textProbeToken) {
				update("reader", "agent_message_chunk", textProbeToken)
				respond(map[string]string{"stopReason": "end_turn"})
				continue
			}
			if mode == "ok" && req.Params.Prompt[0].Text == visionPrompt {
				if len(req.Params.Prompt) != 2 {
					os.Exit(24)
				}
				data, _ := base64.StdEncoding.DecodeString(req.Params.Prompt[1].Data)
				image, err := png.Decode(bytes.NewReader(data))
				if err != nil {
					os.Exit(24)
				}
				palette := map[color.RGBA]string{
					{R: 230, G: 30, B: 30, A: 255}:  "RED",
					{R: 25, G: 70, B: 235, A: 255}:  "BLUE",
					{R: 30, G: 175, B: 65, A: 255}:  "GREEN",
					{R: 245, G: 210, B: 20, A: 255}: "YELLOW",
				}
				var colors []string
				for x := 50; x < 800; x += 100 {
					colors = append(colors, palette[color.RGBAModel.Convert(image.At(x, 70)).(color.RGBA)])
				}
				update("reader", "agent_message_chunk", strings.Join(colors, " "))
				respond(map[string]string{"stopReason": "end_turn"})
				continue
			}
			if mode == "gated" && req.Params.Prompt[0].Text == "Read this image" {
				if model != "gemini-pro" || selectedEffort != "extra" || len(req.Params.Prompt) != 2 {
					os.Exit(24)
				}
				img := req.Params.Prompt[1]
				if img.Type != "image" || img.MimeType != "image/png" || img.Data != "AQID" {
					os.Exit(25)
				}
				send(map[string]any{"jsonrpc": "2.0", "id": "permission", "method": "session/request_permission"})
				var permission struct {
					ID     string `json:"id"`
					Result struct {
						Outcome map[string]string `json:"outcome"`
					} `json:"result"`
				}
				if dec.Decode(&permission) != nil || permission.ID != "permission" ||
					permission.Result.Outcome["outcome"] != "cancelled" {
					os.Exit(27)
				}
				send(map[string]any{"jsonrpc": "2.0", "id": "read", "method": "fs/read_text_file"})
				var refused struct {
					ID    string `json:"id"`
					Error struct {
						Code int `json:"code"`
					} `json:"error"`
				}
				if dec.Decode(&refused) != nil || refused.ID != "read" || refused.Error.Code != -32601 {
					os.Exit(28)
				}
			}
			update("different-session", "agent_message_chunk", "STALE")
			update("reader", "agent_message_chunk", "你好")
			if mode == "cancel" {
				var cancel struct {
					Method string
					Params map[string]string
				}
				if dec.Decode(&cancel) != nil || cancel.Method != "session/cancel" || cancel.Params["sessionId"] != "reader" {
					os.Exit(26)
				}
				_ = os.WriteFile(os.Getenv("NEOREAD_AGY_TEST_ACK"), []byte("cancelled"), 0600)
				respond(map[string]string{"stopReason": "cancelled"})
				return
			}
			gate()
			if mode == "truncated" || mode == "fail-after" {
				return
			}
			if mode == "tool" {
				update("reader", "tool_call", "")
			}
			update("reader", "agent_message_chunk", "，世界")
			respond(map[string]string{"stopReason": "end_turn"})
		}
	}
}

func TestAntigravityDetectionAndModels(t *testing.T) {
	fakeAntigravity(t, "ok")
	s := testServer(t)
	for _, query := range []string{"", "?auth=skip"} {
		w := request(t, s, http.MethodGet, "/api/providers"+query, nil)
		var providers []Provider
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &providers) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		found := false
		for _, p := range providers {
			found = found || p.ID == antigravityProvider && p.Installed && !p.Authenticated
		}
		if !found {
			t.Fatal(providers)
		}
	}
	w := request(t, s, http.MethodGet, "/api/ai/models?provider=antigravity", nil)
	var models []AgentModel
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &models) != nil ||
		len(models) != 2 || models[0].ID != "gemini-flash" || !models[0].Default {
		t.Fatal(w.Code, w.Body.String())
	}
	w = request(t, s, http.MethodPut, "/api/ai/config", strings.NewReader(`{"primary":"antigravity"}`))
	if w.Code != http.StatusOK || s.aiConfig().Primary != antigravityProvider {
		t.Fatal(w.Code, w.Body.String())
	}
	w = request(t, s, http.MethodPost, "/api/ai/test/antigravity?capability=text", nil)
	if w.Code != http.StatusOK || !capable(s.aiConfig(), antigravityProvider, false) {
		t.Fatal(w.Code, w.Body.String())
	}
	if capable(s.aiConfig(), antigravityProvider, true) {
		t.Fatal("text probe published unverified image capability")
	}
	w = request(t, s, http.MethodPost, "/api/ai/test/antigravity?capability=vision", nil)
	if w.Code != http.StatusOK || !capable(s.aiConfig(), antigravityProvider, true) {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestAntigravityStreamsImagesBeforeCompletion(t *testing.T) {
	ack := fakeAntigravity(t, "gated")
	s := testServer(t)
	config := s.aiConfig()
	config.Models[antigravityProvider] = "gemini-pro"
	config.Efforts = map[string]map[string]string{antigravityProvider: {"gemini-pro": "max"}}
	var parts []string
	result, err := runAttempt(t.Context(), antigravityAdapter{s.Store.Root, config, taskChat},
		AIInput{Prompt: "Read this image", Image: []byte{1, 2, 3}}, func(e ProviderEvent) error {
			if e.Text == "" {
				return nil
			}
			parts = append(parts, e.Text)
			return os.WriteFile(ack, nil, 0600)
		})
	if err != nil || len(parts) != 2 || result.Text != "你好，世界" {
		t.Fatal(parts, result, err)
	}
}

func TestAntigravityRejectsIncompleteAnswers(t *testing.T) {
	for _, tc := range []struct {
		mode string
		want ErrorKind
	}{{"auth", ErrorAuthentication}, {"license", ErrorPermission}, {"truncated", ErrorNetwork}, {"cancel", ErrorCanceled}, {"tool", ErrorCapability}} {
		t.Run(tc.mode, func(t *testing.T) {
			ack := fakeAntigravity(t, tc.mode)
			s := testServer(t)
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			var visible string
			result, err := runAttempt(ctx, antigravityAdapter{s.Store.Root, s.aiConfig(), taskChat},
				AIInput{Prompt: "Read this"}, func(e ProviderEvent) error {
					visible += e.Text
					if tc.mode == "cancel" && e.Text != "" {
						cancel()
					}
					return nil
				})
			if result.Text != "" || errorKind(err) != tc.want {
				t.Fatal(result, err)
			}
			if tc.mode == "license" && visible != "" {
				t.Fatalf("license warning streamed as an answer: %q", visible)
			}
			if tc.mode == "cancel" {
				if _, err := os.Stat(ack); err != nil {
					t.Fatal("CLI did not receive session/cancel", err)
				}
			}
		})
	}
}

func TestAntigravityInvalidatesFalsePositiveTextChecks(t *testing.T) {
	for _, tc := range []struct{ mode, message string }{
		{"license", "#3501"},
		{"no-probe-token", "未返回文本检测口令"},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			fakeAntigravity(t, tc.mode)
			s := testServer(t)
			config := s.aiConfig()
			config.Capabilities[antigravityProvider] = Capability{
				Text: true, CheckedAt: "old",
				Fingerprint: strings.TrimPrefix(configPrint(config, antigravityProvider), antigravityProbeFingerprint),
			}
			if err := s.writeAIConfig(config); err != nil {
				t.Fatal(err)
			}
			if _, ok := s.aiConfig().Capabilities[antigravityProvider]; ok {
				t.Fatal("old probe would still be shown as passed")
			}
			w := request(t, s, http.MethodPost, "/api/ai/test/antigravity?capability=text", nil)
			var cap Capability
			if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &cap) != nil ||
				cap.Text || cap.PendingVision || !strings.Contains(cap.Error, tc.message) {
				t.Fatal(w.Code, w.Body.String())
			}
			saved := s.aiConfig().Capabilities[antigravityProvider]
			if saved.Text || saved.Error != cap.Error {
				t.Fatal(saved)
			}
		})
	}
}
