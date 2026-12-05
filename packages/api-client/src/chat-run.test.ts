import { afterEach, expect, it, vi } from "vitest";
import { api, configureAPI } from "./index";
afterEach(() => {
  vi.unstubAllGlobals();
  configureAPI("");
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
  expect(path).toBe(
    "/api/documents/doc/chat-sessions/session/runs/run/continue",
  );
  expect(init.method).toBe("POST");
  expect(init.body).toBeUndefined();
  expect(init.headers.Authorization).toBe("Bearer test-local-token");
  controller.abort();
  expect(init.signal.aborted).toBe(true);
});

it("authenticates library turns and replays the same event contract by run ID", async () => {
  configureAPI("library-token");
  const signal = new AbortController().signal;
  const fetch = vi.fn(
    async () => new Response('event: done\ndata: {"ok":true}\n\n'),
  );
  vi.stubGlobal("fetch", fetch);
  const input = {
    question: "compare",
    mentions: [{ kind: "document" as const, id: "doc", label: "Paper" }],
  };
  const emit = vi.fn();
  await api.streamLibraryChat("session/1", input, signal, emit);
  await api.streamLibraryChatRun("run/1", signal, emit);
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    "/api/library/chat-sessions/session%2F1/chat",
    {
      method: "POST",
      body: JSON.stringify(input),
      headers: {
        Authorization: "Bearer library-token",
        "Content-Type": "application/json",
      },
      signal,
    },
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    "/api/library/chat-runs/run%2F1/stream",
    {
      headers: { Authorization: "Bearer library-token" },
      signal,
    },
  );
  expect(emit.mock.calls).toEqual([
    [{ event: "done", data: { ok: true } }],
    [{ event: "done", data: { ok: true } }],
  ]);
});
