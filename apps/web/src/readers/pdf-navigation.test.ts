// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { PDFPageProxy } from "pdfjs-dist";
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { PDFBlock, TranslationBlock } from "@neoread/core";
vi.mock("pdfjs-dist", () => ({
  Util: { transform: (_a: number[], b: number[]) => b },
}));
import { PDFReadingNavigation } from "./pdf-navigation";

it("measures only visible PDF pages and reuses the paragraph index while scrolling", () => {
  const host = document.createElement("div");
  host.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  let visiblePage = 51;
  const measure = vi.fn(
    (page: number) => new DOMRect(0, (page - visiblePage) * 1000, 1000, 1000),
  );
  const nodes = Array.from({ length: 100 }, (_, index) => {
    const node = document.createElement("div");
    node.getBoundingClientRect = () => measure(index + 1);
    return node;
  });
  const paragraph = vi.fn(() => "Readable paragraph");
  let blocks: PDFBlock[] = nodes.flatMap((_, page) =>
    Array.from({ length: 30 }, (_, index) => ({
      id: `${page + 1}:${index}`,
      page: page + 1,
      label: "text",
      get text() {
        return paragraph();
      },
      bounds: { x: 0.1, y: 0.01 + index * 0.03, width: 0.8, height: 0.025 },
    })),
  );
  const viewer = {
    _getVisiblePages: () => ({
      views: [{ id: visiblePage, view: { div: nodes[visiblePage - 1] } }],
    }),
  } as unknown as PDFViewer;
  const nav = new PDFReadingNavigation(host, viewer, vi.fn(), () => blocks, {
    location: vi.fn(),
    selection: vi.fn(),
  });
  try {
    expect(nav.anchor()?.blockId).toBe("51:9");
    measure.mockClear();
    paragraph.mockClear();
    for (let frame = 0; frame < 60; frame++) nav.anchor();
    expect(measure).toHaveBeenCalledTimes(60);
    expect(paragraph).not.toHaveBeenCalled();
    visiblePage = 52;
    expect(nav.anchor()?.blockId).toBe("52:9");
    blocks = blocks.map((block) =>
      block.id === "52:9" ? { ...block, id: "updated" } : block,
    );
    expect(nav.anchor()?.blockId).toBe("updated");
  } finally {
    nav.destroy();
  }
});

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
      await nav.matchSentences(
        {
          type: "pdf",
          page: 1,
          rects: [{ x: 0.15, y: 0.105, width: 0.05, height: 0.01 }],
        },
        translations,
      ),
    ).toEqual([{ blockId: "a", sentenceIndexes: [0] }]);
    expect(
      await nav.matchSentences(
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
    { getPageView: () => ({ div: node, pdfPage: {} }) } as unknown as PDFViewer,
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
it("uses the destination page's dimensions before scrolling to an unloaded PDF block", async () => {
  const host = document.createElement("div");
  const node = document.createElement("div");
  Object.defineProperty(host, "clientHeight", { value: 600 });
  host.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  let height = 1000;
  node.getBoundingClientRect = () =>
    new DOMRect(0, 1200 - host.scrollTop, 800, height);
  const view = {
    div: node,
    pdfPage: undefined as PDFPageProxy | undefined,
    setPdfPage(page: PDFPageProxy) {
      this.pdfPage = page;
      height = 1800;
    },
  };
  const page = {} as PDFPageProxy;
  const load = vi.fn(async () => page);
  const nav = new PDFReadingNavigation(
    host,
    { getPageView: () => view } as unknown as PDFViewer,
    load,
    () => [
      {
        id: "follow",
        page: 2,
        label: "text",
        text: "Paragraph",
        bounds: { x: 0.1, y: 0.2, width: 0.8, height: 0.4 },
      },
    ],
    { location: vi.fn(), selection: vi.fn() },
  );
  try {
    await nav.follow({ blockId: "follow", fraction: 0.5 });
    expect(host.scrollTop).toBe(1620);
    expect(view.pdfPage).toBe(page);
    await nav.follow({ blockId: "follow", fraction: 0.25 });
    expect(host.scrollTop).toBe(1440);
    expect(load).toHaveBeenCalledExactlyOnceWith(2);
  } finally {
    nav.destroy();
  }
});

it("applies continuous follow positions without restarting a scroll animation", async () => {
  const host = document.createElement("div"),
    node = document.createElement("div");
  const frames = vi.fn();
  vi.stubGlobal("requestAnimationFrame", frames);
  Object.defineProperty(host, "clientHeight", { value: 600 });
  host.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  node.getBoundingClientRect = () =>
    new DOMRect(0, 1200 - host.scrollTop, 800, 1000);
  const nav = new PDFReadingNavigation(
    host,
    { getPageView: () => ({ div: node, pdfPage: {} }) } as unknown as PDFViewer,
    vi.fn(),
    () => [
      {
        id: "follow",
        page: 1,
        label: "text",
        text: "Paragraph",
        bounds: { x: 0.1, y: 0.2, width: 0.8, height: 0.4 },
      },
    ],
    { location: vi.fn(), selection: vi.fn() },
  );
  try {
    const first = nav.follow({ blockId: "follow", fraction: 0.5 });
    expect(host.scrollTop).toBe(1300);
    const second = nav.follow({ blockId: "follow", fraction: 0.25 });
    expect(host.scrollTop).toBe(1200);
    await Promise.all([first, second]);
    expect(frames).not.toHaveBeenCalled();
  } finally {
    nav.destroy();
    vi.unstubAllGlobals();
  }
});
