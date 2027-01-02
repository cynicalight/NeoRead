import type {
  ChatRunInstruction,
  SourceReference,
  ToolActivity,
  WorkTimelinePart,
} from "@neoread/core";
import type { components } from "./schema";

export type ChatApproval = components["schemas"]["ChatApproval"];
export type ChatApprovalDecision = components["schemas"]["ChatApprovalDecision"];
/** Decoded frozen wire contract. No provider-native events enter the renderer. */
export type ChatStreamEvent =
  | { event: "tool"; data: ToolActivity }
  | { event: "approval"; data: ChatApproval }
  | { event: "approval_end"; data: components["schemas"]["ChatApprovalEnd"] }
  | { event: "run_instruction"; data: ChatRunInstruction }
  | {
      event: "read_sources";
      data: { runId: string; attemptId: string; keys: string[] };
    }
  | {
      event: "sources";
      data: { sources: SourceReference[] };
    }
  | {
      event: "activity";
      data: {
        phase: "indexing" | "reading" | "writing";
        message: string;
        tool?: string;
      };
    }
  | {
      event: "status";
      data: {
        status: "reading" | "reading-image";
        workTimeline?: WorkTimelinePart[];
      };
    }
  | { event: "delta"; data: { text: string } }
  | { event: "reasoning"; data: { text: string } }
  | { event: "draft"; data: { text: string; reset: boolean; keep?: boolean } }
  | { event: "fallback"; data: { message: string } }
  | { event: "error"; data: { error: string; kind?: string } }
  | { event: "done"; data: { ok: true } };
export class ChatStreamError extends Error {
  constructor(
    message: string,
    public readonly kind: "protocol" | "unconfirmed" | "provider",
  ) {
    super(message);
  }
}
const known = new Set([
  "status",
  "activity",
  "tool",
  "approval",
  "approval_end",
  "run_instruction",
  "read_sources",
  "sources",
  "delta",
  "reasoning",
  "draft",
  "fallback",
  "error",
  "done",
]);
function isChatApproval(value: Record<string, unknown>): value is ChatApproval {
  const { args, deadline, reason, canRemember } = value;
  return (
    ["id", "threadId", "turnId", "attemptId", "itemId", "name"].every(
      (key) => typeof value[key] === "string" && value[key].length > 0,
    ) &&
    args !== null && typeof args === "object" && !Array.isArray(args) &&
    typeof deadline === "string" && Number.isFinite(Date.parse(deadline)) &&
    (reason === undefined || typeof reason === "string") &&
    (value.script === undefined || typeof value.script === "string") &&
    (canRemember === undefined || typeof canRemember === "boolean")
  );
}

export function decodeFrame(frame: string): ChatStreamEvent | undefined {
  let event = "message";
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    if (field === "data") data.push(value);
  }
  if (!known.has(event)) return;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(data.join("\n"));
  } catch {
    throw new ChatStreamError("AI 事件格式无效，完成状态未确认", "protocol");
  }
  if (!parsed || typeof parsed !== "object")
    throw new ChatStreamError("AI 事件数据无效", "protocol");
  if (event === "approval" || event === "approval_end") {
    const { id, decision } = parsed;
    if (typeof id !== "string" || !id || id === "." || id === "..")
      throw new ChatStreamError("审批编号无效", "protocol");
    if (event === "approval_end") {
      if (
        decision !== "approve" && decision !== "session" &&
        decision !== "deny" && decision !== "cancel" && decision !== "timeout"
      )
        throw new ChatStreamError("审批结果无效", "protocol");
      return { event, data: { id, decision } };
    }
    if (!isChatApproval(parsed))
      throw new ChatStreamError("审批请求字段无效", "protocol");
    return { event, data: parsed };
  }
  if (event === "run_instruction") {
    const { id, text, status, createdAt } = parsed;
    if (
      typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id) ||
      typeof text !== "string" || !text ||
      (status !== "queued" && status !== "applied" && status !== "not-applied") ||
      (createdAt !== undefined &&
        (typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))))
    )
      throw new ChatStreamError("补充指令事件字段无效", "protocol");
    return { event, data: { id, text, status, ...(createdAt && { createdAt }) } };
  }
  if (event === "read_sources") {
    const { runId, attemptId, keys } = parsed;
    if (
      typeof runId !== "string" ||
      !runId ||
      typeof attemptId !== "string" ||
      !attemptId ||
      !Array.isArray(keys) ||
      !keys.every(
        (key): key is string => typeof key === "string" && key.length > 0,
      )
    )
      throw new ChatStreamError("原文来源事件字段无效", "protocol");
    return { event, data: { runId, attemptId, keys } };
  }
  if (event === "sources") {
    const { sources } = parsed;
    if (
      !Array.isArray(sources) ||
      !sources.every((item): item is SourceReference => {
        if (!item || typeof item !== "object") return false;
        const sourceId = item.sourceId;
        const blockId = item.blockId;
        const validSourceId =
          sourceId === undefined || typeof sourceId === "string";
        const validBlockId =
          blockId === undefined || typeof blockId === "string";
        const hasKey =
          (typeof sourceId === "string" && sourceId.length > 0) ||
          (typeof blockId === "string" && blockId.length > 0);
        return (
          validSourceId &&
          validBlockId &&
          hasKey &&
          typeof item.text === "string" &&
          !!item.location &&
          typeof item.location === "object"
        );
      })
    )
      throw new ChatStreamError("原文来源事件字段无效", "protocol");
    return { event, data: { sources } };
  }
  const resources = parsed.resources;
  const valid =
    event === "tool"
      ? typeof parsed.id === "string" &&
        parsed.id.length <= 160 &&
        ["search", "web", "tool"].includes(String(parsed.kind)) &&
        typeof parsed.tool === "string" &&
        typeof parsed.title === "string" &&
        [
          "running",
          "completed",
          "failed",
          "cancelled",
          "unavailable",
          "deferred",
        ].includes(String(parsed.status)) &&
        typeof parsed.startedAt === "string" &&
        ["target", "url", "detail", "finishedAt"].every(
          (k) => parsed[k] === undefined || typeof parsed[k] === "string",
        ) &&
        (resources === undefined ||
          (Array.isArray(resources) &&
            resources.every(
              (item) =>
                item &&
                typeof item.id === "string" &&
                /^R[1-9][0-9]*$/.test(item.id) &&
                typeof item.documentId === "string" &&
                typeof item.title === "string" &&
                (item.kind === "document" ||
                  (item.kind === "annotation" &&
                    typeof item.annotationId === "string") ||
                  (item.kind === "passage" &&
                    typeof item.blockId === "string" &&
                    typeof item.contentHash === "string" &&
                    (typeof item.href === "string" ||
                      Number.isInteger(item.page)))),
            )))
      : event === "activity"
        ? ["indexing", "reading", "writing"].includes(String(parsed.phase)) &&
          typeof parsed.message === "string" &&
          (parsed.tool === undefined || typeof parsed.tool === "string")
        : event === "draft"
          ? typeof parsed.text === "string" &&
            typeof parsed.reset === "boolean" &&
            (parsed.keep === undefined ||
              (parsed.reset === true && typeof parsed.keep === "boolean"))
          : event === "delta" || event === "reasoning"
            ? typeof parsed.text === "string"
            : event === "fallback"
              ? typeof parsed.message === "string"
              : event === "error"
                ? typeof parsed.error === "string" &&
                  (parsed.kind === undefined || typeof parsed.kind === "string")
                : event === "done"
                  ? parsed.ok === true
                  : (parsed.status === "reading" ||
                      parsed.status === "reading-image") &&
                    (parsed.workTimeline === undefined ||
                      (Array.isArray(parsed.workTimeline) &&
                        parsed.workTimeline.every(
                          (part) =>
                            part &&
                            typeof part === "object" &&
                            (part.kind === "tool"
                              ? typeof part.toolId === "string"
                              : (part.kind === "reasoning" ||
                                  part.kind === "commentary") &&
                                typeof part.text === "string"),
                        )));
  if (!valid)
    throw new ChatStreamError("AI 事件字段无效，完成状态未确认", "protocol");
  return { event, data: parsed } as ChatStreamEvent;
}
export async function consumeChatStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onEvent: (event: ChatStreamEvent) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let line = "",
    frame = "",
    cr = false,
    terminal = false;
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  const dispatchLine = () => {
    if (line) {
      frame += line + "\n";
      line = "";
      return;
    }
    const event = decodeFrame(frame);
    frame = "";
    if (!event) return;
    terminal = event.event === "done" || event.event === "error";
    onEvent(event);
    if (event.event === "error")
      throw new ChatStreamError(event.data.error, "provider");
  };
  const feed = (text: string) => {
    for (const char of text) {
      if (terminal) break;
      if (cr && char === "\n") {
        cr = false;
        continue;
      }
      cr = false;
      if (char === "\r" || char === "\n") {
        dispatchLine();
        cr = char === "\r";
      } else line += char;
    }
  };
  try {
    signal.throwIfAborted();
    while (!terminal) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) {
        feed(decoder.decode());
        break;
      }
      feed(decoder.decode(chunk.value, { stream: true }));
    }
    if (!terminal)
      throw new ChatStreamError("AI 连接中断，完成状态未确认", "unconfirmed");
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
