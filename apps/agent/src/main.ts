import {
  authOrigin,
  connectionModels,
  loginConnection,
  type PiConnection,
} from "./connections";
import { loginInteraction } from "./login-interaction";
import { loginDiagnostics } from "./login-diagnostics";
import { connectionQuota } from "./quota";
import { AsyncLocalStorage } from "node:async_hooks";
import { createInterface } from "node:readline";
import {
  runAgent,
  closeKeptSession,
  modelFetchScope,
  AgentRunError,
  type AgentSteering,
  type AgentRequest,
  type ToolResult,
} from "./runtime";

import { RunDiagnostics } from "./run-diagnostics";

function upstreamError(status: number) {
  switch (status) {
    case 401:
      return "authentication";
    case 402:
      return "billing";
    case 403:
      return "permission";
    case 408:
    case 504:
      return "timeout";
    case 429:
      return "limit";
    default:
      return status >= 400 ? "upstream" : "";
  }
}

type WireEvent = Record<string, unknown>;
type Send = (
  event: WireEvent,
  flushed?: (error?: Error | null) => void,
) => void;

const resident = process.argv.includes("--resident");
// A Work process serves one Work session and keeps its Pi session between runs.
const work = resident && process.argv.includes("--work");
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const nativeFetch = globalThis.fetch;
const fetchScope = new AsyncLocalStorage<{ request?: typeof fetch }>();
globalThis.fetch = (url, init) => {
  const scope = fetchScope.getStore();
  if (!scope || (work && !scope.request && !modelFetchScope.getStore()))
    return nativeFetch(url, init);
  if (!scope.request) return Promise.reject(new Error("运行已结束"));
  return scope.request(url, init);
};

const writeFrame = process.stdout.write.bind(process.stdout);
// Keep extension output out of the worker protocol pipe.
if (work) process.stdout.write = process.stderr.write.bind(process.stderr);

function sender(runId: string): Send {
  return (event, flushed) => {
    writeFrame(JSON.stringify({ version: 1, runId, ...event }) + "\n", flushed);
  };
}

function runAccountOperation(
  operationType: "login" | "catalog" | "quota",
  input: { runId: string; connection: PiConnection; deviceId: string },
  signal: AbortSignal,
  send: Send,
) {
  const fetch = globalThis.fetch;
  const diagnostics =
    operationType === "login" ? loginDiagnostics(send) : undefined;
  let errorCode = "";
  let upstreamStatus = 0;
  let phase = "starting";
  globalThis.fetch = async (url, options) => {
    try {
      const request = diagnostics
        ? diagnostics.fetch.bind(diagnostics, fetch)
        : fetch;
      const response = await request(
        url,
        operationType === "quota" ? { ...options, redirect: "error" } : options,
      );
      errorCode = upstreamError(response.status);
      upstreamStatus = response.status;
      return response;
    } catch (error) {
      errorCode = "network";
      throw error;
    }
  };
  const operation =
    operationType === "quota"
      ? connectionQuota(input.connection, signal).then((quota) => ({ quota }))
      : operationType === "catalog"
        ? connectionModels(input.connection, signal).then((models) => ({
            models,
          }))
        : loginConnection(
            input.connection,
            input.deviceId,
            loginInteraction(signal, (event) => {
              if (event.type === "progress") phase = event.phase;
              send(event);
            }),
          ).then(() => ({}));
  const finish = (event: Record<string, unknown>, exitCode: 0 | 1) => {
    diagnostics?.close();
    // SDK callbacks may retain browser preconnect sockets for a minute.
    // This one-shot operation is settled; flush its terminal event before
    // exiting so Go can check the exit status and activate the credential.
    send(event, (error) => {
      lines.close();
      process.stdin.destroy();
      process.exit(error ? 1 : exitCode);
    });
  };
  void operation.then(
    (result) => finish({ type: "complete", ...result }, 0),
    (error) => {
      const failure = diagnostics?.failure(error);
      finish(
        { type: "error", errorCode, upstreamStatus, phase, ...failure },
        1,
      );
    },
  );
}

type RunControl =
  | { type: "steer"; id: string; text: string }
  | { type: "checkpointAck"; id: string; error?: string }
  | { type: "toolResult"; id: string; content: ToolResult["content"] }
  | { type: "cancel" };

type Run = {
  id: string;
  receive: (message: RunControl) => void;
  cancel: () => void;
  done: Promise<void>;
};

function startAgent(
  input: AgentRequest,
  workDir: string,
  finish: (event: WireEvent) => void,
): Run {
  const controller = new AbortController();
  const pending = new Map<
    string,
    { resolve: (value: ToolResult) => void; reject: (error: Error) => void }
  >();
  const checkpointAcks = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >();
  let checkpointCounter = 0;
  const steering: AgentSteering = {};
  const send = sender(input.runId);
  const cancel = () => {
    controller.abort();
    const error = new Error("运行已取消");
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    for (const ack of checkpointAcks.values()) ack.reject(error);
    checkpointAcks.clear();
  };

  // API keys must never follow redirects or escape the configured origin.
  const upstream = new URL(input.model.baseUrl);
  if (input.endpoint && new URL(input.endpoint).origin !== upstream.origin)
    throw new Error("模型端点不匹配");
  const fetch = nativeFetch;
  const cwd = `\n<cwd>\n${workDir}\n</cwd>`;
  const diagnostics = new RunDiagnostics();
  let errorCode = "";
  const fetchModel: typeof fetch = async (url, init) => {
    const target = new URL(url instanceof Request ? url.url : String(url));
    const auth = authOrigin(input.connection);
    if (input.workspace && !modelFetchScope.getStore()) {
      return fetch(
        url,
        target.origin === auth ? { ...init, redirect: "error" } : init,
      );
    }
    if (target.origin !== upstream.origin && target.origin !== auth)
      throw new Error("模型请求目标不匹配");
    if (target.origin !== upstream.origin)
      return fetch(url, { ...init, redirect: "error" });
    const headers = new Headers(
      init?.headers ?? (url instanceof Request ? url.headers : undefined),
    );
    if (!input.key && !input.connection) {
      headers.delete("authorization");
      headers.delete("x-api-key");
      headers.delete("x-goog-api-key");
    }
    let body = init?.body;
    if (input.payload && typeof body === "string") {
      const payload = JSON.parse(body);
      if (typeof payload.instructions === "string")
        payload.instructions = payload.instructions.replace(cwd, "").trimEnd();
      for (const item of payload.messages ?? payload.input ?? []) {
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
      for (const part of Array.isArray(payload.systemInstruction?.parts)
        ? payload.systemInstruction.parts
        : []) {
        if (typeof part.text === "string")
          part.text = part.text.replace(cwd, "").trimEnd();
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
        delete payload[field];
      if (input.model.api === "google-generative-ai") {
        const generationConfig =
          payload.generationConfig &&
          typeof payload.generationConfig === "object"
            ? payload.generationConfig
            : {};
        delete generationConfig.thinkingConfig;
        delete generationConfig.maxOutputTokens;
        Object.assign(payload, input.payload);
        const overrides = input.payload.generationConfig;
        if (overrides && typeof overrides === "object")
          Object.assign(generationConfig, overrides);
        if (Object.keys(generationConfig).length > 0)
          payload.generationConfig = generationConfig;
        else delete payload.generationConfig;
      } else {
        Object.assign(payload, input.payload);
      }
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
          if (part.type === "text" && typeof part.text === "string")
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
          delete payload[field];
      }
      body = JSON.stringify(payload);
    }
    if (diagnostics.rejected) throw new Error("模型已拒绝请求");
    diagnostics.request(input.model.api);
    let response: Response;
    try {
      response = await fetch(input.endpoint || url, {
        ...init,
        body,
        headers,
        redirect: "error",
      });
    } catch (error) {
      diagnostics.network(error);
      throw error;
    }
    diagnostics.response(response.status);
    errorCode = upstreamError(response.status);
    return diagnostics.observe(response);
  };
  async function execute(): Promise<WireEvent> {
    const scope: { request?: typeof fetch } = { request: fetchModel };
    try {
      const result = await fetchScope.run(scope, () =>
        runAgent(
          input,
          send,
          async (name, args, signal, id) => {
            signal?.throwIfAborted();
            if (!id || pending.has(id)) throw new Error("工具调用编号无效");
            return new Promise<ToolResult>((resolve, reject) => {
              pending.set(id, { resolve, reject });
              send({ type: "tool", id, name, args });
            });
          },
          controller.signal,
          input.durableCheckpoints
            ? async (checkpoint) => {
                controller.signal.throwIfAborted();
                const id = `checkpoint-${++checkpointCounter}`;
                await new Promise<void>((resolve, reject) => {
                  checkpointAcks.set(id, { resolve, reject });
                  send({ type: "checkpoint", id, ...checkpoint });
                });
              }
            : undefined,
          diagnostics,
          workDir,
          work,
          steering,
        ),
      );
      return {
        type: "complete",
        ...result,
        ...(diagnostics.unknownEventCount && {
          diagnostics: diagnostics.snapshot(),
        }),
      };
    } catch (error) {
      const text = error instanceof Error ? error.message : "Agent 运行失败";
      return {
        type: "error",
        errorCode,
        diagnostics: diagnostics.snapshot(),
        canContinue: error instanceof AgentRunError && error.canContinue,
        message: input.key ? text.split(input.key).join("[redacted]") : text,
      };
    } finally {
      // Late callbacks must neither retain credentials nor use the next run's transport.
      scope.request = undefined;
      cancel();
    }
  }

  const done = execute().then(finish);
  return {
    id: input.runId,
    cancel,
    done,
    receive(message) {
      if (message.type === "steer") {
        if (!message.text.trim() || !steering.receive) {
          send({ type: "steer", id: message.id, status: "not-applied" });
        } else {
          steering.receive(message.id, message.text);
        }
      } else if (message.type === "checkpointAck") {
        const ack = checkpointAcks.get(message.id);
        if (!ack) throw new Error("进度确认编号不匹配");
        checkpointAcks.delete(message.id);
        if (message.error) ack.reject(new Error("会话进度保存失败"));
        else ack.resolve();
      } else if (message.type === "toolResult") {
        const entry = pending.get(message.id);
        if (!entry) throw new Error("工具结果编号不匹配");
        pending.delete(message.id);
        entry.resolve({ content: message.content, details: undefined });
      } else if (message.type === "cancel") {
        cancel();
      } else {
        throw new Error("不兼容的 Agent 消息");
      }
    },
  };
}

let active: Run | undefined;
let account: AbortController | undefined;
let closing = false;
const close = () => {
  if (closing) return;
  closing = true;
  const running = active;
  running?.cancel();
  account?.abort();
  if (!resident) return;
  const exit = () => process.exit(process.exitCode ?? 0);
  if (!work) exit();
  // Let the kept Pi session close its MCP servers; the host kills what remains.
  setTimeout(exit, 2000);
  void Promise.resolve(running?.done).then(closeKeptSession).finally(exit);
};
process.on("SIGINT", close);
process.on("SIGTERM", close);
lines.on("close", close);
lines.on("line", (line) => {
  if (closing) return;
  try {
    const message = JSON.parse(line);
    if (message.type === "steer") {
      // A late instruction must not settle or terminate a newer resident run.
      if (active && message.runId === active.id) {
        if (
          typeof message.id !== "string" ||
          !message.id ||
          typeof message.text !== "string"
        )
          throw new Error("无效的补充指令");
        active.receive(message);
      }
    } else if (active) {
      if (message.runId !== active.id) throw new Error("运行编号不匹配");
      active.receive(message);
    } else if (!account && message.type === "start") {
      const input = message.input as AgentRequest;
      const workDir = resident ? message.workDir : process.cwd();
      if (!input?.runId || typeof workDir !== "string" || !workDir)
        throw new Error("不兼容的 Agent 请求");
      if (input.workspace ? resident && !work : work)
        throw new Error("Work 需要独立的 Agent 进程");
      if (input.workspace && !work)
        // Keep extension output out of the worker protocol pipe.
        process.stdout.write = process.stderr.write.bind(process.stderr);
      active = startAgent(input, workDir, (event) => {
        if (closing) return;
        active = undefined;
        sender(input.runId)(event);
        if (!resident) {
          process.exitCode = event.type === "complete" ? 0 : 1;
          lines.close();
          process.stdin.destroy();
        }
      });
    } else if (
      !resident &&
      !account &&
      (message.type === "login" ||
        message.type === "catalog" ||
        message.type === "quota")
    ) {
      account = new AbortController();
      runAccountOperation(
        message.type,
        message.input,
        account.signal,
        sender(message.input.runId),
      );
    } else {
      throw new Error("不兼容的 Agent 消息");
    }
  } catch {
    if (!resident)
      sender(active?.id ?? "")({
        type: "error",
        message: "Agent 消息格式无效",
      });
    process.exitCode = 1;
    lines.close();
    process.stdin.destroy();
  }
});

if (resident) sender("")({ type: "ready" });
