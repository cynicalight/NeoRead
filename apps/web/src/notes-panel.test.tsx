// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import { toast } from "sonner";
import { parseNeoReadLink, type Annotation, type Message } from "@neoread/core";
import { NotesPanel, documentOrder } from "./NotesPanel";
import { paper } from "./papers/fixtures";
import { tabCloseWarning } from "./document-tab-guards";
import { noteEditorIn } from "./note-editor/test-editor";
import { clearPanelMemory } from "./panel-memory";
vi.mock("@neoread/api", () => ({
  api: {
    epubBlocks: vi.fn(),
    documentNote: vi.fn(async () => ({ body: "" })),
    saveDocumentNote: vi.fn(async (_id: string, body: string) => ({ body })),
  },
  blockImageURL: (doc: string, block: string) => `/pub/${doc}/${block}.png`,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const mark = (patch: Partial<Annotation>): Annotation => ({
  id: "x",
  documentId: "p",
  kind: "highlight",
  location: { type: "pdf", page: 1 },
  quote: "",
  note: "",
  color: "#e6b94c",
  createdAt: "2026-10-01",
  ...patch,
});
const annotations = [
  mark({
    id: "late",
    quote: "page two",
    location: {
      type: "pdf",
      page: 2,
      rects: [{ x: 0, y: 0.1, width: 1, height: 0.1 }],
    },
  }),
  mark({
    id: "q-open",
    kind: "question",
    quote: "Why?",
    note: "Why does this converge?",
    location: {
      type: "pdf",
      page: 1,
      rects: [{ x: 0, y: 0.5, width: 1, height: 0.1 }],
    },
  }),
  mark({
    id: "q-done",
    kind: "question",
    note: "What is p?",
    answerId: "m1",
    location: {
      type: "pdf",
      page: 1,
      rects: [{ x: 0, y: 0.2, width: 1, height: 0.1 }],
    },
  }),
  mark({
    id: "note",
    kind: "note",
    quote: "a claim",
    note: "Check this",
    tags: ["existing-tag"],
    location: {
      type: "pdf",
      page: 1,
      rects: [{ x: 0, y: 0.05, width: 1, height: 0.1 }],
    },
  }),
];
const messages = [
  { id: "m1", role: "assistant", content: "**p** is the *probability*." },
] as Message[];
let root: Root, host: HTMLDivElement;
const handlers = {
  onGo: vi.fn(),
  onDelete: vi.fn(),
  onSave: vi.fn(async () => true),
  onAnswer: vi.fn(),
  onResolve: vi.fn(),
  onShowAnswer: vi.fn(),
  onExport: vi.fn(),
  figures: new Map(),
  outline: [],
};
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.clearAllMocks();
  clearPanelMemory();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <NotesPanel
        document={paper({ id: "p" })}
        annotations={annotations}
        messages={messages}
        deleting={new Set()}
        answering={new Set()}
        {...handlers}
      />,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const cards = () =>
  [...host.querySelectorAll<HTMLElement>(".note-card")].map(
    (card) => card.querySelector(".note-quote")!.textContent,
  );
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim().startsWith(label) || b.ariaLabel === label,
  )!;
const tab = (label: string) => act(async () => button(label).click());

it("lists each kind of record in reading order, highlights first", async () => {
  expect(cards()).toEqual(["page two"]);
  await tab("问题");
  expect(cards()).toEqual(["第 1 页", "Why?"]);
  await tab("批注");
  expect(cards()).toEqual(["a claim"]);
  expect(button("全部")).toBeUndefined();
  expect([...annotations].sort(documentOrder).map((a) => a.id)).toEqual([
    "note",
    "q-done",
    "q-open",
    "late",
  ]);
});

it.each([
  {
    action: "resolved",
    next: annotations.map((a) =>
      a.id === "q-open" ? { ...a, resolved: true } : a,
    ),
    expected: ["第 1 页", "Why?"],
  },
  {
    action: "answered",
    next: annotations.map((a) =>
      a.id === "q-open" ? { ...a, answerId: "m1" } : a,
    ),
    expected: ["第 1 页", "Why?"],
  },
  {
    action: "deleted",
    next: annotations.filter((a) => a.id !== "q-open"),
    expected: ["第 1 页"],
  },
])(
  "can clear the pending filter after the last question is $action",
  async ({ next, expected }) => {
    await act(async () => button("问题").click());
    await act(async () => button("只看待回答").click());
    expect(cards()).toEqual(["Why?"]);

    await act(async () =>
      root.render(
        <NotesPanel
          document={paper({ id: "p" })}
          annotations={next}
          messages={messages}
          deleting={new Set()}
          answering={new Set()}
          {...handlers}
        />,
      ),
    );
    expect(cards()).toEqual([]);
    expect(button("只看待回答（0）")?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(host.querySelector(".notes-empty")?.textContent).toBe(
      "暂无待回答的问题",
    );

    await tab("批注");
    expect(cards()).toEqual(["a claim"]);
    await act(async () => button("问题").click());
    await act(async () => button("只看待回答（0）").click());
    expect(cards()).toEqual(expected);
    expect(button("只看待回答")).toBeUndefined();
  },
);

it("toggles the pending filter while an open question exists", async () => {
  await act(async () => button("问题").click());
  await act(async () => button("只看待回答").click());
  expect(cards()).toEqual(["Why?"]);
  expect(button("只看待回答（1）").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("只看待回答").click());
  expect(cards()).toEqual(["第 1 页", "Why?"]);
});

it("shows each highlight's saved color on its quote", async () => {
  const colored = [
    mark({ id: "yellow", quote: "yellow", color: "#e6b94c" }),
    mark({ id: "green", quote: "green", color: "#6cc58c" }),
    mark({ id: "blue", quote: "blue", color: "#5b9fe8", kind: "underline" }),
    mark({ id: "red", quote: "red", color: "#e8746b" }),
  ];
  await act(async () =>
    root.render(
      <NotesPanel
        document={paper({ id: "p" })}
        annotations={colored}
        messages={[]}
        deleting={new Set()}
        answering={new Set()}
        {...handlers}
      />,
    ),
  );
  const borders = Array.from(
    host.querySelectorAll<HTMLElement>(".note-quote"),
    (node) => node.style.borderLeftColor,
  );
  expect(borders).toEqual([
    "rgb(230, 185, 76)",
    "rgb(108, 197, 140)",
    "rgb(91, 159, 232)",
    "rgb(232, 116, 107)",
  ]);
});

it("searches quoted text and note content within the active filter", async () => {
  const search = host.querySelector<HTMLInputElement>(
    'input[aria-label="搜索批注内容"]',
  )!;
  const enter = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  await tab("批注");
  await enter("  CLAIM  ");
  expect(cards()).toEqual(["a claim"]);
  await tab("问题");
  await enter("converge");
  expect(cards()).toEqual(["Why?"]);
  await act(async () => button("划线").click());
  expect(cards()).toEqual([]);
  expect(host.textContent).toContain("没有匹配的记录");
  await enter("");
  expect(cards()).toEqual(["page two"]);
  expect(host.querySelector(".notes-footer")?.textContent).toContain(
    "4 条记录",
  );
  await act(async () => button("导出").click());
  expect(handlers.onExport).toHaveBeenCalledOnce();
});

it("edits a note in place", async () => {
  await tab("批注");
  await act(async () => button("编辑批注").click());
  const field = await noteEditorIn(host);
  await field.type("Checked twice");
  expect(host.querySelector('[aria-label="标签"]')).toBeNull();
  expect(host.querySelector('[aria-label="按标签筛选"]')).toBeNull();
  expect(host.textContent).not.toContain("existing-tag");
  await act(async () => button("保存").click());
  expect(handlers.onSave).toHaveBeenCalledWith(annotations[3], {
    note: "Checked twice",
    tags: ["existing-tag"],
  });
  expect(host.querySelector('[aria-label="批注"]')).toBeNull();
});

it("warns before closing the tab with an unsaved inline note", async () => {
  await act(async () => button("编辑批注").click());
  expect(tabCloseWarning("p")).toBeNull();
  const editor = await noteEditorIn(host);
  const field = editor.content;
  await editor.type("Unsaved thought");
  expect(tabCloseWarning("p")?.message).toContain("批注尚未保存");
  await act(async () =>
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(tabCloseWarning("p")).toBeNull();
});

it("keeps paper notes out of the annotation panel", () => {
  expect(host.querySelector(".paper-note")).toBeNull();
});

it("renders EPUB annotations in saved source order without requesting full-book blocks", async () => {
  const blocks = [
    {
      id: "z-first",
      label: "text",
      text: "Where TypeScript is special",
      location: { type: "epub" as const, href: "ch.xhtml" },
    },
    {
      id: "a-next",
      label: "text",
      text: "At this point you may be thinking",
      location: { type: "epub" as const, href: "ch.xhtml" },
    },
  ];
  vi.mocked(api.epubBlocks).mockRejectedValue(
    new Error("book source unavailable"),
  );
  const earlier = mark({
    id: "earlier",
    quote: blocks[0].text,
    location: {
      type: "epub",
      href: "ch.xhtml",
      blockId: blocks[0].id,
      order: { chapter: 0, block: 0 },
      start: 0,
      progression: 0.08,
    },
  });
  const later = mark({
    id: "later",
    quote: blocks[1].text,
    location: {
      type: "epub",
      href: "ch.xhtml",
      blockId: blocks[1].id,
      order: { chapter: 0, block: 1 },
      start: 0,
    },
  });
  await act(async () =>
    root.render(
      <NotesPanel
        document={paper({ id: "epub", type: "epub" })}
        annotations={[later, earlier]}
        messages={[]}
        deleting={new Set()}
        answering={new Set()}
        {...handlers}
      />,
    ),
  );
  expect(cards()).toEqual([earlier.quote, later.quote]);
  expect(api.epubBlocks).not.toHaveBeenCalled();
});

it("renders Markdown in saved sidebar annotations", async () => {
  await act(async () =>
    root.render(
      <NotesPanel
        document={paper({ id: "p" })}
        annotations={[mark({ kind: "note", note: "## 要点\n\n**重点**" })]}
        messages={[]}
        deleting={new Set()}
        answering={new Set()}
        {...handlers}
      />,
    ),
  );
  await tab("批注");
  expect(host.querySelector(".note-card h2")?.textContent).toBe("要点");
  expect(host.querySelector(".note-card strong")?.textContent).toBe("重点");
});

it("retains the Markdown draft and close warning when saving fails", async () => {
  handlers.onSave.mockResolvedValueOnce(false);
  await tab("批注");
  await act(async () => button("编辑批注").click());
  const field = await noteEditorIn(host);
  await field.type("# 尚未保存\n\n**草稿**");
  await act(async () => button("保存").click());
  expect(handlers.onSave).toHaveBeenCalledWith(annotations[3], {
    note: "# 尚未保存\n\n**草稿**",
    tags: ["existing-tag"],
  });
  expect(field.value()).toBe("# 尚未保存\n\n**草稿**");
  expect(tabCloseWarning("p")?.message).toContain("批注尚未保存");
});

it("keeps unsupported HTML visible as inert text in saved sidebar annotations", async () => {
  const note = "<section>保留原内容</section>";
  await act(async () =>
    root.render(
      <NotesPanel
        document={paper({ id: "p" })}
        annotations={[mark({ kind: "note", note })]}
        messages={[]}
        deleting={new Set()}
        answering={new Set()}
        {...handlers}
      />,
    ),
  );
  await tab("批注");
  const preview = host.querySelector(".note-card .message-markdown")!;
  expect(preview.textContent).toBe(note);
  expect(preview.querySelector("section")).toBeNull();
});

it("shows a figure note as its image and note, without the caption quote", async () => {
  const figure = mark({
    id: "fig",
    kind: "note",
    quote: "图",
    note: "看这张图",
    location: {
      type: "pdf",
      page: 2,
      rects: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.3 }],
    },
  });
  await act(async () =>
    root.render(
      <NotesPanel
        document={paper({ id: "p" })}
        annotations={[figure]}
        messages={[]}
        deleting={new Set()}
        answering={new Set()}
        {...handlers}
        figures={new Map([["fig", { id: "p2-b3", page: 2, label: "chart" }]])}
      />,
    ),
  );
  await tab("批注");
  const card = host.querySelector(".note-card")!;
  expect(card.querySelector(".note-quote")).toBeNull();
  expect(card.querySelector("img")!.getAttribute("src")).toBe(
    "/pub/p/p2-b3.png",
  );
  expect(card.textContent).toContain("看这张图");
  await act(async () =>
    card.querySelector<HTMLElement>(".note-figure")!.click(),
  );
  expect(handlers.onGo).toHaveBeenCalledWith(figure);
  // A missing image falls back to the quote.
  await act(async () => {
    card.querySelector("img")!.dispatchEvent(new Event("error"));
  });
  expect(card.querySelector(".note-quote")?.textContent).toBe("图");
});

const renderPanel = (id: string) =>
  act(async () =>
    root.render(
      <NotesPanel
        key={id}
        document={paper({ id })}
        annotations={annotations}
        messages={messages}
        deleting={new Set()}
        answering={new Set()}
        {...handlers}
      />,
    ),
  );
const viewport = () =>
  host.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
const scrollTo = (top: number) => {
  const node = viewport();
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    value: 200,
  });
  node.scrollTop = top;
  node.dispatchEvent(new Event("scroll"));
};

it("restores filters, search and scroll per document after remounting", async () => {
  await act(async () => button("问题").click());
  await act(async () => button("只看待回答").click());
  scrollTo(120);
  await act(async () => root.unmount());
  root = createRoot(host);

  await renderPanel("p");
  expect(cards()).toEqual(["Why?"]);
  expect(button("只看待回答（1）").getAttribute("aria-pressed")).toBe("true");
  expect(viewport().scrollTop).toBe(120);

  await renderPanel("other");
  expect(cards()).toEqual(["page two"]);
  expect(viewport().scrollTop).toBe(0);
  scrollTo(40);

  await renderPanel("p");
  expect(cards()).toEqual(["Why?"]);
  expect(viewport().scrollTop).toBe(120);
  await renderPanel("other");
  expect(viewport().scrollTop).toBe(40);
});

it("ignores scroll positions reported while the panel is hidden", async () => {
  scrollTo(80);
  const node = viewport();
  Object.defineProperty(node, "clientHeight", { configurable: true, value: 0 });
  node.scrollTop = 0;
  node.dispatchEvent(new Event("scroll"));
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderPanel("p");
  expect(viewport().scrollTop).toBe(80);
});

describe("copying a saved annotation's neoread:// link", () => {
  const docId = "d".repeat(32);
  const pdfMark = "a".repeat(32);
  const epubMark = "b".repeat(32);
  const writeText = vi.fn(async (_text: string) => {});
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });
  const render = (doc: ReturnType<typeof paper>, list: Annotation[]) =>
    act(async () =>
      root.render(
        <NotesPanel
          document={doc}
          annotations={list}
          messages={[]}
          deleting={new Set()}
          answering={new Set()}
          {...handlers}
        />,
      ),
    );
  const linkButton = () =>
    host.querySelector<HTMLButtonElement>(
      '.note-card button[aria-label="复制链接"]',
    )!;

  it.each([
    { kind: "highlight" as const, tab: "划线", note: "" },
    { kind: "underline" as const, tab: "划线", note: "" },
    { kind: "note" as const, tab: "批注", note: "看这里" },
    { kind: "question" as const, tab: "问题", note: "为什么？" },
  ])(
    "copies a PDF $kind link with its page",
    async ({ kind, tab: name, note }) => {
      await render(paper({ id: docId }), [
        mark({
          id: pdfMark,
          documentId: docId,
          kind,
          note,
          quote: "quoted",
          location: { type: "pdf", page: 7 },
        }),
      ]);
      await tab(name);
      const copy = linkButton();
      expect(copy.title).toBe("复制链接");
      // The text copy stays next to it.
      expect(
        host.querySelector('.note-card button[aria-label="复制文本"]'),
      ).not.toBeNull();
      await act(async () => copy.click());
      const link = writeText.mock.calls[0][0];
      expect(link).toBe(
        `neoread://open?id=${docId}&annotation=${pdfMark}&page=7`,
      );
      expect(parseNeoReadLink(link)).toEqual({
        id: docId,
        annotation: pdfMark,
        page: 7,
      });
      expect(toast.success).toHaveBeenCalledWith("已复制批注链接", {
        id: "neoread-clipboard",
      });
      expect(linkButton()).toBeNull();
      expect(
        host.querySelector('.note-card button[aria-label="已复制"]'),
      ).not.toBeNull();
    },
  );

  it("copies an EPUB link without a page, which never becomes a page number", async () => {
    await render(paper({ id: docId, type: "epub" }), [
      mark({
        id: epubMark,
        documentId: docId,
        kind: "underline",
        quote: "chapter text",
        location: {
          type: "epub",
          href: "ch.xhtml",
          blockId: "b1",
          start: 0,
          end: 4,
        },
      }),
    ]);
    await act(async () => linkButton().click());
    expect(writeText).toHaveBeenCalledWith(
      `neoread://open?id=${docId}&annotation=${epubMark}`,
    );
  });

  it("copies a bookmark link", async () => {
    await render(paper({ id: docId }), [
      mark({
        id: pdfMark,
        documentId: docId,
        kind: "bookmark",
        location: { type: "pdf", page: 3 },
      }),
    ]);
    await tab("书签");
    await act(async () => linkButton().click());
    expect(writeText).toHaveBeenCalledWith(
      `neoread://open?id=${docId}&annotation=${pdfMark}&page=3`,
    );
  });

  it("reports a failed copy and keeps the button's label", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    await render(paper({ id: docId }), [
      mark({ id: pdfMark, documentId: docId, quote: "q" }),
    ]);
    await act(async () => linkButton().click());
    expect(toast.error).toHaveBeenCalledWith("复制失败，请选择文字后复制。", {
      id: "neoread-clipboard",
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(linkButton()).not.toBeNull();
  });

  it("is a focusable button in the card's keyboard-revealed actions", async () => {
    await render(paper({ id: docId }), [
      mark({ id: pdfMark, documentId: docId, quote: "q" }),
    ]);
    const copy = linkButton();
    expect(copy.tagName).toBe("BUTTON");
    expect(copy.closest(".note-card-actions")).not.toBeNull();
    copy.focus();
    expect(document.activeElement).toBe(copy);
  });
});
