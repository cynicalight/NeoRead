import { afterEach, expect, it, vi } from "vitest";
import { api, configureAPI } from "./index";
import type { Annotation } from "@neoread/core";
afterEach(() => vi.unstubAllGlobals());
it("queues undo after writes and keeps a stable window session", async () => {
  configureAPI("test");
  let finish!: (response: Response) => void;
  const fetch = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ undone: true, annotations: [] }), {
        status: 200,
      }),
    );
  vi.stubGlobal("fetch", fetch);
  const saved = api.annotate("doc", {
    kind: "highlight",
    location: { type: "pdf", page: 1 },
    quote: "text",
    note: "",
    color: "#e6b94c",
  });
  const undo = api.undoAnnotation("doc");
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  finish(
    new Response(JSON.stringify({ id: "a" } as Annotation), { status: 201 }),
  );
  await saved;
  await undo;
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toBe("/api/documents/doc/annotations/undo");
  const first = fetch.mock.calls[0][1].headers["X-NeoRead-Undo-Session"];
  expect(first).toBeTruthy();
  expect(fetch.mock.calls[1][1].headers["X-NeoRead-Undo-Session"]).toBe(first);
});
it("queues a second stroke and immediate pen undo behind both responses", async () => {
  configureAPI("test");
  const releases: ((response: Response) => void)[] = [];
  const calls: string[] = [];
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    calls.push(
      path.endsWith("annotations") ? JSON.parse(init.body as string).color : path,
    );
    return new Promise<Response>((resolve) => releases.push(resolve));
  });
  const stroke = (color: string) =>
    api.annotate("doc", {
      kind: "ink",
      color,
      quote: "",
      note: "",
      location: {
        type: "pdf",
        page: 1,
        ink: { width: 2, points: [0, 0, 1, 1] },
      },
    });
  const first = stroke("#0000ff");
  const second = stroke("#ff0000");
  const undo = api.undoAnnotation("doc", "ink");
  await vi.waitFor(() => expect(calls).toEqual(["#0000ff"]));
  releases.shift()?.(Response.json({ id: "blue" }, { status: 201 }));
  await first;
  await vi.waitFor(() => expect(calls).toEqual(["#0000ff", "#ff0000"]));
  releases.shift()?.(Response.json({ id: "red" }, { status: 201 }));
  await second;
  await vi.waitFor(() =>
    expect(calls[2]).toBe("/api/documents/doc/annotations/undo?kind=ink"),
  );
  releases.shift()?.(
    Response.json({ undone: true, annotations: [{ id: "blue" }] }),
  );
  await undo;
});
it("a failed save does not block the next undo", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "failed" }), { status: 500 }),
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ undone: false, annotations: [] }), {
        status: 200,
      }),
    );
  vi.stubGlobal("fetch", fetch);
  await expect(api.removeAnnotation("doc", "a")).rejects.toThrow("failed");
  await expect(api.undoAnnotation("doc")).resolves.toMatchObject({
    undone: false,
  });
});
