import type * as PiSdk from "@earendil-works/pi-coding-agent";
import { RunDiagnostics } from "./run-diagnostics";
import { providerPayload } from "./provider-payload";
import { connectionRuntime } from "./connections";
import type {
  AgentSession,
  ModelRuntime,
  SessionManager,
  ResourceLoader,
  FileEntry,
} from "@earendil-works/pi-coding-agent";
import {
  createProvider,
  normalizeContext,
  type AuthResult,
  InMemoryCredentialStore,
  InMemoryModelsStore,
  isRetryableAssistantError,
  isContextOverflow,
  type Api,
  type Model,
  type ProviderStreams,
  type StreamOptions,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import {
  hostTools,
  workGate,
  type BeforeTool,
  type CallTool,
} from "./neoread-extension";
import { traceJSON, traceResult } from "./work-trace";
import { loadChatSkills } from "./skills";

import type { AgentRequest } from "./protocol";
export interface AgentCheckpoint {
  entries: FileEntry[];
  canContinue: boolean;
}
export interface AgentSteering {
  receive?: (id: string, text: string) => void;
}

export class AgentRunError extends Error {
  constructor(
    message: string,
    readonly canContinue: boolean,
  ) {
    super(message);
  }
}

// 不把中断在工具执行过程中的状态当作可续接模型请求，避免重跑结果未知的工具。
const retryableCheckpointError = "NeoRead 可重试的模型调用错误";

function canContinueSession(manager: SessionManager): boolean {
  const messages = manager.buildSessionProjection().messages;
  const pending = new Set<string>();
  for (const message of messages) {
    if (
      message.role === "assistant" &&
      message.stopReason !== "error" &&
      message.stopReason !== "aborted"
    )
      for (const part of message.content)
        if (part.type === "toolCall") pending.add(part.id);
    if (message.role === "toolResult") pending.delete(message.toolCallId);
  }
  if (pending.size) return false;
  const last = messages.at(-1);
  return (
    !!last &&
    (last.role === "user" ||
      last.role === "custom" ||
      last.role === "toolResult" ||
      (last.role === "assistant" &&
        (last.errorMessage === retryableCheckpointError ||
          isRetryableAssistantError(last)) &&
        !isContextOverflow(last)))
  );
}

export type AgentEvent = { type: string; [key: string]: unknown };

/** What one run hands to a session that may outlive it. */
type RunBinding = {
  workDir: string;
  fetchModel: typeof fetch;
  input: AgentRequest;
  emit: (event: AgentEvent) => void;
  callTool: CallTool;
  signal: AbortSignal;
  diagnostics: RunDiagnostics;
  reportedCacheRead?: boolean;
  checkpointBarrier: Promise<void>;
  checkpointFailure?: Error;
  beforeTool?: BeforeTool;
  operation?: WorkspaceOperation;
};

// Pi normalizes an absent cache count to zero. Check the original protocol
// field before exposing that zero as a measured hit rate.
function reportsCacheRead(raw: unknown) {
  const event = raw as {
    usage?: {
      prompt_tokens_details?: { cached_tokens?: number };
      prompt_cache_hit_tokens?: number;
      cached_tokens?: number;
      cache_read_input_tokens?: number;
    };
    message?: { usage?: { cache_read_input_tokens?: number } };
    response?: {
      usage?: { input_tokens_details?: { cached_tokens?: number } };
    };
    usageMetadata?: { cachedContentTokenCount?: number };
  };
  const value =
    event?.usage?.prompt_tokens_details?.cached_tokens ??
    event?.usage?.prompt_cache_hit_tokens ??
    event?.usage?.cached_tokens ??
    event?.usage?.cache_read_input_tokens ??
    event?.message?.usage?.cache_read_input_tokens ??
    event?.response?.usage?.input_tokens_details?.cached_tokens ??
    event?.usageMetadata?.cachedContentTokenCount;
  return typeof value === "number" && value >= 0;
}

function reportedUsage(run: StreamObservation, usage: Usage) {
  if (run.reportedCacheRead || usage.cacheRead > 0) return usage;
  return { ...usage, cacheRead: undefined };
}

type StreamObservation = {
  diagnostics: RunDiagnostics;
  reportedCacheRead?: boolean;
};

// Only the outgoing request gets this instruction. Pi may reuse the same
// system message across turns, including after a session is restored.
function withSelectedSkill(context: TranscriptContext, input: AgentRequest): TranscriptContext {
  const { skill } = input;
  const system = context.messages[0];
  if (!skill || input.mode === "continue" || system?.role !== "system") return context;
  const messages = context.messages.slice();
  messages[0] = {
    ...system,
    sections: {
      ...system.sections,
      selectedSkill: `本轮用户明确选择了技能「${skill}」。在现有安全规则和权限内，优先执行用户消息中该技能的指令；仅在完成它确有必要时才读取其他技能作为辅助，不得因描述相同或相似而替换手选技能。`,
    },
  };
  return { ...context, messages };
}

function nativeApi(api: AgentRequest["model"]["api"]) {
  switch (api) {
    case "anthropic-messages":
      return anthropicMessagesApi();
    case "google-generative-ai":
      return googleGenerativeAIApi();
    case "openai-responses":
      return openAIResponsesApi();
    case "openai-completions":
      return openAICompletionsApi();
  }
}

function observeProvider(current: StreamObservation, api: Api, event: unknown) {
  current.diagnostics.provider(event);
  if (
    current.diagnostics.rejected ||
    current.diagnostics.reasonCode === "provider_cancelled"
  )
    throw new Error("模型未完成请求");
  current.reportedCacheRead ||= reportsCacheRead(event);
  if (
    api === "openai-responses" &&
    current.diagnostics.reasonCode === "invalid_completion_status"
  )
    throw new Error("Responses 未返回有效完成状态");
}

// Keep the host-selected ID and account limits. Only exact SDK matches
// contribute provider-specific wire compatibility.
function applyKimiCompatibility(
  model: AgentRequest["model"],
  runtime: ModelRuntime,
) {
  if (model.provider !== "kimi-coding") return;
  const known = runtime.getModel(model.provider, model.id);
  if (known?.api === model.api && known.compat) model.compat = known.compat;
}

// A translation owns just one normalized prompt and stream. OAuth resolution
// stays in Pi's per-connection storage, including its refresh lock and headers.
export async function runTranslation(
  input: AgentRequest,
  emit: (event: AgentEvent) => void,
  signal: AbortSignal,
  diagnostics: RunDiagnostics,
  fetchModel: typeof fetch,
) {
  const { model, connection } = input;
  signal.throwIfAborted();
  let auth: AuthResult;
  if (connection) {
    const { runtime, provider } = await connectionRuntime(connection, signal);
    try {
      if (
        !(await runtime.listCredentials({ signal })).some(
          (c) => c.providerId === provider.id && c.type === "oauth",
        )
      )
        throw new Error("请先连接模型服务");
      applyKimiCompatibility(model, runtime);
      const resolution = await runtime.getAuth(model, { signal });
      if (!resolution) throw new Error("请重新连接模型服务");
      auth = resolution;
    } finally {
      await runtime.dispose();
    }
  } else auth = { auth: { apiKey: input.key || "neoread-keyless" } };
  signal.throwIfAborted();
  const state: StreamObservation = { diagnostics };
  const context = normalizeContext({
    systemPrompt: input.system,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: input.prompt },
          ...(input.images ?? []),
        ],
        timestamp: Date.now(),
      },
    ],
  });
  const stream = nativeApi(model.api).streamSimple(model, context, {
    fetch: fetchModel,
    apiKey: auth.auth.apiKey,
    headers: auth.auth.headers,
    env: auth.env,
    signal,
    maxRetries: 0,
    onProviderStreamEvent: (event) => observeProvider(state, model.api, event),
    onPayload: (payload) => providerPayload(input, undefined, payload),
  });
  for await (const event of stream) {
    signal.throwIfAborted();
    if (event.type === "text_delta" || event.type === "thinking_delta") {
      if (event.delta) {
        diagnostics.partialOutput = true;
        emit({
          type: event.type === "text_delta" ? "draft" : "reasoning",
          text: event.delta,
        });
      }
      continue;
    }
    if (event.type !== "error" && event.type !== "done") continue;
    const message = event.type === "error" ? event.error : event.message;
    diagnostics.assistant(
      message.stopReason,
      isContextOverflow(message),
      message.rawStopReason,
    );
    const complete =
      event.type === "done" &&
      event.reason === "stop" &&
      message.stopReason === "stop" &&
      diagnostics.reasonCode === "agent_failed" &&
      (model.api !== "openai-responses" ||
        (diagnostics.providerEvent === "response.completed" &&
          diagnostics.providerStatus === "completed"));
    emit({
      type: "usage",
      model: message.model,
      usage: reportedUsage(state, message.usage),
      status: complete ? "complete" : "failed",
    });
    if (!complete) throw new Error("模型未正常完成翻译");
    const text = message.content
      .filter((p) => p.type === "text")
      .map((p) => p.text)
      .join("");
    if (!text.trim()) {
      diagnostics.failure("empty_answer");
      throw new Error("模型未返回译文");
    }
    return { text };
  }
  diagnostics.failure("missing_assistant");
  throw new Error("翻译流缺少终态");
}

type AgentState = {
  mcp: { read?: () => { name: string; state: string; tools: number }[] };
  sdkVersion: string;
  binding: { run?: RunBinding };
  workspace: boolean;
  session: AgentSession;
  manager: SessionManager;
  modelRuntime: ModelRuntime;
  connected: boolean;
  extensionsBound: boolean;
  reuse?: string;
  entries?: string;
  leaf?: string | null;
};

// A Work process keeps its Pi session between runs, as an interactive pi does,
// so extensions and MCP connections stay up. A run continues it while the
// host's saved entries still end where the previous run left the session.
export interface WorkSlot {
  kept?: AgentState;
}

/** Ends the kept Work session; its extensions close their MCP servers. */
export async function closeKeptSession(slot: WorkSlot) {
  const state = slot.kept;
  slot.kept = undefined;
  if (state) await disposeState(state);
}

async function disposeState(state: AgentState) {
  try {
    if (state.workspace)
      await state.session.extensionRunner.emit({
        type: "session_shutdown",
        reason: "quit",
      });
  } finally {
    state.session.dispose();
    await state.modelRuntime.dispose();
  }
}

function reuseKey(input: AgentRequest) {
  return JSON.stringify([
    input.model,
    input.connection,
    input.payload,
    input.effort,
    input.system,
    input.tools,
    input.workspace,
    input.disableRetry,
    input.workTrace,
    input.durableCheckpoints,
    input.skillRevision,
  ]);
}

type WorkspaceOperation = (
  args: unknown,
  signal?: AbortSignal,
) => Promise<string>;

/** The host owns the accepted entry tree. Only explicit Work sessions discover workspace resources. */
export async function runAgent(
  input: AgentRequest,
  emit: (event: AgentEvent) => void,
  callTool: CallTool,
  signal: AbortSignal,
  saveCheckpoint?: (checkpoint: AgentCheckpoint) => Promise<void>,
  diagnostics = new RunDiagnostics(),
  workDir = process.cwd(),
  slot?: WorkSlot,
  steering?: AgentSteering,
  approve?: (
    id: string,
    name: string,
    args: unknown,
    parent?: string,
  ) => Promise<void>,
  operation?: WorkspaceOperation,
  fetchModel: typeof fetch = fetch,
) {
  const model = input.model;
  const run: RunBinding = {
    operation,
    workDir,
    fetchModel,
    input,
    emit,
    callTool,
    signal,
    diagnostics,
    checkpointBarrier: Promise.resolve(),
  };
  const initStarted = performance.now();
  const reuse =
    slot && input.workspace && input.mode !== "continue"
      ? reuseKey(input)
      : undefined;
  let state: AgentState;
  const kept = slot?.kept;
  if (
    slot &&
    kept &&
    reuse === kept.reuse &&
    kept.manager.getLeafId() === kept.leaf &&
    JSON.stringify(input.entries ?? []) === kept.entries
  ) {
    state = kept;
    slot.kept = undefined;
    state.binding.run = run;
  } else {
    if (slot) await closeKeptSession(slot);
    state = await createState(run, workDir);
  }
  const { session, manager } = state;
  // Avoid pre-approving a later call against a file an earlier call in
  // the same model response has not yet changed.
  if (approve) session.agent.toolExecution = "sequential";
  diagnostics.sdkVersion = state.sdkVersion;
  diagnostics.reused = state === kept;
  diagnostics.initMs = Math.round(performance.now() - initStarted);
  const workspace = input.workspace;
  const bridgedTools = new Set(input.tools.map((tool) => tool.name));
  const snapshot = (): FileEntry[] => {
    const entries = JSON.parse(
      JSON.stringify([manager.getHeader(), ...manager.getEntries()]),
    ) as FileEntry[];
    // Provider errors can echo credentials. Persist only the retry decision for
    // account connections; keep existing key redaction for custom API requests.
    for (const entry of entries) {
      if (
        entry.type !== "message" ||
        entry.message.role !== "assistant" ||
        !entry.message.errorMessage
      )
        continue;
      if (input.connection) {
        entry.message.errorMessage =
          isRetryableAssistantError(entry.message) &&
          !isContextOverflow(entry.message)
            ? retryableCheckpointError
            : "NeoRead 模型调用失败";
      } else if (input.key) {
        entry.message.errorMessage = entry.message.errorMessage
          .split(input.key)
          .join("[redacted]");
      }
    }
    return entries;
  };
  const checkpoint = (
    canContinue = !signal.aborted && canContinueSession(manager),
    onSaved?: () => void,
  ) => {
    if (!input.durableCheckpoints || !saveCheckpoint) {
      onSaved?.();
      return;
    }
    if (run.checkpointFailure) return;
    const value = { entries: snapshot(), canContinue };
    run.checkpointBarrier = run.checkpointBarrier.then(() => {
      const saved = saveCheckpoint(value);
      return onSaved ? saved.then(onSaved) : saved;
    });
    void run.checkpointBarrier.catch(() => {
      if (!signal.aborted)
        run.checkpointFailure = new Error("会话进度保存失败");
      void session.abort();
    });
  };
  // Parallel and nested tools share the host's serial RPC consumer. Start
  // the timeout only when this decision can be presented, not while queued.
  let approvalQueue = Promise.resolve();
  run.beforeTool = async (id, name, args, abort, parent) => {
    // Invalidate the saved position before executing anything that might have side effects.
    checkpoint(false);
    await run.checkpointBarrier;
    signal.throwIfAborted();
    abort?.throwIfAborted();
    if (approve) {
      const decision = approvalQueue.then(() => {
        signal.throwIfAborted();
        abort?.throwIfAborted();
        return approve(id, name, args, parent);
      });
      approvalQueue = decision.catch(() => {});
      await decision;
      signal.throwIfAborted();
      abort?.throwIfAborted();
    }
  };
  const maxToolRounds = 255;
  let rounds = 0;
  const stop = () => {
    void session.abort();
  };
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const hasLibraryTools = input.tools.some((tool) =>
    tool.name.startsWith("library_"),
  );
  const lastToolPreview = new Map<string, number>();
  let acceptingSteering = false;
  let completedWorkDraft = false;
  let pendingSteering: Map<object, string> | undefined;
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "agent_start") acceptingSteering = true;
    if (event.type === "agent_end") acceptingSteering = false;
    if (
      workspace &&
      !signal.aborted &&
      (event.type === "tool_execution_start" ||
        event.type === "tool_execution_update" ||
        event.type === "tool_execution_end") &&
      !bridgedTools.has(event.toolName)
    ) {
      if (event.type === "tool_execution_start") {
        const args = traceJSON(event.args);
        emit({
          type: "workspace_tool",
          id: event.toolCallId,
          name: event.toolName,
          status: "running",
          args: args.value,
          truncated: args.truncated,
        });
      } else if (event.type === "tool_execution_update") {
        const now = performance.now();
        if (now - (lastToolPreview.get(event.toolCallId) ?? -Infinity) >= 125) {
          const preview = traceResult(event.partialResult, event.toolName);
          if (preview.text || preview.result !== undefined || preview.diff) {
            lastToolPreview.set(event.toolCallId, now);
            emit({
              type: "workspace_tool",
              id: event.toolCallId,
              name: event.toolName,
              status: "running",
              ...preview,
            });
          }
        }
      } else if (event.type === "tool_execution_end") {
        lastToolPreview.delete(event.toolCallId);
        emit({
          type: "workspace_tool",
          id: event.toolCallId,
          name: event.toolName,
          parentToolCallId: event.parentToolCallId,
          status: event.isError ? "failed" : "completed",
          durationMs: event.durationMs,
          ...traceResult(event.result, event.toolName),
        });
      }
    }
    if (
      (hasLibraryTools || input.workTrace) &&
      event.type === "tool_execution_end" &&
      event.isError &&
      event.durationMs === undefined &&
      (event.toolName.startsWith("library_") ||
        (input.workTrace &&
          (!workspace || bridgedTools.has(event.toolName)))) &&
      !signal.aborted
    ) {
      // Pi can reject a tool before execute() sends anything to Go. Do not
      // forward validator output, which can contain the model's arguments.
      emit({
        type: "tool_rejected",
        id: event.toolCallId,
        name: event.toolName,
      });
    }
    // message_end 的公开通知先于 SDK append；微任务排在同步持久化之后。
    if (
      event.type === "message_end" &&
      (event.message.role === "user" || event.message.role === "custom")
    ) {
      const message = event.message;
      const id = pendingSteering?.get(message);
      // A steer can follow a normal stop, not just a tool turn. Commit that
      // completed text to the timeline before checkpointing the new input.
      if (id !== undefined && completedWorkDraft) {
        completedWorkDraft = false;
        emit({ type: "draft", reset: true, text: "", keep: true });
      }
      queueMicrotask(() => {
        checkpoint(
          undefined,
          id === undefined
            ? undefined
            : () => {
                if (signal.aborted) return;
                pendingSteering?.delete(message);
                emit({ type: "steer", id, status: "applied" });
              },
        );
      });
    }
    if (
      event.type === "turn_end" ||
      (event.type === "compaction_end" && event.result)
    )
      checkpoint();
    if (event.type === "auto_retry_start") {
      diagnostics.retries++;
      emit({
        type: "activity",
        message: "模型连接暂时中断，正在继续当前请求",
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
      });
    }
    if (event.type === "compaction_end" && event.result)
      diagnostics.compactions++;
    if (event.type === "turn_start") ++rounds;
    if (
      event.type === "turn_end" &&
      rounds === maxToolRounds &&
      event.message.role === "assistant" &&
      event.message.content.some((part) => part.type === "toolCall")
    ) {
      session.agent.steer({
        role: "user",
        content: [
          {
            type: "text",
            text: "本轮工具调用已接近预算，请关注剩余时间和上下文，优先补充必要证据并尽快完成回答。",
          },
        ],
        timestamp: Date.now(),
      });
    }
    if (event.type === "message_start" && event.message.role === "assistant") {
      completedWorkDraft = false;
      emit({ type: "draft", reset: true, text: "" });
    }
    if (event.type === "message_update") {
      const delta = event.assistantMessageEvent;
      if (delta.type === "text_delta" || delta.type === "thinking_delta") {
        if (delta.delta) diagnostics.partialOutput = true;
        emit({
          type: delta.type === "text_delta" ? "draft" : "reasoning",
          text: delta.delta,
        });
      }
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      const m = event.message;
      diagnostics.assistant(
        m.stopReason,
        isContextOverflow(m),
        m.rawStopReason,
      );
      emit({
        type: "usage",
        model: m.model,
        usage: reportedUsage(run, m.usage),
        status:
          m.stopReason === "aborted"
            ? "cancelled"
            : m.stopReason === "error" || m.stopReason === "length"
              ? "failed"
              : "complete",
      });
      const hasTool = m.content.some((part) => part.type === "toolCall");
      completedWorkDraft = !!input.workTrace && !hasTool && m.stopReason === "stop";
      if (hasTool)
        emit({
          type: "draft",
          reset: true,
          text: "",
          keep:
            input.workTrace && m.stopReason === "toolUse" ? true : undefined,
        });
    }
    if (event.type === "compaction_end" && event.result?.usage) {
      emit({
        type: "usage",
        model: model.id,
        usage: reportedUsage(run, event.result.usage),
      });
    }
    if (event.type === "compaction_start")
      emit({ type: "activity", message: "正在整理对话上下文" });
  });
  try {
    if (steering) {
      steering.receive = (id, text) => {
        if (!acceptingSteering || !session.isStreaming || signal.aborted) {
          emit({ type: "steer", id, status: "not-applied" });
          return;
        }
        // Pi projects custom messages as user text, without expanding commands or templates.
        const message = {
          role: "custom" as const,
          customType: "neoread_steer",
          content: text,
          details: { id, runId: input.runId },
          display: false,
          timestamp: Date.now(),
        };
        (pendingSteering ??= new Map()).set(message, id);
        session.agent.steer(message);
      };
    }
    signal.throwIfAborted();
    if (!state.connected)
      await state.modelRuntime.setRuntimeApiKey(
        input.model.provider,
        input.key || "neoread-keyless",
      );
    if (workspace && !state.extensionsBound) {
      // Without a UI, Pi drops extension notices such as MCP servers that
      // failed or need sign-in. Keep every other UI call as Pi's no-op.
      const quiet = session.extensionRunner.getUIContext();
      await session.bindExtensions({
        uiContext: Object.assign(Object.create(quiet), {
          notify: (message: string, type = "info") =>
            console.error(`[pi ${type}] ${message.startsWith("MCP ") ? "MCP connection needs attention" : message}`),
        }),
        onError: (failure) => {
          console.error(
            `[pi extension] ${failure.event} failed ${failure.extensionPath}: ${failure.stack ?? failure.error}`,
          );
          state.binding.run?.emit({
            type: "activity",
            message: "Pi 工作区扩展执行出错",
          });
        },
      });
      state.extensionsBound = true;
      signal.throwIfAborted();
    }
    if (input.mode === "continue") {
      await session.sendCustomMessage(
        {
          customType: "neoread_resume",
          content: "继续完成上一条尚未完成的请求，沿用已有工具结果。",
          display: false,
        },
        { triggerTurn: true },
      );
    } else {
      const { skill } = input;
      if (skill && !session.resourceLoader.getSkills().skills.some((entry) => entry.name === skill))
        throw new Error("所选技能不可用");
      await session.prompt(skill ? `/skill:${skill} ${input.prompt}` : input.prompt, {
        images: input.images,
        expandPromptTemplates: !!skill,
      });
    }
    await session.waitForIdle();
    signal.throwIfAborted();
    const last = session.messages.at(-1);
    if (
      (!last || last.role !== "assistant") &&
      diagnostics.reasonCode === "agent_failed"
    )
      diagnostics.failure("missing_assistant");
    if (
      diagnostics.rejected ||
      diagnostics.reasonCode === "provider_cancelled" ||
      diagnostics.reasonCode === "incomplete_response" ||
      diagnostics.reasonCode === "rate_limit"
    )
      throw new Error("模型未完成请求");
    if (!last || last.role !== "assistant" || last.stopReason !== "stop")
      throw new Error(
        last?.role === "assistant"
          ? last.errorMessage || `模型未正常完成：${last.stopReason}`
          : "模型未返回完整回答",
      );
    const text = last.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
    if (!text.trim()) {
      diagnostics.failure("empty_answer");
      throw new Error("模型未返回回答");
    }
    await run.checkpointBarrier;
    if (run.checkpointFailure) throw run.checkpointFailure;
    const entries = snapshot();
    // Redacted entries are authoritative; don't retain an unredacted session.
    if (
      slot &&
      reuse &&
      !entries.some(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "assistant" &&
          entry.message.errorMessage,
      )
    ) {
      state.reuse = reuse;
      state.entries = JSON.stringify(entries);
      state.leaf = manager.getLeafId();
      slot.kept = state;
    }
    return { text, entries, mcp: state.mcp.read?.() };
  } catch (error) {
    const canContinue =
      !signal.aborted && !run.checkpointFailure && canContinueSession(manager);
    if (canContinue) {
      const projected = manager.buildSessionProjection().entries;
      const last = [...projected]
        .reverse()
        .find((entry) => entry.messages.length > 0);
      if (
        last?.sourceEntry.type === "message" &&
        last.sourceEntry.message.role === "assistant" &&
        last.sourceEntry.message.stopReason === "error"
      )
        manager.appendContextEdit(last.sourceEntry.id, null);
    }
    if (!signal.aborted) checkpoint(canContinue);
    try {
      await run.checkpointBarrier;
    } catch {
      /* 持久化失败不能宣称可续接。 */
    }
    if (signal.aborted) diagnostics.failure("cancelled");
    if (run.checkpointFailure) diagnostics.failure("checkpoint_failed");
    throw new AgentRunError(
      run.checkpointFailure?.message ??
        (error instanceof Error ? error.message : "Agent 运行失败"),
      canContinue && !run.checkpointFailure && !signal.aborted,
    );
  } finally {
    if (steering) steering.receive = undefined;
    if (pendingSteering?.size) {
      // An aborted Pi loop can leave steering in its queue. Never carry it into another run.
      session.agent.clearSteeringQueue();
      for (const id of pendingSteering.values())
        emit({ type: "steer", id, status: "not-applied" });
    }
    signal.removeEventListener("abort", stop);
    unsubscribe();
    state.binding.run = undefined;
    if (slot?.kept !== state) await disposeState(state);
  }
}

async function createState(
  run: RunBinding,
  workDir: string,
): Promise<AgentState> {
  const sdk = await import("@earendil-works/pi-coding-agent");
  const { input, signal } = run;
  signal.throwIfAborted();
  const model = input.model;
  const connected = input.connection
    ? await connectionRuntime(input.connection, signal)
    : undefined;
  if (connected) applyKimiCompatibility(model, connected.runtime);
  const modelRuntime =
    connected?.runtime ??
    (await sdk.ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsStore: new InMemoryModelsStore(),
      modelsPath: null,
      refreshOnCreate: false,
      allowModelNetwork: false,
      signal,
    }));
  try {
    return await initializeSession(run, workDir, modelRuntime, connected, sdk);
  } catch (error) {
    await modelRuntime.dispose();
    throw error;
  }
}

async function initializeSession(
  run: RunBinding,
  workDir: string,
  modelRuntime: ModelRuntime,
  connected: Awaited<ReturnType<typeof connectionRuntime>> | undefined,
  sdk: typeof PiSdk,
) {
  const {
    createAgentSession,
    createCodemodeExtension,
    createMcpExtension,
    createToolSearchExtension,
    DefaultResourceLoader,
    createExtensionRuntime,
    SessionManager,
    SettingsManager,
  } = sdk;
  const { input, signal } = run;
  const model = input.model;
  // Closures below read the current run: a kept session outlives this one.
  const binding: AgentState["binding"] = { run };
  const currentRun = () => {
    const current = binding.run;
    if (!current) throw new Error("运行已结束");
    current.signal.throwIfAborted();
    return current;
  };
  const streams = nativeApi(model.api);
  // SDK 在自己的重试/压缩循环中发起下一次请求；只在请求边界等待宿主持久化。
  const withCheckpoint = <T extends StreamOptions>(
    current: RunBinding,
    options?: T,
  ) => ({
    ...options,
    fetch: current.fetchModel,
    ...(model.api === "openai-responses" && { maxRetries: 0 }),
    onProviderStreamEvent: async (event: unknown, currentModel: Model<Api>) => {
      observeProvider(current, model.api, event);
      await options?.onProviderStreamEvent?.(event, currentModel);
    },
    onPayload: async (payload: unknown, currentModel: Model<Api>) => {
      current.reportedCacheRead = false;
      await current.checkpointBarrier;
      current.signal.throwIfAborted();
      const transformed = await options?.onPayload?.(payload, currentModel);
      return providerPayload(
        current.input,
        current.workDir,
        transformed ?? payload,
      );
    },
  });
  const api: ProviderStreams = {
    stream: (model, context, options) => {
      const current = currentRun();
      return streams.stream(
        model,
        withSelectedSkill(context, current.input),
        withCheckpoint(current, options),
      );
    },
    streamSimple: (model, context, options) => {
      const current = currentRun();
      return streams.streamSimple(
        model,
        withSelectedSkill(context, current.input),
        withCheckpoint(current, options),
      );
    },
  };
  const provider = createProvider({
    id: model.provider,
    name: "NeoRead",
    baseUrl: model.baseUrl,
    models: [model],
    auth: connected?.provider.auth ?? {
      apiKey: {
        name: "NeoRead API",
        resolve: async () => ({
          auth: { apiKey: currentRun().input.key || "neoread-keyless" },
        }),
      },
    },
    api,
  });
  modelRuntime.registerNativeProvider(provider);
  if (
    connected &&
    !(await modelRuntime.listCredentials({ signal })).some(
      (credential) =>
        credential.providerId === model.provider && credential.type === "oauth",
    )
  ) {
    throw new Error("请先连接模型服务");
  }
  const workspace = input.workspace;
  const cwd = workspace?.directory ?? workDir;
  const agentDir = workspace?.agentDir ?? cwd;
  const mcp: AgentState["mcp"] = {};
  const sessionSettings = {
    retry: {
      enabled: !input.disableRetry,
      maxRetries: 2,
      baseDelayMs: 500,
      maxAgentDelayMs: 2000,
      provider: { maxRetries: 0 },
    },
    cacheWarming: "off",
    compaction: {
      enabled: true,
      // SDK 使用严格 >，预留 20% 使整数用量超过 80% 时压缩。
      reserveTokens: Math.ceil(model.contextWindow * 0.2),
      keepRecentTokens: Math.min(12000, Math.floor(model.contextWindow / 3)),
    },
  } as const;
  const native =
    workspace?.permission === "default" ||
    workspace?.permission === "full-access";
  const trusted =
    workspace?.permission === "full-access" && workspace.extensions === true;
  const settings = trusted
    ? SettingsManager.create(cwd, agentDir, { projectTrusted: true })
    : SettingsManager.inMemory(sessionSettings, { projectTrusted: false });
  const catalog = input.skillFiles && await loadChatSkills(input.skillFiles);
  if (catalog && input.disabledSkills?.length) {
    const disabled = new Set(input.disabledSkills);
    catalog.skills = catalog.skills.filter(({ name }) => !disabled.has(name));
  }
  const readingResources: ResourceLoader = {
    getExtensions: () => ({
      extensions: [],
      errors: [],
      runtime: createExtensionRuntime(),
    }),
    getSkills: () => catalog ?? { skills: [], diagnostics: [] },
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => input.system,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
  const bridgedTools = new Set(input.tools.map((tool) => tool.name));
  const toolRun = () => {
    const current = currentRun();
    if (!current.beforeTool) throw new Error("运行尚未开始");
    return { callTool: current.callTool, beforeTool: current.beforeTool };
  };
  const resourceLoader = workspace
    ? new DefaultResourceLoader({
        cwd: trusted ? cwd : workDir,
        agentDir: trusted ? agentDir : workDir,
        settingsManager: settings,
        ...(!trusted && {
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
          appendSystemPrompt: [],
        }),
        ...(catalog && { noSkills: true, skillsOverride: () => catalog }),
        systemPromptOverride: () => input.system,
        extensionFactories: [
          ...(trusted
            ? [createMcpExtension({
                disableServerLog: true,
                exposeStatus: (read) => { mcp.read = read; },
              })]
            : []),
          ...(native
            ? [
                createCodemodeExtension({ mode: "on", models: false }),
                createToolSearchExtension(),
              ]
            : []),
          { name: "neoread-gate", factory: workGate(bridgedTools, toolRun) },
        ],
      })
    : readingResources;
  if (resourceLoader instanceof DefaultResourceLoader) {
    await resourceLoader.reload();
    settings.applyOverrides({
      ...sessionSettings,
      defaultTools: [
        "read",
        "write",
        "edit",
        "find",
        "grep",
        "ls",
        "codemode",
        "tool_search",
        process.platform === "win32" ? "powershell" : "bash",
      ],
    });
    signal.throwIfAborted();
    const { errors, extensions } = resourceLoader.getExtensions();
    if (extensions.at(-1)?.path !== "<inline:neoread-gate>")
      throw new Error("无法安装工具审批检查");
    // stderr is collected verbatim into the host's diagnostic log.
    for (const failure of errors)
      console.error(
        `[pi extension] load failed ${failure.path}: ${failure.error}`,
      );
    if (errors.length > 0)
      run.emit({ type: "activity", message: "部分 Pi 工作区扩展加载失败" });
  }
  const tools = hostTools(input, toolRun);
  if (workspace && !native) {
    const call = run.operation;
    if (!call) throw new Error("缺少受限文件执行器");
    const { scopedTools } = await import("./scoped-tools");
    tools.push(
      ...scopedTools(
        sdk,
        cwd,
        workspace.permission === "workspace-write",
        call,
      ),
    );
  }
  const manager = SessionManager.inMemory(cwd, {}, input.entries);
  if (input.mode === "continue") {
    if (!input.entries?.length || !canContinueSession(manager))
      throw new AgentRunError("当前记录没有可安全继续的模型请求", false);
    const last = manager.buildSessionProjection().entries.at(-1);
    if (
      last?.sourceEntry.type === "message" &&
      last.sourceEntry.message.role === "assistant" &&
      last.sourceEntry.message.stopReason === "error"
    )
      manager.appendContextEdit(last.sourceEntry.id, null);
  }
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    model,
    modelRuntime,
    resourceLoader,
    sessionManager: manager,
    thinkingLevel: input.effort,
    settingsManager: settings,
    customTools: tools,
    ...(!native && {
      tools: tools.map((tool) => tool.name),
      noTools: "builtin" as const,
    }),
  });
  return {
    binding,
    session,
    manager,
    modelRuntime,
    workspace: Boolean(workspace),
    mcp,
    connected: Boolean(connected),
    extensionsBound: false,
    sdkVersion: sdk.VERSION,
  };
}
