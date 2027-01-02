import { afterEach, expect, it, vi } from "vitest";
import { api, configureAPI, sideChat, type ChatStreamEvent } from "./index";
afterEach(() => {
  vi.unstubAllGlobals();
  configureAPI("");
});
it("only requests focused turn deletion when explicitly selected", async () => {
  const fetch = vi.fn().mockImplementation(() => Response.json({ removed: 1 }));
  vi.stubGlobal("fetch", fetch);
  await api.removeDocument("a/b");
  await api.removeDocument("a/b", true);
  await api.purgeTrashedDocument("a/b");
  await api.purgeTrashedDocument("a/b", true);
  await api.emptyTrash("books", false);
  await api.emptyTrash("papers", true);
  expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    ["/api/documents/a%2Fb", "DELETE"],
    ["/api/documents/a%2Fb?clearChat=true", "DELETE"],
    ["/api/trash/a%2Fb", "DELETE"],
    ["/api/trash/a%2Fb?clearChat=true", "DELETE"],
    ["/api/trash?library=books", "DELETE"],
    ["/api/trash?library=papers&clearChat=true", "DELETE"],
  ]);
});

it("filters the shared pool without scoping subsequent reads to a document", async () => {
  const fetch = vi.fn().mockImplementation(() => Response.json([]));
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  await api.chatSessions("");
  await api.chatSessions("a/b", signal, "lab & home");
  await api.createChatSession("a/b", "api", "test", "lab & home");
  await api.chatSession("one/two", signal);
  await api.sessionMessages("other", "one/two", signal);
  await api.liveReadSource("other", "one/two", "run", "attempt", "S1", signal);
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    "/api/chat-sessions",
    "/api/chat-sessions?documentId=a%2Fb&workspaceId=lab+%26+home",
    "/api/chat-sessions",
    "/api/chat-sessions/one%2Ftwo",
    "/api/chat-sessions/one%2Ftwo/messages",
    "/api/chat-sessions/one%2Ftwo/runs/run/read-sources/attempt/S1",
  ]);
  expect(JSON.parse(fetch.mock.calls[2]![1].body)).toEqual({
    documentId: "a/b",
    provider: "api",
    title: "test",
    workspaceId: "lab & home",
  });
  expect(fetch.mock.calls[3]![1].signal).toBe(signal);
});

it("sends turn focus independently of session identity and strict scope, including uploads", async () => {
  const fetch = vi.fn().mockImplementation(() => Response.json({ id: "run" }));
  vi.stubGlobal("fetch", fetch);
  const input = { provider: "api", prompt: "question", context: "" };
  await api.startChatRun("a", "thread", input);
  await api.startChatRun("", "thread", input);
  await api.startChatRun("a", "thread", {
    ...input,
    focusedDocumentId: "",
    libraries: ["books"],
  });
  await api.startChatRun("", "thread", {
    ...input,
    focusedDocumentId: "b",
    documentIds: ["b", "c"],
    files: [new File(["abc"], "note.txt")],
  });
  for (const [url] of fetch.mock.calls)
    expect(url).toBe("/api/chat-sessions/thread/chat");
  const bodies = fetch.mock.calls.map(([, { body }]) => {
    const value = body instanceof FormData ? body.get("input") : body;
    if (typeof value !== "string") throw new Error("missing chat input");
    return JSON.parse(value);
  });
  expect(bodies).toEqual([
    { ...input, focusedDocumentId: "a" },
    { ...input, focusedDocumentId: "" },
    { ...input, focusedDocumentId: "", libraries: ["books"] },
    { ...input, focusedDocumentId: "b", documentIds: ["b", "c"] },
  ]);
});

it.each(["", "paper"])("resolves only the addressed approval for document %s", async (documentId) => {
  configureAPI("test-local-token");
  const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  await api.resolveChatApproval(documentId, "thread", "turn", "a/b", "session", controller.signal);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "/api/chat-sessions/thread/runs/turn/approvals/a%2Fb",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ decision: "session" }),
    }),
  );
  controller.abort();
  expect(fetch.mock.calls[0]![1].signal.aborted).toBe(true);
});
it("posts continuation to the original run without resending question or history", async () => {
  const controller = new AbortController();
  configureAPI("test-local-token");
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ id: "run", status: "running" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  expect(
    await api.continueChatRun("doc", "session", "run", controller.signal),
  ).toMatchObject({ id: "run", status: "running" });
  expect(fetch).toHaveBeenCalledOnce();
  const [path, init] = fetch.mock.calls[0];
  expect(path).toBe("/api/chat-sessions/session/runs/run/continue");
  expect(init.method).toBe("POST");
  expect(init.body).toBeUndefined();
  expect(init.headers.Authorization).toBe("Bearer test-local-token");
  controller.abort();
  expect(init.signal.aborted).toBe(true);
});

it("streams ephemeral side-chat turns to /side-chat with auth and history", async () => {
  const controller = new AbortController();
  configureAPI("test-local-token");
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(
        encoder.encode(
          'event: delta\ndata: {"text":"LayerNorm"}\n\nevent: done\ndata: {"ok":true}\n\n',
        ),
      );
      ctrl.close();
    },
  });
  const fetch = vi.fn().mockResolvedValue(
    new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const events: ChatStreamEvent[] = [];
  await sideChat(
    "one/two",
    {
      provider: "api",
      prompt: "继续解释一下",
      focusedDocumentId: "doc-1",
      history: [
        { role: "user", content: "什么是 LayerNorm？" },
        { role: "assistant", content: "按特征维度归一化。" },
      ],
    },
    controller.signal,
    (event) => events.push(event),
  );
  expect(fetch).toHaveBeenCalledOnce();
  const [path, init] = fetch.mock.calls[0];
  expect(path).toBe("/api/chat-sessions/one%2Ftwo/side-chat");
  expect(init.method).toBe("POST");
  expect(init.headers.Authorization).toBe("Bearer test-local-token");
  expect(JSON.parse(init.body)).toMatchObject({
    provider: "api",
    prompt: "继续解释一下",
    focusedDocumentId: "doc-1",
    history: [
      { role: "user", content: "什么是 LayerNorm？" },
      { role: "assistant", content: "按特征维度归一化。" },
    ],
  });
  expect(events).toEqual([
    { event: "delta", data: { text: "LayerNorm" } },
    { event: "done", data: { ok: true } },
  ]);
});

it("decodes ephemeral sources SSE events with sourceId or blockId and rejects malformed frames", async () => {
  const encoder = new TextEncoder();
  const validStream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(
        encoder.encode(
          'event: sources\ndata: {"sources":[{"sourceId":"S1","blockId":"p1-b1","text":"Original excerpt","location":{"type":"pdf","page":3},"kind":"section"},{"blockId":"p2-b4","text":"Searched excerpt","location":{"type":"pdf","page":4},"kind":"section"}]}\n\nevent: done\ndata: {"ok":true}\n\n',
        ),
      );
      ctrl.close();
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(validStream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ),
  );
  const events: ChatStreamEvent[] = [];
  await sideChat(
    "session-1",
    { provider: "api", prompt: "解释 [S1]" },
    new AbortController().signal,
    (event) => events.push(event),
  );
  expect(events).toEqual([
    {
      event: "sources",
      data: {
        sources: [
          {
            sourceId: "S1",
            blockId: "p1-b1",
            text: "Original excerpt",
            location: { type: "pdf", page: 3 },
            kind: "section",
          },
          {
            blockId: "p2-b4",
            text: "Searched excerpt",
            location: { type: "pdf", page: 4 },
            kind: "section",
          },
        ],
      },
    },
    { event: "done", data: { ok: true } },
  ]);

  const invalidStream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(
        encoder.encode(
          'event: sources\ndata: {"sources":[{"text":"missing key","location":{"type":"pdf","page":1}}]}\n\n',
        ),
      );
      ctrl.close();
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(invalidStream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ),
  );
  await expect(
    sideChat(
      "session-1",
      { provider: "api", prompt: "bad" },
      new AbortController().signal,
      () => {},
    ),
  ).rejects.toThrow("原文来源事件字段无效");

  // validateEphemeralSource posts revision, hash, and text to /api/documents/{id}/sources/validate.
  configureAPI("test-local-token");
  const validateFetch = vi.fn().mockResolvedValue(
    Response.json({ valid: true, location: { type: "pdf", page: 3 } }),
  );
  vi.stubGlobal("fetch", validateFetch);
  const res = await api.validateEphemeralSource("a/b", {
    sourceId: "S1",
    blockId: "p3-b1",
    corpusRevision: "rev-1",
    contentHash: "hash-1",
    text: "Original excerpt",
    location: { type: "pdf", page: 3 },
    kind: "section",
  });
  expect(res).toEqual({ valid: true, location: { type: "pdf", page: 3 } });
  const [validatePath, validateInit] = validateFetch.mock.calls[0]!;
  expect(validatePath).toBe("/api/documents/a%2Fb/sources/validate");
  expect(validateInit.method).toBe("POST");
  expect(JSON.parse(validateInit.body)).toMatchObject({
    sourceId: "S1",
    blockId: "p3-b1",
    corpusRevision: "rev-1",
    contentHash: "hash-1",
    text: "Original excerpt",
  });
});
