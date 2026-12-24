package neoread

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"time"

	"neoread.local/server/internal/diagnostics"
)

// Worker strings are untrusted even when produced by the bundled worker. Keep
// the log schema closed; raw errors, payloads and user-defined IDs stay out.
type piFailureDiagnostics struct {
	SDKVersion         string `json:"sdkVersion"`
	InitMs             *int64 `json:"initMs"`
	FirstEventMs       *int64 `json:"firstEventMs"`
	Reused             bool   `json:"reused"`
	Retries            int    `json:"retries"`
	Compactions        int    `json:"compactions"`
	Protocol           string `json:"protocol"`
	UnknownSseEvent    string `json:"unknownSseEvent"`
	UnknownJsonType    string `json:"unknownJsonType"`
	UnknownEventCount  int    `json:"unknownEventCount"`
	ProviderErrorCode  string `json:"providerErrorCode"`
	ProviderStopReason string `json:"providerStopReason"`
	Phase              string `json:"phase"`
	ReasonCode         string `json:"reasonCode"`
	StopReason         string `json:"stopReason"`
	ProviderEvent      string `json:"providerEvent"`
	ProviderStatus     string `json:"providerStatus"`
	NetworkCode        string `json:"networkCode"`
	UpstreamStatus     int    `json:"upstreamStatus"`
	RequestCount       int    `json:"requestCount"`
	PartialOutput      bool   `json:"partialOutput"`
}

var piReleaseVersion = regexp.MustCompile(`^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$`)

func (d piFailureDiagnostics) logRun(ctx context.Context, e piEvent, elapsed time.Duration) {
	fields := []any{"requestId", requestID(ctx), "runId", e.Turn, "attemptId", e.Attempt, "outcome", e.Type, "protocol", d.protocol(), "durationMs", elapsed.Milliseconds(), "requests", d.RequestCount, "retries", d.Retries, "compactions", d.Compactions, "rssBytes", e.RSS}
	if d.InitMs != nil && piReleaseVersion.MatchString(d.SDKVersion) {
		fields = append(fields, "sdkVersion", d.SDKVersion, "initMs", *d.InitMs, "reused", d.Reused)
	}
	if d.FirstEventMs != nil {
		fields = append(fields, "firstEventMs", *d.FirstEventMs)
	}
	slog.InfoContext(ctx, "pi.worker.finish", fields...)
}

// Provider tool IDs and extension names may contain user data.
func workToolLogFields(e piEvent) []any {
	name := e.Name
	if !automaticWorkTool(name) {
		name = piDiagnosticEnum(name, "read", "ls", "find", "grep", "write", "edit", "bash", "powershell", "codemode", "library_import")
	}
	fields := []any{"runId", e.Turn, "attemptId", e.Attempt, "tool", name, "call", sourceKey(e.ID)}
	if e.ParentToolCallID != "" {
		fields = append(fields, "parent", sourceKey(e.ParentToolCallID))
	}
	return fields
}

func piDiagnosticEnum(value string, allowed ...string) string {
	if value == "" {
		return "none"
	}
	for _, item := range allowed {
		if value == item {
			return value
		}
	}
	return "unrecognized"
}

func knownProviderEvent(name string) string {
	return piDiagnosticEnum(name, "none", "response.created", "response.in_progress", "response.output_item.added", "response.output_item.done", "response.content_part.added", "response.content_part.done", "response.output_text.delta", "response.output_text.done", "response.function_call_arguments.delta", "response.function_call_arguments.done", "response.completed", "response.failed", "response.incomplete", "response.cancelled", "response.refusal.delta", "response.refusal.done", "error", "message", "ping", "message_start", "message_delta", "message_stop", "content_block_start", "content_block_delta", "content_block_stop")
}
func safeEventName(name string) string {
	if name == "" {
		return "none"
	}
	return diagnostics.SafeProviderEvent(name)
}
func (d piFailureDiagnostics) protocol() string {
	return piDiagnosticEnum(d.Protocol, "openai-responses", "openai-completions", "anthropic-messages", "google-generative-ai")
}
func (d piFailureDiagnostics) logUnknown(ctx context.Context, runID string) {
	if d.UnknownEventCount <= 0 {
		return
	}
	attempt, _ := ctx.Value(apiAttemptKey{}).(string)
	slog.InfoContext(ctx, "pi.worker.unknown_event", "requestId", requestID(ctx), "attemptId", attempt, "runId", runID, "protocol", d.protocol(), "unknownSseEvent", safeEventName(d.UnknownSseEvent), "unknownJsonType", safeEventName(d.UnknownJsonType), "unknownEventCount", min(10000, d.UnknownEventCount), "providerStatus", piDiagnosticEnum(d.ProviderStatus, "completed", "none"), "providerEvent", knownProviderEvent(d.ProviderEvent))
}

// A clean EOF with a pending Responses status proves only that no terminal
// was received. An unknown event is not evidence of a transport or policy error.
func (d piFailureDiagnostics) outcome() error {
	switch d.ReasonCode {
	case "content_policy":
		return providerStop("content_filter")
	case "refusal":
		return providerStop("refusal")
	case "output_limit":
		return providerStop("max_output_tokens")
	case "context_limit":
		return generationError(ErrorContext, "请求超过模型上下文上限")
	case "rate_limit":
		return generationError(ErrorLimit, "模型请求过于频繁，请稍后重试")
	case "provider_cancelled", "incomplete_response":
		return generationError(ErrorIncomplete, incompleteMessage)
	case "provider_error":
		if d.ProviderErrorCode == "model_not_found" {
			return generationError(ErrorModel, "模型不存在或不可用，请检查模型设置")
		}
		if d.ProviderEvent == "response.failed" || d.ProviderEvent == "error" || d.ProviderStatus == "failed" {
			return generationError(ErrorUpstream, "模型服务报告生成失败，请稍后重试")
		}
		if (d.ProviderStatus == "in_progress" || d.ProviderStatus == "queued") && (d.ProviderEvent == "unrecognized" || d.Protocol == "openai-responses") && (d.ProviderErrorCode == "none" || d.ProviderErrorCode == "") && d.UpstreamStatus == 200 {
			return generationError(ErrorIncomplete, incompleteMessage)
		}
	}
	return nil
}

const piNetworkMessage = "网络连接中断，请检查网络/代理后重试"

// interrupted reports a lost connection rather than a provider rejection: the
// request got no response (fetch_failed, with or without a transport code), or
// a valid stream stopped before a terminal status without an error of its own.
// A stream counts as valid once it streamed answer text or a recognized
// in-progress Responses event; one that never did (malformed data) stays a
// protocol failure. The worker reports both cases without an error code, so
// they are recognized from the closed diagnostic fields.
func (d piFailureDiagnostics) interrupted(partialOutput bool) bool {
	if d.ReasonCode == "fetch_failed" {
		return true
	}
	if d.Phase != "provider_stream" || d.ReasonCode != "provider_error" ||
		(d.ProviderErrorCode != "" && d.ProviderErrorCode != "none") ||
		d.ProviderEvent == "error" || d.ProviderEvent == "response.failed" {
		return false
	}
	switch d.ProviderStatus {
	case "in_progress", "queued":
		return partialOutput || d.PartialOutput || (d.ProviderEvent != "" && d.ProviderEvent != "none" && d.ProviderEvent != "unrecognized")
	case "", "none":
		return partialOutput || d.PartialOutput
	}
	return false
}

// piUpstreamMessage names the upstream status only; provider bodies stay out.
func piUpstreamMessage(status int) string {
	switch {
	case status == 502 || status == 503 || status == 504:
		return fmt.Sprintf("模型服务暂时不可用（HTTP %d），请稍后重试", status)
	case status >= 400 && status <= 599:
		return fmt.Sprintf("模型服务请求失败（HTTP %d）", status)
	default:
		return "模型服务请求失败"
	}
}

func logPiFailure(ctx context.Context, runID string, err error, d piFailureDiagnostics, partialOutput, canContinue bool, durationMs int64) {
	attempt, _ := ctx.Value(apiAttemptKey{}).(string)
	status := d.UpstreamStatus
	if status < 100 || status > 599 {
		status = 0
	}
	count := d.RequestCount
	if count < 0 || count > 10000 {
		count = 0
	}
	level := slog.LevelError
	if errorKind(err) == ErrorCanceled {
		level = slog.LevelInfo
	}
	slog.Log(ctx, level, "pi.worker.failed",
		"requestId", requestID(ctx), "attemptId", attempt, "runId", runID,
		"durationMs", durationMs, "errorCode", errorKind(err),
		"phase", piDiagnosticEnum(d.Phase, "starting", "request", "provider_stream", "completion", "checkpoint", "worker_start", "worker_stream"),
		"protocol", d.protocol(), "unknownSseEvent", safeEventName(d.UnknownSseEvent), "unknownJsonType", safeEventName(d.UnknownJsonType), "unknownEventCount", min(max(0, d.UnknownEventCount), 10000),
		"reasonCode", piDiagnosticEnum(d.ReasonCode, "refusal", "provider_cancelled", "rate_limit", "agent_failed", "http_error", "fetch_failed", "provider_error", "output_limit", "incomplete_response", "invalid_completion_status", "context_limit", "content_policy", "aborted", "missing_assistant", "empty_answer", "checkpoint_failed", "cancelled", "timeout", "worker_failed", "worker_interrupted", "event_incomplete", "invalid_event", "invalid_tool", "invalid_checkpoint", "invalid_completion", "unexpected_event", "worker_error"),
		"stopReason", piDiagnosticEnum(d.StopReason, "none", "stop", "length", "toolUse", "error", "aborted"),
		"providerEvent", knownProviderEvent(d.ProviderEvent),
		"providerStopReason", piDiagnosticEnum(d.ProviderStopReason, "none", "end_turn", "max_tokens", "tool_use", "refusal", "pause_turn", "stop_sequence", "sensitive", "stop", "length", "tool_calls", "content_filter", "function_call", "STOP", "MAX_TOKENS", "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION", "MALFORMED_FUNCTION_CALL", "UNEXPECTED_TOOL_CALL", "TOO_MANY_TOOL_CALLS"),
		"providerErrorCode", piDiagnosticEnum(d.ProviderErrorCode, "none", "server_error", "api_error", "overloaded_error", "rate_limit_error", "rate_limit_exceeded", "authentication_error", "permission_error", "invalid_request_error", "context_length_exceeded", "model_not_found", "insufficient_quota", "content_policy_violation", "content_filter", "bio_policy", "misalignment_policy_violation", "image_content_policy_violation"),
		"providerStatus", piDiagnosticEnum(d.ProviderStatus, "none", "completed", "incomplete", "in_progress", "failed", "cancelled", "queued"),
		"networkCode", piDiagnosticEnum(d.NetworkCode, "none", "ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"),
		"upstreamStatus", status, "requestCount", count,
		"partialOutput", partialOutput || d.PartialOutput, "canContinue", canContinue)
}
