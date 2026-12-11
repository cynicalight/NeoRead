package neoread

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"sort"
	"strings"
	"unicode/utf8"
)

func streamAnthropic(ctx context.Context, c APIConnection, req completionRequest, in AIInput, payload map[string]any, emit func(ProviderEvent) error) (GenerateResult, error) {
	content := any(in.Prompt)
	if len(in.images()) > 0 {
		parts := []any{map[string]any{"type": "text", "text": in.Prompt}}
		for _, im := range in.images() {
			metadata, data, _ := strings.Cut(imageData(im), ",")
			media := strings.TrimSuffix(strings.TrimPrefix(metadata, "data:"), ";base64")
			parts = append(parts, map[string]any{"type": "image", "source": map[string]string{"type": "base64", "media_type": media, "data": data}})
		}
		content = parts
	}
	payload["messages"] = []completionMessage{{Role: "user", Content: content}}
	payload["system"] = in.systemPrompt()
	delete(payload, "n")
	delete(payload, "stream_options")
	return requestAnthropic(ctx, c, payload, emit, nil)
}

func requestAnthropic(ctx context.Context, c APIConnection, payload map[string]any, emit func(ProviderEvent) error, transcript *toolCompletionResult) (GenerateResult, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return GenerateResult{}, generationError(ErrorConfiguration, "无法构造 API 请求")
	}
	response, err := apiRequest(ctx, c, "POST", "/messages", body)
	if err != nil {
		return GenerateResult{}, err
	}
	defer response.Body.Close()
	media, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if media != "text/event-stream" {
		b, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
		if hasAPIError(b) {
			return GenerateResult{}, providerFailure(ctx, c, response.StatusCode, response.Header, b, "http")
		}
		return GenerateResult{}, generationError(ErrorProtocol, "Messages API 未返回 SSE 流")
	}
	if t, ok := ctx.Value(apiTraceKey{}).(*apiTrace); ok {
		t.Stage = "stream"
	}
	return readAnthropicStream(ctx, response.Body, c, emit, transcript)
}

type anthropicUsage struct {
	Input  *int64 `json:"input_tokens"`
	Output *int64 `json:"output_tokens"`
	Read   *int64 `json:"cache_read_input_tokens"`
	Write  *int64 `json:"cache_creation_input_tokens"`
}

type anthropicContentBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text,omitempty"`
	Thinking  string          `json:"thinking,omitempty"`
	Signature string          `json:"signature,omitempty"`
	Data      string          `json:"data,omitempty"`
	ID        string          `json:"id,omitempty"`
	Name      string          `json:"name,omitempty"`
	Input     json.RawMessage `json:"input,omitempty"`
	partial   strings.Builder
	overflow  bool
}

func readAnthropicStream(ctx context.Context, r io.Reader, c APIConnection, emit func(ProviderEvent) error, transcripts ...*toolCompletionResult) (GenerateResult, error) {
	var transcript *toolCompletionResult
	if len(transcripts) > 0 {
		transcript = transcripts[0]
	}
	ordered := map[int]*anthropicContentBlock{}
	callIDs := map[string]bool{}
	calls := map[int]completionToolCall{}
	var frame, text strings.Builder
	started, finished := false, false
	model := ""
	blocks := map[int]string{}
	seen := map[int]bool{}
	usage := anthropicUsage{}
	protocol := func() error { return generationError(ErrorProtocol, "Messages API 流无效或缺少成功终态") }
	metrics := func(u anthropicUsage) error {
		if u.Input != nil {
			usage.Input = u.Input
		}
		if u.Output != nil {
			usage.Output = u.Output
		}
		if u.Read != nil {
			usage.Read = u.Read
		}
		if u.Write != nil {
			usage.Write = u.Write
		}
		if emit == nil {
			return nil
		}
		var tokens *TokenCounts
		if usage.Input != nil && usage.Output != nil {
			input := *usage.Input
			if usage.Read != nil {
				input += *usage.Read
			}
			if usage.Write != nil {
				input += *usage.Write
			}
			tokens = &TokenCounts{InputTokens: input, OutputTokens: *usage.Output, TotalTokens: input + *usage.Output, CachedInputTokens: usage.Read, CacheWriteInputTokens: usage.Write}
		}
		return emit(ProviderEvent{Metrics: []ModelTokens{{Model: model, Tokens: tokens}}})
	}
	add := func(part string) error {
		text.WriteString(part)
		if emit != nil && part != "" {
			return emit(ProviderEvent{Text: part})
		}
		return nil
	}
	observedThinking := false
	observeThinking := func(part string) error {
		if !observedThinking && emit != nil && strings.TrimSpace(part) != "" {
			observedThinking = true
			return emit(ProviderEvent{OutputObserved: true})
		}
		return nil
	}

	dispatch := func() (bool, error) {
		data := strings.TrimSuffix(frame.String(), "\n")
		frame.Reset()
		if data == "" {
			return false, nil
		}
		var e struct {
			Type    string `json:"type"`
			Index   *int   `json:"index"`
			Message struct {
				Model string         `json:"model"`
				Usage anthropicUsage `json:"usage"`
			} `json:"message"`
			Block anthropicContentBlock `json:"content_block"`
			Delta struct {
				Type        string `json:"type"`
				Text        string `json:"text"`
				Reason      string `json:"stop_reason"`
				Thinking    string `json:"thinking"`
				Signature   string `json:"signature"`
				PartialJSON string `json:"partial_json"`
			} `json:"delta"`
			Usage anthropicUsage `json:"usage"`
		}
		if !utf8.ValidString(data) || json.Unmarshal([]byte(data), &e) != nil {
			return false, protocol()
		}
		if e.Type == "error" {
			return false, providerFailure(ctx, c, 200, nil, []byte(data), "stream")
		}
		if e.Type == "ping" {
			return false, nil
		}
		if e.Type == "message_start" {
			if started {
				return false, protocol()
			}
			started = true
			model = e.Message.Model
			return false, metrics(e.Message.Usage)
		}
		if !started {
			return false, protocol()
		}
		if e.Type == "message_stop" {
			if !finished || len(blocks) != 0 || (text.Len() == 0 && len(calls) == 0) {
				return false, protocol()
			}
			return true, nil
		}
		if finished {
			return false, protocol()
		}
		switch e.Type {
		case "content_block_start":
			if e.Index == nil || *e.Index < 0 || seen[*e.Index] || len(seen) >= 4096 {
				return false, protocol()
			}
			seen[*e.Index] = true
			switch e.Block.Type {
			case "text", "thinking", "redacted_thinking":
				blocks[*e.Index] = e.Block.Type
			case "tool_use":
				if transcript == nil {
					return false, generationError(ErrorCapability, "Messages API 返回不支持的工具调用")
				}
				if e.Block.ID == "" || e.Block.Name == "" || callIDs[e.Block.ID] {
					return false, protocol()
				}
				callIDs[e.Block.ID] = true
				blocks[*e.Index] = e.Block.Type
			default:
				return false, generationError(ErrorCapability, "Messages API 返回不支持的内容或工具调用")
			}
			if transcript != nil {
				ordered[*e.Index] = &e.Block
			}
			if e.Block.Type == "text" {
				return false, add(e.Block.Text)
			}
			if e.Block.Type == "thinking" {
				return false, observeThinking(e.Block.Thinking)
			}
		case "content_block_delta":
			if e.Index == nil || blocks[*e.Index] == "" {
				return false, protocol()
			}
			content := ordered[*e.Index]
			if e.Delta.Type == "text_delta" && blocks[*e.Index] == "text" {
				if content != nil {
					content.partial.WriteString(e.Delta.Text)
				}
				return false, add(e.Delta.Text)
			}
			if content != nil && content.Type == "tool_use" && e.Delta.Type == "input_json_delta" {
				if content.partial.Len()+len(e.Delta.PartialJSON) > toolArgumentMaxBytes(content.Name) {
					content.overflow = true
				}
				if !content.overflow {
					content.partial.WriteString(e.Delta.PartialJSON)
				}
				return false, nil
			}
			if blocks[*e.Index] != "thinking" || (e.Delta.Type != "thinking_delta" && e.Delta.Type != "signature_delta") {
				return false, protocol()
			}
			if e.Delta.Type == "thinking_delta" {
				if content != nil {
					content.partial.WriteString(e.Delta.Thinking)
				}
				return false, observeThinking(e.Delta.Thinking)
			}
			if content != nil {
				content.Signature += e.Delta.Signature
			}
		case "content_block_stop":
			if e.Index == nil || blocks[*e.Index] == "" {
				return false, protocol()
			}
			if content := ordered[*e.Index]; content != nil && content.Type == "tool_use" {
				args := strings.TrimSpace(string(content.Input))
				if content.partial.Len() > 0 {
					args = strings.TrimSpace(content.partial.String())
				}
				call := completionToolCall{ID: content.ID, Type: "function"}
				if content.overflow || len(args) > toolArgumentMaxBytes(content.Name) || !strings.HasPrefix(args, "{") || !json.Valid([]byte(args)) {
					call.InvalidArguments = true
					args = "{}"
				}
				content.Input = json.RawMessage(args)
				call.Function.Name, call.Function.Arguments = content.Name, args
				calls[*e.Index] = call
			}
			delete(blocks, *e.Index)
		case "message_delta":
			if len(blocks) != 0 {
				return false, protocol()
			}
			switch e.Delta.Reason {
			case "end_turn", "stop_sequence":
				if len(calls) != 0 {
					return false, protocol()
				}
				finished = true
			case "max_tokens":
				return false, generationError(ErrorLimit, "API 回答达到输出限制")
			case "refusal":
				return false, generationError(ErrorContent, "API 拒绝回答")
			case "tool_use":
				if transcript == nil {
					return false, generationError(ErrorCapability, "API 返回了不支持的工具调用")
				}
				if len(calls) == 0 {
					return false, protocol()
				}
				finished = true
			default:
				return false, protocol()
			}
			return false, metrics(e.Usage)
		default:
			return false, protocol()
		}
		return false, nil
	}
	err := consumeCompletionFrames(ctx, r, func(data string) (bool, error) {
		frame.WriteString(data)
		return dispatch()
	})
	if err != nil {
		return GenerateResult{}, err
	}
	if transcript != nil {
		indices := make([]int, 0, len(ordered))
		for index := range ordered {
			indices = append(indices, index)
		}
		sort.Ints(indices)
		for _, index := range indices {
			block := ordered[index]
			var body any = block
			switch block.Type {
			case "text":
				block.Text += block.partial.String()
				if block.Text == "" {
					continue
				}
			case "thinking":
				body = map[string]string{"type": block.Type, "thinking": block.Thinking + block.partial.String(), "signature": block.Signature}
			case "tool_use":
				transcript.Calls = append(transcript.Calls, calls[index])
			}
			transcript.AnthropicBlocks = append(transcript.AnthropicBlocks, json.RawMessage(jsonText(body)))
		}
	}
	return GenerateResult{Text: text.String(), FinishReason: "stop"}, nil
}

func anthropicDocumentCompletion(ctx context.Context, c APIConnection, payload map[string]any, messages []toolCompletionMessage, tools []any, callbacks ...toolStreamCallbacks) (toolCompletionResult, error) {
	system, history, err := anthropicDocumentMessages(messages)
	if err != nil {
		return toolCompletionResult{}, err
	}
	payload["system"], payload["messages"] = system, history
	delete(payload, "n")
	delete(payload, "stream_options")
	if len(tools) > 0 {
		definitions := make([]any, 0, len(tools))
		for _, tool := range tools {
			t, _ := tool.(map[string]any)
			f, _ := t["function"].(map[string]any)
			definitions = append(definitions, map[string]any{"name": f["name"], "description": f["description"], "input_schema": f["parameters"]})
		}
		payload["tools"] = definitions
	}
	var transcript toolCompletionResult
	result, err := textDocumentCompletion(func(emit func(ProviderEvent) error) (GenerateResult, error) {
		return requestAnthropic(ctx, c, payload, emit, &transcript)
	}, callbacks...)
	result.Calls, result.AnthropicBlocks = transcript.Calls, transcript.AnthropicBlocks
	if err == nil && len(result.Calls) > 0 && result.Text != "" && len(callbacks) > 0 && callbacks[0].Draft != nil {
		err = callbacks[0].Draft("", true)
	}
	return result, err
}

func anthropicDocumentMessages(messages []toolCompletionMessage) (string, []completionMessage, error) {
	var system []string
	var history []completionMessage
	for _, m := range messages {
		text, _ := m.Content.(string)
		var blocks []any
		role := m.Role
		switch m.Role {
		case "system":
			system = append(system, text)
			continue
		case "user":
			parts, err := responsesContent(m.Content)
			if err != nil {
				return "", nil, err
			}
			for _, part := range parts {
				p := part.(map[string]any)
				if p["type"] == "input_image" {
					url, _ := p["image_url"].(string)
					metadata, data, ok := strings.Cut(url, ",")
					if !ok || !strings.HasPrefix(metadata, "data:image/") || !strings.HasSuffix(metadata, ";base64") {
						return "", nil, generationError(ErrorProtocol, "Messages API 页面图片格式无效")
					}
					media := strings.TrimSuffix(strings.TrimPrefix(metadata, "data:"), ";base64")
					blocks = append(blocks, map[string]any{"type": "image", "source": map[string]string{"type": "base64", "media_type": media, "data": data}})
				} else if p["text"] != "" {
					blocks = append(blocks, map[string]any{"type": "text", "text": p["text"]})
				}
			}
		case "assistant":
			if len(m.AnthropicBlocks) > 0 {
				for _, block := range m.AnthropicBlocks {
					blocks = append(blocks, block)
				}
				break
			}
			if text != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": text})
			}
			for _, call := range m.Calls {
				blocks = append(blocks, map[string]any{"type": "tool_use", "id": call.ID, "name": call.Function.Name, "input": json.RawMessage(call.Function.Arguments)})
			}
		case "tool":
			role = "user"
			blocks = append(blocks, map[string]any{"type": "tool_result", "tool_use_id": m.CallID, "content": text})
		default:
			return "", nil, generationError(ErrorProtocol, "Messages API 不支持的消息角色")
		}
		if len(blocks) == 0 {
			continue
		}
		if n := len(history); n > 0 && history[n-1].Role == role {
			history[n-1].Content = append(history[n-1].Content.([]any), blocks...)
		} else {
			history = append(history, completionMessage{Role: role, Content: blocks})
		}
	}
	return strings.Join(system, "\n\n"), history, nil
}

func textDocumentCompletion(request func(func(ProviderEvent) error) (GenerateResult, error), callbacks ...toolStreamCallbacks) (toolCompletionResult, error) {
	var response toolCompletionResult
	result, err := request(func(event ProviderEvent) error {
		for _, metric := range event.Metrics {
			response.Model, response.Tokens = metric.Model, metric.Tokens
		}
		if len(callbacks) > 0 && callbacks[0].Draft != nil && event.Text != "" {
			return callbacks[0].Draft(event.Text, false)
		}
		return nil
	})
	response.Text = result.Text
	return response, err
}
