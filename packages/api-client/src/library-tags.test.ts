import { afterEach, expect, it, vi } from "vitest";
import { api } from "./index";

afterEach(() => vi.unstubAllGlobals());

it("sends complete paper identities without falling back to the legacy ID list", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ changed: 1 }),
  );
  vi.stubGlobal("fetch", fetch);
  const expectedDocuments = [
    { id: "a", createdAt: "2026-12-01T00:00:00.123456789Z" },
  ];
  await api.changeLibraryTag("papers", "Draft", "Final", { expectedDocuments });
  await api.changeLibraryTag("papers", "Draft", undefined, {
    expectedDocuments,
  });
  await api.changeLibraryTag("papers", "Draft", undefined, ["a"]);
  expect(
    fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
  ).toEqual([
    { from: "Draft", to: "Final", expectedDocuments },
    { from: "Draft", expectedDocuments },
    { from: "Draft", expectedDocumentIds: ["a"] },
  ]);
});
