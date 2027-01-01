// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import {
  loadLibraryPreferences,
  updateLibraryPreferences,
  useReaderStore,
} from "./store";

afterEach(() => vi.unstubAllGlobals());

it("binds library saves to their own read, reloads on conflict and advances on success", async () => {
  const header = "X-NeoRead-Library-Revision";
  const rules = (tag: string) => ({
    papers: {
      smartCategories: [{ id: "s", name: "Drafts", tags: [tag, "Keep"] }],
    },
  });
  const read = (tag: string, revision: string) =>
    Response.json(rules(tag), { headers: { [header]: revision } });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(read("Draft", "first"))
    .mockResolvedValueOnce(read("Final", "other"))
    .mockResolvedValueOnce(
      Response.json({ error: "书库设置已更新，请重试" }, { status: 409 }),
    )
    .mockResolvedValueOnce(read("Final", "second"))
    .mockResolvedValueOnce(read("Final", "third"))
    .mockResolvedValueOnce(
      Response.json({ changed: 1 }, { headers: { [header]: "fourth" } }),
    )
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  await loadLibraryPreferences();
  // An independent read (e.g. the workbench) does not replace our snapshot.
  await api.libraryPreferences();
  const sort = () =>
    updateLibraryPreferences({
      papers: {
        ...useReaderStore.getState().libraryPreferences.papers,
        sort: "title",
      },
    });
  await expect(sort()).rejects.toThrow("重试");
  expect(useReaderStore.getState().libraryPreferences).toEqual(rules("Final"));
  await sort();
  await updateLibraryPreferences({}, (prefs, revision) =>
    api.changeLibraryFolder("papers", "A", "B", prefs.papers, revision),
  );
  await updateLibraryPreferences({ papers: { smartCategories: [] } });
  const writes = fetch.mock.calls
    .map(([, init]) => init)
    .filter((init) => init?.body);
  expect(writes.map((init) => new Headers(init?.headers).get(header))).toEqual([
    "first",
    "second",
    "third",
    "fourth",
  ]);
  expect(JSON.parse(String(writes[1]?.body))).toEqual({
    papers: { ...rules("Final").papers, sort: "title" },
  });
});
