import { afterEach, expect, it, vi } from "vitest";
import { api, configureAPI } from "./index";
afterEach(() => {
  vi.unstubAllGlobals();
  configureAPI("");
});
it.each([
  ["", "/api/chat-sessions"],
  ["paper", "/api/documents/paper/chat-sessions"],
])("resolves only the addressed approval for document %s", async (documentId, path) => {
  configureAPI("test-local-token");
  const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  await api.resolveChatApproval(documentId, "thread", "turn", "a/b", "session", controller.signal);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    `${path}/thread/runs/turn/approvals/a%2Fb`,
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
  expect(path).toBe(
    "/api/documents/doc/chat-sessions/session/runs/run/continue",
  );
  expect(init.method).toBe("POST");
  expect(init.body).toBeUndefined();
  expect(init.headers.Authorization).toBe("Bearer test-local-token");
  controller.abort();
  expect(init.signal.aborted).toBe(true);
});
