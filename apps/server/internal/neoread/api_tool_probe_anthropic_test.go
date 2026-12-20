package neoread

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type anthropicProbeRequest struct {
	Model     string           `json:"model"`
	MaxTokens int              `json:"max_tokens"`
	Thinking  any              `json:"thinking"`
	Stream    bool             `json:"stream"`
	Tools     []map[string]any `json:"tools"`
	Messages  []struct {
		Role    string          `json:"role"`
		Content json.RawMessage `json:"content"`
	} `json:"messages"`
}

// anthropicProbeUpstream 模拟 Messages API；first 返回第一轮内容块，answer 根据 nonce 生成第二轮内容块。
func anthropicProbeUpstream(t *testing.T, first []any, answer func(nonce string) []any) (*httptest.Server, *int) {
	t.Helper()
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/v1/messages" || r.Header.Get("x-api-key") != "sk-ant-test" || r.Header.Get("anthropic-version") == "" {
			t.Errorf("unexpected Messages request %s %v", r.URL.Path, r.Header)
		}
		var p anthropicProbeRequest
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			t.Error(err)
		}
		if p.Model != "claude-opus-5-5" || p.MaxTokens <= 0 || p.Thinking != nil || p.Stream {
			t.Errorf("unexpected probe payload %+v", p)
		}
		if len(p.Tools) != 1 || p.Tools[0]["name"] != "neoread_probe" || p.Tools[0]["input_schema"] == nil {
			t.Errorf("unexpected tool definition %v", p.Tools)
		}
		content := first
		if len(p.Messages) == 3 {
			var results []struct {
				Type    string `json:"type"`
				ID      string `json:"tool_use_id"`
				Content string `json:"content"`
			}
			if err := json.Unmarshal(p.Messages[2].Content, &results); err != nil || len(results) != 1 || results[0].Type != "tool_result" || results[0].ID != "toolu_1" {
				t.Errorf("tool result not returned: %s", p.Messages[2].Content)
			}
			if !strings.Contains(string(p.Messages[1].Content), "toolu_1") {
				t.Errorf("assistant content not replayed: %s", p.Messages[1].Content)
			}
			content = answer(results[0].Content)
		}
		respond(w, 200, map[string]any{"id": "msg_1", "type": "message", "role": "assistant", "content": content, "stop_reason": "max_tokens"})
	}))
	t.Cleanup(server.Close)
	return server, &calls
}

func anthropicProbeConnection(url string) APIConnection {
	return APIConnection{URL: url + "/v1", Key: "sk-ant-test", Protocol: "anthropic"}
}

func TestAnthropicToolProbePasses(t *testing.T) {
	for _, input := range []any{map[string]any{}, nil} {
		first := []any{map[string]any{"type": "text", "text": "I'll call it."}, map[string]any{"type": "tool_use", "id": "toolu_1", "name": "neoread_probe", "input": input}}
		upstream, calls := anthropicProbeUpstream(t, first, func(nonce string) []any {
			return []any{map[string]any{"type": "text", "text": "The nonce is " + nonce}}
		})
		status, err := probeAPIDocumentTools(context.Background(), anthropicProbeConnection(upstream.URL), "claude-opus-5-5")
		if status != "passed" || err != nil || *calls != 2 {
			t.Fatal(status, err, *calls)
		}
	}
}

func TestAnthropicToolProbeRejectsUnsupportedUpstream(t *testing.T) {
	cases := map[string]struct {
		first  []any
		answer func(string) []any
	}{
		"text only": {first: []any{map[string]any{"type": "text", "text": "neoread-guess"}}},
		"arguments": {first: []any{map[string]any{"type": "tool_use", "id": "toolu_1", "name": "neoread_probe", "input": map[string]any{"x": 1}}}},
		"ignores result": {
			first:  []any{map[string]any{"type": "tool_use", "id": "toolu_1", "name": "neoread_probe", "input": map[string]any{}}},
			answer: func(string) []any { return []any{map[string]any{"type": "text", "text": "I don't know."}} },
		},
		"calls again": {
			first: []any{map[string]any{"type": "tool_use", "id": "toolu_1", "name": "neoread_probe", "input": map[string]any{}}},
			answer: func(nonce string) []any {
				return []any{map[string]any{"type": "text", "text": nonce}, map[string]any{"type": "tool_use", "id": "toolu_2", "name": "neoread_probe", "input": map[string]any{}}}
			},
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			upstream, _ := anthropicProbeUpstream(t, tc.first, tc.answer)
			status, err := probeAPIDocumentTools(context.Background(), anthropicProbeConnection(upstream.URL), "claude-opus-5-5")
			if status != "unsupported" || err == nil {
				t.Fatal(status, err)
			}
		})
	}
}

func TestAnthropicToolProbeHTTPErrorFails(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		respond(w, 400, map[string]any{"type": "error", "error": map[string]any{"type": "invalid_request_error", "message": "bad request"}})
	}))
	defer upstream.Close()
	status, err := probeAPIDocumentTools(context.Background(), anthropicProbeConnection(upstream.URL), "claude-opus-5-5")
	if status != "failed" || err == nil || errorKind(err) == ErrorCapability {
		t.Fatal(status, err)
	}
}

func TestReadAIConfigClearsLegacyAnthropicToolResult(t *testing.T) {
	s := testServer(t)
	c := AIConfig{Primary: "api", API: APIConnection{URL: "https://api.anthropic.com", Key: "sk-ant-test", Protocol: "anthropic"}, Models: map[string]string{"api": "claude-opus-5-5"}, Capabilities: map[string]Capability{
		"api:claude-opus-5-5": {Text: true, Tools: "unsupported", ToolError: legacyAnthropicToolError, ToolSchemaVersion: documentToolSchemaVersion},
		"api:other":           {Text: true, Tools: "unsupported", ToolError: "模型未返回合法工具调用", ToolSchemaVersion: documentToolSchemaVersion},
	}}
	if err := s.writeAIConfig(c); err != nil {
		t.Fatal(err)
	}
	got := s.readAIConfig().Capabilities
	if legacy := got["api:claude-opus-5-5"]; legacy.Tools != "" || legacy.ToolError != "" || !legacy.Text {
		t.Fatalf("legacy Anthropic tool result kept: %+v", legacy)
	}
	if other := got["api:other"]; other.Tools != "unsupported" || other.ToolError == "" {
		t.Fatalf("unrelated tool result cleared: %+v", other)
	}
}

func TestAnthropicToolCompletionErrorDiffersFromLegacyCache(t *testing.T) {
	conn := APIConnection{URL: "https://api.anthropic.com", Key: "sk-ant-test", Protocol: "anthropic"}
	messages := []toolCompletionMessage{{Role: "user", Content: "hi"}}
	_, err := toolCompletion(t.Context(), conn, completionRequest{Model: "claude-opus-5-5"}, messages, documentAPITools())
	if err == nil || errorKind(err) != ErrorCapability || err.Error() == legacyAnthropicToolError {
		t.Fatalf("toolCompletion error = %v, want a capability error distinct from the legacy cache marker", err)
	}
}
