// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { api } from "@neoread/api";
import { toast } from "sonner";
import type { Document } from "@neoread/core";
import { LibraryDocuments } from "./LibraryDocuments";
import { doubleClickWindow } from "./DetailSheet";
import { useReaderStore } from "./store";
vi.mock("@neoread/api", () => ({
  api: {
    trashDocument: vi.fn(),
    restoreDocument: vi.fn(),
    trash: vi.fn(async () => []),
    documents: vi.fn(async () => []),
    processingUsage: vi.fn(),
    chatUsage: vi.fn(),
  },
  coverURL: (id: string) => `/cover/${id}`,
  publicationURL: (id: string, resource: string) => `/pub/${id}/${resource}`,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("./ProcessingStatus", () => ({ CoverProcessing: () => null }));
const docs: Document[] = ["Alpha", "Beta"].map((title, i) => ({
  id: String(i),
  title,
  author: "",
  type: "epub",
  category: "book",
  categorySource: "manual",
  classificationStatus: "done",
  classificationError: "",
  library: "books",
  metadata: {},
  readingStatus: "unread",
  noteCount: 0,
  highlightCount: 0,
  openQuestionCount: 0,
  related: [],
  folders: [],
  tags: [],
  size: 100,
  createdAt: "",
  lastOpenedAt: "",
  favorite: false,
  percentage: 0,
}));
let root: Root, host: HTMLDivElement;
const openMany = vi.fn();
const open = vi.fn(),
  edit = vi.fn(),
  overview = vi.fn();
let withDetail = false;
function Harness() {
  const documents = useReaderStore((s) => s.documents);
  const [active, setActive] = useState<string | null>(null);
  return (
    <LibraryDocuments
      documents={documents}
      libraryView="grid"
      jobs={[]}
      processingError=""
      openDocument={open}
      openDocuments={openMany}
      favorite={() => {}}

      onSettings={() => {}}
      onOverview={overview}
      onUsage={() => {}}
      {...(withDetail ? { activeId: active, onActivate: setActive } : {})}
    />
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.clearAllMocks();
  vi.mocked(api.chatUsage).mockResolvedValue({
    historyComplete: true,
    total: {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedInputTokens: null,
      cacheWriteInputTokens: null,
      reasoningOutputTokens: null,
    },
    calls: [],
    groups: [],
    stages: [{ stage: "chat", durationMs: 0 }],
    unknownCalls: 0,
    failedCalls: 0,
    partialCalls: 0,
    elapsedMs: 0,
  });
  useReaderStore.setState({ documents: docs });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  withDetail = false;
});
async function windowedBooks() {
  const books = Array.from({ length: 3000 }, (_, i) => ({
    ...docs[0]!,
    id: String(i),
    title: `Book ${i}`,
  }));
  host.className = "book-list-pane";
  Object.defineProperty(host, "clientHeight", { value: 600 });
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, this === host ? 0 : -host.scrollTop, 800, 180);
    });
  onTestFinished(() => {
    rect.mockRestore();
  });
  const grid = host.querySelector<HTMLElement>(".book-grid")!;
  grid.style.gridTemplateColumns = "800px";
  grid.style.rowGap = "20px";
  await act(async () => useReaderStore.setState({ documents: books }));
  const cards = () => host.querySelectorAll("article");
  const card = (i: number) =>
    host.querySelector<HTMLElement>(`article[aria-label="Book ${i}"]`)!;
  return { books, card, cards };
}

it("bounds card mounts while scrolling and selects across unmounted rows", async () => {
  const { card, cards } = await windowedBooks();
  expect(cards().length).toBeLessThan(20);
  expect(card(2)).toBeTruthy();
  await act(async () => button("批量").click());
  expect(host.querySelectorAll("article [role=checkbox]").length).toBe(
    cards().length,
  );
  await act(async () => card(1).click());
  await act(async () => card(2).focus());
  await act(async () => {
    host.scrollTop = 400000;
    host.dispatchEvent(new Event("scroll"));
  });
  expect(cards().length).toBeLessThan(20);
  expect(document.activeElement).toBe(card(2));
  expect(card(3)).toBeTruthy();
  expect(card(500)).toBeNull();
  expect(card(2000).getAttribute("aria-posinset")).toBe("2001");
  expect(card(2000).getAttribute("aria-setsize")).toBe("3000");
  await act(async () => {
    card(2000).dispatchEvent(
      new MouseEvent("click", { bubbles: true, shiftKey: true }),
    );
  });
  expect(host.textContent).toContain("已选 2000 份");
  await act(async () => {
    card(2000).dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        key: "a",
        ctrlKey: true,
      }),
    );
  });
  expect(host.textContent).toContain("已选 3000 份");
  expect(cards().length).toBeLessThan(20);
  expect(card(2999).dataset.selected).toBe("true");
});

async function openOffscreenMenu() {
  const { books, card } = await windowedBooks();
  const cover = card(2).querySelector<HTMLButtonElement>(".book-cover")!;
  await act(async () => {
    cover.focus();
    cover.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  await act(async () => {
    menu.focus();
    host.scrollTop = 400000;
    host.dispatchEvent(new Event("scroll"));
  });
  expect(cover.isConnected).toBe(true);
  return { books, card, cover, menu };
}

it("returns focus to the offscreen cover, then releases its row on blur", async () => {
  const { card, cover, menu } = await openOffscreenMenu();
  await act(async () => {
    menu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await act(
    async () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
  expect(document.activeElement).toBe(cover);
  const title = card(2).querySelector<HTMLButtonElement>(".book-title")!;
  await act(async () => title.focus());
  expect(document.activeElement).toBe(title);
  await act(async () => button("批量").focus());
  expect(document.activeElement).toBe(button("批量"));
  expect(card(2)).toBeNull();
});

it("drops the menu pin when its book disappears and later returns", async () => {
  const { books, card, menu } = await openOffscreenMenu();
  await act(async () => useReaderStore.setState({ documents: books.slice(3) }));
  expect(menu.isConnected).toBe(false);
  await act(
    async () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
  await act(async () => useReaderStore.setState({ documents: books }));
  expect(card(2)).toBeNull();
  expect(card(2000)).toBeTruthy();
});

it("applies the existing author preference to books immediately", async () => {
  await act(async () => {
    useReaderStore.setState({
      documents: [{ ...docs[0], author: "Book Author" }],
      libraryPreferences: { mode: "books", papers: {} },
    });
  });
  expect(host.querySelector(".cover-author")?.textContent).toBe("Book Author");
  await act(async () => {
    useReaderStore.setState({
      libraryPreferences: { mode: "books", papers: { showAuthors: false } },
    });
  });
  expect(host.querySelector(".cover-author")).toBeNull();
  await act(async () => {
    useReaderStore.setState({
      libraryPreferences: { mode: "books", papers: { showAuthors: true } },
    });
  });
  expect(host.querySelector(".cover-author")?.textContent).toBe("Book Author");
});

it("shows a book translation only when enabled and distinct from the title", async () => {
  await act(async () =>
    useReaderStore.setState({
      documents: [
        { ...docs[0], metadata: { translatedTitle: "  阿尔法  " } },
        { ...docs[1], metadata: { translatedTitle: " beta " } },
      ],
      libraryPreferences: { mode: "books" },
    }),
  );
  expect(host.textContent).not.toContain("阿尔法");
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: { mode: "books", showBilingualTitles: true },
    }),
  );
  expect(
    [...host.querySelectorAll(".book-title")].map((title) => title.textContent),
  ).toEqual(["Alpha阿尔法", "Beta"]);
  await act(async () =>
    useReaderStore.setState({
      libraryPreferences: { mode: "books", showBilingualTitles: false },
    }),
  );
  expect(host.textContent).not.toContain("阿尔法");
});
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  )!;
it("toggles only the labelled book without opening it in batch mode", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  await act(async () => button("批量").click());
  const cards = host.querySelectorAll("article");
  const checkbox = cards.item(1).querySelector<HTMLElement>('[role="checkbox"]')!;
  const name = document.getElementById(checkbox.getAttribute("aria-labelledby")!);
  expect(name?.textContent).toBe("选择 Beta");
  await act(async () => name!.closest("label")!.click());
  expect(checkbox.getAttribute("aria-checked")).toBe("true");
  expect(cards.item(0).dataset.selected).toBe("false");
  expect(host.textContent).toContain("已选 1 份");
  await act(async () => checkbox.click());
  expect(host.textContent).toContain("已选 0 份");
  expect(open).not.toHaveBeenCalled();
});

it("moves selected documents to the trash, keeps failures and offers an undo", async () => {
  await act(async () => button("批量").click());
  await act(async () =>
    host.querySelector("article")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "a",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(host.textContent).toContain("已选 2 份");
  vi.mocked(api.trashDocument).mockImplementation(async (id) => {
    if (id === "1") throw Error("offline");
    return docs[0];
  });
  await act(async () => button("移到回收站").click());
  expect(useReaderStore.getState().documents.map((d) => d.id)).toEqual(["1"]);
  expect(toast.error).toHaveBeenCalledWith(
    "1 份未能移到回收站，已保留，可重试",
  );
  expect(button("完成")).toBeDefined();
  expect(host.textContent).toContain("已选 1 份");
  const undo = vi.mocked(toast.success).mock.calls[0];
  expect(undo[0]).toBe("已将 1 份移到回收站");
  const action = (undo[1] as unknown as { action: { onClick: () => void } })
    .action;
  await act(async () => action.onClick());
  expect(api.restoreDocument).toHaveBeenCalledExactlyOnceWith("0");
  expect(open).not.toHaveBeenCalled();
});
it("leaves selection mode after all selected documents move to the trash", async () => {
  await act(async () => button("批量").click());
  await act(async () =>
    host.querySelector("article")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "a",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  vi.mocked(api.trashDocument).mockResolvedValue(docs[0]);

  await act(async () => button("移到回收站").click());

  expect(button("批量")).toBeDefined();
  expect(host.textContent).not.toContain("已选");
});
it("opens the context menu on the targeted document without a legacy editor", async () => {
  const card = host.querySelectorAll("article")[1];
  await act(async () =>
    card.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 50,
        clientY: 50,
      }),
    ),
  );
  const items = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ];
  expect(items.some((el) => el.textContent?.includes("编辑文档信息"))).toBe(
    false,
  );
  const overviewItem = items.find((el) => el.textContent?.includes("文档概要"));
  expect(overviewItem).toBeDefined();
  await act(async () => overviewItem!.click());
  expect(overview).toHaveBeenCalledExactlyOnceWith(
    useReaderStore.getState().documents[1],
  );
  expect(open).not.toHaveBeenCalled();
});

it("requires edit mode before selecting and clears selection on exit", async () => {
  const shortcut = () =>
    host.querySelector("article")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "a",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  expect(host.querySelector('[role="checkbox"]')).toBeNull();
  await act(async () => {
    shortcut();
  });
  expect(host.textContent).not.toContain("已选");
  await act(async () => button("批量").click());
  await act(async () => {
    shortcut();
  });
  expect(host.textContent).toContain("已选 2 份");
  await act(async () => button("完成").click());
  expect(host.querySelector('[role="checkbox"]')).toBeNull();
  await act(async () => button("批量").click());
  expect(host.textContent).toContain("已选 0 份");
});

it("opens a document on click without a detail panel", async () => {
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="打开 Alpha"]')!.click(),
  );
  expect(open).toHaveBeenCalledExactlyOnceWith(docs[0]);
});

const waitOutDoubleClick = () =>
  act(() => new Promise((done) => setTimeout(done, doubleClickWindow + 20)));

it("opens on double click without showing the details first", async () => {
  withDetail = true;
  await act(async () => root.render(<Harness />));
  const [alpha] = host.querySelectorAll("article");
  const cover = alpha.querySelector<HTMLButtonElement>(".book-cover")!;
  await act(async () =>
    cover.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
  );
  await act(async () =>
    cover.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })),
  );
  await act(async () =>
    cover.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  await waitOutDoubleClick();
  expect(open).toHaveBeenCalledExactlyOnceWith(docs[0]);
  expect(alpha.dataset.active).toBe("false");
});

it("drops a held click once a key press takes over", async () => {
  withDetail = true;
  await act(async () => root.render(<Harness />));
  const [alpha] = host.querySelectorAll("article");
  await act(async () =>
    alpha.querySelector<HTMLButtonElement>(".book-cover")!.click(),
  );
  expect(alpha.dataset.active).toBe("true");
  await act(async () =>
    alpha.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    ),
  );
  await waitOutDoubleClick();
  expect(alpha.dataset.active).toBe("false");
});

it("shows details on click and opens on double click", async () => {
  withDetail = true;
  await act(async () => root.render(<Harness />));
  const [alpha, beta] = host.querySelectorAll("article");
  const cover = alpha.querySelector<HTMLButtonElement>(".book-cover")!;
  await act(async () => cover.click());
  expect(open).not.toHaveBeenCalled();
  // The card highlights at once; the details follow after the double-click
  // window.
  expect(alpha.dataset.active).toBe("true");
  await waitOutDoubleClick();
  expect(alpha.dataset.active).toBe("true");
  // With the details showing, another click switches at once.
  await act(async () =>
    beta.querySelector<HTMLButtonElement>(".book-title")!.click(),
  );
  expect(alpha.dataset.active).toBe("false");
  expect(beta.dataset.active).toBe("true");
  // The second click of a double click keeps the selection.
  await act(async () =>
    cover.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
  );
  await act(async () =>
    cover.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })),
  );
  await act(async () =>
    cover.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(alpha.dataset.active).toBe("true");
  expect(open).toHaveBeenCalledExactlyOnceWith(docs[0]);
  // Card actions do not change the selection.
  await act(async () =>
    beta.querySelector<HTMLButtonElement>('[aria-label="收藏文档"]')!.click(),
  );
  expect(alpha.dataset.active).toBe("true");
  await act(async () =>
    alpha.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(alpha.dataset.active).toBe("false");
});

it("opens the selected documents together in tabs", async () => {
  await act(async () => button("批量").click());
  await act(async () =>
    host.querySelector("article")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "a",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await act(async () => button("打开").click());
  expect(openMany).toHaveBeenCalledExactlyOnceWith(docs);
});

it("floats the batch bar in the library body like the paper library", async () => {
  const body = document.createElement("div");
  document.body.append(body);
  const chosen = vi.fn();
  await act(async () =>
    root.render(
      <LibraryDocuments
        documents={docs}
        libraryView="grid"
        jobs={[]}
        processingError=""
        openDocument={open}
        openDocuments={chosen}
        favorite={() => {}}
        onSettings={() => {}}
        onOverview={overview}
        onUsage={() => {}}
        editing
        onEditingChange={() => {}}
        batchContainer={body}
      />,
    ),
  );
  const bar = body.querySelector(".paper-batch-bar");
  expect(bar?.getAttribute("role")).toBe("toolbar");
  expect(host.querySelector(".paper-batch-bar")).toBeNull();
  const labels = [...bar!.querySelectorAll("button")].map(
    (b) => b.getAttribute("aria-label") || b.textContent?.trim(),
  );
  expect(labels).toEqual(
    expect.arrayContaining([
      "重新解析",
      "打开",
      "导出",
      "分类",
      "星标",
      "标签",
    ]),
  );
  expect(bar!.textContent).toContain("全选");
  expect(host.querySelector(".library-selection-bar")).toBeNull();
  await act(async () =>
    host.querySelector("article")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "a",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await act(async () =>
    [...bar!.querySelectorAll("button")]
      .find((b) => b.textContent === "打开")!
      .click(),
  );
  expect(chosen).toHaveBeenCalledExactlyOnceWith(docs);
  body.remove();
});
