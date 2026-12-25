import type { AgentRequest } from "./protocol";

type Part = { text?: string; type?: string };
type Message = { role: string; content?: string | Part[] };
// Projection of the fields shared by the supported SDK callbacks. The rest
// (including tools and native reasoning) stays untouched on the original object.
interface ProviderPayload {
  instructions?: string;
  messages?: Message[];
  input?: Message[] | string;
  system?: Part[] | string;
  config?: {
    systemInstruction?: string;
    thinkingConfig?: unknown;
    maxOutputTokens?: number;
  };
  store?: boolean;
  stream?: boolean;
}

// Apply the host's wire options once, in Pi's last pre-serialization callback.
// Never round-trip request bodies through JSON in the network interceptor.
export function providerPayload(
  input: AgentRequest,
  workDir: string | undefined,
  value: unknown,
) {
  if (!input.payload || !value || typeof value !== "object") return value;
  const cwd = workDir ? `\n<cwd>\n${workDir}\n</cwd>` : "";
  const payload: ProviderPayload = value;
  // GoogleGenAI's onPayload sees SDK parameters, before config is split
  // into wire-level generationConfig, systemInstruction and tools.
  if (input.model.api === "google-generative-ai") {
    const config = payload.config;
    if (!config) throw new Error("Google 模型请求缺少配置");
    if (cwd && typeof config.systemInstruction === "string")
      config.systemInstruction = config.systemInstruction
        .replace(cwd, "")
        .trimEnd();
    delete config.thinkingConfig;
    delete config.maxOutputTokens;
    Object.assign(config, input.payload.generationConfig);
    return payload;
  }
  if (cwd && typeof payload.instructions === "string")
    payload.instructions = payload.instructions.replace(cwd, "").trimEnd();
  if (cwd) {
    for (const item of payload.messages ??
      (Array.isArray(payload.input) ? payload.input : [])) {
      if (item.role !== "system" && item.role !== "developer") continue;
      if (typeof item.content === "string")
        item.content = item.content.replace(cwd, "").trimEnd();
      else
        for (const part of item.content ?? []) {
          if (typeof part.text === "string")
            part.text = part.text.replace(cwd, "").trimEnd();
        }
    }
    for (const part of Array.isArray(payload.system) ? payload.system : []) {
      if (typeof part.text === "string")
        part.text = part.text.replace(cwd, "").trimEnd();
    }
  }
  for (const field of [
    "reasoning_effort",
    "reasoning",
    "thinking",
    "output_config",
    "reasoning_split",
    "max_tokens",
    "max_completion_tokens",
    "max_output_tokens",
  ])
    Reflect.deleteProperty(payload, field);
  Object.assign(payload, input.payload);
  if (
    !input.connection &&
    input.model.api === "openai-completions" &&
    Array.isArray(payload.messages)
  ) {
    for (const message of payload.messages) {
      if (
        message.role !== "user" ||
        !Array.isArray(message.content) ||
        message.content.length !== 1
      )
        continue;
      const [part] = message.content;
      if (part?.type === "text" && typeof part.text === "string")
        message.content = part.text;
    }
  }
  if (input.connection?.provider === "openai") {
    payload.store = false;
    payload.stream = true;
    for (const field of [
      "background",
      "conversation",
      "max_output_tokens",
      "max_tool_calls",
      "metadata",
      "moderation",
      "multi_agent",
      "prompt",
      "prompt_cache_retention",
      "safety_identifier",
      "temperature",
      "top_logprobs",
      "top_p",
      "truncation",
      "user",
      "previous_response_id",
    ])
      Reflect.deleteProperty(payload, field);
  }
  return payload;
}
