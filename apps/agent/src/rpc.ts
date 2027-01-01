import { randomUUID } from "node:crypto";
import type { Account, AgentRequest, Frame } from "./protocol";

type Start = Extract<Frame, { method: "turn/start" | "translation/start" }>;
type Entries = NonNullable<AgentRequest["entries"]>;
type Result = Extract<Frame, { result: unknown }>["result"];
type Event = Record<string, unknown> & { entries?: Entries };
type Cache = {
  binding: string;
  revision: string;
  entries: Entries;
  last: number;
  bytes: number;
};
const cache = new Map<string, Cache>();
function limit(name: string, fallback: number) {
  const n = Number(process.env[name]);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}
const ttl = limit("NEOREAD_PI_IDLE_MS", 300000);
const capacity = limit("NEOREAD_PI_CACHE_THREADS", 16);
const maxBytes = limit("NEOREAD_PI_CACHE_BYTES", 32 << 20);
const maxRSS = limit("NEOREAD_PI_RSS_BYTES", 512 << 20);
function trim() {
  let bytes = 0;
  for (const entry of cache.values()) bytes += entry.bytes;
  const now = Date.now();
  const pressure = process.memoryUsage.rss() > maxRSS;
  for (const [key, entry] of cache) {
    if (
      !pressure &&
      cache.size <= capacity &&
      bytes <= maxBytes &&
      now - entry.last < ttl
    )
      break;
    cache.delete(key);
    bytes -= entry.bytes;
  }
}
setInterval(trim, Math.min(ttl, 30000)).unref();
const output = process.stdout.write.bind(process.stdout);
export function writeFrame(
  frame: object,
  flushed?: (error?: Error | null) => void,
) {
  output(JSON.stringify(frame) + "\n", flushed);
}
export const capabilities = [
  "multiplex",
  "checkpoints",
  "history",
  "approval",
  "items",
];
export class Channel {
  readonly route;
  readonly input;
  private seq = 0;
  private ended = false;
  private message = 0;
  private speaking = false;
  // SessionManager adopts and appends to its input array. Compare immutable
  // serialized records, never a live reference into that array.
  private prefix: string[] = [];
  private readonly pending = new Map<
    string,
    {
      resolve: (r: Result) => void;
      reject: (e: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  constructor(private readonly request: Start | Account | Extract<Frame, { method: "skills/list" }>) {
    const { threadId, turnId, input } = request.params;
    this.route = { threadId, turnId, attemptId: request.id };
    this.input = input;
  }
  // A cache miss is rejected before starting Pi, never after a tool might have run.
  prepare() {
    const req = this.request;
    if (req.method !== "turn/start") return true;
    const { input, threadId, history } = req.params;
    trim();
    const old = cache.get(threadId);
    cache.delete(threadId);
    if (history?.mode === "append") {
      if (
        !old ||
        old.revision !== history.revision ||
        old.binding !== history.binding
      ) {
        this.send({ type: "error", code: "history_miss" });
        return false;
      }
      input.entries = input.entries?.length
        ? old.entries.concat(input.entries)
        : old.entries;
    }
    if (history)
      this.prefix = input.entries?.map((e) => JSON.stringify(e)) ?? [];
    this.send({ type: "started", kind: "user" });
    this.send({ type: "completed", kind: "user" });
    return true;
  }
  private frame(
    method: string,
    data: Event,
    id?: string,
    flushed?: (error?: Error | null) => void,
  ) {
    if (this.ended) return;
    const key = typeof data.id === "string" ? data.id : this.message;
    const kind =
      typeof data.kind === "string"
        ? data.kind
        : data.id
          ? "tool"
          : "assistant";
    const itemId = `${this.route.attemptId}:${kind}:${key}`;
    const payload = {
      ...data,
      ...this.route,
      runId: this.input.runId,
      seq: ++this.seq,
      itemId,
    };
    if (method === "complete" || method === "error") {
      this.ended = true;
      Object.assign(payload, { rss: process.memoryUsage.rss() });
      writeFrame(
        method === "complete"
          ? { id: this.request.id, result: payload }
          : { id: this.request.id, error: { code: "failed", ...payload } },
        flushed,
      );
    } else writeFrame({ id, method, params: payload }, flushed);
  }
  // Only previously acknowledged entries are a valid base. Rewrites and compactions reset it.
  private delta(entries: Entries) {
    if (this.request.method !== "turn/start" || !this.request.params.history)
      return { entries };
    const n = this.prefix.length;
    if (
      n &&
      n <= entries.length &&
      !entries.some((e, i) => i >= n && e.type === "compaction") &&
      this.prefix.every((e, i) => e === JSON.stringify(entries[i]))
    )
      return { base: n, entries: entries.slice(n) };
    return { entries };
  }
  send = (event: Event, flushed?: (error?: Error | null) => void) => {
    const { type, ...data } = event;
    if (type === "complete" || type === "error") {
      if (this.speaking)
        this.frame("item/completed", { kind: "assistant", status: type });
      const req = this.request;
      if (
        type === "complete" &&
        req.method === "turn/start" &&
        req.params.history
      ) {
        const entries = data.entries;
        if (!entries) throw new Error("缺少会话记录");
        Object.assign(data, this.delta(entries));
        const revision = randomUUID();
        const bytes = Buffer.byteLength(JSON.stringify(entries));
        cache.set(this.route.threadId, {
          binding: req.params.history.binding,
          revision,
          entries,
          last: Date.now(),
          bytes,
        });
        trim();
        if (cache.has(this.route.threadId)) data.revision = revision;
      }
      this.frame(type, data, undefined, flushed);
      return;
    }
    if (
      (type === "draft" || type === "reasoning") &&
      data.text &&
      !this.speaking
    ) {
      this.message++;
      this.speaking = true;
      this.frame("item/started", { kind: "assistant" });
    }
    if (type === "usage" && this.speaking) {
      this.frame("item/completed", { kind: "assistant", status: data.status });
      this.speaking = false;
    }
    if (
      type === "workspace_tool" &&
      (data.args !== undefined || data.status !== "running")
    ) {
      this.frame(
        data.status === "running" ? "item/started" : "item/completed",
        { kind: "tool", id: data.id, name: data.name, status: data.status },
      );
    }
    const method =
      type === "draft" ? "item/text/delta" : `item/${String(type)}`;
    this.frame(method, data, undefined, flushed);
  };
  async call(method: string, data: Event) {
    const id = randomUUID();
    const entries = data.entries;
    const result = await new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id);
          reject(new Error("宿主请求超时"));
        },
        method === "item/approval" ? 65000 : 300000,
      );
      this.pending.set(id, { resolve, reject, timer });
      this.frame(
        method,
        { ...data, ...(entries && this.delta(entries)), id: data.id ?? id },
        id,
      );
    });
    if (
      entries &&
      this.request.method === "turn/start" &&
      this.request.params.history
    )
      this.prefix = entries.map((e) => JSON.stringify(e));
    return result;
  }
  reply(message: Extract<Frame, { result: unknown } | { error: unknown }>) {
    const p = this.pending.get(message.id);
    if (!p) return;
    this.pending.delete(message.id);
    clearTimeout(p.timer);
    if ("error" in message) p.reject(new Error("宿主拒绝请求"));
    else p.resolve(message.result);
  }
  cancel() {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("运行已取消"));
    }
    this.pending.clear();
  }
}
