// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import type { Document } from "@neoread/core";
import { discardPaperNotes } from "./paper-note-state";
import { TrashView } from "./TrashView";
import {
  refreshTrash,
  updateLibraryPreferences,
  useReaderStore,
} from "./store";
import { toast } from "sonner";
vi.mock("@neoread/api", () => ({
  api: {
    restoreDocument: vi.fn(),
    removeDocument: vi.fn(),
    purgeTrashedDocument: vi.fn(),
    saveLibraryPreferences: vi.fn(),
    emptyTrash: vi.fn(),
    trash: vi.fn(async () => []),
    documents: vi.fn(async () => []),
  },
}));
vi.mock("./paper-note-state", () => ({ discardPaperNotes: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const trashed = (id: string, title: string) =>
  ({
    id,
    title,
    author: "Ada",
    type: "pdf",
    library: "papers",
    deletedAt: "2026-10-08T10:00:00Z",
  }) as Document;
let root: Root, host: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.clearAllMocks();
  useReaderStore.setState({
    libraryPreferences: { mode: "papers" },
    trash: [trashed("a", "Alpha"), trashed("b", "Beta")],
    trashStatus: { library: "papers" },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  function View() {
    const documents = useReaderStore((s) => s.trash);
    return <TrashView documents={documents} />;
  }
  await act(async () => root.render(<View />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].filter(
    (b) => b.textContent?.trim() === label,
  );
it("restores one document from the trash", async () => {
  await act(async () => button("恢复")[1]!.click());
  expect(api.restoreDocument).toHaveBeenCalledExactlyOnceWith("b");
  expect(api.removeDocument).not.toHaveBeenCalled();
});
it("purges only after confirmation", async () => {
  await act(async () => button("彻底删除")[0]!.click());
  expect(api.removeDocument).not.toHaveBeenCalled();
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain("彻底删除 1 份");
  await act(async () => button("彻底删除", dialog)[0]!.click());
  expect(api.purgeTrashedDocument).toHaveBeenCalledExactlyOnceWith("a", false);
  expect(api.removeDocument).not.toHaveBeenCalled();
  expect(discardPaperNotes).toHaveBeenCalledExactlyOnceWith(["a"]);
});
it("empties the current library's trash in one request", async () => {
  await act(async () => button("清空回收站")[0]!.click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  await act(async () => button("彻底删除", dialog)[0]!.click());
  expect(api.emptyTrash).toHaveBeenCalledExactlyOnceWith("papers", false);
  expect(discardPaperNotes).toHaveBeenCalledExactlyOnceWith(["a", "b"]);
});

it("removes focused turns only when opted in for this deletion", async () => {
  await act(async () => button("彻底删除")[1]!.click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  const option = dialog.querySelector<HTMLElement>('[role="checkbox"]')!;
  expect(option.getAttribute("aria-checked")).toBe("false");
  await act(async () => option.click());
  await act(async () => button("彻底删除", dialog)[0]!.click());
  expect(api.purgeTrashedDocument).toHaveBeenCalledExactlyOnceWith("b", true);
});

it("retains pending notes if permanent deletion fails", async () => {
  vi.mocked(api.purgeTrashedDocument).mockRejectedValueOnce(
    new Error("disk error"),
  );
  await act(async () => button("彻底删除")[0]!.click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  await act(async () => button("彻底删除", dialog)[0]!.click());
  expect(discardPaperNotes).not.toHaveBeenCalled();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it("locks stale rows through restore, refresh failure and retry", async () => {
  const restore = deferred<Document>();
  const refresh = deferred<Document[]>();
  vi.mocked(api.restoreDocument).mockReturnValueOnce(restore.promise);
  vi.mocked(api.trash).mockReturnValueOnce(refresh.promise);
  await act(async () => button("恢复")[0]!.click());
  expect(button("恢复")[0]!.disabled).toBe(true);
  expect(button("彻底删除")[0]!.disabled).toBe(true);
  expect(button("清空回收站")[0]!.disabled).toBe(true);
  await act(async () => restore.resolve(trashed("a", "Alpha")));
  expect(button("彻底删除")[0]!.disabled).toBe(true);
  await act(async () => refresh.reject(new Error("offline")));
  expect(toast.error).toHaveBeenCalledWith("offline");
  expect(button("彻底删除")[0]!.disabled).toBe(true);
  expect(button("清空回收站")[0]!.disabled).toBe(true);
  await act(async () => button("重试")[0]!.click());
  expect(host.textContent).not.toContain("Alpha");
  expect(api.purgeTrashedDocument).not.toHaveBeenCalled();
});

it("reports a restored last item and refreshes without discarding notes", async () => {
  await act(async () =>
    useReaderStore.getState().setTrash([trashed("a", "Alpha")]),
  );
  vi.mocked(api.purgeTrashedDocument).mockRejectedValueOnce(
    Object.assign(new Error("文档已不在回收站，未删除"), { status: 409 }),
  );
  await act(async () => button("清空回收站")[0]!.click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  await act(async () => button("彻底删除", dialog)[0]!.click());
  expect(api.purgeTrashedDocument).toHaveBeenCalledExactlyOnceWith("a", false);
  expect(api.emptyTrash).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("文档已不在回收站，未删除");
  expect(api.trash).toHaveBeenCalledExactlyOnceWith("papers");
  expect(host.textContent).not.toContain("Alpha");
  expect(discardPaperNotes).not.toHaveBeenCalled();
});

it("invalidates the old confirmation immediately, even when the new library fails", async () => {
  await act(async () => button("清空回收站")[0]!.click());
  const oldAction = button(
    "彻底删除",
    document.querySelector('[role="alertdialog"]')!,
  )[0]!;
  await act(async () => {
    await updateLibraryPreferences({ mode: "books" });
  });
  expect(host.textContent).not.toContain("Alpha");
  expect(button("清空回收站")[0]!.disabled).toBe(true);
  vi.mocked(api.trash).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await expect(refreshTrash()).rejects.toThrow("offline");
  });
  expect(button("清空回收站")[0]!.disabled).toBe(true);
  expect(button("彻底删除", host)).toHaveLength(0);
  await act(async () => oldAction.click());
  expect(api.emptyTrash).not.toHaveBeenCalled();
  expect(api.purgeTrashedDocument).not.toHaveBeenCalled();
});

it("ignores stale results before and after a new library loads, including late failures", async () => {
  const old = deferred<Document[]>();
  vi.mocked(api.trash).mockReturnValueOnce(old.promise);
  await act(async () => {
    const pending = refreshTrash();
    await updateLibraryPreferences({ mode: "books" });
    old.resolve([trashed("a", "Alpha")]);
    await pending;
  });
  expect(useReaderStore.getState().trash).toEqual([]);
  const slow = deferred<Document[]>();
  const book: Document = { ...trashed("c", "Gamma"), library: "books" };
  vi.mocked(api.trash)
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce([book]);
  await act(async () => {
    await updateLibraryPreferences({ mode: "papers" });
    const pending = refreshTrash();
    await updateLibraryPreferences({ mode: "books" });
    await refreshTrash();
    slow.reject(new Error("stale failure"));
    await pending;
  });
  expect(host.textContent).toContain("Gamma");
  expect(button("清空回收站")[0]!.disabled).toBe(false);
});
