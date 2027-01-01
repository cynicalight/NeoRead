// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { Annotation } from "@neoread/core";
import { NotesPanel, annotationFilter } from "./NotesPanel";
import { paper } from "./papers/fixtures";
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
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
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
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.clearAllMocks();
  clearPanelMemory();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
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

it("keeps saved kinds and sorts only highlights and underlines by their text", () => {
  expect(annotationFilter({ kind: "highlight", note: "" })).toBe("highlight");
  expect(annotationFilter({ kind: "underline", note: " \n\t" })).toBe(
    "highlight",
  );
  expect(annotationFilter({ kind: "highlight", note: "x" })).toBe("note");
  expect(annotationFilter({ kind: "underline", note: " y " })).toBe("note");
  expect(annotationFilter({ kind: "note", note: "" })).toBe("note");
  expect(annotationFilter({ kind: "question", note: "q" })).toBe("question");
  expect(annotationFilter({ kind: "bookmark", note: "b" })).toBe("bookmark");
  expect(annotationFilter({ kind: "ink", note: "i" })).toBeUndefined();
});

describe("sorting highlights with text into notes", () => {
  const render = (list: Annotation[]) =>
    act(async () =>
      root.render(
        <NotesPanel
          document={paper({ id: "p" })}
          annotations={list}
          messages={[]}
          deleting={new Set()}
          answering={new Set()}
          {...handlers}
        />,
      ),
    );
  const count = (label: string) =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((node) => node.textContent?.startsWith(label))!
      .querySelector("small")?.textContent ?? "0";
  const marks = [
    mark({ id: "plain", quote: "plain", color: "#e6b94c" }),
    mark({
      id: "annotated",
      quote: "annotated",
      note: "my thought",
      color: "#6cc58c",
    }),
    mark({
      id: "under",
      kind: "underline",
      quote: "under",
      note: "  why  ",
      color: "#e6b94c",
    }),
    mark({ id: "blank", kind: "underline", quote: "blank", note: " \n " }),
    mark({ id: "own", kind: "note", quote: "own", note: "standalone" }),
    mark({ id: "ask", kind: "question", quote: "ask", note: "why?" }),
    mark({ id: "mark", kind: "bookmark", note: "bookmarked" }),
    mark({ id: "ink", kind: "ink", note: "drawn" }),
  ];

  it("lists each record once, highlights and underlines with text as notes", async () => {
    await render(marks);
    expect(cards()).toEqual(["plain", "blank"]);
    expect(count("划线")).toBe("2");
    await tab("批注");
    expect(cards()).toEqual(["annotated", "under", "own"]);
    expect(count("批注")).toBe("3");
    await tab("问题");
    expect(cards()).toEqual(["ask"]);
    await tab("书签");
    expect(host.querySelectorAll(".note-card")).toHaveLength(1);
    // The saved mark keeps its kind and color.
    await tab("批注");
    expect(
      host.querySelectorAll<HTMLElement>(".note-quote")[0].style
        .borderLeftColor,
    ).toBe("rgb(108, 197, 140)");
  });

  it("searches and filters colors within the new grouping", async () => {
    await render(marks);
    const search = host.querySelector<HTMLInputElement>(
      'input[aria-label="搜索批注内容"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(search, "thought");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(cards()).toEqual([]);
    await tab("批注");
    expect(cards()).toEqual(["annotated"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(search, "");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("只看黄色").click());
    expect(cards()).toEqual(["under", "own"]);
  });

  it("moves a highlight to notes when text is added and back when cleared, telling where it went", async () => {
    const plain = mark({ id: "plain", quote: "plain" });
    await render([plain]);
    await act(async () => button("编辑批注").click());
    const field = await noteEditorIn(host);
    await field.type("added text");
    await act(async () => button("保存").click());
    expect(handlers.onSave).toHaveBeenCalledWith(plain, {
      note: "added text",
      tags: [],
    });
    expect(toast.info).toHaveBeenCalledWith("已移到「批注」");
    const annotated = { ...plain, note: "added text" };
    await render([annotated]);
    expect(cards()).toEqual([]);
    expect(count("批注")).toBe("1");
    // The tab stays where the user was.
    expect(
      host.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
    ).toMatch(/^划线/);

    vi.mocked(toast.info).mockClear();
    await tab("批注");
    await act(async () => button("编辑批注").click());
    const again = await noteEditorIn(host);
    await again.type("   ");
    await act(async () => button("保存").click());
    expect(toast.info).toHaveBeenCalledWith("已移到「划线」");
    await render([{ ...plain, note: "   " }]);
    expect(cards()).toEqual([]);
    await tab("划线");
    expect(cards()).toEqual(["plain"]);
  });

  it("does not announce a move for edits that keep the record in place", async () => {
    await render(marks);
    await tab("批注");
    await act(async () => button("编辑批注").click());
    const field = await noteEditorIn(host);
    await field.type(" more");
    await act(async () => button("保存").click());
    expect(handlers.onSave).toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("does not announce a move when saving fails", async () => {
    handlers.onSave.mockResolvedValueOnce(false);
    await render([mark({ id: "plain", quote: "plain" })]);
    await act(async () => button("编辑批注").click());
    const field = await noteEditorIn(host);
    await field.type("added");
    await act(async () => button("保存").click());
    expect(toast.info).not.toHaveBeenCalled();
  });
});
