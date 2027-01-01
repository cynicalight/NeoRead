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
  AgentRunError,
  type AgentSteering,
  type WorkSlot,
} from "./runtime";

import { Frame, type AgentRequest } from "./protocol";
import { Channel, capabilities, writeFrame } from "./rpc";
import { RunDiagnostics } from "./run-diagnostics";
import { listChatSkills } from "./skills";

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
// OAuth refresh does not use the provider fetch option. Apply redirect
// protection only to the active connection's authorization endpoint.
const authScope = new AsyncLocalStorage<string | undefined>();
globalThis.fetch = (url, init) => {
  const auth = authScope.getStore();
  if (
    auth &&
    new URL(url instanceof Request ? url.url : String(url)).origin === auth
  )
    return nativeFetch(url, { ...init, redirect: "error" });
  return nativeFetch(url, init);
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
  const diagnostics = new RunDiagnostics();
  let errorCode = "";
  const fetchModel: typeof fetch = async (url, init) => {
    const target = new URL(url instanceof Request ? url.url : String(url));
    controller.signal.throwIfAborted();
    if (target.origin !== upstream.origin)
      throw new Error("模型请求目标不匹配");
    const headers = new Headers(
      init?.headers ?? (url instanceof Request ? url.headers : undefined),
    );
    if (!input.key && !input.connection) {
      headers.delete("authorization");
      headers.delete("x-api-key");
      headers.delete("x-goog-api-key");
    }
    if (diagnostics.rejected) throw new Error("模型已拒绝请求");
    diagnostics.request(input.model.api);
    let response: Response;
    try {
      response = await fetch(input.endpoint || url, {
        ...init,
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
    try {
      const result = await authScope.run(authOrigin(input.connection), () =>
        workDir === undefined
          ? runTranslation(
              input,
              send,
              controller.signal,
              diagnostics,
              fetchModel,
            )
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
              input.approvalPolicy === "each" ||
                input.workspace?.permission === "default"
                ? async (id, name, args, parentToolCallId) => {
                    controller.signal.throwIfAborted();
                    send({ type: "started", kind: "approval", id, name });
                    const { decision } = await channel.call("item/approval", {
                      kind: "approval",
                      id,
                      name,
                      args,
                      parentToolCallId,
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
              async (args, signal) => {
                signal?.throwIfAborted();
                controller.signal.throwIfAborted();
                const result = await channel.call("workspace/operation", {
                  args,
                });
                const value = result.content?.[0];
                if (value?.type !== "text")
                  throw new Error("工作区文件响应无效");
                return value.text;
              },
              fetchModel,
            ),
      );
      return {
        type: "complete",
        ...result,
        diagnostics: diagnostics.snapshot(),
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
  if (m.method === "skills/list") {
    if (work) return fail("workspace_isolation_required");
    void listChatSkills(m.params.input.skillFiles, channel).finally(() => {
      if (!resident) {
        lines.close();
        process.stdin.destroy();
      }
    });
    return;
  }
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
    (resident &&
      (input.workspace?.permission === "default" ||
        input.workspace?.permission === "full-access") !== work) ||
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
