import { safeProviderEvent } from "../../../packages/neoread-core/src/provider-event";

const knownEvents = new Set([
  "response.created",
  "response.in_progress",
  "response.output_item.added",
  "response.output_item.done",
  "response.content_part.added",
  "response.content_part.done",
  "response.output_text.delta",
  "response.output_text.done",
  "response.function_call_arguments.delta",
  "response.function_call_arguments.done",
  "response.completed",
  "response.failed",
  "response.incomplete",
  "response.refusal.delta",
  "response.refusal.done",
  "response.cancelled",
  "error",
  "message_start",
  "message_delta",
  "message_stop",
  "content_block_start",
  "content_block_delta",
  "content_block_stop",
  "ping",
  "message",
]);
const policyCodes = new Set([
  "content_filter",
  "content_policy_violation",
  "bio_policy",
  "misalignment_policy_violation",
  "image_content_policy_violation",
]);
const safetyStops = new Set([
  "sensitive",
  "content_filter",
  "SAFETY",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
]);

type Part = { type?: unknown };
type Item = { content?: (Part | null)[] };
type ProviderFrame = {
  type?: unknown;
  code?: unknown;
  error?: { code?: unknown; type?: unknown };
  status?: unknown;
  incomplete_details?: { reason?: unknown };
  output?: Item[];
  response?: ProviderFrame;
  item?: Item;
  part?: Part;
  choices?: ({
    index?: number;
    finish_reason?: string;
    delta?: { refusal?: unknown };
    message?: { refusal?: unknown };
  } | null)[];
  stop_reason?: string;
  delta?: { stop_reason?: string; stop_details?: { category?: string } };
  stop_details?: { category?: string };
  candidates?: { finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
};
const refused = (item?: Item) =>
  Array.isArray(item?.content) &&
  item.content.some((part) => part?.type === "refusal");

// Only controlled values cross the worker diagnostics boundary. Never copy an
// exception message, provider payload, URL, tool name or user-defined model ID.
export class RunDiagnostics {
  phase = "starting";
  reasonCode = "agent_failed";
  stopReason = "none";
  providerStopReason = "none";
  providerEvent = "none";
  providerStatus = "none";
  providerErrorCode = "none";
  upstreamStatus = 0;
  networkCode = "none";
  partialOutput = false;
  requestCount = 0;
  private readonly started = performance.now();
  private firstEventMs?: number;
  sdkVersion?: string;
  initMs?: number;
  reused?: boolean;
  retries = 0;
  compactions = 0;
  protocol = "";
  unknownSseEvent?: string;
  unknownJsonType?: string;
  unknownEventCount = 0;

  get rejected() {
    return (
      this.reasonCode === "content_policy" || this.reasonCode === "refusal"
    );
  }

  private unknown(name: string, sse: boolean) {
    if (knownEvents.has(name)) return;
    if (sse) this.unknownSseEvent ??= safeProviderEvent(name);
    else this.unknownJsonType ??= safeProviderEvent(name);
    this.unknownEventCount = Math.min(10000, this.unknownEventCount + 1);
  }

  request(protocol = "") {
    this.protocol = protocol;
    this.unknownSseEvent = this.unknownJsonType = undefined;
    this.unknownEventCount = 0;
    this.phase = "request";
    this.reasonCode = "agent_failed";
    this.stopReason =
      this.providerStopReason =
      this.providerEvent =
      this.providerStatus =
        "none";
    this.providerErrorCode = "none";
    this.upstreamStatus = 0;
    this.networkCode = "none";
    this.requestCount++;
  }

  response(status: number) {
    this.upstreamStatus = status;
    this.phase = status >= 400 ? "request" : "provider_stream";
    if (status >= 400) this.reasonCode = "http_error";
  }

  // Pi exposes JSON events, but not the SSE event field or JSON HTTP errors.
  // Observe the same stream with backpressure, without cloning or logging it.
  observe(response: Response): Response {
    if (!response.body) return response;
    const sse = response.headers
      .get("content-type")
      ?.includes("text/event-stream");
    let pending = "";
    let oversized = false;
    const decoder = new TextDecoder();
    const parse = (data: string) => {
      try {
        this.provider(JSON.parse(data));
      } catch {
        /* SDK owns malformed input. */
      }
    };
    const stream = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (bytes, controller) => {
          const text = decoder.decode(bytes, { stream: true });
          if (!sse) {
            if (pending.length + text.length > 65536) oversized = true;
            if (!oversized) pending += text;
          } else {
            let start = 0;
            while (start < text.length) {
              const end = text.indexOf("\n", start);
              const part = text.slice(start, end < 0 ? undefined : end);
              if (pending.length + part.length > 65536) oversized = true;
              if (!oversized) pending += part;
              if (end < 0) break;
              if (!oversized) {
                const line = pending.replace(/\r$/, "");
                if (line.startsWith("event:"))
                  this.unknown(line.slice(6).replace(/^ /, ""), true);
                // Some SDKs throw for an error envelope before the event callback.
                if (
                  line.startsWith("data:") &&
                  /"(?:error"\s*:\s*\{|type"\s*:\s*"error")/.test(line)
                )
                  parse(line.slice(5));
              }
              pending = "";
              oversized = false;
              start = end + 1;
            }
          }
          controller.enqueue(bytes);
        },
        flush: () => {
          if (!sse && !oversized) parse(pending + decoder.decode());
        },
      }),
    );
    return new Response(stream, response);
  }

  network(error: unknown) {
    this.reasonCode = "fetch_failed";
    // Node fetch wraps transport failures in TypeError.cause. Retain only
    // documented transport codes, never name/message/stack or the cause object.
    for (
      let depth = 0;
      depth < 4 && error && typeof error === "object";
      depth++
    ) {
      const value = error as { code?: unknown; cause?: unknown };
      if (
        typeof value.code === "string" &&
        [
          "ECONNRESET",
          "ECONNREFUSED",
          "ENOTFOUND",
          "EAI_AGAIN",
          "ETIMEDOUT",
          "UND_ERR_CONNECT_TIMEOUT",
          "UND_ERR_HEADERS_TIMEOUT",
          "UND_ERR_BODY_TIMEOUT",
          "UND_ERR_SOCKET",
          "CERT_HAS_EXPIRED",
          "DEPTH_ZERO_SELF_SIGNED_CERT",
          "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        ].includes(value.code)
      ) {
        this.networkCode = value.code;
        break;
      }
      error = value.cause;
    }
  }

  provider(value: unknown) {
    if (!value || typeof value !== "object") return;
    this.firstEventMs ??= Math.round(performance.now() - this.started);
    const event = value as ProviderFrame;
    if (this.rejected) return;
    if (typeof event.type === "string") {
      this.providerEvent = knownEvents.has(event.type)
        ? event.type
        : "unrecognized";
      if (this.providerEvent === "unrecognized") {
        this.unknown(event.type, false);
        // Extensions may have their own status or delta shapes. They are not
        // authoritative Responses terminals, even when the names sound alike.
        if (event.type.startsWith("response.")) return;
      }
    }
    const state = event.response ?? event;
    if (event.response || event.status !== undefined) {
      const status = state.status;
      this.providerStatus =
        typeof status === "string" &&
        [
          "completed",
          "incomplete",
          "in_progress",
          "failed",
          "cancelled",
          "queued",
        ].includes(status)
          ? status
          : "unrecognized";
    }
    const error = state.error ?? event.error;
    const code =
      error?.code ??
      error?.type ??
      (event.type === "error" ? event.code : undefined);
    if (code != null) {
      this.providerErrorCode =
        typeof code === "string" &&
        (policyCodes.has(code) ||
          [
            "server_error",
            "api_error",
            "overloaded_error",
            "rate_limit_error",
            "rate_limit_exceeded",
            "authentication_error",
            "permission_error",
            "invalid_request_error",
            "context_length_exceeded",
            "model_not_found",
            "insufficient_quota",
          ].includes(code))
          ? code
          : "unrecognized";
    }
    const choice = Array.isArray(event.choices)
      ? event.choices.find((c) => c?.index === 0 || c?.index === undefined)
      : undefined;
    const block = event.promptFeedback?.blockReason;
    const stop =
      choice?.finish_reason ??
      event.delta?.stop_reason ??
      event.stop_reason ??
      event.candidates?.[0]?.finishReason ??
      block;
    if (
      typeof stop === "string" &&
      (safetyStops.has(stop) || stop === "refusal")
    )
      this.providerStopReason = stop;
    const incomplete =
      state.status === "incomplete" || event.type === "response.incomplete";
    const details = event.delta?.stop_details ?? event.stop_details;
    if (
      policyCodes.has(this.providerErrorCode) ||
      (typeof error?.type === "string" && policyCodes.has(error.type)) ||
      safetyStops.has(stop ?? "") ||
      (incomplete && state.incomplete_details?.reason === "content_filter") ||
      (stop === "refusal" && details?.category === "cyber")
    )
      this.reasonCode = "content_policy";
    else if (
      stop === "refusal" ||
      block ||
      stop === "RECITATION" ||
      stop === "IMAGE_RECITATION" ||
      (typeof choice?.delta?.refusal === "string" && choice.delta.refusal) ||
      (typeof choice?.message?.refusal === "string" &&
        choice.message.refusal) ||
      event.type === "response.refusal.delta" ||
      event.type === "response.refusal.done" ||
      event.part?.type === "refusal" ||
      refused(event.item) ||
      (Array.isArray(state.output) && state.output.some(refused))
    )
      this.reasonCode = "refusal";
    else if (code === "rate_limit_exceeded" || code === "rate_limit_error")
      this.reasonCode = "rate_limit";
    else if (
      (error ||
        state.status === "failed" ||
        event.type === "response.failed" ||
        event.type === "error") &&
      this.upstreamStatus < 400
    )
      this.reasonCode = "provider_error";
    else if (
      state.status === "cancelled" ||
      event.type === "response.cancelled"
    )
      this.reasonCode = "provider_cancelled";
    else if (
      (event.type === "response.completed" && state.status !== "completed") ||
      (event.type === "response.incomplete" && state.status !== "incomplete")
    )
      this.reasonCode = "invalid_completion_status";
    else if (incomplete)
      this.reasonCode =
        state.incomplete_details?.reason === "max_output_tokens"
          ? "output_limit"
          : "incomplete_response";
    else if (
      stop === "length" ||
      stop === "max_tokens" ||
      stop === "MAX_TOKENS"
    )
      this.reasonCode = "output_limit";
  }

  assistant(
    stopReason: unknown,
    contextOverflow: boolean,
    rawStopReason?: string,
  ) {
    this.providerStopReason =
      rawStopReason === undefined
        ? this.providerStopReason
        : [
              "end_turn",
              "max_tokens",
              "tool_use",
              "refusal",
              "pause_turn",
              "stop_sequence",
              "sensitive",
              "stop",
              "length",
              "tool_calls",
              "content_filter",
              "function_call",
              "STOP",
              "MAX_TOKENS",
              "SAFETY",
              "RECITATION",
              "BLOCKLIST",
              "PROHIBITED_CONTENT",
              "SPII",
              "IMAGE_SAFETY",
              "IMAGE_PROHIBITED_CONTENT",
              "IMAGE_RECITATION",
              "MALFORMED_FUNCTION_CALL",
              "UNEXPECTED_TOOL_CALL",
              "TOO_MANY_TOOL_CALLS",
            ].includes(rawStopReason)
          ? rawStopReason
          : "unrecognized";
    this.stopReason =
      typeof stopReason === "string" &&
      ["stop", "length", "toolUse", "error", "aborted"].includes(stopReason)
        ? stopReason
        : "unrecognized";
    if (this.rejected) return;
    if (safetyStops.has(this.providerStopReason))
      this.reasonCode = "content_policy";
    else if (
      ["refusal", "RECITATION", "IMAGE_RECITATION"].includes(
        this.providerStopReason,
      )
    )
      this.reasonCode = "refusal";
    else if (contextOverflow) this.reasonCode = "context_limit";
    else if (stopReason === "length") this.reasonCode = "output_limit";
    else if (stopReason === "aborted") this.reasonCode = "aborted";
    else if (stopReason === "error" && this.reasonCode === "agent_failed")
      this.reasonCode = "provider_error";
  }

  failure(
    reasonCode:
      "missing_assistant" | "empty_answer" | "checkpoint_failed" | "cancelled",
  ) {
    this.phase =
      reasonCode === "checkpoint_failed" ? "checkpoint" : "completion";
    this.reasonCode = reasonCode;
  }

  snapshot() {
    return {
      protocol: this.protocol,
      unknownSseEvent: this.unknownSseEvent,
      unknownJsonType: this.unknownJsonType,
      unknownEventCount: this.unknownEventCount,
      phase: this.phase,
      reasonCode: this.reasonCode,
      stopReason: this.stopReason,
      providerStopReason: this.providerStopReason,
      providerEvent: this.providerEvent,
      providerStatus: this.providerStatus,
      providerErrorCode: this.providerErrorCode,
      upstreamStatus: this.upstreamStatus,
      networkCode: this.networkCode,
      partialOutput: this.partialOutput,
      requestCount: this.requestCount,
      firstEventMs: this.firstEventMs,
      sdkVersion: this.sdkVersion,
      initMs: this.initMs,
      reused: this.reused,
      retries: this.retries,
      compactions: this.compactions,
    };
  }
}
