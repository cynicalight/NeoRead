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
describe("frozen SSE consumption", () => {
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
  it("accepts a refusal classification and rejects a non-string classification", () => {
    expect(
      decodeFrame('event: error\ndata: {"error":"拒绝回答","kind":"content_policy"}'),
    ).toEqual({
      event: "error",
      data: { error: "拒绝回答", kind: "content_policy" },
    });
    expect(() =>
      decodeFrame('event: error\ndata: {"error":"失败","kind":42}'),
    ).toThrow(expect.objectContaining({ kind: "protocol" }));
  });
  it("keeps steering acknowledgements separate from streamed answer text", async () => {
    const instruction = { id: "a".repeat(32), text: "比较实验数据", createdAt: "2026-12-07T07:30:04Z" };
    const frames = [
      ["delta", { text: "初步结果" }],
      ["run_instruction", { ...instruction, status: "applied" }],
      ["delta", { text: "；补充对比" }],
      ["done", { ok: true }],
    ] satisfies [string, unknown][];
    const events: ChatStreamEvent[] = [];
    await consumeChatStream(
      stream(frames.map(([event, data]) => encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))),
      new AbortController().signal,
      (event) => events.push(event),
    );
    expect(events).toEqual([
      { event: "delta", data: { text: "初步结果" } },
      { event: "run_instruction", data: { ...instruction, status: "applied" } },
      { event: "delta", data: { text: "；补充对比" } },
      { event: "done", data: { ok: true } },
    ]);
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

it("decodes approval requests and expirations, rejecting ambiguous grants", async () => {
  const data = {
    id: "approval", threadId: "s", turnId: "r", attemptId: "a", itemId: "i",
    name: "read", args: { path: "../文件", offset: 2 }, reason: "工作区外",
    deadline: "2026-12-07T07:30:04.123456789Z", canRemember: true,
  };
  const request = (patch = {}) =>
    `event: approval\ndata: ${JSON.stringify({ ...data, ...patch })}\n\n`;
  const seen: ChatStreamEvent[] = [];
  await consumeChatStream(
    stream([encode(request() +
      'event: approval_end\ndata: {"id":"approval","decision":"timeout"}\n\n' +
      'event: done\ndata: {"ok":true}\n\n')]),
    new AbortController().signal,
    (event) => seen.push(event),
  );
  expect(seen).toEqual([
    { event: "approval", data },
    { event: "approval_end", data: { id: data.id, decision: "timeout" } },
    { event: "done", data: { ok: true } },
  ]);
  for (const patch of [
    { threadId: "" }, { turnId: undefined }, { deadline: "invalid" },
    { args: [] }, { canRemember: "false" }, { reason: {} }, { script: [] },
  ]) expect(() => decodeFrame(request(patch))).toThrow();
  expect(() => decodeFrame('event: approval_end\ndata: {"id":"a","decision":"allow"}')).toThrow();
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
