package neoread

import (
	"context"
	"encoding/json"
)

const (
	policyMessage     = "由于安全问题模型拒绝回答"
	refusalMessage    = "模型拒绝回答，未说明原因"
	incompleteMessage = "模型响应未完整结束，请稍后重试"
	outputMessage     = "模型回答达到输出上限，请缩短输入后重试"
)

func providerStop(reason string) error {
	switch reason {
	case "content_filter", "content_policy_violation", "image_content_policy_violation", "bio_policy", "misalignment_policy_violation", "SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT":
		return generationError(ErrorContent, policyMessage)
	case "refusal", "RECITATION", "IMAGE_RECITATION":
		return generationError(ErrorRefusal, refusalMessage)
	case "max_output_tokens", "length", "max_tokens", "MAX_TOKENS":
		return generationError(ErrorOutput, outputMessage)
	}
	return nil
}

func geminiBlock(reason string) error {
	switch reason {
	case "SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_SAFETY":
		return providerStop(reason)
	}
	return providerStop("refusal")
}

type responsePart struct {
	Type string `json:"type"`
}
type responseItem struct {
	Type    string         `json:"type"`
	Content []responsePart `json:"content"`
}

func (i responseItem) refused() bool {
	for _, part := range i.Content {
		if part.Type == "refusal" {
			return true
		}
	}
	return false
}

type responseState struct {
	Status     string          `json:"status"`
	Model      string          `json:"model"`
	Usage      *responsesUsage `json:"usage"`
	Error      json.RawMessage `json:"error"`
	Output     []responseItem  `json:"output"`
	Incomplete struct {
		Reason string `json:"reason"`
	} `json:"incomplete_details"`
}

// Responses may carry a nested response.error, or a flat error event. Never
// classify arbitrary strings in message, delta or output_text as provider codes.
func (v responseState) failure(ctx context.Context, c APIConnection, typ string, data []byte) error {
	if len(v.Error) > 0 && string(v.Error) != "null" {
		return providerFailure(ctx, c, 200, nil, append(append([]byte(`{"error":`), v.Error...), '}'), "stream")
	}
	if typ == "response.failed" || typ == "error" || v.Status == "failed" {
		return providerFailure(ctx, c, 200, nil, data, "stream")
	}
	if typ == "response.incomplete" || v.Status == "incomplete" {
		switch v.Incomplete.Reason {
		case "max_output_tokens", "content_filter":
			return providerStop(v.Incomplete.Reason)
		}
		return generationError(ErrorIncomplete, incompleteMessage)
	}
	if v.Status == "cancelled" || typ == "response.cancelled" {
		return generationError(ErrorIncomplete, "模型服务取消了响应，请稍后重试")
	}
	for _, item := range v.Output {
		if item.refused() {
			return providerStop("refusal")
		}
	}
	return nil
}

// A JSON response to a streaming request can still explain failure. It never
// substitutes for the successful SSE terminal or starts a second generation.
func jsonGenerationFailure(ctx context.Context, c APIConnection, b []byte) error {
	if hasAPIError(b) {
		return providerFailure(ctx, c, 200, nil, b, "http")
	}
	var v struct {
		responseState
		Type     string        `json:"type"`
		Response responseState `json:"response"`
		Stop     string        `json:"stop_reason"`
		Details  struct {
			Category string `json:"category"`
		} `json:"stop_details"`
		Choices []struct {
			Finish  string `json:"finish_reason"`
			Message struct {
				Refusal string `json:"refusal"`
			} `json:"message"`
		} `json:"choices"`
		Prompt struct {
			Block string `json:"blockReason"`
		} `json:"promptFeedback"`
		Candidates []struct {
			Finish string `json:"finishReason"`
		} `json:"candidates"`
	}
	if json.Unmarshal(b, &v) != nil {
		return nil
	}
	switch resolveAPIEndpoint(c).Protocol {
	case "responses":
		if v.Type != "" {
			return v.Response.failure(ctx, c, v.Type, b)
		}
		return v.responseState.failure(ctx, c, "", b)
	case "anthropic":
		if v.Stop == "refusal" && v.Details.Category == "cyber" {
			return providerStop("content_filter")
		}
		if v.Stop == "refusal" || v.Stop == "max_tokens" {
			return providerStop(v.Stop)
		}
	case "gemini":
		if v.Prompt.Block != "" {
			return geminiBlock(v.Prompt.Block)
		}
		if len(v.Candidates) > 0 {
			return geminiFinishError(v.Candidates[0].Finish)
		}
	default:
		if len(v.Choices) > 0 {
			choice := v.Choices[0]
			if choice.Finish == "length" || choice.Finish == "content_filter" {
				return providerStop(choice.Finish)
			}
			if choice.Message.Refusal != "" {
				return providerStop("refusal")
			}
		}
	}
	return nil
}
