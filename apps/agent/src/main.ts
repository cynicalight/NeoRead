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
  runTranslation,
  closeKeptSession,
  modelFetchScope,
  AgentRunError,
  type AgentSteering,
  type WorkSlot,
} from "./runtime";

import { Frame, type AgentRequest } from "./protocol";
import { Channel, capabilities, writeFrame } from "./rpc";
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
const workSlot: WorkSlot | undefined = work ? {} : undefined;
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

if (work) process.stdout.write = process.stderr.write.bind(process.stderr);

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
      if (input.connection.provider === "kimi-coding") {
        const target = new URL(url instanceof Request ? url.url : String(url));
        if (target.origin === authOrigin(input.connection))
          options = { ...options, redirect: "error" };
        else if (
          operationType !== "catalog" ||
          target.href !== "https://api.kimi.com/coding/v1/models"
        )
          throw new Error("授权地址无效");
      }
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
        ? connectionModels(input.connection, signal)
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

function startAgent(
  input: AgentRequest,
  workDir: string | undefined,
  channel: Channel,
  finish: (event: WireEvent) => void,
) {
  const controller = new AbortController();
  const steering: AgentSteering = {};
  const send = channel.send;
  const awaitHostAck = async (method: string, details: WireEvent) => {
    controller.signal.throwIfAborted();
    await channel.call(method, details);
  };
  const cancel = () => {
    controller.abort();
    channel.cancel();
  };

  // API keys must never follow redirects or escape the configured origin.
  const upstream = new URL(input.model.baseUrl);
  if (input.endpoint && new URL(input.endpoint).origin !== upstream.origin)
    throw new Error("模型端点不匹配");
  const fetch = nativeFetch;
  const cwd = workDir ? `\n<cwd>\n${workDir}\n</cwd>` : "";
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
      if (cwd && typeof payload.instructions === "string")
        payload.instructions = payload.instructions.replace(cwd, "").trimEnd();
      if (cwd) {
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
        for (const part of Array.isArray(payload.system)
          ? payload.system
          : []) {
          if (typeof part.text === "string")
            part.text = part.text.replace(cwd, "").trimEnd();
        }
        for (const part of Array.isArray(payload.systemInstruction?.parts)
          ? payload.systemInstruction.parts
          : []) {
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
        workDir === undefined
          ? runTranslation(input, send, controller.signal, diagnostics)
          : runAgent(
              input,
              send,
              async (name, args, signal, id) => {
                signal?.throwIfAborted();
                controller.signal.throwIfAborted();
                if (!id) throw new Error("工具调用编号无效");
                const kind = name === "present_artifact" ? "artifact" : "tool";
                send({ type: "started", kind, id, name });
                const result = await channel.call("item/tool", {
                  kind,
                  id,
                  name,
                  args,
                });
                if (!result.content) throw new Error("工具结果无效");
                send({ type: "completed", kind, id, name });
                return { content: result.content, details: undefined };
              },
              controller.signal,
              input.durableCheckpoints
                ? (checkpoint) =>
                    awaitHostAck("thread/checkpoint", { ...checkpoint })
                : undefined,
              diagnostics,
              workDir,
              workSlot,
              steering,
              input.approvalPolicy === "each"
                ? async (id, name, args) => {
                    controller.signal.throwIfAborted();
                    send({ type: "started", kind: "approval", id, name });
                    const { decision } = await channel.call("item/approval", {
                      kind: "approval",
                      id,
                      name,
                      args,
                    });
                    send({
                      type: "completed",
                      kind: "approval",
                      id,
                      name,
                      status: decision,
                    });
                    if (decision !== "approve")
                      throw new Error("工具执行未获批准");
                  }
                : undefined,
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
    channel,
    cancel,
    done,
    steer(id: string, text: string) {
      if (!text.trim() || !steering.receive)
        send({ type: "steer", id, status: "not-applied" });
      else steering.receive(id, text);
    },
  };
}

interface Run {
  channel: Channel;
  cancel: () => void;
  done: Promise<void>;
  steer: (id: string, text: string) => void;
}
const active = new Map<string, Run>();
let account: AbortController | undefined;
let closing = false;
let initialized = false;
let translations = false;
let workThread: string | undefined;
function close() {
  if (closing) return;
  closing = true;
  for (const run of active.values()) run.cancel();
  account?.abort();
  if (!resident) return;
  const exit = () => process.exit(process.exitCode ?? 0);
  setTimeout(exit, 2000).unref();
  void Promise.allSettled([...active.values()].map((r) => r.done))
    .then(() => workSlot && closeKeptSession(workSlot))
    .finally(exit);
}
process.on("SIGINT", close);
process.on("SIGTERM", close);
lines.on("close", close);
lines.on("line", (line) => {
  if (closing) return;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    raw = null;
  }
  const parsed = Frame.safeParse(raw);
  if (!parsed.success) {
    const id =
      raw &&
      typeof raw === "object" &&
      "id" in raw &&
      typeof raw.id === "string"
        ? raw.id
        : null;
    writeFrame({ id, error: { code: "invalid_frame" } });
    if (!resident || !initialized) {
      process.exitCode = 1;
      lines.close();
      process.stdin.destroy();
    }
    return;
  }
  const m = parsed.data;
  if (
    !("method" in m) ||
    m.method === "turn/steer" ||
    m.method === "turn/interrupt"
  ) {
    const route = "params" in m ? m.params : "result" in m ? m.result : m.error;
    const run = active.get(route.attemptId);
    if (
      !run ||
      run.channel.route.threadId !== route.threadId ||
      run.channel.route.turnId !== route.turnId
    )
      return;
    if (!("method" in m)) run.channel.reply(m);
    else if (m.method === "turn/interrupt") run.cancel();
    else run.steer(m.params.id, m.params.text);
    return;
  }
  if (m.method === "initialize") {
    if (
      initialized ||
      !m.params.versions.includes(2) ||
      !capabilities.every((c) => m.params.capabilities.includes(c))
    ) {
      writeFrame({ id: m.id, error: { code: "incompatible_protocol" } });
      return;
    }
    initialized = true;
    translations = m.params.capabilities.includes("translation");
    writeFrame({
      id: m.id,
      result: {
        version: 2,
        capabilities: translations
          ? [...capabilities, "translation"]
          : capabilities,
      },
    });
    return;
  }
  const channel = new Channel(m);
  const fail = (code: string) => {
    channel.send({ type: "error", code });
    if (!resident) {
      process.exitCode = 1;
      lines.close();
      process.stdin.destroy();
    }
  };
  if (!initialized) return fail("initialize_required");
  if (account || (!resident && active.size)) return fail("busy");
  if (m.method !== "turn/start" && m.method !== "translation/start") {
    if (resident) return fail("account_isolation_required");
    account = new AbortController();
    const operation =
      m.method === "account/login"
        ? "login"
        : m.method === "account/catalog"
          ? "catalog"
          : "quota";
    const input = m.params.input;
    runAccountOperation(
      operation,
      { ...input, deviceId: "deviceId" in input ? input.deviceId : "" },
      account.signal,
      channel.send,
    );
    return;
  }
  const { threadId, input } = m.params;
  if (m.method === "translation/start" && !translations)
    return fail("incompatible_protocol");
  const workDir =
    m.method === "turn/start"
      ? resident
        ? m.params.workDir
        : process.cwd()
      : undefined;
  if (
    (m.method === "turn/start" && !workDir) ||
    (resident && Boolean(input.workspace) !== work) ||
    (workThread && workThread !== threadId)
  )
    return fail("workspace_isolation_required");
  if (
    active.has(m.id) ||
    [...active.values()].some((r) => r.channel.route.threadId === threadId)
  )
    return fail("busy");
  if (work) workThread = threadId;
  if (input.workspace && !resident)
    process.stdout.write = process.stderr.write.bind(process.stderr);
  if (!channel.prepare()) return;
  try {
    active.set(
      m.id,
      startAgent(input, workDir, channel, (event) => {
        active.delete(m.id);
        if (closing) return;
        channel.send(event);
        if (!resident) {
          process.exitCode = event.type === "complete" ? 0 : 1;
          lines.close();
          process.stdin.destroy();
        }
      }),
    );
  } catch {
    fail("invalid_start");
  }
});
