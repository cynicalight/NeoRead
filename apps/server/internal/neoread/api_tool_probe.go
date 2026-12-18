package neoread

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// legacyAnthropicToolError 仅用于清理旧版本对 Anthropic 硬编码拒绝时缓存的工具检测结果；
// 修复后的探测不会再产生这句文案。
const legacyAnthropicToolError = "Messages API 暂未适配文档工具调用"

const probeToolPrompt = "Call neoread_probe once, then reply with its exact returned nonce. Do not guess."
const probeToolDescription = "Get the hidden random nonce. Call this to obtain it."

func probeAPIDocumentTools(ctx context.Context, c APIConnection, model string) (string, error) {
	if resolveAPIEndpoint(c).Protocol == "anthropic" {
		return probeAnthropicDocumentTools(ctx, c, model)
	}
	req := completionRequest{Model: model}
	tool := map[string]any{"type": "function", "function": map[string]any{"name": "neoread_probe", "description": probeToolDescription, "parameters": map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": false}}}
	messages := []toolCompletionMessage{{Role: "user", Content: probeToolPrompt}}
	result, e := toolCompletion(ctx, c, req, messages, []any{tool})
	if e != nil {
		return "failed", e
	}
	if len(result.Calls) != 1 || result.Calls[0].InvalidArguments || result.Calls[0].Function.Name != "neoread_probe" || strings.TrimSpace(result.Calls[0].Function.Arguments) != "{}" {
		return "unsupported", fmt.Errorf("模型未返回合法工具调用")
	}
	nonce := "neoread-" + id()
	messages = append(messages, toolCompletionMessage{Role: "assistant", Content: result.Text, Calls: result.Calls, Reasoning: result.Reasoning, ResponsesOutput: result.ResponsesOutput, GeminiParts: result.GeminiParts}, toolCompletionMessage{Role: "tool", CallID: result.Calls[0].ID, Content: nonce})
	result, e = toolCompletion(ctx, c, req, messages, nil)
	if e != nil {
		return "failed", e
	}
	if len(result.Calls) != 0 || !strings.Contains(result.Text, nonce) {
		return "unsupported", fmt.Errorf("模型未根据工具结果完成回答")
	}
	return "passed", nil
}

type anthropicProbeBlock struct {
	Type  string          `json:"type"`
	ID    string          `json:"id,omitempty"`
	Name  string          `json:"name,omitempty"`
	Text  string          `json:"text,omitempty"`
	Input json.RawMessage `json:"input,omitempty"`
}

// probeAnthropicDocumentTools 用两次非流式 Messages 请求完成与其他协议相同的检测：
// 恰好一次合法工具调用，再根据工具结果回答且不再调用工具。只看内容块，不看 stop_reason。
func probeAnthropicDocumentTools(ctx context.Context, c APIConnection, model string) (string, error) {
	tool := map[string]any{"name": "neoread_probe", "description": probeToolDescription, "input_schema": map[string]any{"type": "object", "properties": map[string]any{}}}
	messages := []any{map[string]any{"role": "user", "content": probeToolPrompt}}
	content, e := anthropicProbeMessage(ctx, c, model, messages, []any{tool})
	if e != nil {
		return "failed", e
	}
	var call *anthropicProbeBlock
	for i := range content {
		var b anthropicProbeBlock
		if json.Unmarshal(content[i], &b) != nil {
			return "failed", generationError(ErrorProtocol, "Messages API 返回了无效内容块")
		}
		if b.Type != "tool_use" {
			continue
		}
		if call != nil {
			return "unsupported", fmt.Errorf("模型未返回合法工具调用")
		}
		call = &b
	}
	if call == nil || call.ID == "" || call.Name != "neoread_probe" || !emptyToolInput(call.Input) {
		return "unsupported", fmt.Errorf("模型未返回合法工具调用")
	}
	nonce := "neoread-" + id()
	messages = append(messages,
		map[string]any{"role": "assistant", "content": content},
		map[string]any{"role": "user", "content": []any{map[string]any{"type": "tool_result", "tool_use_id": call.ID, "content": nonce}}})
	content, e = anthropicProbeMessage(ctx, c, model, messages, []any{tool})
	if e != nil {
		return "failed", e
	}
	var text strings.Builder
	for i := range content {
		var b anthropicProbeBlock
		if json.Unmarshal(content[i], &b) != nil {
			return "failed", generationError(ErrorProtocol, "Messages API 返回了无效内容块")
		}
		if b.Type == "tool_use" {
			return "unsupported", fmt.Errorf("模型未根据工具结果完成回答")
		}
		if b.Type == "text" {
			text.WriteString(b.Text)
		}
	}
	if !strings.Contains(text.String(), nonce) {
		return "unsupported", fmt.Errorf("模型未根据工具结果完成回答")
	}
	return "passed", nil
}

// emptyToolInput 按解码后的对象判断无参调用；null 视为空。
func emptyToolInput(raw json.RawMessage) bool {
	if len(raw) == 0 || strings.TrimSpace(string(raw)) == "null" {
		return true
	}
	var v map[string]any
	return json.Unmarshal(raw, &v) == nil && len(v) == 0
}

// anthropicProbeMessage 发送一次不开 thinking 的非流式 Messages 请求，原样返回内容块以便回传。
func anthropicProbeMessage(ctx context.Context, c APIConnection, model string, messages []any, tools []any) ([]json.RawMessage, error) {
	body, err := json.Marshal(map[string]any{"model": model, "max_tokens": 1024, "messages": messages, "tools": tools})
	if err != nil {
		return nil, generationError(ErrorConfiguration, "无法构造 API 请求")
	}
	response, err := apiRequest(ctx, c, "POST", "/messages", body)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	b, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return nil, apiNetworkFailure(ctx, err)
	}
	var v struct {
		Type    string            `json:"type"`
		Content []json.RawMessage `json:"content"`
	}
	if json.Unmarshal(b, &v) != nil || (v.Type != "message" && v.Content == nil) {
		if failure := jsonGenerationFailure(ctx, c, b); failure != nil {
			return nil, failure
		}
		return nil, generationError(ErrorProtocol, "Messages API 未返回有效消息")
	}
	return v.Content, nil
}

func (s *Server) testDocumentToolConnection(w http.ResponseWriter, r *http.Request, key string) {
	_, ok := strings.CutPrefix(key, "api:")
	if !ok {
		fail(w, 400, "当前工具检测仅支持 API 模型")
		return
	}
	c := s.aiConfig()
	if !capable(c, key, false) {
		fail(w, 409, "请先完成文本检测")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	cap, e := s.checkDocumentTools(ctx, c, key)
	if e != nil {
		status := 409
		if errorKind(e) == ErrorSave {
			status = 500
		}
		fail(w, status, e.Error())
		return
	}
	respond(w, 200, cap)
}

// Upgrade legacy text/vision checks at first document use; known results stay
// cached, and the settings button remains the explicit retry for failures.
func (s *Server) ensureDocumentTools(ctx context.Context, connection APIConnection, model string, activity func(string, string, string) error) (Capability, error) {
	c := s.aiConfig()
	key := apiCapabilityKey(model)
	if c.API.URL != connection.URL || c.API.Key != connection.Key || c.API.Protocol != connection.Protocol || !capable(c, key, false) {
		return Capability{}, generationError(ErrorConfiguration, "模型配置已改变，请重新提问")
	}
	cap := c.Capabilities[key]
	if cap.Tools != "" && cap.ToolSchemaVersion == documentToolSchemaVersion {
		return cap, nil
	}
	if activity != nil {
		if err := activity("reading", "", "正在检查模型的工具能力"); err != nil {
			return Capability{}, err
		}
	}
	child, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	return s.checkDocumentTools(child, c, key)
}

func (s *Server) checkDocumentTools(ctx context.Context, c AIConfig, key string) (Capability, error) {
	model := strings.TrimPrefix(key, "api:")
	status, e := probeAPIDocumentTools(ctx, c.API, model)
	if ctx.Err() != nil {
		return Capability{}, ctx.Err()
	}
	s.configMu.Lock()
	defer s.configMu.Unlock()
	latest := s.readAIConfig()
	if configPrint(latest, key) != configPrint(c, key) || latest.Capabilities[key].CheckedAt != c.Capabilities[key].CheckedAt {
		return Capability{}, generationError(ErrorConfiguration, "配置已改变，请重新检测")
	}
	cap := latest.Capabilities[key]
	cap.Tools = status
	cap.ToolSchemaVersion = documentToolSchemaVersion
	cap.ToolError = ""
	if e != nil {
		cap.ToolError = e.Error()
	}
	cap.CheckedAt = now()
	latest.Capabilities[key] = cap
	if e = s.writeAIConfig(latest); e != nil {
		return Capability{}, generationError(ErrorSave, "无法保存工具检测结果")
	}
	return cap, nil
}
