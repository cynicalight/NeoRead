import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("saves an annotation note without crypto.randomUUID", async () => {
  // Plain http on a LAN or tailnet address is not a secure context.
  const real = crypto;
  vi.stubGlobal("crypto", {
    getRandomValues: <T extends ArrayBufferView>(array: T) =>
      real.getRandomValues(array),
  });
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ id: "a" }), { status: 200 }),
    );
  vi.stubGlobal("fetch", fetch);
  // A fresh module so the undo session is created under the stubbed crypto.
  const { api, configureAPI } = await import("./index");
  configureAPI("test");
  await expect(
    api.updateAnnotationNote("doc", "a", "note"),
  ).resolves.toMatchObject({ id: "a" });
  const [path, init] = fetch.mock.calls[0];
  expect(path).toBe("/api/documents/doc/annotations/a");
  expect(init.headers["X-NeoRead-Undo-Session"]).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});
