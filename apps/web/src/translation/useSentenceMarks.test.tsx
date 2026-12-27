// @vitest-environment jsdom
import { defaultTheme } from "@neoread/core";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  Annotation,
  PDFBlock,
  EPUBReadingBlock,
  ReaderAdapter,
  SearchResult,
  TranslationBlock,
} from "@neoread/core";
// Hit-testing and lifecycle assertions use a registry-backed hover test double.
vi.mock("./sentence-hover", () => ({
  SentenceHover: class {
    invalidate() {}
    show(_key: string, ranges: Range[]) {
      CSS.highlights.set("test-hover", new Highlight(...ranges));
    }
    clear() {
      CSS.highlights.delete("test-hover");
    }
    destroy() {
      this.clear();
    }
  },
}));
import { useSentenceMarks } from "./useSentenceMarks";
import { sentenceLink } from "./sentence-links";
import { noteAnchor, subscribeNoteAnchors } from "../readers/note-anchors";
const t: TranslationBlock = {
  blockId: "p1-b1",
  sourceHash: "hash",
  status: "complete",
  sentences: [{ source: "Original sentence.", target: "翻译句子。" }],
};
const blocks = [
  {
    id: t.blockId,
    text: "Original sentence.",
    page: 1,
    bounds: { x: 0, y: 0, width: 1, height: 1 },
  },
] as PDFBlock[];
const epubBlocks: EPUBReadingBlock[] = [
  {
    id: t.blockId,
    text: "Original sentence.",
    label: "text",
    location: { type: "epub", href: "chapter.xhtml" },
  },
];
const events = {
  location: vi.fn(),
  selection: vi.fn(),
  annotation: vi.fn(),
  annotationHover: vi.fn(),
};
let host: HTMLDivElement, root: Root;
const registry = new Map<string, Set<Range>>();
const box = (x: number) => new DOMRect(x, 0, 100, 20);
const engine = {
  sentenceRanges: () => {
    const range = document.createRange();
    range.selectNodeContents(host.querySelector("[data-source]")!.firstChild!);
    return [range];
  },
} as unknown as ReaderAdapter;
function App({
  theme = defaultTheme,
  linked = true,
  syncAnnotations,
  mode = "parallel",
  epub = false,
  reflow = false,
  pdfSurface = false,
  annotations = [],
  translations = [t],
  searchQuery = "",
  searchResults = [],
}: {
  theme?: typeof defaultTheme;
  linked?: boolean;
  syncAnnotations?: boolean;
  mode?: string;
  epub?: boolean;
  /** Reflowed PDF text: source and translation share one paragraph. */
  reflow?: boolean;
  pdfSurface?: boolean;
  annotations?: Annotation[];
  translations?: TranslationBlock[];
  searchQuery?: string;
  searchResults?: SearchResult[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSentenceMarks(
    ref,
    engine,
    epub ? epubBlocks : blocks,
    translations,
    annotations,
    { linked, syncAnnotations, theme },
    mode,
    events,
    searchQuery,
    searchResults,
  );
  if (reflow)
    return (
      <div
        ref={ref}
        className={pdfSurface ? "pdf-reading" : undefined}
        data-reflow=""
      >
        <div className="translation-panes" data-mode="translation">
          <div
            className="translation-document"
            style={{ lineHeight: theme.lineHeight }}
          >
            <section data-reflow-block="p1-b1">
              <div data-reflow-source="p1-b1">
                <span data-source-sentence="0">Original sentence.</span>
              </div>
              <div data-translation-block="p1-b1">
                {translations.length > 0 && (
                  <div data-sentence="0">翻译句子。</div>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    );
  return (
    <div ref={ref} className={pdfSurface ? "pdf-reading" : "epub-reading"}>
      {epub ? (
        <div data-epub-block="p1-b1">
          <span data-epub-run="p1-b1">Original </span>
          <em>
            <span data-epub-run="p1-b1">sentence.</span>
          </em>
        </div>
      ) : (
        <div className="page" data-page-number="1">
          <div className="textLayer">
            <span data-source>Original sentence.</span>
          </div>
        </div>
      )}
      <section data-translation-block="p1-b1">
        {(!epub || translations.length > 0) && (
          <div data-sentence="0">翻译句子。</div>
        )}
      </section>
    </div>
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "Highlight",
    class extends Set<Range> {
      priority = 0;
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  vi.stubGlobal("CSS", { highlights: registry, escape: String });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return box(this.closest("[data-translation-block]") ? 200 : 0);
    },
  );
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: function (this: Range) {
      const el =
        this.startContainer.nodeType === 3
          ? this.startContainer.parentElement
          : (this.startContainer as Element);
      return [box(el?.closest("[data-translation-block]") ? 200 : 0)];
    },
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: function (this: Range) {
      return this.getClientRects()[0];
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  registry.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  events.annotation.mockClear();
  events.annotationHover.mockClear();
  window.getSelection()?.removeAllRanges();
  delete (Element.prototype as Partial<Element>).animate;
});
const hover = () =>
  [...registry.entries()].find(([name]) => name.endsWith("-hover"))?.[1];
const texts = (ranges: Set<Range> | undefined) =>
  [...(ranges ?? [])].map((r) => r.toString());
const search = () =>
  [...registry.entries()].find(([name]) => name.endsWith("-search"))?.[1];
it.each([false, true])(
  "keeps PDF hover animated and clears its layers on scroll (reflow=%s)",
  async (reflow) => {
    const animate = vi.fn(() => ({
      finished: new Promise(() => {}),
      cancel: vi.fn(),
    }));
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: animate,
    });
    await act(async () => root.render(<App pdfSurface reflow={reflow} />));
    await pointer("[data-sentence]", "pointermove", 210);
    expect(
      document.querySelector(".neoread-sentence-hover-layer"),
    ).not.toBeNull();
    expect(animate).toHaveBeenCalledWith(
      [{ opacity: "0" }, { opacity: 1 }],
      expect.objectContaining({ duration: 160 }),
    );
    host.dispatchEvent(new Event("scroll"));
    expect(document.querySelector(".neoread-sentence-hover-layer")).toBeNull();
  },
);

it("clears the PDF hover layer when the pages zoom", async () => {
  await act(async () => root.render(<App pdfSurface />));
  await pointer("[data-sentence]", "pointermove", 210);
  expect(
    document.querySelector(".neoread-sentence-hover-layer"),
  ).not.toBeNull();
  host
    .querySelector("[data-sentence]")!
    .dispatchEvent(new Event("neoread:zoom", { bubbles: true }));
  expect(document.querySelector(".neoread-sentence-hover-layer")).toBeNull();
});

it("highlights only matching words in translation and clears when search changes", async () => {
  const result: SearchResult = {
    id: "p1-b1:translation:0",
    blockId: "p1-b1",
    side: "translation",
    excerpt: "翻译句子。",
    location: { type: "pdf", page: 1 },
  };
  await act(async () =>
    root.render(<App searchQuery="翻译" searchResults={[result]} />),
  );
  expect(texts(search())).toEqual(["翻译"]);
  await act(async () => root.render(<App />));
  expect(search()).toBeUndefined();
});
it("maps original search words through PDF sentence ranges", async () => {
  const result: SearchResult = {
    id: "p1-b1:source:0",
    blockId: "p1-b1",
    side: "source",
    excerpt: "Original sentence.",
    location: { type: "pdf", page: 1 },
  };
  await act(async () =>
    root.render(<App searchQuery="Original" searchResults={[result]} />),
  );
  expect(texts(search())).toEqual(["Original"]);
});
it("highlights search words in untranslated reflowed source text", async () => {
  const result: SearchResult = {
    id: "p1-b1:source:0",
    blockId: "p1-b1",
    side: "source",
    excerpt: "Original sentence.",
    location: { type: "pdf", page: 1 },
  };
  await act(async () =>
    root.render(
      <App
        reflow
        translations={[]}
        searchQuery="Original"
        searchResults={[result]}
      />,
    ),
  );
  expect(texts(search())).toEqual(["Original"]);
});
async function pointer(selector: string, type: string, x: number, buttons = 0) {
  await act(async () => {
    host.querySelector(selector)!.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        clientX: x,
        clientY: 5,
        buttons,
        button: 0,
      }),
    );
    await vi.advanceTimersByTimeAsync(125);
  });
}
it("highlights both sentence texts in either direction, clears on drag, and keeps native selection untouched", async () => {
  await act(async () => root.render(<App />));
  await pointer("[data-source]", "pointermove", 10);
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  await pointer("[data-sentence]", "pointermove", 210);
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  expect(window.getSelection()?.toString()).toBe("");
  await pointer("[data-sentence]", "pointerdown", 210, 1);
  expect(hover()).toBeUndefined();
});
it("keeps legacy translated marks single-sided regardless of hover association", async () => {
  const annotation: Annotation = {
    id: "a",
    documentId: "doc",
    kind: "underline",
    quote: "翻译",
    note: "note",
    color: "#5b9fe8",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      translation: {
        blockId: t.blockId,
        sourceHash: t.sourceHash,
        sentenceIndexes: [0],
        start: 0,
        end: 2,
      },
      sentenceLink: sentenceLink(
        [{ blockId: t.blockId, sentenceIndexes: [0] }],
        [t],
        "translation",
      ),
    },
  };
  await act(async () =>
    root.render(<App linked={false} annotations={[annotation]} />),
  );
  await pointer("[data-sentence]", "pointermove", 210);
  expect(texts(hover())).toEqual(["翻译句子。"]);
  expect(events.annotationHover).toHaveBeenLastCalledWith(
    expect.objectContaining({ ids: ["a"] }),
  );
  let mark = [...registry.entries()].find(([name]) =>
    name.includes("-underline-"),
  )!;
  expect(texts(mark[1])).toEqual(["翻译"]);
  await act(async () => root.render(<App annotations={[annotation]} />));
  mark = [...registry.entries()].find(([name]) =>
    name.includes("-underline-"),
  )!;
  expect(texts(mark[1])).toEqual(["翻译"]);
  expect(document.head.textContent).toContain("underline 2px #5b9fe8");
  await pointer("[data-source]", "pointermove", 10);
  expect(events.annotationHover).toHaveBeenLastCalledWith(null);
  await pointer("[data-source]", "pointerdown", 10, 1);
  await pointer("[data-source]", "click", 10);
  expect(events.annotation).not.toHaveBeenCalled();
  await pointer("[data-sentence]", "pointerdown", 210, 1);
  await pointer("[data-sentence]", "click", 210);
  expect(events.annotation).toHaveBeenCalledWith(
    expect.objectContaining({ ids: ["a"] }),
  );
  await act(async () => root.render(<App annotations={[]} />));
  expect(
    [...registry.keys()].some((name) => name.includes("-underline-")),
  ).toBe(false);
});
it("only hovers and opens the visible portion of a clipped footnote mark", async () => {
  const annotation: Annotation = {
    id: "note",
    documentId: "doc",
    kind: "highlight",
    quote: "翻译",
    note: "note",
    color: "#5b9fe8",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      translation: {
        blockId: t.blockId,
        sourceHash: t.sourceHash,
        sentenceIndexes: [0],
        start: 0,
        end: 2,
      },
    },
  };
  await act(async () =>
    root.render(<App reflow pdfSurface annotations={[annotation]} />),
  );
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  pane.classList.add("pdf-footnote-panel");
  const viewport = pane.querySelector<HTMLElement>("section")!;
  viewport.dataset.slot = "scroll-area-viewport";
  const note = viewport.querySelector<HTMLElement>("[data-translation-block]")!;
  note.classList.add("pdf-footnote-text", "translation-sentences");
  await act(async () =>
    root.render(<App reflow pdfSurface annotations={[annotation]} />),
  );
  expect(note.querySelector(".neoread-note-marker")).toBeTruthy();
  expect(pane.querySelector(":scope > .neoread-note-layer")).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(50));
  const marker = note.querySelector(".neoread-note-marker");
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(note.querySelector(".neoread-note-marker")).toBe(marker);
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 300, 20);
  viewport.getBoundingClientRect = () => new DOMRect(220, 0, 80, 20);
  expect(noteAnchor("note")?.textMarker?.element).toBe(marker);
  await pointer("[data-source-sentence]", "pointermove", 210);
  expect(events.annotationHover).not.toHaveBeenCalledWith(
    expect.objectContaining({ ids: ["note"] }),
  );
  await pointer("[data-source-sentence]", "pointerdown", 210, 1);
  await pointer("[data-source-sentence]", "click", 210);
  expect(events.annotation).not.toHaveBeenCalled();
  await pointer("[data-sentence]", "pointermove", 230);
  expect(events.annotationHover).toHaveBeenCalledWith(
    expect.objectContaining({ ids: ["note"] }),
  );
  await pointer("[data-sentence]", "pointerdown", 230, 1);
  await pointer("[data-sentence]", "click", 230);
  expect(events.annotation).toHaveBeenCalledWith(
    expect.objectContaining({ ids: ["note"] }),
  );
});
it("does not project legacy source notes onto translated sentences", async () => {
  const a: Annotation = {
    id: "a",
    documentId: "doc",
    kind: "note",
    quote: "Original",
    note: "note",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      sentenceLink: sentenceLink(
        [{ blockId: t.blockId, sentenceIndexes: [0] }],
        [t],
        "source",
      ),
    },
  };
  await act(async () => root.render(<App annotations={[a]} />));
  expect(registry.size).toBe(0);
  await act(async () =>
    root.render(
      <App
        annotations={[a]}
        translations={[{ ...t, sourceHash: "changed" }]}
      />,
    ),
  );
  expect(registry.size).toBe(0);
});

it("keeps a stationary hover after a child mutation and a parent render", async () => {
  await act(async () => root.render(<App />));
  await pointer("[data-sentence]", "pointermove", 210);
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  await act(async () => {
    host.querySelector(".page")!.append(document.createElement("i"));
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  await act(async () => root.render(<App translations={[{ ...t }]} />));
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
});

it("coalesces pointer bursts and ignores block-overlay mutations without rematching PDF text", async () => {
  const matching = vi.spyOn(engine, "sentenceRanges");
  const reads = vi.spyOn(Range.prototype, "getClientRects");
  await act(async () => root.render(<App />));
  await pointer("[data-sentence]", "pointermove", 210);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40);
  });
  const before = matching.mock.calls.length;
  reads.mockClear();
  await act(async () => {
    for (let i = 0; i < 30; i++)
      host.querySelector("[data-sentence]")!.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          clientX: 210 + i / 100,
          clientY: 5,
        }),
      );
    await vi.advanceTimersByTimeAsync(40);
  });
  expect(reads).not.toHaveBeenCalled();
  await act(async () => {
    const overlay = document.createElement("div");
    overlay.className = "neoread-block-hover";
    host.querySelector(".page")!.append(overlay);
    await vi.advanceTimersByTimeAsync(40);
  });
  expect(matching.mock.calls.length).toBe(before);
  await act(async () => {
    host.querySelector("[data-source]")!.textContent = "Original sentence.";
    await vi.advanceTimersByTimeAsync(40);
  });
  expect(matching.mock.calls.length).toBe(before + 1);
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
});

it("waits for dwell, tolerates line gaps, and cancels pending work on interruption", async () => {
  await act(async () => root.render(<App />));
  const matching = vi.spyOn(engine, "sentenceRanges");
  const send = (x: number, type = "pointermove") =>
    host
      .querySelector("[data-source]")!
      .dispatchEvent(
        new MouseEvent(type, { bubbles: true, clientX: x, clientY: 5 }),
      );
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  send(10);
  await advance(99);
  send(10, "pointerleave");
  await advance(600);
  expect(matching).not.toHaveBeenCalled();
  expect(hover()).toBeUndefined();
  send(10);
  await advance(50);
  send(12);
  await act(async () => root.render(<App translations={[{ ...t }]} />));
  await advance(49);
  expect(matching).not.toHaveBeenCalled();
  expect(hover()).toBeUndefined();
  await advance(1);
  expect(hover()).toBeDefined();
  expect(matching).toHaveBeenCalledTimes(1);
  // Whitespace starts a single leave deadline; repeated moves do not extend it.
  send(150);
  await advance(300);
  send(160);
  await advance(199);
  expect(hover()).toBeDefined();
  send(12);
  await advance(600);
  expect(hover()).toBeDefined();
  send(150);
  await advance(499);
  expect(hover()).toBeDefined();
  await advance(1);
  expect(hover()).toBeUndefined();
  send(10);
  await advance(99);
  send(10, "pointerdown");
  await advance(600);
  expect(hover()).toBeUndefined();
  send(10);
  await advance(100);
  expect(hover()).toBeDefined();
  send(10, "scroll");
  expect(hover()).toBeUndefined();
  send(10);
  send(10, "pointerleave");
  await advance(600);
  expect(hover()).toBeUndefined();
});

it.each(["ancestor", "window"] as const)(
  "clears reflow hover and pending dwell when the %s scrolls",
  async (scroller) => {
    await act(async () => root.render(<App reflow />));
    const scroll = () =>
      (scroller === "ancestor" ? host : window).dispatchEvent(
        new Event("scroll"),
      );
    await pointer("[data-source-sentence]", "pointermove", 10);
    expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
    scroll();
    expect(hover()).toBeUndefined();
    host.querySelector("[data-source-sentence]")!.dispatchEvent(
      new MouseEvent("pointermove", {
        bubbles: true,
        clientX: 10,
        clientY: 5,
      }),
    );
    scroll();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(hover()).toBeUndefined();
    await pointer("[data-source-sentence]", "pointermove", 10);
    expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  },
);

it.each(["highlight", "underline", "note"] as const)(
  "opens the %s note only over the mark while its sentence keeps hovering",
  async (kind) => {
    const annotation: Annotation = {
      id: "source-mark",
      documentId: "doc",
      kind,
      quote: "Original",
      note: "具体批注",
      color: "#e6b94c",
      createdAt: "",
      location: {
        type: "pdf",
        page: 1,
        rects: [{ x: 0, y: 0, width: 0.2, height: 1 }],
      },
    };
    const sentence = ["Original sentence.", "翻译句子。"];
    await act(async () => root.render(<App annotations={[annotation]} />));
    // The unmarked part of the same sentence behaves like any sentence.
    await pointer("[data-source]", "pointermove", 70);
    expect(texts(hover())).toEqual(sentence);
    expect(events.annotationHover).toHaveBeenLastCalledWith(null);
    // Moving onto the mark opens its note; the sentence stays highlighted.
    await pointer("[data-source]", "pointermove", 10);
    expect(texts(hover())).toEqual(sentence);
    expect(events.annotationHover).toHaveBeenLastCalledWith(
      expect.objectContaining({ ids: [annotation.id] }),
    );
    expect(events.annotation).not.toHaveBeenCalled();
    await pointer("[data-source]", "pointermove", 70);
    expect(texts(hover())).toEqual(sentence);
    expect(events.annotationHover).toHaveBeenLastCalledWith(null);
    await pointer("[data-source]", "pointerleave", 70);
    expect(events.annotationHover).toHaveBeenLastCalledWith(null);
    await pointer("[data-source]", "pointermove", 10);
    expect(events.annotationHover).toHaveBeenLastCalledWith(
      expect.objectContaining({ ids: [annotation.id] }),
    );
    await act(async () => root.render(<App annotations={[]} />));
    expect(texts(hover())).toEqual(sentence);
    expect(events.annotationHover).toHaveBeenLastCalledWith(null);
  },
);

it("draws split source anchors independently of translation and linking settings", async () => {
  const a: Annotation = {
    id: "split-source",
    documentId: "doc",
    kind: "highlight",
    quote: "Original sentence.",
    note: "",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      sourceAnchors: [
        {
          blockId: "old-layout-id",
          page: 1,
          source: "Original sentence.",
          bounds: { x: 0, y: 0, width: 1, height: 1 },
        },
      ],
    },
  };
  await act(async () =>
    root.render(<App linked={false} translations={[]} annotations={[a]} />),
  );
  const mark = [...registry.entries()].find(([name]) =>
    name.includes("-highlight-"),
  );
  expect(mark).toBeDefined();
  expect(texts(mark![1])).toEqual(["Original sentence."]);
  await pointer("[data-source]", "pointermove", 10);
  expect(events.annotationHover).toHaveBeenLastCalledWith(
    expect.objectContaining({ ids: ["split-source"] }),
  );
  await pointer("[data-sentence]", "pointermove", 210);
  expect(events.annotationHover).toHaveBeenLastCalledWith(null);
});

it("draws a reflow mark at its saved occurrence of repeated text", async () => {
  const text = "Original sentence.";
  const start = text.lastIndexOf("e");
  const a: Annotation = {
    id: "second-occurrence",
    documentId: "doc",
    kind: "highlight",
    quote: "e",
    note: "",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      sourceAnchors: [
        {
          blockId: "p1-b1",
          page: 1,
          source: "e",
          bounds: blocks[0].bounds,
          text,
          start,
          end: start + 1,
        },
      ],
    },
  };
  await act(async () => root.render(<App reflow annotations={[a]} />));
  const mark = [...registry.entries()].find(([name]) =>
    name.includes("-highlight-"),
  );
  const range = [...mark![1]][0];
  expect(range.toString()).toBe("e");
  expect(range.startOffset).toBe(start);
});

it("draws both source and translation for a mixed reflow selection", async () => {
  const a: Annotation = {
    id: "mixed",
    documentId: "doc",
    kind: "highlight",
    quote: "Original sentence.翻译句子。",
    note: "",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      sourceAnchors: [
        {
          blockId: "p1-b1",
          page: 1,
          source: "Original sentence.",
          bounds: blocks[0].bounds,
        },
      ],
      translation: {
        blockId: "p1-b1",
        sourceHash: "hash",
        sentenceIndexes: [0],
        start: 0,
        end: 5,
        ranges: [
          {
            blockId: "p1-b1",
            sourceHash: "hash",
            sentenceIndexes: [0],
            start: 0,
            end: 5,
            quote: "翻译句子。",
          },
        ],
      },
    },
  };
  await act(async () => root.render(<App reflow annotations={[a]} />));
  const mark = [...registry.entries()].find(([name]) =>
    name.includes("-highlight-"),
  );
  expect(texts(mark![1])).toEqual(
    expect.arrayContaining(["Original sentence.", "翻译句子。"]),
  );
});

it("links EPUB sentences across inline runs in both directions without changing selection", async () => {
  await act(async () => root.render(<App epub />));
  await pointer("[data-epub-run]", "pointermove", 5);
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  await pointer("[data-sentence]", "pointermove", 205);
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  expect(window.getSelection()?.toString()).toBe("");
  await pointer("[data-epub-block]", "scroll", 5);
  expect(hover()).toBeUndefined();
});
it("keeps EPUB hover on the current side when linking is disabled", async () => {
  await act(async () => root.render(<App epub linked={false} />));
  await pointer("[data-epub-run]", "pointermove", 5);
  expect(texts(hover())).toEqual(["Original sentence."]);
  await pointer("[data-sentence]", "pointermove", 205);
  expect(texts(hover())).toEqual(["翻译句子。"]);
});
it("segments untranslated EPUB source and rejects mismatched translation anchors", async () => {
  await act(async () => root.render(<App epub translations={[]} />));
  await pointer("[data-epub-run]", "pointermove", 5);
  expect(texts(hover())).toEqual(["Original sentence."]);
  await act(async () =>
    root.render(
      <App
        epub
        translations={[
          {
            ...t,
            sentences: [{ source: "Changed source.", target: "翻译句子。" }],
          },
        ]}
      />,
    ),
  );
  await pointer("[data-sentence]", "pointermove", 205);
  expect(texts(hover())).toEqual(["翻译句子。"]);
});

it("hit-tests the EPUB adapter's source marks without drawing them again", async () => {
  const a: Annotation = {
    id: "epub-source",
    documentId: "doc",
    kind: "highlight",
    quote: "Original",
    note: "",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "epub",
      href: "chapter.xhtml",
      blockId: "p1-b1",
      start: 0,
      end: 8,
    },
  };
  engine.annotationRanges = () => {
    const range = document.createRange();
    range.selectNodeContents(
      host.querySelector("[data-epub-run]")!.firstChild!,
    );
    return [{ annotation: a, range }];
  };
  try {
    await act(async () => root.render(<App epub annotations={[a]} />));
    const paired = [...registry.entries()].find(([key]) =>
      key.endsWith("-highlight-6cc58c"),
    );
    expect(texts(paired?.[1])).toEqual(["翻译句子。"]);
    await pointer("[data-sentence]", "pointerdown", 205, 1);
    await pointer("[data-sentence]", "click", 205);
    expect(events.annotation).toHaveBeenCalledWith(
      expect.objectContaining({ ids: [a.id] }),
    );
    await act(async () =>
      root.render(<App epub syncAnnotations={false} annotations={[a]} />),
    );
    await pointer("[data-sentence]", "pointermove", 205);
    expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
    expect(events.annotationHover).toHaveBeenLastCalledWith(null);
    await pointer("[data-sentence]", "pointerdown", 205, 1);
    await pointer("[data-sentence]", "click", 205);
    expect(events.annotation).toHaveBeenCalledTimes(1);
    await pointer("[data-epub-run]", "pointermove", 5);
    expect(events.annotationHover).toHaveBeenLastCalledWith(
      expect.objectContaining({ ids: ["epub-source"] }),
    );
  } finally {
    delete engine.annotationRanges;
  }
});

it.each(["epub", "pdf", "reflow"])(
  "projects only a validated translated quote in %s",
  async (format) => {
    const a: Annotation = {
      id: "same-id",
      documentId: "doc",
      kind: "highlight",
      quote: "译句",
      note: "",
      color: "#5b9fe8",
      createdAt: "",
      location: {
        ...(format === "epub"
          ? { type: "epub" as const, href: "chapter.xhtml" }
          : { type: "pdf" as const, page: 1 }),
        translation: {
          blockId: t.blockId,
          sourceHash: t.sourceHash,
          sentenceIndexes: [0],
          start: 1,
          end: 3,
          targetText: "翻译句子。",
        },
      },
    };
    const draw = async (
      item: TranslationBlock,
      mode = "parallel",
      syncAnnotations?: boolean,
    ) => {
      await act(async () =>
        root.render(
          <App
            mode={mode}
            epub={format === "epub"}
            reflow={format === "reflow"}
            linked={false}
            syncAnnotations={syncAnnotations}
            annotations={[a]}
            translations={[item]}
          />,
        ),
      );
      return texts(
        [...registry.entries()].find(([name]) =>
          name.endsWith("highlight-5b9fe8"),
        )?.[1],
      );
    };
    expect(await draw(t, "translation")).toEqual(["译句"]);
    expect(await draw(t)).toEqual(["译句", "Original sentence."]);
    const selector =
      format === "epub"
        ? "[data-epub-run]"
        : format === "pdf"
          ? "[data-source]"
          : "[data-source-sentence]";
    for (const [node, x] of [
      [selector, 10],
      ["[data-sentence]", 210],
    ] as const) {
      await pointer(node, "pointerdown", x, 1);
      await pointer(node, "click", x);
      expect(events.annotation).toHaveBeenLastCalledWith(
        expect.objectContaining({ ids: [a.id] }),
      );
    }
    expect(events.annotation).toHaveBeenCalledTimes(2);
    expect(await draw(t, "parallel", false)).toEqual(["译句"]);
    await pointer(selector, "pointerdown", 10, 1);
    await pointer(selector, "click", 10);
    expect(events.annotation).toHaveBeenCalledTimes(2);
    expect(await draw(t, "parallel", true)).toEqual([
      "译句",
      "Original sentence.",
    ]);
    expect(await draw({ ...t, status: "failed" })).toEqual(["译句"]);
    expect(await draw({ ...t, status: "running" })).toEqual([]);
    expect(
      await draw({
        ...t,
        sentences: [{ source: "Original sentence.", target: "新译句子。" }],
      }),
    ).toEqual([]);
    const row = host.querySelector("[data-translation-block]")!;
    row.setAttribute("data-preview", "true");
    expect(await draw(t)).toEqual([]);
    row.removeAttribute("data-preview");
    expect(await draw(t)).toEqual(["译句", "Original sentence."]);
  },
);

it("links reflowed PDF source sentences with their translations", async () => {
  await act(async () => root.render(<App reflow />));
  await pointer("[data-source-sentence]", "pointermove", 10);
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  await pointer("[data-sentence]", "pointermove", 210);
  expect(texts(hover())).toEqual(["Original sentence.", "翻译句子。"]);
  await act(async () => root.render(<App reflow linked={false} />));
  await pointer("[data-source-sentence]", "pointermove", 10);
  expect(texts(hover())).toEqual(["Original sentence."]);
});
it("draws saved PDF source marks on reflowed text instead of the text layer", async () => {
  const a: Annotation = {
    id: "source",
    documentId: "doc",
    kind: "highlight",
    quote: "sentence",
    note: "",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      quote: "sentence",
      rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
    },
  };
  await act(async () =>
    root.render(<App reflow translations={[]} annotations={[a]} />),
  );
  const mark = [...registry.entries()].find(([name]) =>
    name.includes("-highlight-"),
  );
  expect(texts(mark?.[1])).toEqual(["sentence"]);
  // The marked words open their note, as in the PDF text layer.
  await pointer("[data-source-sentence]", "pointermove", 10);
  expect(events.annotationHover).toHaveBeenLastCalledWith(
    expect.objectContaining({ ids: ["source"] }),
  );
});

it("marks noted reflow highlights with the reader's note bubble", async () => {
  const noted: Annotation = {
    id: "noted",
    documentId: "doc",
    kind: "highlight",
    quote: "sentence",
    note: "一条批注",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      quote: "sentence",
      rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
    },
  };
  const plain: Annotation = { ...noted, id: "plain", note: "" };
  await act(async () =>
    root.render(<App reflow annotations={[noted, plain]} />),
  );
  const markers = document.querySelectorAll(
    ".translation-document > .neoread-note-layer .neoread-note-marker",
  );
  expect(markers).toHaveLength(1);
  expect(markers[0].closest(".translation-document")).toBe(
    host.querySelector(".translation-document"),
  );
});

it("drops the note bubble when its note is removed", async () => {
  const noted: Annotation = {
    id: "noted",
    documentId: "doc",
    kind: "highlight",
    quote: "sentence",
    note: "一条批注",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      quote: "sentence",
      rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
    },
  };
  await act(async () => root.render(<App reflow annotations={[noted]} />));
  expect(
    document.querySelectorAll(".neoread-note-layer .neoread-note-marker"),
  ).toHaveLength(1);
  await act(async () => root.render(<App reflow annotations={[]} />));
  expect(document.querySelector(".neoread-note-layer")).toBeNull();
});

const reflowNoteProps = {
  reflow: true,
  pdfSurface: true,
  translations: [t],
  searchResults: [],
  annotations: [
    {
      id: "reflow",
      documentId: "doc",
      kind: "highlight",
      quote: "sentence",
      note: "note",
      color: "#6cc58c",
      createdAt: "",
      location: {
        type: "pdf",
        page: 1,
        quote: "sentence",
        rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
      },
    },
  ] satisfies Annotation[],
};

it("refreshes note anchors when a lazy image moves text inside a fixed pane", async () => {
  const image = document.createElement("img");
  image.className = "translation-image";
  image.loading = "lazy";
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, image.height, 90, 5)],
  });
  await act(async () => root.render(<App {...reflowNoteProps} />));
  host.querySelector(".translation-document")!.prepend(image);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  const top = () =>
    host.querySelector<HTMLElement>(".neoread-note-marker")?.style.top;
  expect(top()).toBe("0px");
  const refreshed = vi.fn(() => noteAnchor("reflow")?.textMarker?.point?.y);
  const unsubscribe = subscribeNoteAnchors(refreshed);
  try {
    image.height = 10;
    image.dispatchEvent(new Event("load"));
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(top()).toBe("10px");
    expect(refreshed).toHaveReturnedWith(10);
  } finally {
    unsubscribe();
  }
});

it("remeasures reflow note markers after a line-height-only change", async () => {
  const renderAt = (lineHeight: number) =>
    act(async () =>
      root.render(
        <App {...reflowNoteProps} theme={{ ...defaultTheme, lineHeight }} />,
      ),
    );
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => {
      const pane = host.querySelector<HTMLElement>(".translation-document")!;
      return [new DOMRect(0, Number(pane.style.lineHeight) * 5, 90, 5)];
    },
  });
  await renderAt(1);
  const top = () =>
    host.querySelector<HTMLElement>(".neoread-note-marker")?.style.top;
  expect(top()).toBe("5px");
  await renderAt(2);
  expect(top()).toBe("10px");
  expect(noteAnchor("reflow")?.textMarker?.point?.y).toBe(10);
});

it("anchors noted reflow highlights above their paragraph's right edge", async () => {
  const noted: Annotation = {
    id: "noted",
    documentId: "doc",
    kind: "highlight",
    quote: "sentence",
    note: "一条批注",
    color: "#6cc58c",
    createdAt: "",
    location: {
      type: "pdf",
      page: 1,
      quote: "sentence",
      rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
    },
  };
  await act(async () => root.render(<App reflow annotations={[noted]} />));
  const found = noteAnchor("noted")!;
  const pane = host.querySelector(".translation-document")!;
  // Reflowed text does not zoom; the card lives in the pane's own layer.
  expect(found.scale).toBe(1);
  expect(found.container.parentElement).toBe(pane);
  expect(found.container.className).toBe("neoread-card-layer");
  const marker = pane.querySelector(
    '[data-annotation-id="noted"].neoread-note-marker',
  );
  expect(marker).not.toBeNull();
  expect(found.textMarker?.element).toBe(marker);
  expect(found.textMarker?.point?.x).toBe(
    parseFloat((marker as HTMLElement).style.left),
  );
  const viewport = pane.querySelector<HTMLElement>("section")!;
  pane.classList.add("pdf-footnote-panel");
  viewport.dataset.slot = "scroll-area-viewport";
  viewport
    .querySelector("[data-reflow-source]")!
    .classList.add("pdf-footnote-text");
  viewport.getBoundingClientRect = () => new DOMRect(0, 25, 100, 20);
  expect(noteAnchor("noted")).toBeUndefined();
  viewport.getBoundingClientRect = () => new DOMRect(0, 5, 100, 20);
  expect(noteAnchor("noted")?.rect).toMatchObject({ top: 5, height: 15 });
  expect(found.topRight!.getBoundingClientRect().y).toBe(5);
  viewport.getBoundingClientRect = () => box(0);
  // The paragraph is 100px wide; its first line starts at y = 0.
  expect(found.topRight!.getBoundingClientRect()).toMatchObject({
    x: 100,
    y: 0,
    width: 0,
  });
  await act(async () => root.render(<App reflow annotations={[]} />));
  expect(noteAnchor("noted")).toBeUndefined();
  await act(async () => root.unmount());
  root = createRoot(host);
  expect(pane.querySelector(".neoread-card-layer")).toBeNull();
});

const figureNote: Annotation = {
  id: "figure",
  documentId: "doc",
  kind: "highlight",
  quote: "",
  note: "图片批注",
  color: "#6cc58c",
  createdAt: "",
  location: {
    type: "epub",
    href: "other.xhtml",
    blockId: "img",
    start: 0,
    end: 0,
  },
};
const addBadge = () => {
  const badge = document.createElement("button");
  badge.className = "figure-note-marker";
  badge.setAttribute("data-figure-note", "figure");
  host.querySelector("section")!.append(badge);
  return badge;
};

it("anchors image-block notes above their block's right edge", async () => {
  await act(async () =>
    root.render(<App reflow pdfSurface annotations={[figureNote]} />),
  );
  addBadge();
  const found = noteAnchor("figure")!;
  expect(found.textMarker).toBeUndefined();
  expect(found.container.parentElement).toBe(
    host.querySelector(".translation-document"),
  );
  // The section is 100px wide from x = 0.
  expect(found.topRight!.getBoundingClientRect()).toMatchObject({
    x: 100,
    y: 0,
  });
  // A badge whose note was cleared shows no card.
  await act(async () =>
    root.render(
      <App reflow pdfSurface annotations={[{ ...figureNote, note: "" }]} />,
    ),
  );
  expect(noteAnchor("figure")).toBeUndefined();
});

it("never moves a source figure note's card to the parallel translation side", async () => {
  // Parallel PDF: the badge in the translation row mirrors the PDF page's.
  await act(async () =>
    root.render(<App pdfSurface annotations={[figureNote]} />),
  );
  const pane = document.createElement("div");
  pane.className = "translation-document";
  const section = host.querySelector("section")!;
  section.replaceWith(pane);
  pane.append(section);
  addBadge();
  expect(noteAnchor("figure")).toBeUndefined();
});

it("keeps a figure badge's hover from being cleared by a pending text dwell", async () => {
  await act(async () => root.render(<App reflow annotations={[figureNote]} />));
  const badge = addBadge();
  const move = (target: Element) =>
    act(async () => {
      target.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          clientX: 10,
          clientY: 5,
        }),
      );
    });
  // Crossing the text schedules a dwell; reaching the badge must cancel it.
  await move(host.querySelector("[data-source-sentence]")!);
  await move(badge);
  events.annotationHover.mockClear();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(events.annotationHover).not.toHaveBeenCalled();
});

it("anchors a figure note's card in a translation-only pane", async () => {
  await act(async () =>
    root.render(<App pdfSurface annotations={[figureNote]} />),
  );
  const panes = document.createElement("div");
  panes.className = "translation-panes";
  panes.dataset.mode = "translation";
  const pane = document.createElement("div");
  pane.className = "translation-document";
  const section = host.querySelector("section")!;
  section.replaceWith(panes);
  panes.append(pane);
  pane.append(section);
  addBadge();
  expect(noteAnchor("figure")?.container.parentElement).toBe(pane);
});
