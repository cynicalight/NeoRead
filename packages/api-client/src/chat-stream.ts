import type {
  ActionProposal,
  ActionProposalItem,
  ActionProposalKind,
  ChatTurnUsage,
  ToolActivity,
  WorkTimelinePart,
} from "@neoread/core";
/** Decoded frozen wire contract. No provider-native events enter the renderer. */
export type ChatStreamEvent =
  | { event: "proposal"; data: ActionProposal }
  | { event: "usage"; data: ChatTurnUsage }
  | { event: "tool"; data: ToolActivity }
  | {
      event: "read_sources";
      data: { runId: string; attemptId: string; keys: string[] };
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
  | { event: "error"; data: { error: string } }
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
  "usage",
  "proposal",
  "activity",
  "tool",
  "read_sources",
  "delta",
  "reasoning",
  "draft",
  "fallback",
  "error",
  "done",
]);
function isTurnUsage(
  data: Record<string, unknown>,
): data is Record<string, unknown> & ChatTurnUsage {
  const count = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const required = ["inputTokens", "outputTokens", "totalTokens"];
  const optional = [
    "cachedInputTokens",
    "cacheWriteInputTokens",
    "lastInputTokens",
    "calls",
    "elapsedMs",
  ];
  return (
    required.every((key) => count(data[key])) &&
    Object.entries(data).every(([key, value]) =>
      key === "model"
        ? typeof value === "string"
        : key === "contextWindow"
          ? count(value) && value > 0
          : required.includes(key) || (optional.includes(key) && count(value)),
    )
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isProposalKind(value: unknown): value is ActionProposalKind {
  return (
    value === "paper_edits" || value === "note_update" || value === "annotation"
  );
}

function nonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function optionalString(value: unknown) {
  return value === undefined || typeof value === "string";
}

function isProposalItem(item: unknown): item is ActionProposalItem {
  if (!isRecord(item)) return false;
  const {
    id,
    documentId,
    kind,
    status,
    summary,
    reason,
    payload,
    before,
    after,
    current,
    error,
    ...extra
  } = item;
  return (
    Object.keys(extra).length === 0 &&
    nonemptyString(id) &&
    nonemptyString(documentId) &&
    isProposalKind(kind) &&
    (status === undefined ||
      status === "pending" ||
      status === "applied" ||
      status === "skipped" ||
      status === "failed") &&
    typeof summary === "string" &&
    optionalString(reason) &&
    optionalString(error) &&
    isRecord(payload) &&
    (before === undefined || isRecord(before)) &&
    (after === undefined || isRecord(after)) &&
    (current === undefined || isRecord(current))
  );
}

function isProposal(value: unknown): value is ActionProposal {
  if (!isRecord(value)) return false;
  const {
    id,
    kind,
    status,
    title,
    items,
    createdAt,
    appliedAt,
    error,
    ...extra
  } = value;
  return (
    Object.keys(extra).length === 0 &&
    nonemptyString(id) &&
    isProposalKind(kind) &&
    (status === "pending" ||
      status === "applied" ||
      status === "partial" ||
      status === "dismissed") &&
    Array.isArray(items) &&
    items.every(isProposalItem) &&
    nonemptyString(createdAt) &&
    optionalString(title) &&
    optionalString(appliedAt) &&
    optionalString(error)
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
  if (event === "proposal") {
    if (!isProposal(parsed))
      throw new ChatStreamError("提案事件字段无效", "protocol");
    return { event, data: parsed };
  }
  if (event === "usage") {
    if (!isTurnUsage(parsed))
      throw new ChatStreamError("本轮用量事件字段无效", "protocol");
    return { event, data: parsed };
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
                ? typeof parsed.error === "string"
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
