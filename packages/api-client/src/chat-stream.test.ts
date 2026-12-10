import { describe, expect, it } from "vitest";
import {
  consumeChatStream,
  decodeFrame,
  type ChatStreamEvent,
} from "./chat-stream";
import fixtures from "../../../docs/fixtures/agent-streaming-v1.json";
const encode = (text: string) => new TextEncoder().encode(text);
function stream(chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk));
      controller.close();
    },
  });
}
const fixture =
  ': comment\r\nevent:status\r\ndata: {"status":"reading"}\r\n\r\nevent: delta\r\ndata: {"text":\r\ndata: "中文 👩🏽‍💻 é\\n"}\r\n\r\nevent:done\r\ndata:{"ok":true}\r\n\r\n';
describe("proposal SSE frames", () => {
  const item = {
    id: "i1",
    documentId: "doc",
    kind: "note_update",
    summary: "Update note",
    payload: { note: "new", extra: [1, null] },
  };
  const proposal = {
    id: "p1",
    kind: "note_update",
    status: "pending",
    items: [item],
    createdAt: "2026-12-01T00:00:00Z",
  };
  const decode = (data: unknown) =>
    decodeFrame("event: proposal\ndata: " + JSON.stringify(data));

  it("decodes minimal and updated snapshots including object payloads", () => {
    for (const data of [
      proposal,
      { ...proposal, kind: "annotation", items: [], status: "dismissed" },
      {
        ...proposal,
        kind: "paper_edits",
        title: "Changes",
        status: "partial",
        appliedAt: proposal.createdAt,
        error: "conflict",
        items: [
          {
            ...item,
            status: "failed",
            before: {},
            after: { note: "new" },
            reason: "clarify",
            error: "conflict",
          },
        ],
      },
    ])
      expect(decode(data)).toEqual({ event: "proposal", data });
  });

  it.each([
    null,
    [],
    { ...proposal, id: "" },
    { ...proposal, status: "failed" },
    { ...proposal, kind: ["note_update"] },
    { ...proposal, items: null },
    { ...proposal, createdAt: undefined },
    { ...proposal, title: null },
    { ...proposal, appliedAt: 3 },
    { ...proposal, error: {} },
    { ...proposal, extra: true },
  ])("rejects malformed proposal %j", (data) => {
    expect(() => decode(data)).toThrow();
  });

  it.each([
    null,
    [],
    { ...item, id: 2 },
    { ...item, documentId: undefined },
    { ...item, kind: "unknown" },
    { ...item, status: "partial" },
    { ...item, summary: undefined },
    { ...item, payload: undefined },
    { ...item, payload: null },
    { ...item, payload: [] },
    { ...item, before: "old" },
    { ...item, after: [] },
    { ...item, reason: false },
    { ...item, error: {} },
    { ...item, extra: true },
  ])("rejects malformed proposal item %j", (badItem) => {
    expect(() => decode({ ...proposal, items: [item, badItem] })).toThrow();
  });
});

describe("frozen SSE consumption", () => {
  it("decodes per-turn usage with and without optional fields", () => {
    const totals = { inputTokens: 9, outputTokens: 2, totalTokens: 11 };
    for (const data of [
      totals,
      {
        ...totals,
        model: "m",
        cachedInputTokens: 4,
        cacheWriteInputTokens: 0,
        elapsedMs: 150,
        calls: 2,
        contextWindow: 64000,
        lastInputTokens: 5,
      },
    ])
      expect(
        decodeFrame("event: usage\ndata: " + JSON.stringify(data)),
      ).toEqual({ event: "usage", data });
  });
  it.each([
    { totalTokens: undefined },
    { outputTokens: -1 },
    { inputTokens: "1" },
    { calls: 1.5 },
    { contextWindow: 0 },
    { lastInputTokens: -1 },
    { cachedInputTokens: -2 },
    { cacheWriteInputTokens: null },
    { model: 3 },
    { elapsedMs: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects malformed usage %j", (change) => {
    const data = {
      inputTokens: 9,
      outputTokens: 2,
      totalTokens: 11,
      ...change,
    };
    expect(() =>
      decodeFrame("event: usage\ndata: " + JSON.stringify(data)),
    ).toThrow();
  });
  it("keeps document tool activity separate from final text", async () => {
    const fixture = fixtures.find(
      (value) => value.name === "document-activity",
    )!;
    const events: ChatStreamEvent[] = [];
    await consumeChatStream(
      stream([encode(fixture.wire)]),
      new AbortController().signal,
      (event) => events.push(event),
    );
    expect(events.map((event) => event.event)).toEqual([
      "status",
      "activity",
      "activity",
      "activity",
      "delta",
      "done",
    ]);
    expect(
      events
        .filter((event) => event.event === "delta")
        .map((event) => event.data.text)
        .join(""),
    ).toBe(fixture.text);
  });
  it("preserves UTF8 across every byte boundary, CRLF and multiline data", async () => {
    const bytes = encode(fixture);
    const seen: ChatStreamEvent[] = [];
    await consumeChatStream(
      stream(Array.from(bytes, (byte) => Uint8Array.of(byte))),
      new AbortController().signal,
      (event) => seen.push(event),
    );
    expect(seen).toEqual([
      { event: "status", data: { status: "reading" } },
      { event: "delta", data: { text: "中文 👩🏽‍💻 é\n" } },
      { event: "done", data: { ok: true } },
    ]);
  });
  it("ignores unknown events and anything after terminal, even in the same chunk", async () => {
    const events: ChatStreamEvent[] = [];
    await consumeChatStream(
      stream([
        encode(
          'event: mystery\ndata: bad\n\nevent: done\ndata:{"ok":true}\n\nevent:delta\ndata:{"text":"late"}\n\nevent:done\ndata:{"ok":true}\n\n',
        ),
      ]),
      new AbortController().signal,
      (event) => events.push(event),
    );
    expect(events).toEqual([{ event: "done", data: { ok: true } }]);
  });
  it("rejects a read-source grant without its attempt identity, even before a valid done", async () => {
    const wire =
      'event: read_sources\ndata: {"runId":"a","keys":["S1"]}\n\nevent: done\ndata: {"ok":true}\n\n';
    await expect(
      consumeChatStream(
        stream([encode(wire)]),
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toMatchObject({ kind: "protocol" });
  });
  it.each([
    'event:delta\ndata: {"text":7}\n\n',
    "event:done\ndata: invalid\n\n",
    'event:done\ndata:{"ok":false}\n\n',
    'event:delta\ndata:{"text":"partial"}\n\n',
    'event:done\ndata:{"ok":true}',
  ])("rejects invalid or unterminated completion %s", async (text) => {
    await expect(
      consumeChatStream(
        stream([encode(text)]),
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow();
  });
  it("retains delivered partial before provider error and never delivers trailing done", async () => {
    const events: ChatStreamEvent[] = [];
    await expect(
      consumeChatStream(
        stream([
          encode(
            'event:delta\ndata:{"text":"partial"}\n\nevent:error\ndata:{"error":"failed"}\n\nevent:done\ndata:{"ok":true}\n\n',
          ),
        ]),
        new AbortController().signal,
        (event) => events.push(event),
      ),
    ).rejects.toThrow("failed");
    expect(events.map((event) => event.event)).toEqual(["delta", "error"]);
  });
  it("abort releases a pending read", async () => {
    let cancelled = false;
    const controller = new AbortController();
    const pending = consumeChatStream(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      controller.signal,
      () => {},
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toBe(true);
  });
});

it.each(["unavailable", "deferred"])(
  "continues after a %s tool result through another fetch and final answer",
  async (status) => {
    const tool = {
      id: "first",
      kind: "web",
      tool: "web_fetch",
      title: "读取网页",
      startedAt: "2026-11-02T00:00:00Z",
    };
    const wire = [
      ["tool", { ...tool, status: "running" }],
      ["tool", { ...tool, status, detail: "此网址无法读取" }],
      ["tool", { ...tool, id: "second", status: "completed" }],
      ["delta", { text: "根据另一个网页回答" }],
      ["done", { ok: true }],
    ]
      .map(
        ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      )
      .join("");
    const events: ChatStreamEvent[] = [];
    await consumeChatStream(
      stream([encode(wire)]),
      new AbortController().signal,
      (event) => events.push(event),
    );
    expect(events.map((event) => event.event)).toEqual([
      "tool",
      "tool",
      "tool",
      "delta",
      "done",
    ]);
    expect(events[1].data).toMatchObject({ status });
    await expect(
      consumeChatStream(
        stream([
          encode(
            `event: tool\ndata: ${JSON.stringify({ ...tool, status: "unknown" })}\n\n`,
          ),
        ]),
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow();
  },
);

it("accepts large valid tool output and answer events without host size gates", async () => {
  const text = "x".repeat(7 * 1024 * 1024);
  const seen: ChatStreamEvent[] = [];
  await consumeChatStream(
    stream([
      encode(
        `event: delta\ndata: ${JSON.stringify({ text })}\n\nevent: done\ndata: {"ok":true}\n\n`,
      ),
    ]),
    new AbortController().signal,
    (event) => seen.push(event),
  );
  expect(seen[0]).toEqual({ event: "delta", data: { text } });
  expect(seen.at(-1)?.event).toBe("done");
});

it("distinguishes a Work draft promotion and a replay seed at the SSE boundary", () => {
  const frame = (event: string, data: object) =>
    decodeFrame(`event: ${event}\ndata: ${JSON.stringify(data)}`);
  const seed = [
    { kind: "reasoning", text: "检查引用" },
    { kind: "tool", toolId: "read" },
  ];
  expect(frame("status", { status: "reading", workTimeline: seed })).toEqual({
    event: "status",
    data: { status: "reading", workTimeline: seed },
  });
  expect(frame("draft", { text: "", reset: true, keep: true })).toEqual({
    event: "draft",
    data: { text: "", reset: true, keep: true },
  });
  expect(() =>
    frame("draft", { text: "尚未确定", reset: false, keep: true }),
  ).toThrow();
  expect(() =>
    frame("status", {
      status: "reading",
      workTimeline: [{ kind: "tool", text: "missing ID" }],
    }),
  ).toThrow();
});
