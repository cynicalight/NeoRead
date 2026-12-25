// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist";
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { PDFBlock, TranslationBlock } from "@neoread/core";
vi.mock("pdfjs-dist", () => ({
  Util: { transform: (_a: number[], b: number[]) => b },
}));
import { PDFReadingNavigation } from "./pdf-navigation";

it("uses selected glyph positions to distinguish repeated words and includes both paragraphs", async () => {
  const host = document.createElement("div"),
    page = document.createElement("div");
  host.append(page);
  page.innerHTML =
    '<div class="textLayer"><span>The model works. </span><span>The model works.</span><span>Next paragraph.</span></div>';
  const spans = page.querySelectorAll("span");
  page.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 1000);
  spans.forEach((s, i) => {
    s.getBoundingClientRect = () => new DOMRect(100, 100 + i * 30, 300, 20);
  });
  const old = Range.prototype.getClientRects;
  Range.prototype.getClientRects = function () {
    const index = Array.from(spans).indexOf(
      this.startContainer.parentElement as HTMLSpanElement,
    );
    return [
      new DOMRect(100, 100 + index * 30, 300, 20),
    ] as unknown as DOMRectList;
  };
  try {
    const blocks: PDFBlock[] = [
      {
        id: "a",
        page: 1,
        label: "text",
        text: "The model works. The model works.",
        bounds: { x: 0.1, y: 0.1, width: 0.3, height: 0.06 },
      },
      {
        id: "b",
        page: 1,
        label: "text",
        text: "Next paragraph.",
        bounds: { x: 0.1, y: 0.16, width: 0.3, height: 0.03 },
      },
    ];
    const translations: TranslationBlock[] = [
      {
        blockId: "a",
        sourceHash: "a",
        status: "complete",
        sentences: [
          { source: "The model works.", target: "模型有效。" },
          { source: "The model works.", target: "模型有效。" },
        ],
      },
      {
        blockId: "b",
        sourceHash: "b",
        status: "complete",
        sentences: [{ source: "Next paragraph.", target: "下一段。" }],
      },
    ];
    const nav = new PDFReadingNavigation(
      host,
      { getPageView: () => ({ div: page }) } as unknown as PDFViewer,
      async () =>
        ({
          getViewport: () => ({ width: 1000, height: 1000, transform: [] }),
          getTextContent: async () => ({ items: [], styles: {} }),
        }) as unknown as PDFPageProxy,
      () => blocks,
      { location: vi.fn(), selection: vi.fn() },
    );
    expect(
      nav.matchSentences(
        {
          type: "pdf",
          page: 1,
          rects: [{ x: 0.15, y: 0.105, width: 0.05, height: 0.01 }],
        },
        translations,
      ),
    ).toEqual([{ blockId: "a", sentenceIndexes: [0] }]);
    expect(
      nav.matchSentences(
        {
          type: "pdf",
          page: 1,
          rects: [
            { x: 0.15, y: 0.135, width: 0.05, height: 0.01 },
            { x: 0.15, y: 0.165, width: 0.05, height: 0.01 },
          ],
        },
        translations,
      ),
    ).toEqual([
      { blockId: "a", sentenceIndexes: [1] },
      { blockId: "b", sentenceIndexes: [0] },
    ]);
    // A sliver of the previous line's font box isn't selected text.
    expect(
      nav.matchSentences(
        {
          type: "pdf",
          page: 1,
          quote: "model",
          rects: [{ x: 0.15, y: 0.119, width: 0.05, height: 0.03 }],
        },
        translations,
      ),
    ).toEqual([{ blockId: "a", sentenceIndexes: [1] }]);
    await nav.focusPassages([
      { blockId: "a", sources: ["The model works."], sourceOffset: 14 },
    ]);
    // Sentence focusing is exercised through native highlight ranges in
    // pdf-sentence-highlights.test.ts; it no longer appends page rectangles.
    expect(page.querySelector(".neoread-linked-highlight")).toBeNull();
    nav.destroy();
  } finally {
    Range.prototype.getClientRects = old;
  }
});

it("cancels an in-flight page move on pointer input without reporting the destination as reached", async () => {
  const host = document.createElement("div"),
    node = document.createElement("div");
  host.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  node.getBoundingClientRect = () =>
    new DOMRect(0, 1200 - host.scrollTop, 800, 1000);
  const nav = new PDFReadingNavigation(
    host,
    { getPageView: () => ({ div: node }) } as unknown as PDFViewer,
    vi.fn(),
    () => [],
    { location: vi.fn(), selection: vi.fn() },
  );
  try {
    const pending = nav.goTo(2);
    await vi.waitFor(() => expect(host.scrollTop).toBeGreaterThan(0));
    expect(host.scrollTop).toBeLessThan(1176);
    host.dispatchEvent(new MouseEvent("pointerdown"));
    host.scrollTop = 42;
    expect(await pending).toBe(false);
    expect(host.scrollTop).toBe(42);
    expect(await nav.goTo(2)).toBe(true);
    expect(host.scrollTop).toBe(1176);
  } finally {
    nav.destroy();
  }
});

it("jumps to an annotation in one step, its top just above the view center", () => {
  const host = document.createElement("div"),
    node = document.createElement("div");
  Object.defineProperty(host, "clientHeight", { value: 600 });
  Object.defineProperty(host, "clientWidth", { value: 800 });
  host.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  // Zoomed wider than the view, as in the screenshot report.
  node.getBoundingClientRect = () =>
    new DOMRect(-host.scrollLeft, 1200 - host.scrollTop, 1600, 1000);
  const nav = new PDFReadingNavigation(
    host,
    { getPageView: () => ({ div: node }) } as unknown as PDFViewer,
    vi.fn(),
    () => [],
    { location: vi.fn(), selection: vi.fn() },
  );
  try {
    const pending = nav.goTo(2);
    expect(nav.jumpTo(2, { x: 0.1, y: 0.5, right: 0.4 })).toBe(true);
    expect(host.scrollTop).toBe(1200 + 500 - 300 - 5);
    // Fully in view horizontally: the page does not shift sideways.
    expect(host.scrollLeft).toBe(0);
    nav.jumpTo(2, { x: 0.6, y: 0.5, right: 0.8 });
    expect(host.scrollLeft).toBe((960 + 1280) / 2 - 400);
    return pending.then((reached) => expect(reached).toBe(false));
  } finally {
    nav.destroy();
  }
});
