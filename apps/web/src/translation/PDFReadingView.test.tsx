// @vitest-environment jsdom
import { api, type ReadingLevel } from "@neoread/api";
import {
  annotationRequests,
  pdfNoteSelection,
  saveAnnotationParts,
} from "../annotations";
import { copyText } from "../chat/clipboard";
import { blockActionsHold } from "../BlockActions";
import { useReaderStore } from "../store";
import { ReadingLinkNavigation } from "../reading-links";
import {
  act,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  defaultTheme,
  type Document,
  type PDFBlock,
  type ReaderAdapter,
  type ReaderEvents,
  type ReaderSelection,
  type ReaderTheme,
  type SearchResult,
  type TranslationBlock,
} from "@neoread/core";
import type { ReadingMode } from "./reading-mode";
import { translatedAnnotationRanges } from "./annotations";
import { pdfSourceMarkRanges } from "./pdf-source-marks";
import type { Annotation } from "@neoread/core";
const fixture = vi.hoisted(() => ({
  events: undefined as ReaderEvents | undefined,
  mounts: 0,
  setReadingMode: undefined as ((mode: ReadingMode) => void) | undefined,
  ready: undefined as ReaderAdapter | undefined,
  translations: [] as TranslationBlock[],
  push: undefined as Parameters<typeof api.translationStream>[2] | undefined,
  signal: undefined as AbortSignal | undefined,
}));
vi.mock("@neoread/api", () => ({
  api: {
    readingLevels: vi.fn(async () => []),
    readingMap: vi.fn(async () => []),
    readingLinks: vi.fn(async () => null),
    assistance: vi.fn(async () => undefined),
    translationStream: vi.fn(
      async (
        _id: string,
        signal: AbortSignal,
        onEvent: NonNullable<typeof fixture.push>,
      ) => {
        fixture.push = onEvent;
        fixture.signal = signal;
        onEvent({ event: "snapshot", data: fixture.translations });
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      },
    ),
    translate: vi.fn(async () => ({ queued: true })),
  },
  blockImageURL: () => "figure.png",
}));
vi.mock("../chat/clipboard", () => ({
  copyText: vi.fn(async () => true),
  copyImage: vi.fn(async () => true),
}));
vi.mock("../chat/MessageMarkdown", () => ({
  MessageMarkdown: ({
    content,
    citationBlockId,
  }: {
    content: string;
    citationBlockId?: string;
  }) => {
    const navigate = useContext(ReadingLinkNavigation);
    if (content === "Models use $x$ in tests.")
      return (
        <p>
          Models use <span data-tex="x">x</span> in tests.
        </p>
      );
    return (
      <p>
        {content === "如图三" ? (
          <a
            href="#figure"
            onClick={(e) => {
              e.preventDefault();
              navigate?.(citationBlockId!, "figure:3");
            }}
          >
            {content}
          </a>
        ) : (
          content
        )}
      </p>
    );
  },
}));
const adapter = {
  open: vi.fn(async () => {}),
  getTOC: vi.fn(async () => []),
  getLocation: () => ({ type: "pdf", page: 1 }),
  goTo: vi.fn(async () => {}),
  next: vi.fn(async () => {}),
  previous: vi.fn(async () => {}),
  search: vi.fn(async () => []),
  getSelection: () => null,
  clearSelection: vi.fn(),
  highlight: vi.fn(async () => {}),
  setTheme: vi.fn(async () => {}),
  getContext: vi.fn(async () => ""),
  destroy: vi.fn(async () => {}),
  focusBlock: vi.fn(async () => {}),
  captureSourceZoom: vi.fn(),
  restoreSourceZoom: vi.fn(),
  discardSourceZoom: vi.fn(),
  flashReference: vi.fn(),
  cancelBlockFocus: vi.fn(),
  followBlock: vi.fn(async () => {}),
  focusSentences: vi.fn(async () => {}),
  hoverBlock: vi.fn(),
} as unknown as ReaderAdapter;
vi.mock("../ReaderView", () => ({
  ReaderView: ({
    events,
    onReady,
  }: {
    events: ReaderEvents;
    onReady: (a: ReaderAdapter, t: []) => void;
  }) => {
    fixture.events = events;
    useEffect(() => {
      fixture.mounts++;
      onReady(adapter, []);
      return () => {
        fixture.mounts--;
      };
    }, []);
    return <div>PDF 原文</div>;
  },
}));
import { levelAnnotationRanges } from "./level-annotations";
import { PDFReadingView } from "./PDFReadingView";
import { EPUBBlockOverlay } from "../readers/epub-block-focus";
let root: Root, host: HTMLDivElement;
const originalGetAnimations = Element.prototype.getAnimations;
const events = { location: vi.fn(), selection: vi.fn() };
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.setReadingMode = undefined;
  fixture.mounts = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  fixture.translations = [
    {
      blockId: "p1-b1",
      sourceHash: "hash",
      status: "complete",
      sentences: [
        { source: "First sentence.", target: "第一句。" },
        { source: "Second sentence.", target: "第二句。" },
      ],
    },
  ];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await renderView();
});
function ControlledPDFReadingView({
  initialMode = "source",
  ...props
}: Omit<
  ComponentProps<typeof PDFReadingView>,
  "readingMode" | "onReadingModeChange"
> & {
  initialMode?: ReadingMode;
}) {
  const [readingMode, setReadingMode] = useState<ReadingMode>(initialMode);
  fixture.setReadingMode = setReadingMode;
  const theme = useMemo(
    () => ({
      ...props.theme,
      textReflow:
        readingMode === "levels" ||
        readingMode === "reflow" ||
        (readingMode === "source" && props.theme.sourceReflow === true),
    }),
    [props.theme, readingMode],
  );
  return (
    <PDFReadingView
      {...props}
      theme={theme}
      readingMode={readingMode}
      onReadingModeChange={setReadingMode}
    />
  );
}
async function renderView(
  theme: ReaderTheme = defaultTheme,
  extraBlocks: PDFBlock[] = [],
  searchResults: SearchResult[] = [],
  sidebarsOpen = { left: true, right: true },
  progress?: Document["progress"],
  requestedMode?: ReadingMode,
) {
  await act(async () =>
    root.render(
      <ControlledPDFReadingView
        initialMode={requestedMode}
        sidebarsOpen={sidebarsOpen}
        document={{ id: "doc", type: "pdf", progress } as Document}
        theme={theme}
        annotations={[]}
        searchResults={searchResults}
        blocks={[
          {
            id: "p1-b1",
            page: 1,
            label: "text",
            text: "First sentence. Second sentence.",
            bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.3 },
          },
          ...extraBlocks,
        ]}
        events={events}
        onReady={(a) => {
          fixture.ready = a;
        }}
      />,
    ),
  );
  if (requestedMode)
    await act(async () => fixture.setReadingMode!(requestedMode));
}

it("leaves interactive middle clicks alone and stops scrolling on a mode change", async () => {
  await click("对照");
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  Object.defineProperty(pane, "scrollHeight", { value: 1000 });
  const middle = (target: Element) => {
    const event = new MouseEvent("mousedown", {
      button: 1,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      target.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  for (const tag of ["button", "a", "input", "textarea", "select"]) {
    const control = document.createElement(tag);
    pane.append(control);
    expect(middle(control)).toBe(false);
    expect(host.querySelector(".pdf-scroll-origin")).toBeNull();
    control.remove();
  }
  expect(middle(pane)).toBe(true);
  expect(host.querySelector(".pdf-scroll-origin")).toBeTruthy();
  expect(middle(pane)).toBe(true);
  expect(host.querySelector(".pdf-scroll-origin")).toBeNull();
  expect(middle(pane)).toBe(true);
  await act(async () => fixture.setReadingMode!("source"));
  expect(host.querySelector(".pdf-scroll-origin")).toBeNull();
});

it("scrolls only overflowing axes, accelerates and pauses near the middle click", async () => {
  await click("对照");
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  Object.defineProperty(pane, "scrollHeight", { value: 1000 });
  const scroll = vi.fn<(options: ScrollToOptions) => void>();
  Object.defineProperty(pane, "scrollBy", { value: scroll });
  const request = vi.fn<(callback: FrameRequestCallback) => number>(() => 42);
  const cancel = vi.fn();
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  const move = (clientX: number, clientY: number) =>
    window.dispatchEvent(new MouseEvent("mousemove", { clientX, clientY }));
  let time = performance.now() - 100;
  const tick = () => request.mock.calls.at(-1)![0]((time += 20));
  const middle = { button: 1, bubbles: true, cancelable: true };
  act(() => {
    pane.dispatchEvent(new MouseEvent("mousedown", middle));
    pane.dispatchEvent(new MouseEvent("mouseup", middle));
  });
  expect(pane.dispatchEvent(new MouseEvent("auxclick", middle))).toBe(false);
  request.mockClear();
  move(100, 0);
  expect(request).not.toHaveBeenCalled();
  move(0, 40);
  tick();
  expect(scroll).not.toHaveBeenCalled();
  tick();
  const near = scroll.mock.lastCall![0].top!;
  expect(near).toBeGreaterThan(0);
  move(0, 140);
  tick();
  expect(scroll.mock.lastCall![0].top).toBeGreaterThan(near);
  move(0, -60);
  tick();
  expect(scroll.mock.lastCall![0].top).toBeLessThan(0);
  move(1, 1);
  expect(cancel).toHaveBeenCalledWith(42);
  Object.defineProperty(pane, "scrollWidth", { value: 1000 });
  time = performance.now();
  for (const x of [90, -90]) {
    move(x, 0);
    tick();
    expect(scroll.mock.lastCall![0].left! * x).toBeGreaterThan(0);
  }
});

it.each(["mousedown", "Escape", "wheel", "blur"])(
  "stops middle scrolling on %s until the next middle click",
  async (action) => {
    await click("对照");
    const pane = host.querySelector<HTMLElement>(".translation-document")!;
    Object.defineProperty(pane, "scrollHeight", { value: 1000 });
    const request = vi.fn(() => 42);
    const cancel = vi.fn();
    vi.stubGlobal("requestAnimationFrame", request);
    vi.stubGlobal("cancelAnimationFrame", cancel);
    const move = new MouseEvent("mousemove", { clientY: 80 });
    act(() => {
      pane.dispatchEvent(
        new MouseEvent("mousedown", { button: 1, bubbles: true }),
      );
      window.dispatchEvent(move);
    });
    expect(host.querySelector(".pdf-scroll-origin")).toBeTruthy();
    act(() => {
      window.dispatchEvent(
        action === "Escape"
          ? new KeyboardEvent("keydown", { key: action })
          : new MouseEvent(action),
      );
    });
    expect(cancel).toHaveBeenCalledWith(42);
    expect(host.querySelector(".pdf-scroll-origin")).toBeNull();
    request.mockClear();
    window.dispatchEvent(move);
    expect(request).not.toHaveBeenCalled();
  },
);

it("uses repaired text for search and focuses the matching block", async () => {
  const results = await fixture.ready!.search("第二句");
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ blockId: "p1-b1", side: "translation" });
  await renderView(defaultTheme, [], results);
  await click("对照");
  expect(
    host
      .querySelector('[data-translation-block="p1-b1"]')
      ?.hasAttribute("data-search-hit"),
  ).toBe(true);
  await act(async () => fixture.ready!.focusLocation!(results[0].location));
  expect(adapter.focusBlock).toHaveBeenCalledWith("p1-b1", "parallel");
  expect(adapter.flashReference).not.toHaveBeenCalled();
});

it("ignores PDF jumps beyond the last page before publishing progress", async () => {
  adapter.getPageCount = () => 1;
  try {
    events.location.mockClear();
    vi.mocked(adapter.goTo).mockClear();
    await act(async () => fixture.ready!.next());
    await act(async () => fixture.ready!.goTo({ type: "pdf", page: 192 }));
    expect(events.location).not.toHaveBeenCalled();
    expect(adapter.goTo).not.toHaveBeenCalled();
  } finally {
    delete adapter.getPageCount;
  }
});

it("retains PDF.js search on pages without parsed blocks", async () => {
  adapter.getPageCount = () => 2;
  vi.mocked(adapter.search).mockResolvedValueOnce([
    { id: "2", excerpt: "raw page", location: { type: "pdf", page: 2 } },
  ]);
  const results = await fixture.ready!.search("raw");
  expect(results).toMatchObject([
    { id: "2", location: { type: "pdf", page: 2 } },
  ]);
  delete adapter.getPageCount;
});

afterEach(async () => {
  await act(async () => root.unmount());
  Element.prototype.getAnimations = originalGetAnimations;
  useReaderStore.getState().setTheme({ reducedMotion: false });
  host.remove();
  window.getSelection()?.removeAllRanges();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const button = Array.from(
    host.querySelectorAll<HTMLButtonElement>("button"),
  ).find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  )!;
  expect(button).toBeTruthy();
  await act(async () => button.click());
  if (["对照", "原文", "重排", "译文"].includes(label) && !vi.isFakeTimers()) {
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
  }
}
it("switches modes without recreating the PDF or marking the opposite selection", async () => {
  await click("对照");
  expect(adapter.focusBlock).not.toHaveBeenCalled();
  await act(async () =>
    fixture.events!.selection({
      text: "Second",
      location: {
        type: "pdf",
        page: 1,
        rects: [{ x: 0.1, y: 0.25, width: 0.2, height: 0.02 }],
      },
    }),
  );
  const marked = host.querySelector('[data-sentence="1"]');
  expect(marked?.hasAttribute("data-linked")).toBe(false);
  expect(
    host.querySelector('[data-sentence="0"]')?.hasAttribute("data-linked"),
  ).toBe(false);
  await click("译文");
  expect(host.querySelector(".translation-source")?.hasAttribute("inert")).toBe(
    true,
  );
  await click("原文");
  expect(host.querySelector(".translation-document")).toBeNull();
  expect(adapter.destroy).not.toHaveBeenCalled();
});
it("keeps the translated selection and navigation metadata without marking the original", async () => {
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal(
    "Highlight",
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  await click("对照");
  const sentence = host.querySelector('[data-sentence="1"] p')!;
  await act(async () =>
    sentence.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })),
  );
  const range = document.createRange();
  range.selectNodeContents(sentence);
  Object.assign(range, {
    getBoundingClientRect: () => new DOMRect(200, 100, 80, 20),
  });
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  expect(
    [...highlights.get("neoread-translation-selection")!][0].toString(),
  ).toBe("第二句。");
  expect(
    host
      .querySelector(".translation-document")
      ?.hasAttribute("data-compact-selection"),
  ).toBe(true);
  await act(async () =>
    sentence.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
  );
  expect(events.selection).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: "第二句。",
      location: expect.objectContaining({
        quote: "Second sentence.",
        translation: expect.objectContaining({
          blockId: "p1-b1",
          sentenceIndexes: [1],
        }),
      }),
    }),
  );
  expect(adapter.focusSentences).not.toHaveBeenCalledWith(
    "p1-b1",
    ["Second sentence."],
    true,
  );
  const selected = fixture.ready!.getSelection()!;
  expect(selected.location.sentenceLink).toBeUndefined();
  const prepared = await fixture.ready!.prepareAnnotation!(selected);
  expect(prepared.location.translation).toEqual(selected.location.translation);
  expect(prepared.location.sentenceLink).toBeUndefined();
  await click("关闭同步滚动");
  vi.mocked(adapter.focusBlock!).mockClear();
  await act(async () => fixture.ready!.focusLocation!(prepared.location));
  expect(adapter.focusBlock).toHaveBeenCalledExactlyOnceWith(
    "p1-b1",
    "parallel",
  );
  await act(async () => fixture.ready!.clearSelection());
  expect(events.selection).toHaveBeenLastCalledWith(null);
  document.dispatchEvent(new Event("selectionchange"));
  expect(highlights.has("neoread-translation-selection")).toBe(false);
});
it("fits the source width on mode changes without focusing a paragraph", async () => {
  for (const label of ["对照", "译文", "对照", "原文"]) {
    vi.mocked(adapter.setTheme).mockClear();
    await click(label);
    expect(adapter.setTheme).toHaveBeenCalledWith(
      expect.objectContaining({ zoom: "width" }),
    );
    expect(adapter.focusBlock).not.toHaveBeenCalled();
  }
  vi.mocked(adapter.setTheme).mockClear();
  await renderView({ ...defaultTheme, translationFontSize: 1.2 });
  expect(adapter.setTheme).not.toHaveBeenCalled();
});

it("navigates to the matching bibliography block and restores the translated viewport fraction", async () => {
  await renderView(defaultTheme, [
    {
      id: "p9-first",
      page: 9,
      label: "text",
      text: "Before references",
      bounds: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 },
    },
    {
      id: "p9-ref",
      page: 9,
      label: "reference_content",
      text: "[6] Reference",
      bounds: { x: 0.1, y: 0.6, width: 0.3, height: 0.2 },
    },
  ]);
  await click("译文");
  const { pane } = translationGeometry();
  const reference = host.querySelector<HTMLElement>(
    '[data-translation-block="p9-ref"]',
  )!;
  reference.getBoundingClientRect = () =>
    new DOMRect(40, 1200 - pane.scrollTop, 520, 200);
  pane.scrollTop = 400;
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  const origin = fixture.ready!.getLocation();
  expect(origin).toEqual({
    type: "pdf",
    page: 1,
    x: 0.1,
    y: 0.35,
    reflowPosition: { page: 1, blockId: "p1-b1" },
  });
  await act(async () =>
    fixture.ready!.goTo({ type: "pdf", page: 9, x: 0.1, y: 0.7 }),
  );
  expect(pane.scrollTop).toBeCloseTo(1000);
  expect(fixture.ready!.isNear?.(origin)).toBe(false);
  await act(async () => fixture.ready!.goTo(origin));
  expect(pane.scrollTop).toBeCloseTo(400);
  expect(fixture.ready!.isNear?.(origin)).toBe(true);
});

it("renders an incoming paragraph while the subscription remains open", async () => {
  await click("对照");
  const block = fixture.translations[0];
  await act(async () =>
    fixture.push!({
      event: "snapshot",
      data: [{ ...block, status: "pending", sentences: [] }],
    }),
  );
  expect(host.textContent).toContain("翻译中");
  expect(host.textContent).not.toContain("优先翻译");
  await act(async () => fixture.push!({ event: "translation", data: block }));
  expect(host.textContent).toContain("第一句。");
  expect(fixture.signal!.aborted).toBe(false);
});

it("links block hover in both directions and clears it without changing sentence selections", async () => {
  await click("对照");
  vi.mocked(adapter.focusSentences!).mockClear();
  await act(async () =>
    fixture.events!.blockHover?.({
      id: "p1-b1",
    } as import("@neoread/core").PDFBlock),
  );
  const block = host.querySelector<HTMLElement>(
    '[data-translation-block="p1-b1"]',
  )!;
  expect(block.hasAttribute("data-hovered")).toBe(true);
  await act(async () => fixture.events!.blockHover?.(null));
  expect(block.hasAttribute("data-hovered")).toBe(false);
  await act(async () =>
    block.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  expect(adapter.hoverBlock).toHaveBeenLastCalledWith("p1-b1");
  expect(block.hasAttribute("data-hovered")).toBe(true);
  await act(async () =>
    block.dispatchEvent(
      new MouseEvent("pointerout", { bubbles: true, relatedTarget: host }),
    ),
  );
  expect(block.hasAttribute("data-hovered")).toBe(true);
  await waitHold();
  expect(adapter.hoverBlock).toHaveBeenLastCalledWith(null);
  expect(block.hasAttribute("data-hovered")).toBe(false);
  expect(adapter.focusSentences).not.toHaveBeenCalled();
  expect(adapter.clearSelection).not.toHaveBeenCalled();
  await act(async () =>
    block.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  await click("原文");
  expect(adapter.hoverBlock).toHaveBeenLastCalledWith(null);
});

it("keeps the translation toolbar while the pointer moves onto it", async () => {
  await click("对照");
  const block = host.querySelector<HTMLElement>(
    '[data-translation-block="p1-b1"]',
  )!;
  await act(async () =>
    block.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  const toolbar = block.querySelector<HTMLElement>(".block-actions")!;
  expect(toolbar).not.toBeNull();
  // The toolbar renders in its own React root, so React reports this move as
  // leaving the paragraph and the pane.
  await act(async () =>
    block.dispatchEvent(
      new MouseEvent("pointerout", { bubbles: true, relatedTarget: toolbar }),
    ),
  );
  expect(block.hasAttribute("data-hovered")).toBe(true);
  expect(toolbar.isConnected).toBe(true);
  const pane = block.closest<HTMLElement>(".translation-document")!;
  const leaveToolbar = () =>
    act(async () =>
      toolbar.dispatchEvent(
        new MouseEvent("pointerout", { bubbles: true, relatedTarget: pane }),
      ),
    );
  // Crossing a gap and coming back within the hold keeps the toolbar.
  await leaveToolbar();
  expect(toolbar.isConnected).toBe(true);
  await act(async () =>
    toolbar.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  await waitHold();
  expect(toolbar.isConnected).toBe(true);
  await leaveToolbar();
  await waitHold();
  expect(block.hasAttribute("data-hovered")).toBe(false);
  expect(toolbar.isConnected).toBe(false);
});

const waitHold = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, blockActionsHold)));

it("supports explicit block focus in source and parallel modes", async () => {
  expect(adapter.focusBlock).not.toHaveBeenCalled();
  await act(async () =>
    fixture.events!.blockFocus?.({
      id: "p1-b1",
      page: 1,
      bounds: { x: 0, y: 0 },
    } as PDFBlock),
  );
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "source");
  await click("对照");
  await act(async () =>
    fixture.events!.blockFocus?.({
      id: "p1-b1",
      page: 1,
      bounds: { x: 0, y: 0 },
    } as PDFBlock),
  );
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
});

it("ignores paragraph clicks when click focus is off", async () => {
  await renderView({ ...defaultTheme, blockFocus: false });
  vi.mocked(adapter.focusBlock!).mockClear();
  await act(async () =>
    fixture.events!.blockFocus?.({
      id: "p1-b1",
      page: 1,
      bounds: { x: 0, y: 0 },
    } as PDFBlock),
  );
  expect(adapter.focusBlock).not.toHaveBeenCalled();
});

it("focuses the paragraph containing a saved annotation like clicking it", async () => {
  await renderView(defaultTheme, [
    {
      id: "p1-b2",
      page: 1,
      label: "text",
      text: "Lower paragraph.",
      bounds: { x: 0.1, y: 0.55, width: 0.3, height: 0.2 },
    },
  ]);
  // Source selections store only rects; the page origin must not win.
  await act(async () =>
    fixture.ready!.focusLocation?.({
      type: "pdf",
      page: 1,
      quote: "Lower",
      rects: [{ x: 0.12, y: 0.6, width: 0.1, height: 0.02 }],
    }),
  );
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b2", "source");
  await click("对照");
  await act(async () =>
    fixture.ready!.focusLocation?.({
      type: "pdf",
      page: 1,
      translation: {
        blockId: "p1-b1",
        sourceHash: "hash",
        sentenceIndexes: [1],
        start: 0,
        end: 3,
      },
    }),
  );
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
});

it("applies the scroll preference on open and keeps toolbar overrides local", async () => {
  const off = { ...defaultTheme, pdfSyncScrollByDefault: false };
  await renderView(off);
  await click("对照");
  await click("关闭同步滚动");
  await act(async () => root.render(null));
  await renderView(off);
  await click("对照");
  await click("开启同步滚动");
  await renderView({ ...off, blockFocus: false });
  expect(host.querySelector('[aria-label="关闭同步滚动"]')).not.toBeNull();
  await act(async () => root.render(null));
  await renderView(off);
  await click("对照");
  expect(host.querySelector('[aria-label="开启同步滚动"]')).not.toBeNull();
});

it("can disable automatic original centering while reading the translation", async () => {
  await click("对照");
  vi.mocked(adapter.focusBlock!).mockClear();
  const centerButton = host.querySelector<HTMLButtonElement>(
    '[aria-label="关闭同步滚动"]',
  )!;
  expect(centerButton.getAttribute("aria-pressed")).toBe("true");
  await act(async () => centerButton.click());
  expect(
    host
      .querySelector('[aria-label="开启同步滚动"]')
      ?.getAttribute("aria-pressed"),
  ).toBe("false");
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const block = pane.querySelector<HTMLElement>("[data-translation-block]")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  block.getBoundingClientRect = () => new DOMRect(0, 80, 600, 400);
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
  );
  expect(pane.scrollTop).toBe(0);
  expect(host.querySelector("[data-focused]")).toBeNull();
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(adapter.followBlock).not.toHaveBeenCalled();
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('[aria-label="开启同步滚动"]')!
      .click();
  });
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 20 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(adapter.followBlock).toHaveBeenLastCalledWith({
    blockId: "p1-b1",
    fraction: 0.55,
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('[aria-label="关闭同步滚动"]')!
      .click();
  });
  const translatedBlock = host.querySelector<HTMLElement>(
    "[data-translation-block]",
  )!;
  await act(async () => {
    translatedBlock.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
});

function translationGeometry(height = 200) {
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const block = pane.querySelector<HTMLElement>("[data-translation-block]")!;
  Object.defineProperties(pane, {
    clientWidth: { value: 600, configurable: true },
    clientHeight: { value: 600, configurable: true },
    scrollHeight: { value: 2400, configurable: true },
  });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  block.getBoundingClientRect = () =>
    new DOMRect(40, 600 - pane.scrollTop, 520, height);
  return { pane, block };
}
it.each([false, true])(
  "lets either scrollbar lead without wheel input or follower feedback (swapped: %s)",
  async (swapped) => {
    await click("对照");
    if (swapped) await click("交换原文和译文");
    const { pane } = translationGeometry();
    const source = host.querySelector<HTMLElement>(".translation-source")!;
    await act(async () => {
      pane.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      pane.scrollTop = 400;
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise(requestAnimationFrame);
    });
    // Follow while holding the translation thumb, before pointerup.
    expect(adapter.followBlock).toHaveBeenLastCalledWith({
      blockId: "p1-b1",
      fraction: 0.5,
    });
    vi.mocked(adapter.followBlock!).mockClear();
    await act(async () => {
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      source.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      source.dispatchEvent(new Event("scroll"));
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.75 });
      await new Promise(requestAnimationFrame);
      expect(pane.scrollTop).toBe(400);
      source.dispatchEvent(new Event("scroll"));
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.25 });
      expect(pane.scrollTop).toBe(400);
      // At the scroll limit another wheel tick need not move the viewport.
      source.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      source.dispatchEvent(new Event("scrollend"));
    });
    await vi.waitFor(() => expect(pane.scrollTop).toBeCloseTo(350));
    await act(async () => {
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise(requestAnimationFrame);
    });
    expect(adapter.followBlock).not.toHaveBeenCalled();
    await click("关闭同步滚动");
    await act(async () => {
      pane.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      pane.scrollTop = 500;
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise(requestAnimationFrame);
    });
    expect(adapter.followBlock).not.toHaveBeenCalled();
  },
);
it("smoothly centers clicked translation blocks and follows their original without scroll feedback", async () => {
  await click("对照");
  const { pane, block } = translationGeometry();
  vi.useFakeTimers();
  try {
    await act(async () => block.click());
    expect(pane.scrollTop).toBe(0);
    expect(block.hasAttribute("data-focused")).toBe(true);
    expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
    const calls = vi.mocked(adapter.focusBlock!).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(pane.scrollTop).toBeGreaterThan(0);
    expect(pane.scrollTop).toBeLessThan(400);
    await act(async () => {
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(400);
    expect(block.hasAttribute("data-focused")).toBe(false);
    expect(adapter.focusBlock).toHaveBeenCalledTimes(calls);
    expect(adapter.followBlock).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
it("top-aligns tall translation blocks and cancels their motion when the user scrolls", async () => {
  await click("译文");
  const { pane, block } = translationGeometry(800);
  vi.useFakeTimers();
  try {
    await act(async () => block.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(600);
    expect(adapter.followBlock).not.toHaveBeenCalled();
    pane.scrollTop = 0;
    await act(async () => block.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96);
    });
    await act(async () =>
      pane.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: 30 }),
      ),
    );
    pane.scrollTop = 75;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(75);
  } finally {
    vi.useRealTimers();
  }
});
it("does not treat drags, native selections or interactive controls as block navigation", async () => {
  await click("对照");
  const { pane, block } = translationGeometry();
  await act(async () => {
    block.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        clientX: 10,
        clientY: 10,
      }),
    );
    block.dispatchEvent(
      new MouseEvent("pointerup", { bubbles: true, clientX: 40, clientY: 40 }),
    );
    block.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        clientX: 40,
        clientY: 40,
        detail: 1,
      }),
    );
  });
  const button = document.createElement("button");
  block.append(button);
  await act(async () => button.click());
  const range = document.createRange();
  range.selectNodeContents(block.querySelector("p")!);
  window.getSelection()!.addRange(range);
  await act(async () => block.click());
  expect(adapter.followBlock).not.toHaveBeenCalled();
  expect(pane.scrollTop).toBe(0);
});

it("replaces an unfinished click with an image focus and does not re-highlight on scroll", async () => {
  await renderView(defaultTheme, [
    {
      id: "p1-image",
      page: 1,
      label: "chart",
      text: "",
      image: "figure.png",
      bounds: { x: 0.55, y: 0.4, width: 0.3, height: 0.2 },
    },
  ]);
  await click("对照");
  const { pane, block } = translationGeometry();
  const image = pane.querySelector<HTMLElement>(
    '[data-translation-block="p1-image"]',
  )!;
  image.getBoundingClientRect = () =>
    new DOMRect(40, 1000 - pane.scrollTop, 520, 200);
  vi.useFakeTimers();
  try {
    await act(async () => block.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96);
    });
    const before = pane.scrollTop;
    await act(async () => image.querySelector("img")!.click());
    expect(pane.scrollTop).toBe(before);
    expect(block.hasAttribute("data-focused")).toBe(false);
    expect(image.hasAttribute("data-focused")).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(800);
    expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-image", "parallel");
    await act(async () => {
      host
        .querySelector(".translation-source")!
        .dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 1 }));
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 });
    });
    expect(block.hasAttribute("data-focused")).toBe(false);
    expect(image.hasAttribute("data-focused")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it("does not focus during manual scrolling and cancels keyboard focus when the pane closes", async () => {
  await click("译文");
  const { pane, block } = translationGeometry();
  vi.useFakeTimers();
  try {
    await act(async () => {
      pane.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: 30 }),
      );
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(block.hasAttribute("data-focused")).toBe(false);
    await act(async () =>
      block.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96);
    });
    expect(pane.scrollTop).toBeGreaterThan(0);
    const top = pane.scrollTop;
    await click("原文");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(pane.scrollTop).toBe(top);
    expect(host.querySelector(".translation-document")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("centers both panels from a source click and recalculates a focused translation after resizing", async () => {
  await click("对照");
  const { pane, block } = translationGeometry(800);
  let width = 600,
    height = 600,
    blockHeight = 800;
  Object.defineProperties(pane, {
    clientWidth: { get: () => width, configurable: true },
    clientHeight: { get: () => height, configurable: true },
    scrollWidth: { value: 1600, configurable: true },
  });
  pane.getBoundingClientRect = () => new DOMRect(50, 20, width, height);
  block.getBoundingClientRect = () =>
    new DOMRect(150 - pane.scrollLeft, 620 - pane.scrollTop, 400, blockHeight);
  const sourceBlock = {
    id: "p1-b1",
    page: 1,
    bounds: { x: 0.1, y: 0.2, width: 0.4, height: 0.1 },
  } as PDFBlock;
  vi.useFakeTimers();
  try {
    await act(async () => fixture.events!.blockFocus?.(sourceBlock));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(600); // tall translation top, independent of short original
    expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
    await act(async () => {
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 });
      pane.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(pane.scrollTop).toBe(600); // late programmatic events cannot recenter it
    width = 400;
    height = 500;
    blockHeight = 200;
    await act(async () => block.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(450);
    expect(pane.scrollLeft).toBe(100);
    expect(adapter.focusBlock).toHaveBeenCalledTimes(2);
    expect(adapter.followBlock).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])(
  "restores the reading anchor after the translation pane expands without passage focus (reduced motion: %s)",
  async (reduced) => {
    useReaderStore.getState().setTheme({ reducedMotion: reduced });
    await renderView(defaultTheme, [
      {
        id: "p1-b2",
        page: 1,
        label: "text",
        text: "Middle paragraph.",
        bounds: { x: 0.1, y: 0.55, width: 0.3, height: 0.1 },
      },
    ]);
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b2", fraction: 0.5 }),
    );
    // The resizable pane starts collapsed. Text wraps until its new width commits.
    let expanded = false,
      top = 0;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("translation-document"))
          return new DOMRect(600, 0, expanded ? 600 : 0, 600);
        if (this.dataset.translationBlock)
          return new DOMRect(
            640,
            (this.dataset.translationBlock === "p1-b2"
              ? expanded
                ? 1000
                : 6000
              : 300) - top,
            expanded ? 520 : 1,
            expanded ? 200 : 5700,
          );
        return originalRect.call(this);
      });
    const height = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(() => (expanded ? 600 : 0));
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(() => (expanded ? 2400 : 12000));
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollTop", "get")
      .mockImplementation(() => top);
    const setScroll = vi
      .spyOn(HTMLElement.prototype, "scrollTop", "set")
      .mockImplementation((value) => {
        top = Math.max(0, Math.min(value, expanded ? 1800 : 11400));
      });
    vi.useFakeTimers();
    try {
      await click("对照");
      expanded = true;
      await act(async () =>
        fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0 }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(adapter.focusBlock).not.toHaveBeenCalled();
      expect(top).toBe(800);
      expect(adapter.followBlock).toHaveBeenCalledWith({
        blockId: "p1-b2",
        fraction: 0.5,
      });
    } finally {
      vi.useRealTimers();
      for (const spy of [rect, height, width, scrollHeight, scroll, setScroll])
        spy.mockRestore();
    }
  },
);

it.each(["mode", "wheel"])(
  "cancels stale mode fitting on fresh %s input",
  async (action) => {
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
    );
    vi.useFakeTimers();
    try {
      await click("对照");
      expect(adapter.focusBlock).not.toHaveBeenCalled();
      if (action === "mode") await click("原文");
      else
        await act(async () =>
          host
            .querySelector(".translation-source")!
            .dispatchEvent(
              new WheelEvent("wheel", { bubbles: true, deltaY: 50 }),
            ),
        );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(adapter.focusBlock).not.toHaveBeenCalled();
      expect(adapter.setTheme).toHaveBeenCalledTimes(action === "mode" ? 1 : 0);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("disables source following and smoothly resynchronizes from the source when enabled", async () => {
  await click("对照");
  const { pane } = translationGeometry();
  await click("关闭同步滚动");
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
  );
  expect(pane.scrollTop).toBe(0);
  vi.useFakeTimers();
  try {
    await click("开启同步滚动");
    expect(pane.scrollTop).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96);
    });
    expect(pane.scrollTop).toBeGreaterThan(0);
    expect(pane.scrollTop).toBeLessThan(400);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(pane.scrollTop).toBe(400);
  } finally {
    vi.useRealTimers();
  }
});

it("disables translation following and resynchronizes from the last manually scrolled translation", async () => {
  await click("对照");
  const { pane } = translationGeometry();
  await click("关闭同步滚动");
  vi.mocked(adapter.followBlock!).mockClear();
  vi.useFakeTimers();
  try {
    await act(async () => {
      pane.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: 100 }),
      );
      pane.scrollTop = 400;
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(adapter.followBlock).not.toHaveBeenCalled();
    await click("开启同步滚动");
    expect(adapter.followBlock).toHaveBeenLastCalledWith({
      blockId: "p1-b1",
      fraction: 0.5,
    });
    expect(pane.scrollTop).toBe(400);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["原文", "对照"])(
  "keeps annotation and search focus available with sync disabled in %s",
  async (mode) => {
    if (mode === "对照") await click(mode);
    await click("关闭同步滚动");
    vi.mocked(adapter.focusBlock!).mockClear();
    await act(async () => {
      await fixture.ready!.focusLocation?.({
        type: "pdf",
        page: 1,
        x: 0.1,
        y: 0.2,
      });
    });
    expect(adapter.focusBlock).toHaveBeenLastCalledWith(
      "p1-b1",
      mode === "原文" ? "source" : "parallel",
    );
    expect(
      host
        .querySelector('[aria-label="开启同步滚动"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
  },
);

it("focuses the image from a translated figure reference even with sync disabled", async () => {
  fixture.translations[0].sentences[0].target = "如图三";
  await renderView(defaultTheme, [
    {
      id: "figure-3",
      page: 2,
      label: "image",
      text: "",
      caption: "Figure 3. Result",
      image: "figure.png",
      bounds: { x: 0.1, y: 0.1, width: 0.5, height: 0.3 },
    },
  ]);
  await click("对照");
  await click("关闭同步滚动");
  vi.mocked(adapter.focusBlock!).mockClear();
  await act(async () =>
    host.querySelector<HTMLAnchorElement>('a[href="#figure"]')!.click(),
  );
  expect(adapter.focusBlock).toHaveBeenCalledExactlyOnceWith(
    "figure-3",
    "parallel",
  );
  expect(adapter.goTo).not.toHaveBeenCalled();
});

it("paints search and annotation jump feedback after focusing the source", async () => {
  const location = {
    type: "pdf" as const,
    page: 1,
    x: 0.1,
    y: 0.2,
    quote: "target",
  };
  vi.mocked(adapter.flashReference!).mockClear();
  await act(async () => {
    await fixture.ready!.focusLocation?.(location);
  });
  expect(adapter.flashReference).toHaveBeenCalledWith(location, "target");
});

it("paints a jump target on an unparsed page after page navigation", async () => {
  const location = { type: "pdf" as const, page: 2, quote: "unparsed target" };
  vi.mocked(adapter.flashReference!).mockClear();
  await act(async () => {
    await fixture.ready!.focusLocation?.(location);
  });
  expect(adapter.goTo).toHaveBeenCalledWith(location);
  expect(adapter.flashReference).toHaveBeenCalledWith(
    location,
    "unparsed target",
  );
});

it.each(["left", "right"] as const)(
  "lets the PDF viewport adapt to %s sidebar changes without imposing a new block zoom",
  async (closed) => {
    await click("对照");
    vi.mocked(adapter.focusBlock!).mockClear();
    vi.mocked(adapter.goTo).mockClear();
    await renderView(defaultTheme, [], [], {
      left: closed !== "left",
      right: closed !== "right",
    });
    await renderView();
    expect(adapter.focusBlock).not.toHaveBeenCalled();
    expect(adapter.goTo).not.toHaveBeenCalled();
  },
);

it.each(["left", "right"] as const)(
  "keeps an unparsed page in place when the %s sidebar closes",
  async (closed) => {
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
    );
    const source = document.createElement("div");
    source.className = "pdf-container";
    source.innerHTML =
      '<div class="page" data-page-number="1"></div><div class="page" data-page-number="2"></div>';
    host.querySelector(".translation-source")!.append(source);
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 600, 600),
    );
    vi.spyOn(
      source.firstElementChild!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, -1000, 600, 1000));
    vi.mocked(adapter.focusBlock!).mockClear();
    vi.mocked(adapter.goTo).mockClear();
    vi.useFakeTimers();
    try {
      await renderView(defaultTheme, [], [], {
        left: closed !== "left",
        right: closed !== "right",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(adapter.focusBlock).not.toHaveBeenCalled();
      expect(adapter.goTo).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("strips legacy cross-side links when preparing a mark without losing its position", async () => {
  const location = {
    type: "pdf" as const,
    page: 1,
    rects: [{ x: 0.1, y: 0.25, width: 0.2, height: 0.02 }],
    sentenceLink: { origin: "source" as const, parts: [] },
  };
  const prepared = await fixture.ready!.prepareAnnotation!({
    text: "Second",
    location,
  });
  expect(prepared.location.sentenceLink).toBeUndefined();
  expect(prepared.location).toEqual({
    type: "pdf",
    page: 1,
    rects: location.rects,
  });
  await click("对照");
  await click("关闭同步滚动");
  vi.mocked(adapter.focusBlock!).mockClear();
  await act(async () => fixture.ready!.focusLocation!(prepared.location));
  expect(adapter.focusBlock).toHaveBeenCalledExactlyOnceWith(
    "p1-b1",
    "parallel",
  );
});

async function renderReflowView(
  theme: ReaderTheme = defaultTheme,
  extraBlocks: PDFBlock[] = [],
  searchResults: SearchResult[] = [],
  sidebarsOpen = { left: true, right: true },
  progress?: Document["progress"],
) {
  await renderView(
    theme,
    extraBlocks,
    searchResults,
    sidebarsOpen,
    progress,
    "reflow",
  );
}
it.each(["reflow", "translation"] as const)(
  "restores the visible viewport of a long %s note even when translations arrive late",
  async (mode) => {
    Element.prototype.getAnimations = () => [];
    const bounds = { x: 0.1, y: 0.7, width: 0.8, height: 0.05 };
    await act(async () => root.unmount());
    root = createRoot(host);
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.matches(".translation-document"))
          return new DOMRect(0, 0, 600, 800);
        const pane = this.closest(".translation-document");
        if (
          pane &&
          this.matches(
            '.pdf-footnote-panel > [data-slot="scroll-area-viewport"], .pdf-footnote-text',
          )
        )
          return new DOMRect(
            0,
            1200 -
              pane.scrollTop -
              (this.matches(".pdf-footnote-text")
                ? this.parentElement!.scrollTop
                : 0),
            600,
            this.matches(".pdf-footnote-text") ? 2000 : 240,
          );
        return originalRect.call(this);
      });
    try {
      await renderView(
        defaultTheme,
        [
          { id: "p1-b2", page: 1, label: "text", bounds, text: "Example⁵." },
          { id: "p1-b5", page: 1, label: "footnote", bounds, text: "5 Note." },
        ],
        [],
        undefined,
        {
          type: "pdf",
          page: 1,
          y: 0.7375,
          reflowPosition: { page: 1, blockId: "p1-b5" },
        },
        mode,
      );
      if (mode === "translation") {
        expect(host.querySelector(".pdf-footnote-text")?.textContent).toContain(
          "5 Note.",
        );
        await act(async () =>
          fixture.push!({
            event: "snapshot",
            data: [
              {
                blockId: "p1-b2",
                sourceHash: "hash",
                status: "complete",
                sentences: [{ source: "Example⁵.", target: "示例 5。" }],
              },
            ],
          }),
        );
      }
      await vi.waitFor(() =>
        expect(host.querySelector(".pdf-footnote-text")?.textContent).toContain(
          "5 Note.",
        ),
      );
      await vi.waitFor(() =>
        expect(host.querySelector(".translation-document")?.scrollTop).toBe(
          920,
        ),
      );
      expect(
        host.querySelector(
          '.pdf-footnote-panel > [data-slot="scroll-area-viewport"]',
        )?.scrollTop,
      ).toBeCloseTo(1380);
    } finally {
      rect.mockRestore();
    }
  },
);
it("tracks the visible part of a long note and then the following paragraph", async () => {
  Element.prototype.getAnimations = () => [];
  const bounds = { x: 0.1, y: 0.5, width: 0.8, height: 0.25 };
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderReflowView(defaultTheme, [
    { id: "p1-b2", page: 1, label: "text", bounds, text: "Example⁵." },
    { id: "p1-b3", page: 1, label: "text", bounds, text: "After." },
    { id: "p1-b5", page: 1, label: "footnote", bounds, text: "5 Note." },
  ]);
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const note = pane.querySelector<HTMLElement>(".pdf-footnote-text")!;
  const after = pane.querySelector<HTMLElement>('[data-reflow-block="p1-b3"]')!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  note.parentElement!.getBoundingClientRect = () =>
    new DOMRect(0, 200 - pane.scrollTop, 600, 200);
  note.getBoundingClientRect = () =>
    new DOMRect(0, -200 - pane.scrollTop, 600, 2000);
  after.getBoundingClientRect = () =>
    new DOMRect(0, 420 - pane.scrollTop, 600, 600);
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    pane.scrollTop = 100;
    note.parentElement!.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
  });
  expect(fixture.ready!.getLocation()).toMatchObject({
    reflowPosition: { blockId: "p1-b5" },
    y: 0.5625,
  });
  for (const [scroll, id] of [
    [0, "p1-b5"],
    [420, "p1-b3"],
  ] as const) {
    await act(async () => {
      pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      pane.scrollTop = scroll;
      pane.dispatchEvent(new Event("scroll"));
      await new Promise(requestAnimationFrame);
    });
    expect(fixture.ready!.getLocation()).toMatchObject({
      reflowPosition: { blockId: id },
      y: id === "p1-b5" ? 0.5625 : 0.625,
    });
  }
});
it.each([true, false])(
  "keeps failed note content and its error (has previous translation: %s)",
  async (preserved) => {
    Element.prototype.getAnimations = () => [];
    const bounds = { x: 0.1, y: 0.7, width: 0.8, height: 0.05 };
    await act(async () =>
      fixture.push!({
        event: "snapshot",
        data: [
          {
            blockId: "p1-b2",
            sourceHash: "hash",
            status: "complete",
            sentences: [{ source: "Example⁵.", target: "示例 5。" }],
          },
          {
            blockId: "p1-b5",
            sourceHash: "hash",
            status: "failed",
            error: "重译失败",
            sentences: preserved
              ? [{ source: "5 Note.", target: "5 原有译文。" }]
              : [],
          },
        ],
      }),
    );
    await renderView(defaultTheme, [
      { id: "p1-b2", page: 1, label: "text", bounds, text: "Example⁵." },
      { id: "p1-b5", page: 1, label: "footnote", bounds, text: "5 Note." },
    ]);
    for (const mode of ["译文", "对照", "重排"]) {
      await click(mode);
      const note = host.querySelector(".pdf-footnote-text");
      expect(note?.textContent).toContain(
        preserved ? "5 原有译文。" : "5 Note.",
      );
      expect(note?.querySelector('[role="status"]')?.textContent).toContain(
        "重译失败",
      );
    }
  },
);
it.each(["translation", "reflow"] as const)(
  "keeps the translated search hit at the end of a collapsed long footnote visible in %s",
  async (mode) => {
    Element.prototype.getAnimations = () => [];
    const block = {
      id: "p1-b5",
      page: 1,
      label: "footnote",
      text: "Start. End.",
      bounds: { x: 0.1, y: 0.7, width: 0.8, height: 0.1 },
    };
    await renderView(defaultTheme, [block], [], undefined, undefined, mode);
    await act(async () =>
      fixture.push!({
        event: "snapshot",
        data: [
          {
            blockId: block.id,
            sourceHash: "hash",
            status: "complete",
            sentences: [
              { source: "Start.", target: "开头。" },
              { source: "End.", target: "末句。" },
            ],
          },
        ],
      }),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".pdf-footnote-toggle")!.click(),
    );
    const [hit] = await fixture.ready!.search("末句");
    const original = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.matches(".translation-document"))
          return new DOMRect(0, 0, 600, 800);
        const viewport = this.closest<HTMLElement>(
          '.pdf-footnote-panel > [data-slot="scroll-area-viewport"]',
        );
        if (!viewport) return original.call(this);
        if (viewport === this) return new DOMRect(0, 280, 600, 240);
        const last = this.matches('[data-sentence="1"]');
        return new DOMRect(
          0,
          280 + (last ? 1960 : 0) - viewport.scrollTop,
          600,
          last ? 40 : 2000,
        );
      });
    try {
      // Let React mount the note before the navigation measures its sentences.
      let focus: Promise<void> | void;
      act(() => {
        focus = fixture.ready!.focusLocation!(hit!.location);
      });
      await act(async () => focus);
      const note = host.querySelector<HTMLElement>(".pdf-footnote-text")!;
      if (mode === "reflow")
        expect(note.querySelector('[data-source-sentence="1"]')).not.toBeNull();
      const viewport = note.parentElement!.getBoundingClientRect();
      const last = note
        .querySelector('[data-sentence="1"]')!
        .getBoundingClientRect();
      expect(last.top).toBeGreaterThanOrEqual(viewport.top);
      expect(last.bottom).toBeLessThanOrEqual(viewport.bottom);
    } finally {
      rect.mockRestore();
    }
  },
);
it.each(["translation", "parallel", "reflow"] as const)(
  "keeps cross-page prose and shared sentences visible while folding only note sentences in %s",
  async (mode) => {
    Element.prototype.getAnimations = () => [];
    const blocks = ["Body.", "Note. Shared", "ending.", "Other."].map(
      (text, i) => ({
        id: "block-" + i,
        page: i + 1,
        text,
        label: i % 2 ? "vision_footnote" : "text",
        bounds: { x: 0.1, y: 0.6, width: 0.8, height: 0.1 },
      }),
    );
    const group = {
      generation: "saved",
      members: blocks.slice(0, 3).map((b) => b.id),
    };
    const part = (i: number, start = 0, end = blocks[i]!.text.length) => ({
      blockId: blocks[i]!.id,
      sourceHash: "hash",
      page: i + 1,
      start,
      end,
      text: blocks[i]!.text.slice(start, end),
    });
    const sentences = [
      { source: "Body.", target: "正文开头。", parts: [part(0)] },
      { source: "Note.", target: "独立脚注。", parts: [part(1, 0, 5)] },
      {
        source: "Shared ending.",
        target: "跨页共享句。",
        parts: [part(1, 6), part(2)],
      },
    ];
    const data = group.members.map((blockId, i) => ({
      blockId,
      group,
      sourceHash: "hash",
      status: "complete" as const,
      sentences: i ? [] : sentences,
    }));
    await renderView(defaultTheme, blocks, [], undefined, undefined, mode);
    await act(async () => fixture.push!({ event: "snapshot", data }));
    const check = (open: boolean) => {
      const row = host.querySelector(
        mode === "reflow"
          ? '[data-reflow-block="block-0"]'
          : '[data-translation-block="block-0"]',
      )!;
      expect(
        Array.from(
          row.querySelectorAll("[data-sentence]:not([hidden] *)"),
          (el) => el.textContent,
        ),
      ).toEqual(
        open
          ? ["正文开头。", "独立脚注。", "跨页共享句。"]
          : ["正文开头。", "跨页共享句。"],
      );
      expect(row.querySelector('[data-sentence="2"]')?.textContent).toBe(
        "跨页共享句。",
      );
      if (mode === "reflow")
        expect(
          Array.from(
            row.querySelectorAll("[data-source-sentence]:not([hidden] *)"),
            (el) => el.textContent.trim(),
          ),
        ).toEqual(
          open
            ? ["Body.", "Note.", "Shared ending."]
            : ["Body.", "Shared ending."],
        );
      for (const index of [1, 2]) {
        const quote = sentences[index]!.target;
        const start = sentences
          .slice(0, index)
          .map((s) => s.target)
          .join("").length;
        const mark: Annotation = {
          id: "a",
          documentId: "doc",
          kind: "highlight",
          color: "#ff0",
          note: "",
          createdAt: "",
          quote,
          location: {
            type: "pdf",
            page: 2,
            translation: {
              blockId: "block-0",
              sourceHash: "hash",
              start,
              end: start + quote.length,
              sentenceIndexes: [index],
            },
          },
        };
        const [target] = translatedAnnotationRanges(host, [mark], data);
        expect(target?.range.toString()).toBe(quote);
        expect(
          !!target?.range.startContainer.parentElement?.closest("[hidden]"),
        ).toBe(!open && index === 1);
        if (mode === "reflow") {
          const b = blocks[index]!;
          const source = index === 1 ? "Note." : "ending.";
          const ranges = pdfSourceMarkRanges(
            host,
            {
              ...mark,
              location: {
                type: "pdf",
                page: b.page,
                sourceAnchors: [
                  { blockId: b.id, page: b.page, bounds: b.bounds, source },
                ],
              },
            },
            blocks,
            adapter,
            data,
          );
          expect(ranges.map((r) => r.toString()).join("")).toBe(source);
          expect(
            !!ranges[0]?.startContainer.parentElement?.closest("[hidden]"),
          ).toBe(!open && index === 1);
        }
      }
    };
    const toggle = () =>
      host.querySelector<HTMLButtonElement>(
        '[data-footnote="block-1"] .pdf-footnote-toggle',
      )!;
    check(true);
    await act(async () => toggle().click());
    check(false);
    await act(async () => toggle().click());
    check(true);
    await click("收起全部脚注");
    check(false);
    const [hit] = await fixture.ready!.search("独立脚注");
    await act(async () => fixture.ready!.focusLocation!(hit!.location));
    check(true);
    expect(
      host.querySelector('[data-footnote="block-3"] .pdf-footnote-panel'),
    ).toBeNull();
    await act(async () => toggle().click());
    await act(async () => fixture.ready!.jumpToAnnotation!(hit!.location));
    check(true);
    await act(async () => toggle().click());
    const [sourceHit] = await fixture.ready!.search("Note.");
    await act(async () => fixture.ready!.focusLocation!(sourceHit!.location));
    check(true);
    await act(async () => toggle().click());
    await click("展开全部脚注");
    check(true);
  },
);

it("keeps unmatched notes in order and reveals only the requested block", async () => {
  Element.prototype.getAnimations = () => [];
  const bounds = { x: 0.1, y: 0.7, width: 0.8, height: 0.05 };
  const blocks = [
    "† First. ‡ Second.",
    "Next paragraph",
    "Unnumbered.",
    "5 One.",
    "5 Another.",
  ].map((text, i) => ({
    id: `p1-b${i + 2}`,
    page: 1,
    bounds,
    text,
    label: i === 1 ? "text" : i === 0 ? "vision_footnote" : "footnote",
  }));
  await renderView(defaultTheme, blocks);
  await click("重排");
  const toggles = () =>
    Array.from(
      host.querySelectorAll<HTMLButtonElement>(".pdf-footnote-toggle"),
    );
  expect(
    Array.from(host.querySelectorAll("[data-reflow-block]"), (e) =>
      e.getAttribute("data-reflow-block"),
    ).slice(-5),
  ).toEqual(blocks.map((b) => b.id));
  expect(toggles()).toHaveLength(4);
  expect(host.querySelector(".pdf-footnote-ref")).toBeNull();
  const first = toggles()[0]!;
  await act(async () => first.click());
  expect(first.textContent).toBe("† First. ‡ Second.");
  expect(host.querySelectorAll(".pdf-footnote-text")).toHaveLength(3);
  await act(async () => first.click());
  expect(host.querySelectorAll(".pdf-footnote-text")).toHaveLength(4);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="收起全部脚注"]')!
      .click(),
  );
  await act(async () =>
    fixture.ready!.jumpToAnnotation!({
      type: "pdf",
      page: 1,
      reflowPosition: { page: 1, blockId: "p1-b4" },
    }),
  );
  expect(host.querySelector(".pdf-footnote-text")?.textContent).toContain(
    "Unnumbered.",
  );
  expect(host.querySelectorAll(".pdf-footnote-text")).toHaveLength(1);
  const [hit] = await fixture.ready!.search("Another");
  await act(async () => fixture.ready!.focusLocation!(hit!.location));
  expect(
    Array.from(
      host.querySelectorAll(".pdf-footnote-text"),
      (el) => el.textContent,
    ),
  ).toEqual(["Unnumbered.", "5 Another."]);
});

it("folds individual notes under shared markers with keyboard and toolbar controls", async () => {
  Element.prototype.getAnimations = () => [];
  const bounds = { x: 0.1, y: 0.7, width: 0.8, height: 0.05 };
  const blocks = [
    {
      id: "p1-b2",
      page: 1,
      label: "text",
      bounds,
      text: "Example 5,6. More 7.",
      mathText: "Example^{5,6}. More^{7}.",
    },
    ...[5, 6, 7, 8].map((n) => ({
      id: `p1-b${n}`,
      page: 1,
      label: n === 6 ? "vision_footnote" : "footnote",
      bounds,
      text: `${n} Note ${n} [12].`,
    })),
  ];
  await act(async () =>
    fixture.push!({
      event: "snapshot",
      data: blocks.map((block, i) => ({
        blockId: block.id,
        sourceHash: "hash",
        status: "complete",
        sentences: i
          ? [
              {
                source: block.text,
                target: i === 4 ? "译文开头 $x_i$。" : `注释${block.id}`,
              },
            ]
          : [
              { source: "Example 5,6.", target: "示例 5,6。" },
              { source: "More 7.", target: "更多 7。" },
            ],
      })),
    }),
  );
  await renderView(defaultTheme, blocks);
  expect(host.querySelector("[data-footnote]")).toBeNull();
  for (const mode of ["译文", "对照", "重排"]) {
    await click(mode);
    const press = async (name: string) =>
      act(async () =>
        host
          .querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!
          .click(),
      );
    const buttons = () =>
      Array.from(host.querySelectorAll('[aria-label="脚注 5,6"]'), (b) =>
        b.getAttribute("aria-expanded"),
      );
    if (mode !== "译文") {
      // The previous mode ended on the manually collapsed second note.
      expect(host.querySelector(".pdf-footnote-panel")).toBeNull();
      await press("展开全部脚注");
    }
    expect(buttons()).toEqual(mode === "重排" ? ["true", "true"] : ["true"]);
    expect(host.querySelectorAll(".pdf-footnote-panel")).toHaveLength(4);
    const toggle = (id: string) =>
      host.querySelector<HTMLButtonElement>(
        `.pdf-footnote[data-footnote="${id}"] .pdf-footnote-toggle`,
      )!;
    await act(async () => {
      toggle("p1-b7").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(host.querySelector('[data-translation-block="p1-b7"]')).toBeNull();
    await press("脚注 5,6");
    expect(buttons()).toEqual(mode === "重排" ? ["false", "false"] : ["false"]);
    expect(host.querySelector('[data-translation-block="p1-b5"]')).toBeNull();
    expect(toggle("p1-b8").getAttribute("aria-expanded")).toBe("true");
    await press("脚注 5,6");
    expect(host.querySelectorAll(".pdf-footnote-panel")).toHaveLength(3);
    await act(async () => toggle("p1-b5").click());
    expect(toggle("p1-b5").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("p1-b6").getAttribute("aria-expanded")).toBe("true");
    expect(buttons().every((value) => value === "false")).toBe(true);
    await press("脚注 5,6");
    const panel = toggle("p1-b6").parentElement!;
    const noteRows = host.querySelectorAll<HTMLElement>(".pdf-footnote-text");
    await act(async () =>
      noteRows[1]!.dispatchEvent(
        new MouseEvent("pointerover", { bubbles: true }),
      ),
    );
    expect(panel.querySelector('[aria-label="重新翻译此段"]')).not.toBeNull();
    expect(
      panel.querySelector('[data-slot="scroll-area-viewport"] .block-actions'),
    ).toBeNull();
    await act(async () =>
      noteRows[1]!
        .querySelector<HTMLElement>(".pdf-footnote-actions-trigger")!
        .focus(),
    );
    await act(async () =>
      panel
        .querySelector<HTMLButtonElement>('[data-block-action="copy"]')!
        .click(),
    );
    expect(vi.mocked(copyText)).toHaveBeenLastCalledWith(
      expect.stringContaining("注释p1-b6"),
    );
    const sources = host.querySelectorAll(
      ".pdf-footnote-text [data-reflow-source]",
    );
    expect(sources).toHaveLength(mode === "重排" ? 3 : 0);
    if (mode === "重排") {
      expect(sources[0]?.textContent).toBe("5 Note 5 [12].");
      expect(sources[0]?.querySelector("a")?.textContent).toBe("12");
    }
    await press("脚注 7");
    expect(host.querySelectorAll(".pdf-footnote-panel")).toHaveLength(4);
    await press("脚注 5,6");
    expect(
      host.querySelector(".pdf-footnote-panel [data-translation-block]")
        ?.textContent,
    ).toBe("注释p1-b7");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(host.querySelectorAll(".pdf-footnote-panel")).toHaveLength(1);
    expect(toggle("p1-b8").getAttribute("aria-expanded")).toBe("true");
    await press("展开全部脚注");
    expect(host.querySelectorAll(".pdf-footnote-panel")).toHaveLength(4);
    await press("收起全部脚注");
    expect(host.querySelector(".pdf-footnote-panel")).toBeNull();
    expect(toggle("p1-b8").textContent).toBe(
      mode === "重排" ? "8 Note 8 [12]." : "8 译文开头…",
    );
    await act(async () =>
      fixture.ready!.goTo({
        type: "pdf",
        page: 1,
        translation: {
          blockId: "p1-b6",
          sourceHash: "hash",
          sentenceIndexes: [0],
          start: 0,
          end: 2,
        },
      }),
    );
    const note = host.querySelector(
      '[data-translation-block="p1-b6"] [data-sentence]',
    )!;
    expect(note.textContent).toBe("注释p1-b6");
    expect(host.querySelectorAll(".pdf-footnote-panel")).toHaveLength(1);
    const range = document.createRange();
    range.selectNodeContents(note);
    Object.assign(range, {
      getBoundingClientRect: () => new DOMRect(200, 100, 80, 20),
    });
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await act(async () =>
      note.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
    );
    expect(events.selection).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "注释p1-b6" }),
    );
    window.getSelection()!.removeAllRanges();
    const createRange = document.createRange.bind(document);
    const ranges = vi.spyOn(document, "createRange").mockImplementation(() =>
      Object.assign(createRange(), {
        getBoundingClientRect: () => new DOMRect(200, 100, 80, 20),
      }),
    );
    try {
      await act(async () =>
        note.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
      );
      expect(window.getSelection()?.toString()).toBe("注释p1-b6");
    } finally {
      ranges.mockRestore();
      window.getSelection()!.removeAllRanges();
    }
    await act(async () => toggle("p1-b6").click());
  }
});

it("offers exactly four controlled modes with bilingual content only in reflow", async () => {
  const tabs = Array.from(host.querySelectorAll('[role="tab"]'));
  expect(tabs.map((tab) => tab.textContent)).toEqual([
    "原文",
    "对照",
    "重排",
    "译文",
  ]);
  expect(host.querySelector('[data-tour="parallel-mode"]')?.textContent).toBe(
    "对照",
  );
  await click("重排");
  expect(
    host.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
  ).toBe("重排");
  expect(host.querySelector('[data-reflow-source="p1-b1"]')?.textContent).toBe(
    "First sentence. Second sentence.",
  );
  expect(host.querySelector("[data-translation-block]")?.textContent).toBe(
    "第一句。第二句。",
  );
  expect(host.querySelector('[aria-label="交换原文和译文"]')).toBeNull();
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="关闭同步滚动"]')!
      .disabled,
  ).toBe(true);
  expect(host.querySelector(".translation-source")?.hasAttribute("inert")).toBe(
    true,
  );
  await click("对照");
  expect(host.querySelector("[data-reflow-block]")).toBeNull();
  expect(host.querySelector(".translation-source")?.hasAttribute("inert")).toBe(
    false,
  );
  await click("译文");
  expect(host.querySelector("[data-reflow-source]")).toBeNull();
  expect(host.querySelectorAll("[data-sentence]")).toHaveLength(2);
  await click("原文");
  expect(host.querySelector(".translation-document")).toBeNull();
});

it("shows only the parsed source in PDF original mode and retains its anchor across reflow modes", async () => {
  const theme = { ...defaultTheme, sourceReflow: true };
  const later = {
    id: "p2-b1",
    page: 2,
    label: "text",
    text: "Another paragraph.",
    bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.3 },
  };
  await renderView(theme, [later]);
  const pane = host.querySelector(".translation-document");
  expect(pane?.getAttribute("aria-label")).toBe("PDF 原文");
  expect(pane?.querySelector("[data-reflow-source]")?.textContent).toBe(
    "First sentence. Second sentence.",
  );
  expect(pane?.querySelector("[data-translation-block]")).toBeNull();
  expect(pane?.textContent).not.toMatch(/第一句|翻译此段/);
  expect(host.querySelector(".translation-source")?.hasAttribute("inert")).toBe(
    true,
  );

  await act(async () =>
    fixture.ready!.goTo({ type: "pdf", page: 2, reflowBlockId: later.id }),
  );
  for (const label of ["重排", "原文"]) {
    await click(label);
    expect(host.querySelector(".translation-document")).toBe(pane);
    expect(pane?.querySelector("[data-translation-block]")?.textContent).toBe(
      label === "重排" ? "第一句。第二句。" : undefined,
    );
    expect(events.location).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, reflowBlockId: later.id }),
      expect.any(Number),
    );
  }
  expect(adapter.setTheme).not.toHaveBeenCalled();
  await renderView(defaultTheme, [later]);
  expect(host.querySelector(".translation-document")).toBeNull();
});

const modeLabels = ["原文", "对照", "重排", "译文"];
it.each(
  modeLabels.flatMap((from) =>
    modeLabels.filter((to) => to !== from).map((to) => [from, to]),
  ),
)(
  "keeps the mounted PDF engine when switching from %s to %s",
  async (from, to) => {
    const source = host.querySelector(".translation-source")!.firstElementChild;
    const facade = fixture.ready;
    await click(from);
    await click(to);
    expect(fixture.mounts).toBe(1);
    expect(host.querySelector(".translation-source")!.firstElementChild).toBe(
      source,
    );
    expect(fixture.ready).toBe(facade);
    expect(adapter.destroy).not.toHaveBeenCalled();
  },
);
it.each(["reflow", "source"] as const)(
  "selects reflowed source text as a PDF source mark in %s",
  async (mode) => {
    if (mode === "reflow") await renderReflowView(defaultTheme);
    else await renderView({ ...defaultTheme, sourceReflow: true });
    const sentence = host.querySelector('[data-source-sentence="1"]')!;
    const range = document.createRange();
    range.selectNodeContents(sentence);
    Object.assign(range, {
      getBoundingClientRect: () => new DOMRect(0, 0, 100, 20),
    });
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await act(async () =>
      sentence.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
    );
    expect(events.selection).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: "Second sentence.",
        location: {
          type: "pdf",
          page: 1,
          quote: "Second sentence.",
          sourceAnchors: [
            expect.objectContaining({
              blockId: "p1-b1",
              source: "Second sentence.",
            }),
          ],
        },
      }),
    );
    expect(fixture.ready!.getSelection()?.location).not.toHaveProperty(
      "translation",
    );
  },
);
it("keeps both sides of a selection spanning reflowed paragraphs", async () => {
  const second: PDFBlock = {
    id: "p1-b2",
    page: 1,
    label: "text",
    text: "Third sentence.",
    bounds: { x: 0.1, y: 0.6, width: 0.3, height: 0.2 },
  };
  fixture.translations.push({
    blockId: second.id,
    sourceHash: "hash2",
    status: "complete",
    sentences: [{ source: second.text, target: "第三句。" }],
  });
  await renderReflowView(defaultTheme, [second]);
  const first = host.querySelector(
    '[data-reflow-source="p1-b1"] [data-source-sentence="0"]',
  )!;
  const last = host.querySelector(
    '[data-reflow-source="p1-b2"] [data-source-sentence="0"]',
  )!;
  const range = document.createRange();
  range.setStart(first.firstChild!, 0);
  range.setEnd(last.firstChild!, 5);
  Object.assign(range, {
    getBoundingClientRect: () => new DOMRect(0, 0, 100, 100),
  });
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () =>
    last.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
  );
  expect(fixture.ready!.getSelection()?.parts).toMatchObject([
    {
      text: "First sentence. Second sentence.\n\nThird",
      location: { sourceAnchors: [{ blockId: "p1-b1" }, { blockId: "p1-b2" }] },
    },
    {
      text: "第一句。第二句。",
      location: {
        translation: {
          ranges: [{ blockId: "p1-b1", quote: "第一句。第二句。" }],
        },
      },
    },
  ]);
  expect(fixture.ready!.getSelection()?.parts?.[0].location).not.toHaveProperty(
    "translation",
  );
  expect(fixture.ready!.getSelection()?.parts?.[1].location).not.toHaveProperty(
    "sourceAnchors",
  );
  const translated = host.querySelector(
    '[data-translation-block="p1-b1"] [data-sentence="0"]',
  )!;
  range.setStart(translated.firstChild!, 0);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () =>
    last.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
  );
  expect(fixture.ready!.getSelection()?.parts).toMatchObject([
    { text: "Third", location: { sourceAnchors: [{ blockId: "p1-b2" }] } },
    {
      text: "第一句。第二句。",
      location: { translation: { ranges: [{ blockId: "p1-b1" }] } },
    },
  ]);
});
it("offers paragraph actions and focuses reflowed paragraphs unless disabled", async () => {
  const blockAction = vi.fn();
  Object.assign(events, { blockAction });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 300, 40),
  );
  const focus = vi
    .spyOn(EPUBBlockOverlay.prototype, "focus")
    .mockResolvedValue(true);
  try {
    await renderReflowView({ ...defaultTheme, blockFocus: false });
    const sentence = host.querySelector('[data-source-sentence="0"]')!;
    const press = async () => {
      await act(async () => {
        sentence.dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
        );
        sentence.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    };
    await act(async () =>
      sentence.dispatchEvent(new MouseEvent("pointermove", { bubbles: true })),
    );
    const copy = host.querySelector<HTMLButtonElement>(
      '[data-block-action="copy"]',
    );
    expect(copy?.getAttribute("aria-label")).toBe("复制此段");
    await act(async () => copy!.click());
    // Reflowed paragraphs copy their source and translation together.
    expect(vi.mocked(copyText)).toHaveBeenCalledWith(expect.any(String));
    // The button itself confirms the copy with a green check.
    await vi.waitFor(() =>
      expect(
        host
          .querySelector('[data-block-action="copy"]')
          ?.getAttribute("aria-label"),
      ).toBe("已复制"),
    );
    expect(blockAction).not.toHaveBeenCalled();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[data-block-action="explain"]')!
        .click(),
    );
    expect(blockAction).toHaveBeenCalledWith(
      expect.objectContaining({ id: "p1-b1" }),
      "explain",
    );
    await press();
    expect(focus).not.toHaveBeenCalled();
    await renderReflowView(defaultTheme);
    await press();
    expect(focus).toHaveBeenCalledWith("p1-b1");
  } finally {
    delete (events as { blockAction?: unknown }).blockAction;
  }
});
it("copies the translation and asks with both sides from the translation pane", async () => {
  const blockAction = vi.fn();
  Object.assign(events, { blockAction });
  try {
    await click("对照");
    const paragraph = host.querySelector<HTMLElement>(
      'section[data-translation-block="p1-b1"]',
    )!;
    await act(async () =>
      paragraph.dispatchEvent(new MouseEvent("pointermove", { bubbles: true })),
    );
    const copy = paragraph.querySelector<HTMLButtonElement>(
      '[data-block-action="copy"]',
    );
    expect(copy).toBeTruthy();
    await act(async () => copy!.click());
    expect(vi.mocked(copyText)).toHaveBeenLastCalledWith("第一句。第二句。");
    expect(blockAction).not.toHaveBeenCalled();
    const explain = paragraph.querySelector<HTMLButtonElement>(
      '[data-block-action="explain"]',
    )!;
    // A press on the toolbar must not dismiss it before its click lands.
    await act(async () =>
      explain.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      ),
    );
    expect(explain.isConnected).toBe(true);
    await act(async () => explain.click());
    expect(blockAction).toHaveBeenCalledWith(
      expect.objectContaining({ id: "p1-b1" }),
      "explain",
      {
        text: "第一句。第二句。",
        location: expect.objectContaining({
          type: "pdf",
          page: 1,
          translation: expect.objectContaining({
            blockId: "p1-b1",
            sourceHash: "hash",
            sentenceIndexes: [0, 1],
          }),
        }),
      },
    );
  } finally {
    delete (events as { blockAction?: unknown }).blockAction;
  }
});
it("copies a PDF paragraph with the formulas its translation restored", async () => {
  const blockAction = vi.fn();
  Object.assign(events, { blockAction });
  try {
    await act(async () =>
      fixture.push!({
        event: "snapshot",
        data: [
          {
            blockId: "p1-b1",
            sourceHash: "hash",
            status: "complete",
            sentences: [
              {
                source: "First $x_1$.",
                anchor: "First sentence.",
                target: "第一 $x_1$。",
              },
              { source: "Second sentence.", target: "第二句。" },
            ],
          },
        ],
      } as never),
    );
    vi.mocked(copyText).mockClear();
    await act(async () =>
      fixture.events!.blockAction?.(
        {
          id: "p1-b1",
          page: 1,
          label: "text",
          text: "First sentence. Second sentence.",
          bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.3 },
        },
        "copy",
      ),
    );
    expect(vi.mocked(copyText)).toHaveBeenCalledWith(
      "First $x_1$. Second sentence.",
    );
    expect(blockAction).not.toHaveBeenCalled();
  } finally {
    delete (events as { blockAction?: unknown }).blockAction;
  }
});
it("does not move reflow text when the hidden PDF reports a position", async () => {
  await renderReflowView(defaultTheme);
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const block = pane.querySelector<HTMLElement>('[data-reflow-block="p1-b1"]')!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  block.getBoundingClientRect = () =>
    new DOMRect(0, 1500 - pane.scrollTop, 600, 200);
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0 }),
  );
  expect(pane.scrollTop).toBe(0);
});

it("marks a followed chat reference in reflowed text instead of the hidden PDF", async () => {
  await renderReflowView(defaultTheme);
  const highlights = new Map<string, { ranges: Range[] }>();
  vi.stubGlobal("CSS", { escape: (value: string) => value, highlights });
  vi.stubGlobal(
    "Highlight",
    class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    },
  );
  vi.mocked(adapter.flashReference!).mockClear();
  vi.useFakeTimers();
  try {
    fixture.ready!.flashReference!(
      { type: "pdf", page: 1, x: 0.2, y: 0.35, quote: "Second  sentence." },
      "",
    );
    expect(adapter.flashReference).not.toHaveBeenCalled();
    const [range] = highlights.get("neoread-reference-flash")!.ranges;
    expect(range.toString()).toBe("Second sentence.");
    expect(
      range.startContainer.parentElement?.closest(
        '[data-reflow-source="p1-b1"]',
      ),
    ).not.toBeNull();
    vi.advanceTimersByTime(3000);
    expect(highlights.has("neoread-reference-flash")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("restores the saved reflow paragraph after that paragraph arrives", async () => {
  const progress = {
    type: "pdf" as const,
    page: 2,
    reflowPosition: { page: 2, blockId: "p2-b1" },
  };
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderReflowView(defaultTheme, [], [], undefined, progress);
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.dataset.reflowBlock === "p2-b1"
        ? new DOMRect(0, 1500 - pane.scrollTop, 600, 200)
        : new DOMRect(0, 0, 600, 600);
    });
  try {
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0 }),
    );
    expect(pane.scrollTop).toBe(0);
    await renderReflowView(
      defaultTheme,
      [
        {
          id: "p2-b1",
          page: 2,
          label: "text",
          text: "Later paragraph",
          bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
        },
      ],
      [],
      undefined,
      progress,
    );
    expect(pane.scrollTop).toBeCloseTo(1300);
  } finally {
    rect.mockRestore();
  }
});

it("follows the visible sentence on the continuation page when scrolling a joined translation", async () => {
  const later = {
    id: "p2-b1",
    page: 2,
    label: "text",
    text: "Second sentence.",
    bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.3 },
  };
  const group = { generation: "joined", members: ["p1-b1", later.id] };
  const owner = fixture.translations[0];
  await renderView(defaultTheme, [later]);
  await click("对照");
  await act(async () =>
    fixture.push!({
      event: "snapshot",
      data: [
        {
          ...owner,
          group,
          sentences: owner.sentences.map((s, i) => ({
            ...s,
            parts: [
              {
                blockId: group.members[i],
                page: i + 1,
                sourceHash: "hash",
                text: s.source,
                start: 0,
                end: s.source.length,
              },
            ],
          })),
        },
        {
          blockId: later.id,
          sourceHash: "hash",
          status: "complete",
          group,
          sentences: [],
        },
      ],
    }),
  );
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  pane.querySelector<HTMLElement>(
    '[data-translation-block="p1-b1"]',
  )!.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  pane.querySelectorAll<HTMLElement>("[data-sentence]").forEach((node, i) => {
    node.getBoundingClientRect = () => new DOMRect(0, i * 200, 600, 200);
  });
  events.location.mockClear();
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(adapter.followBlock).toHaveBeenLastCalledWith({
    blockId: later.id,
    fraction: 0.5,
  });
  expect(events.location).toHaveBeenCalledWith(
    expect.objectContaining({
      page: 2,
      reflowPosition: { page: 2, blockId: later.id },
    }),
    expect.any(Number),
  );
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 760);
  const last = pane.querySelector<HTMLElement>('[data-sentence="1"]')!;
  last.getBoundingClientRect = () => new DOMRect(0, 200, 600, 165);
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 80 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(adapter.followBlock).toHaveBeenLastCalledWith({
    blockId: later.id,
    fraction: 1,
  });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  const source = host.querySelector<HTMLElement>(".translation-source")!;
  pane.scrollTop = 400;
  await act(async () => {
    source.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    source.dispatchEvent(new Event("scroll"));
    fixture.events!.readingAnchor?.({ blockId: later.id, fraction: 0 });
    source.dispatchEvent(new Event("scrollend"));
  });
  // Align the second sentence's top with the viewport center.
  await vi.waitFor(() => expect(pane.scrollTop).toBeCloseTo(300));
});
it("saves the visible reflow paragraph when the reader scrolls", async () => {
  await renderReflowView(defaultTheme);
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const block = pane.querySelector<HTMLElement>('[data-reflow-block="p1-b1"]')!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  block.getBoundingClientRect = () => new DOMRect(0, 80, 600, 400);
  events.location.mockClear();
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(events.location).toHaveBeenCalledWith(
    expect.objectContaining({ type: "pdf", page: 1, reflowBlockId: "p1-b1" }),
    expect.any(Number),
  );
});

it("returns to the latest reflow paragraph after switching modes or tabs", async () => {
  const later = {
    id: "p1-b2",
    page: 1,
    label: "text",
    text: "Later",
    bounds: { x: 0.1, y: 0.7, width: 0.3, height: 0.1 },
  };
  const progress = {
    type: "pdf" as const,
    page: 1,
    reflowPosition: { page: 1, blockId: "p1-b1" },
  };
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderReflowView(defaultTheme, [later], [], undefined, progress);
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  const node = pane.querySelector<HTMLElement>('[data-reflow-block="p1-b2"]')!;
  node.getBoundingClientRect = () =>
    new DOMRect(0, 1200 - pane.scrollTop, 600, 200);
  vi.mocked(adapter.goTo).mockClear();
  await act(async () =>
    fixture.ready!.goTo({ type: "pdf", page: 1, reflowBlockId: "p1-b2" }),
  );
  expect(pane.scrollTop).toBe(900);
  expect(adapter.goTo).not.toHaveBeenCalled();
  await renderView(defaultTheme, [later], [], undefined, progress);
  await click("原文");
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("translation-document"))
        return new DOMRect(0, 0, 600, 600);
      if (this.dataset.reflowBlock === "p1-b2")
        return new DOMRect(
          0,
          1200 -
            (this.closest<HTMLElement>(".translation-document")?.scrollTop ??
              0),
          600,
          200,
        );
      return new DOMRect(0, 0, 600, 200);
    });
  try {
    await renderReflowView(defaultTheme, [later], [], undefined, progress);
    const restored = host.querySelector<HTMLElement>(".translation-document")!;
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    expect(restored.scrollTop).toBe(1000);
  } finally {
    rect.mockRestore();
  }
  expect(events.location).toHaveBeenCalledWith(
    expect.objectContaining({ reflowBlockId: "p1-b2" }),
    expect.any(Number),
  );
});

it.each(["原文", "对照", "译文"])(
  "centers the latest reflow paragraph in %s even with continuous sync disabled",
  async (destination) => {
    const later = {
      id: "p1-b2",
      page: 1,
      label: "text",
      text: "Later",
      bounds: { x: 0.1, y: 0.7, width: 0.3, height: 0.1 },
    };
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("translation-document"))
          return new DOMRect(0, 0, 600, 600);
        const id = this.dataset.reflowBlock ?? this.dataset.translationBlock;
        if (id)
          return new DOMRect(
            0,
            (id === "p1-b1" ? 700 : 1500) -
              (this.closest<HTMLElement>(".translation-document")?.scrollTop ??
                0),
            600,
            200,
          );
        return new DOMRect(0, 0, 600, 200);
      });
    try {
      await renderView(defaultTheme, [later]);
      await click("关闭同步滚动");
      await act(async () =>
        fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.2 }),
      );
      await click("重排");
      await act(async () =>
        fixture.ready!.goTo({ type: "pdf", page: 1, reflowBlockId: "p1-b2" }),
      );
      await click(destination);
      if (destination !== "译文")
        expect(adapter.followBlock).toHaveBeenLastCalledWith({
          blockId: "p1-b2",
          fraction: 0.5,
        });
      if (destination !== "原文")
        expect(
          host.querySelector<HTMLElement>(".translation-document")!.scrollTop,
        ).toBe(1300);
      const button = host.querySelector<HTMLButtonElement>(
        '[aria-label="开启同步滚动"]',
      )!;
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-pressed")).toBe("false");
    } finally {
      rect.mockRestore();
    }
  },
);

it("seeds first reflow entry from the current original paragraph and centers it", async () => {
  const later = {
    id: "p4-b1",
    page: 4,
    label: "text",
    text: "Later",
    bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
  };
  await renderView(defaultTheme, [later]);
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: later.id, fraction: 0.5 }),
  );
  await click("重排");
  expect(fixture.ready!.getLocation()).toMatchObject({
    type: "pdf",
    page: 4,
    reflowBlockId: "p4-b1",
  });
  await click("对照");
  expect(adapter.followBlock).toHaveBeenLastCalledWith({
    blockId: "p4-b1",
    fraction: 0.5,
  });
});

it("waits for the current original paragraph on first reflow entry instead of resetting to the first page", async () => {
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p4-b1", fraction: 0.25 }),
  );
  await click("重排");
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.dataset.reflowBlock === "p4-b1")
        return new DOMRect(0, 1500 - pane.scrollTop, 600, 200);
      return new DOMRect(0, 0, 600, 600);
    });
  try {
    await renderView(defaultTheme, [
      {
        id: "p4-b1",
        page: 4,
        label: "text",
        text: "Later paragraph.",
        bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
      },
    ]);
    expect(pane.scrollTop).toBe(1300);
    expect(fixture.ready!.getLocation()).toMatchObject({
      type: "pdf",
      page: 4,
      reflowBlockId: "p4-b1",
    });
  } finally {
    rect.mockRestore();
  }
});

it("cancels stale fitting and scroll reporting during rapid four-mode switches", async () => {
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
  );
  vi.useFakeTimers();
  try {
    await click("对照");
    const pane = host.querySelector<HTMLElement>(".translation-document")!;
    await act(async () =>
      pane.dispatchEvent(new Event("scroll", { bubbles: true })),
    );
    events.location.mockClear();
    await click("重排");
    await click("对照");
    await click("译文");
    await click("原文");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(adapter.setTheme).toHaveBeenCalledTimes(1);
    expect(adapter.followBlock).toHaveBeenCalledExactlyOnceWith({
      blockId: "p1-b1",
      fraction: 0.5,
    });
    expect(events.location).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: 1,
        x: 0.1,
        y: 0.35,
        reflowPosition: { page: 1, blockId: "p1-b1" },
      }),
      expect.any(Number),
    );
    expect(
      host.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
    ).toBe("原文");
    expect(fixture.mounts).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it("captures an outgoing reflow scroll before its animation frame and centers that paragraph in source", async () => {
  const later: PDFBlock = {
    id: "p3-b1",
    page: 3,
    label: "text",
    text: "Latest paragraph.",
    bounds: { x: 0.15, y: 0.4, width: 0.5, height: 0.2 },
  };
  await renderView(defaultTheme, [later]);
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.1 }),
  );
  await click("重排");
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  pane.querySelector<HTMLElement>(
    '[data-reflow-block="p1-b1"]',
  )!.getBoundingClientRect = () => new DOMRect(0, -400, 600, 200);
  pane.querySelector<HTMLElement>(
    '[data-reflow-block="p3-b1"]',
  )!.getBoundingClientRect = () => new DOMRect(0, 250, 600, 200);
  vi.mocked(adapter.restoreSourceZoom!).mockReturnValueOnce(false);
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find((button) => button.textContent === "原文")!
      .click();
  });
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  expect(adapter.restoreSourceZoom).toHaveBeenCalledWith("paragraph");
  expect(adapter.followBlock).toHaveBeenLastCalledWith({
    blockId: later.id,
    fraction: 0.5,
  });
  expect(events.location).toHaveBeenLastCalledWith(
    expect.objectContaining({
      page: 3,
      x: 0.15,
      y: 0.5,
      reflowPosition: { page: 3, blockId: later.id },
    }),
    expect.any(Number),
  );
});

it("ignores a legacy reflow history on a different page from canonical progress", async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderView(
    defaultTheme,
    [
      {
        id: "p2-b1",
        page: 2,
        label: "text",
        text: "Old reflow history.",
        bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
      },
    ],
    [],
    undefined,
    {
      type: "pdf",
      page: 1,
      x: 0.1,
      y: 0.3,
      reflowPosition: { page: 2, blockId: "p2-b1" },
    },
  );
  await click("重排");
  expect(fixture.ready!.getLocation()).toMatchObject({
    page: 1,
    reflowBlockId: "p1-b1",
    reflowPosition: { page: 1, blockId: "p1-b1" },
  });
});

it("keeps the sync button mounted in its portal and remembers the disabled preference", async () => {
  const portal = document.createElement("div");
  host.append(portal);
  await act(async () =>
    root.render(
      <ControlledPDFReadingView
        document={{ id: "doc", type: "pdf" } as Document}
        theme={defaultTheme}
        annotations={[]}
        blocks={[]}
        autoCenterHost={portal}
        events={events}
        onReady={() => {}}
      />,
    ),
  );
  const button = portal.querySelector<HTMLButtonElement>("button")!;
  await act(async () => button.click());
  expect(button.getAttribute("aria-pressed")).toBe("false");
  await click("重排");
  expect(portal.querySelector("button")).toBe(button);
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(button.getAttribute("aria-pressed")).toBe("false");
  await click("对照");
  expect(portal.querySelector("button")).toBe(button);
  expect(button.disabled).toBe(false);
  expect(button.getAttribute("aria-pressed")).toBe("false");
});

it("publishes parsed source anchors rather than replacing them with raw viewport emissions", async () => {
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
  );
  expect(events.location).toHaveBeenLastCalledWith(
    expect.objectContaining({
      page: 1,
      x: 0.1,
      y: 0.35,
      reflowPosition: { page: 1, blockId: "p1-b1" },
    }),
    expect.any(Number),
  );
  events.location.mockClear();
  await act(async () =>
    fixture.events!.location({ type: "pdf", page: 1, x: 0.7, y: 0.9 }, 0.1),
  );
  expect(events.location).not.toHaveBeenCalled();
  await click("重排");
  events.location.mockClear();
  await act(async () => {
    fixture.events!.location({ type: "pdf", page: 9 }, 0.9);
    fixture.events!.readingAnchor?.({ blockId: "p9-b1", fraction: 0 });
  });
  expect(events.location).not.toHaveBeenCalled();
  expect(fixture.ready!.getLocation()).toMatchObject({
    page: 1,
    reflowPosition: { page: 1, blockId: "p1-b1" },
  });
});

it("restores a late parsed paragraph in native mode without reviving an older paragraph", async () => {
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p4-b1", fraction: 0.1 }),
  );
  await click("关闭同步滚动");
  await click("重排");
  await click("原文");
  vi.mocked(adapter.followBlock!).mockClear();
  await renderView(defaultTheme, [
    {
      id: "p4-b1",
      page: 4,
      label: "text",
      text: "Late paragraph.",
      bounds: { x: 0.1, y: 0.3, width: 0.5, height: 0.2 },
    },
  ]);
  expect(adapter.followBlock).toHaveBeenLastCalledWith({
    blockId: "p4-b1",
    fraction: 0.5,
  });
  expect(events.location).toHaveBeenLastCalledWith(
    expect.objectContaining({
      page: 4,
      reflowPosition: { page: 4, blockId: "p4-b1" },
    }),
    expect.any(Number),
  );
});

it("keeps a newer explicit navigation when an older native navigation finishes after a mode switch", async () => {
  const later: PDFBlock = {
    id: "p2-b1",
    page: 2,
    label: "text",
    text: "New navigation target.",
    bounds: { x: 0.1, y: 0.3, width: 0.5, height: 0.2 },
  };
  await renderView(defaultTheme, [later]);
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  vi.mocked(adapter.goTo).mockReturnValueOnce(promise);
  let first: Promise<void>;
  await act(async () => {
    first = fixture.ready!.goTo({ type: "pdf", page: 1 });
  });
  await click("重排");
  await act(async () =>
    fixture.ready!.goTo({ type: "pdf", page: 2, reflowBlockId: later.id }),
  );
  await act(async () => {
    resolve();
    await first!;
  });
  await click("对照");
  expect(adapter.followBlock).toHaveBeenLastCalledWith({
    blockId: later.id,
    fraction: 0.5,
  });
  expect(events.location).toHaveBeenLastCalledWith(
    expect.objectContaining({
      page: 2,
      reflowPosition: { page: 2, blockId: later.id },
    }),
    expect.any(Number),
  );
});

it("centers the reflow paragraph after the reading pane expands to full width", async () => {
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
  );
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  let expanded = false;
  let pane: HTMLElement | undefined;
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.dataset.reflowBlock === "p1-b1")
        return new DOMRect(
          0,
          (expanded ? 1000 : 600) - (pane?.scrollTop ?? 0),
          expanded ? 800 : 400,
          200,
        );
      return new DOMRect(0, 0, expanded ? 800 : 400, 400);
    });
  const frame = async () =>
    act(async () => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback(performance.now()));
    });
  try {
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find((button) => button.textContent === "重排")!
        .click();
    });
    pane = host.querySelector<HTMLElement>(".translation-document")!;
    await frame();
    expanded = true;
    await frame();
    const paragraph = pane
      .querySelector<HTMLElement>('[data-reflow-block="p1-b1"]')!
      .getBoundingClientRect();
    const viewport = pane.getBoundingClientRect();
    expect(paragraph.top + paragraph.height / 2).toBeCloseTo(
      viewport.top + viewport.height / 2,
    );
  } finally {
    rect.mockRestore();
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", caf);
  }
});

it("keeps the current paragraph centered before the first frame when alternating text modes", async () => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const top =
        host.querySelector<HTMLElement>(".translation-document")?.scrollTop ??
        0;
      if (this.dataset.reflowBlock === "p1-b1")
        return new DOMRect(0, 1000 - top, 600, 200);
      if (this.dataset.translationBlock === "p1-b1")
        return new DOMRect(0, 400 - top, 600, 100);
      return new DOMRect(0, 0, 600, 400);
    });
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  try {
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
    );
    await click("重排");
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    let next = 0;
    vi.stubGlobal("requestAnimationFrame", () => ++next);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    for (const mode of ["译文", "重排", "译文", "重排"]) {
      await act(async () => {
        [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
          .find((button) => button.textContent === mode)!
          .click();
      });
      const pane = host.querySelector<HTMLElement>(".translation-document")!;
      const paragraph = pane
        .querySelector<HTMLElement>(
          mode === "重排"
            ? '[data-reflow-block="p1-b1"]'
            : '[data-translation-block="p1-b1"]',
        )!
        .getBoundingClientRect();
      const viewport = pane.getBoundingClientRect();
      expect(paragraph.top + paragraph.height / 2).toBeCloseTo(
        viewport.top + viewport.height / 2,
      );
    }
  } finally {
    rect.mockRestore();
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", caf);
  }
});

it.each([
  ["header", "2"],
  ["footer", "2"],
  ["number", "2"],
  ["header_image", "2"],
  ["footer_image", "2"],
  ["aside_text", "Downloaded on Friday"],
  ["text", "2"],
  ["text", ""],
  ["text", " \t\n "],
])(
  "saves native PDF progress with an unreadable page block (%s, %j)",
  async (label, text) => {
    await renderView(defaultTheme, [
      {
        id: "p2-decoration",
        page: 2,
        label,
        text,
        bounds: { x: 0.45, y: 0.96, width: 0.1, height: 0.02 },
      },
    ]);
    const location = { type: "pdf" as const, page: 2, x: 0.1, y: 0.4 };
    const native = vi.spyOn(adapter, "getLocation").mockReturnValue(location);
    try {
      await act(async () =>
        fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
      );
      await act(async () => fixture.events!.location(location, 0.5));
      expect(events.location).toHaveBeenLastCalledWith(location, 0.5);
      expect(fixture.ready!.getLocation()).toEqual(location);
    } finally {
      native.mockRestore();
    }
  },
);

it("captures zoom before leaving source and restores it after source geometry commits", async () => {
  vi.useFakeTimers();
  try {
    for (let i = 0; i < 3; i++) {
      await click("对照");
      expect(adapter.captureSourceZoom).toHaveBeenCalledTimes(i + 1);
      await act(async () => vi.advanceTimersByTimeAsync(600));
      await click("原文");
      expect(adapter.restoreSourceZoom).toHaveBeenCalledTimes(i);
      await act(async () => vi.advanceTimersByTimeAsync(600));
      expect(adapter.restoreSourceZoom).toHaveBeenCalledTimes(i + 1);
    }
  } finally {
    vi.useRealTimers();
  }
});

it("does not save source zoom when switching with synchronization disabled", async () => {
  await click("关闭同步滚动");
  await click("对照");
  expect(adapter.captureSourceZoom).not.toHaveBeenCalled();
});

it("cancels a queued source restore when the mode reverses, including a translation detour", async () => {
  vi.useFakeTimers();
  try {
    await click("对照");
    await click("原文");
    await click("对照");
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(adapter.restoreSourceZoom).not.toHaveBeenCalled();
    await click("译文");
    await click("原文");
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(adapter.restoreSourceZoom).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["wheel", "pointerdown", "keydown"] as const)(
  "drops a queued source restore after %s input before source geometry commits",
  async (type) => {
    vi.useFakeTimers();
    try {
      await click("对照");
      await act(async () => vi.advanceTimersByTimeAsync(600));
      await click("原文");
      // The restore waits two frames for the source pane to expand. Input in
      // that window owns the new center and zoom.
      const source = host.querySelector(".translation-source")!;
      await act(async () =>
        source.dispatchEvent(
          type === "wheel"
            ? new WheelEvent(type, { bubbles: true, deltaY: 80 })
            : type === "keydown"
              ? new KeyboardEvent(type, { bubbles: true, key: "ArrowDown" })
              : new MouseEvent(type, { bubbles: true }),
        ),
      );
      vi.mocked(adapter.setTheme).mockClear();
      vi.mocked(adapter.followBlock!).mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(600));
      expect(adapter.restoreSourceZoom).not.toHaveBeenCalled();
      expect(adapter.discardSourceZoom).toHaveBeenCalledOnce();
      expect(adapter.setTheme).not.toHaveBeenCalled();
      expect(adapter.followBlock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["reflow", "translation"] as const)(
  "restores %s from page coordinates when reparsing replaced the saved paragraph ID",
  async (mode) => {
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderView(
      defaultTheme,
      [
        {
          id: "p2-current",
          page: 2,
          label: "text",
          text: "Reparsed paragraph.",
          bounds: { x: 0.1, y: 0.3, width: 0.5, height: 0.2 },
        },
      ],
      [],
      { left: true, right: true },
      {
        type: "pdf",
        page: 2,
        x: 0.2,
        y: 0.4,
        reflowPosition: { page: 2, blockId: "p2-before-reparse" },
      },
      mode,
    );
    expect(fixture.ready!.getLocation()).toMatchObject({
      type: "pdf",
      page: 2,
      reflowPosition: { page: 2, blockId: "p2-current" },
    });
    expect(events.location).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: 2,
        reflowPosition: { page: 2, blockId: "p2-current" },
      }),
      expect.any(Number),
    );
  },
);

it.each(["unparsed", "decoration", "empty"] as const)(
  "saves native progress while restoring a PDF page with %s content",
  async (kind) => {
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderView(
      defaultTheme,
      kind === "unparsed"
        ? []
        : [
            {
              id: "p2-unreadable",
              page: 2,
              label: kind === "decoration" ? "footer" : "text",
              text: kind === "decoration" ? "2" : "",
              bounds: { x: 0.45, y: 0.96, width: 0.1, height: 0.02 },
            },
          ],
      [],
      { left: true, right: true },
      { type: "pdf", page: 2, x: 0.1, y: 0.3 },
      "source",
    );
    const location = { type: "pdf" as const, page: 2, x: 0.1, y: 0.6 };
    const native = vi.spyOn(adapter, "getLocation").mockReturnValue(location);
    try {
      await act(async () => fixture.events!.location(location, 0.5));
      expect(events.location).toHaveBeenLastCalledWith(location, 0.5);
      expect(fixture.ready!.getLocation()).toEqual(location);
    } finally {
      native.mockRestore();
    }
  },
);

it("does not overwrite an exact source viewport restore with fitting or paragraph following", async () => {
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.2 }),
  );
  await click("对照");
  vi.useFakeTimers();
  try {
    await act(async () => vi.advanceTimersByTimeAsync(600));
    vi.mocked(adapter.restoreSourceZoom!).mockReturnValueOnce(true);
    vi.mocked(adapter.followBlock!).mockClear();
    vi.mocked(adapter.setTheme).mockClear();
    await click("原文");
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(adapter.followBlock).not.toHaveBeenCalled();
    expect(adapter.setTheme).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("follows the paragraph without refitting when only the source zoom was restored", async () => {
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.2 }),
  );
  await click("对照");
  vi.useFakeTimers();
  try {
    await act(async () => vi.advanceTimersByTimeAsync(600));
    vi.mocked(adapter.restoreSourceZoom!).mockReturnValueOnce(false);
    vi.mocked(adapter.followBlock!).mockClear();
    vi.mocked(adapter.setTheme).mockClear();
    await click("原文");
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(adapter.setTheme).not.toHaveBeenCalled();
    expect(adapter.followBlock).toHaveBeenCalledWith(
      expect.objectContaining({ blockId: "p1-b1" }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("preserves the new reading center after manual input in parallel mode", async () => {
  await click("对照");
  await act(async () =>
    host
      .querySelector(".translation-source")!
      .dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 80 })),
  );
  vi.useFakeTimers();
  try {
    await click("原文");
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(adapter.restoreSourceZoom).toHaveBeenCalledWith("current");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the queued source restore when OCR blocks arrive before it runs", async () => {
  await click("对照");
  vi.useFakeTimers();
  try {
    vi.mocked(adapter.restoreSourceZoom!).mockReturnValueOnce(true);
    await click("原文");
    await renderView(defaultTheme, [
      {
        id: "p2-scan",
        page: 2,
        label: "text",
        text: "Recognized paragraph.",
        bounds: { x: 0.1, y: 0.3, width: 0.5, height: 0.2 },
      },
    ]);
    expect(adapter.restoreSourceZoom).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(adapter.restoreSourceZoom).toHaveBeenCalledExactlyOnceWith("saved");
  } finally {
    vi.useRealTimers();
  }
});

it("lets an explicit jump supersede the queued source viewport restore", async () => {
  await click("对照");
  vi.useFakeTimers();
  try {
    await click("原文");
    const target = { type: "pdf" as const, page: 3, y: 0.6 };
    await act(async () => fixture.ready!.goTo(target));
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(adapter.goTo).toHaveBeenCalledExactlyOnceWith(target);
    expect(adapter.discardSourceZoom).toHaveBeenCalledOnce();
    expect(adapter.restoreSourceZoom).not.toHaveBeenCalled();
    expect(events.location).toHaveBeenLastCalledWith(
      target,
      expect.any(Number),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("jumps near a distant annotation before focusing it, and focuses a near one directly", async () => {
  const location = { type: "pdf" as const, page: 1, x: 0.1, y: 0.2 };
  vi.mocked(adapter.goTo).mockClear();
  vi.mocked(adapter.focusBlock!).mockClear();
  // Far: a focus measured from unsettled layout misses, so jump first.
  await act(async () => fixture.ready!.focusLocation?.(location));
  expect(adapter.goTo).toHaveBeenCalledOnce();
  expect(vi.mocked(adapter.goTo).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(adapter.focusBlock!).mock.invocationCallOrder[0],
  );
  // Near: no extra jump.
  vi.mocked(adapter.goTo).mockClear();
  (adapter as { isNear?: () => boolean }).isNear = () => true;
  try {
    await act(async () => fixture.ready!.focusLocation?.(location));
  } finally {
    delete (adapter as { isNear?: () => boolean }).isNear;
  }
  expect(adapter.goTo).not.toHaveBeenCalled();
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "source");
});

it("drops a distant jump's focus when the reader scrolls while it settles", async () => {
  vi.mocked(adapter.focusBlock!).mockClear();
  await act(async () => {
    const jump = fixture.ready!.focusLocation?.({
      type: "pdf",
      page: 1,
      x: 0.1,
      y: 0.2,
    });
    // The jump has landed; the layout is settling.
    await new Promise(requestAnimationFrame);
    host
      .querySelector(".translation-source")!
      .dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 80 }));
    await jump;
  });
  expect(adapter.focusBlock).not.toHaveBeenCalled();
});

it("keeps only the original and reflow for a first-language document", async () => {
  await act(async () =>
    root.render(
      <PDFReadingView
        document={{ id: "doc", type: "pdf" } as Document}
        nativeLanguage
        theme={defaultTheme}
        readingMode="source"
        onReadingModeChange={() => {}}
        annotations={[]}
        blocks={[
          {
            id: "p1-b1",
            page: 1,
            label: "text",
            text: "这是中文原文段落。",
            bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.3 },
          },
        ]}
        events={events}
        onReady={() => {}}
      />,
    ),
  );
  expect(
    Array.from(host.querySelectorAll('[role="tab"]')).map(
      (tab) => tab.textContent,
    ),
  ).toEqual(["原文", "重排"]);
  expect(host.textContent).not.toContain("翻译");
  expect(host.textContent).not.toContain("对照");
});

const levelExample: ReadingLevel = {
  blockId: "p1-b1",
  source: "First sentence. Second sentence.",
  role: "result",
  topic: "核心发现",
  takeaway: "这是要点。",
  reason: "这是依据。",
  evidence: ["Second sentence."],
};
async function renderFoldablePaper(
  searchResults: SearchResult[] = [],
  mode: ReadingMode = "levels",
  extra = 0,
  annotations: ComponentProps<typeof PDFReadingView>["annotations"] = [],
  source = levelExample.source,
  supplements: PDFBlock[] = [],
  theme = defaultTheme,
) {
  const bounds = { x: 0.1, y: 0.25, width: 0.7, height: 0.2 };
  await act(async () =>
    root.render(
      <ControlledPDFReadingView
        guideHost={host}
        document={{ id: "doc", type: "pdf", library: "papers" } as Document}
        theme={theme}
        annotations={annotations}
        blocks={[
          {
            id: "p1-b1",
            page: 1,
            label: "text",
            text: source,
            bounds,
          },
          {
            id: "p1-b2",
            page: 1,
            label: "text",
            text: "A second paragraph. Some other text.",
            bounds: { ...bounds, y: 0.65 },
          },
          ...Array.from({ length: extra }, (_, i) => ({
            id: "p1-b" + (i + 3),
            page: 1,
            label: "text" as const,
            text: "More evidence " + (i + 3) + ".",
            bounds,
          })),
          ...supplements,
        ]}
        searchResults={searchResults}
        events={events}
        onReady={(a) => {
          fixture.ready = a;
        }}
      />,
    ),
  );
  await act(async () => fixture.setReadingMode!(mode));
}
it.each(["全文", "主题"])(
  "offers notes and previews only on visible level images in %s",
  async (detail) => {
    const figure: PDFBlock = {
      id: "p1-image",
      page: 1,
      label: "image",
      text: "Figure 1",
      image: "figure.png",
      bounds: { x: 0.1, y: 0.9, width: 0.6, height: 0.1 },
    };
    const blockAction = vi.fn();
    Object.assign(events, { blockAction });
    const move = (target: Element) =>
      act(async () => {
        target.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
      });
    try {
      await renderFoldablePaper([], "levels", 0, [], levelExample.source, [
        figure,
      ]);
      await click(detail);
      const row = host.querySelector<HTMLElement>(
        '[data-reflow-block="p1-image"]',
      )!;
      row.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100);
      const note = () =>
        host.querySelector<HTMLButtonElement>('[data-block-action="note"]');
      const toggle = row.querySelector<HTMLButtonElement>(".level-supplement");
      if (detail === "主题") {
        expect(row.querySelector("img")).toBeNull();
        await move(toggle!);
        expect(note()).toBeNull();
        await act(async () => toggle!.click());
      }
      const text = host.querySelector<HTMLElement>(
        '[data-reflow-block="p1-b1"]',
      )!;
      text.getBoundingClientRect = () => new DOMRect(0, 120, 300, 100);
      await move(text);
      expect(host.querySelector(".neoread-block-hover")).toBeNull();
      const image = row.querySelector("img.translation-image")!;
      await move(image);
      expect(note()).toBeTruthy();
      await act(async () => note()!.click());
      expect(blockAction).toHaveBeenCalledExactlyOnceWith(figure, "note");
      blockAction.mockClear();
      await act(async () => {
        for (const detail of [1, 2]) {
          for (const type of ["pointerdown", "pointerup", "click"])
            image.dispatchEvent(
              new MouseEvent(type, { bubbles: true, detail }),
            );
        }
        image.dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true, detail: 2 }),
        );
      });
      expect(blockAction).toHaveBeenCalledExactlyOnceWith(figure, "preview");
      if (toggle) {
        await act(async () => toggle.click());
        expect(row.querySelector("img")).toBeNull();
        expect(note()).toBeNull();
      }
    } finally {
      delete (events as { blockAction?: unknown }).blockAction;
    }
  },
);

it("keeps a single paragraph open in a folded paper, and uses original evidence and translations", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([levelExample]);
  await renderFoldablePaper();
  const row = () =>
    host.querySelector<HTMLElement>('[data-reflow-block="p1-b1"]')!;
  expect(row().textContent).toContain(levelExample.takeaway);
  const topic = host.querySelector<HTMLButtonElement>(
    ".paper-topics button[data-role]",
  )!;
  expect(topic.textContent).toContain(levelExample.topic);
  await act(async () => topic.click());
  await click("简述");
  expect(row().textContent).not.toContain("First sentence.");
  expect(row().textContent).not.toContain("Second sentence.");
  expect(row().textContent).toContain("第二句。");
  await click("关键句");
  expect(row().textContent).toContain(levelExample.reason);
  await click("要点");
  expect(row().textContent).toContain(levelExample.takeaway);
  expect(row().textContent).not.toContain(levelExample.reason);
  await click("主题");
  expect(row().textContent).toContain(levelExample.topic);
  await click("看原句");
  expect(row().textContent).toContain("Second sentence.");
  await act(async () =>
    row().querySelector<HTMLElement>(".level-takeaway")!.click(),
  );
  expect(row().querySelector("[data-reflow-source]")).toBeNull();
  expect(row().textContent).toContain("第一句。");
  expect(row().textContent).not.toContain("Second sentence.");
  expect(host.querySelectorAll(".level-paragraph[data-open]")).toHaveLength(1);
  await click("收起此段");
  expect(row().textContent).toContain(levelExample.topic);
  await click("全文");
  expect(row().textContent).toContain("第一句。");
  await click("切换到原文");
  expect(row().textContent).toContain("First sentence.");
  expect(row().textContent).not.toContain("第一句。");
  await click("关键句");
  expect(row().textContent).not.toContain(levelExample.takeaway);
  await click("切换到译文");
  expect(row().textContent).toContain(levelExample.takeaway);
  expect(api.readingLevels).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.readingLevels).mock.calls[0]).toHaveLength(3);
  expect(api.translate).not.toHaveBeenCalled();
});
it("explains all six paragraph colors from the sidebar in full and brief reading", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([levelExample]);
  await renderFoldablePaper();
  for (const mode of ["全文", "简述"]) {
    await click(mode);
    expect(host.querySelector(".reading-levels .level-legend")).toBeNull();
    await click("颜色说明");
    expect(
      Array.from(
        document.querySelectorAll(".topic-legend [data-role]"),
        (el) => el.textContent,
      ),
    ).toEqual(["背景", "研究问题", "方法", "结果", "局限", "其他"]);
    await click("颜色说明");
  }
  expect(
    host.querySelector(".paper-topics [data-role]")?.getAttribute("title"),
  ).toContain("结果");
});

it("highlights only the selected topic and its paragraph, renewing the cue on repeated clicks", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([
    levelExample,
    {
      ...levelExample,
      blockId: "p1-b2",
      source: "A second paragraph. Some other text.",
      role: "method",
      topic: "实验分析",
    },
  ]);
  await renderFoldablePaper();
  await click("全文");
  const topics = host.querySelectorAll<HTMLButtonElement>(
    ".paper-topics button[data-role]",
  );
  const destination = () => host.querySelectorAll("[data-topic-destination]");
  vi.useFakeTimers();
  try {
    await act(async () => topics[0].click());
    expect(topics[0].getAttribute("aria-current")).toBe("location");
    expect(destination()[0]?.getAttribute("data-reflow-block")).toBe("p1-b1");
    await act(async () => topics[1].click());
    expect(topics[0].hasAttribute("aria-current")).toBe(false);
    expect(topics[1].getAttribute("aria-current")).toBe("location");
    expect(destination()).toHaveLength(1);
    expect(destination()[0].getAttribute("data-reflow-block")).toBe("p1-b2");
    expect(destination()[0].getAttribute("data-role")).toBe("method");
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    await act(async () => topics[1].click());
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    expect(destination()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    expect(destination()).toHaveLength(0);
    expect(topics[1].hasAttribute("aria-current")).toBe(false);
    expect(
      host.querySelector(".level-paper")?.getAttribute("data-detail"),
    ).toBe("full");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the footnote group accessible when its first note is a search hit", async () => {
  const notes = ["First note", "Other note"].map((text, i) => ({
    id: "note-" + i,
    page: 1,
    label: "footnote",
    text,
    bounds: { x: 0.1, y: 0.8 + i * 0.05, width: 0.7, height: 0.04 },
  }));
  const render = (hits: SearchResult[] = []) =>
    renderFoldablePaper(hits, "levels", 0, [], levelExample.source, notes);
  await render();
  await click("要点");
  await render(await fixture.ready!.search("First note"));
  expect(host.textContent).toContain("First note");
  await click("脚注");
  expect(host.textContent).toContain("Other note");
  await click("脚注");
  expect(host.textContent).toContain("First note");
  expect(host.textContent).not.toContain("Other note");
});

it("ignores stale AI rows and keeps search matches visible without generation", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([
    { ...levelExample, source: "Changed source." },
  ]);
  await renderFoldablePaper();
  await click("要点");
  expect(host.textContent).not.toContain(levelExample.takeaway);
  const matches = await fixture.ready!.search("First");
  await renderFoldablePaper(matches);
  expect(
    host.querySelector('[data-reflow-block="p1-b1"] [data-reflow-source]')
      ?.textContent,
  ).toContain("First sentence.");
  const other = host.querySelector('[data-reflow-block="p1-b2"]')!;
  expect(other.textContent).toContain("暂无对应译文，查看原文");
  expect(other.textContent).not.toContain("A second paragraph.");
  await click("暂无对应译文，查看原文");
  expect(other.textContent).toContain("A second paragraph.");
  await click("收起原文");
  expect(other.textContent).not.toContain("A second paragraph.");
  expect(api.readingLevels).toHaveBeenCalledTimes(1);
});
it("only sends missing paragraphs on explicit generation", async () => {
  vi.mocked(api.readingLevels)
    .mockResolvedValueOnce([levelExample])
    .mockResolvedValueOnce([
      {
        ...levelExample,
        blockId: "p1-b2",
        source: "A second paragraph. Some other text.",
        takeaway: "新要点。",
        evidence: ["Some other text."],
      },
    ]);
  await renderFoldablePaper();
  await click("要点");
  await click("AI 提炼");
  expect(api.readingLevels).toHaveBeenCalledTimes(1);
  const start = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === "继续提炼",
  );
  expect(start).toBeTruthy();
  await act(async () => start!.click());
  expect(api.readingLevels).toHaveBeenLastCalledWith(
    "doc",
    "zh",
    expect.any(AbortSignal),
    [
      {
        blockId: "p1-b2",
        sentences: ["A second paragraph. ", "Some other text."],
      },
    ],
  );
  expect(host.textContent).toContain("新要点。");
  await click("关键句");
  expect(api.readingLevels).toHaveBeenCalledTimes(2);
});
it("keeps generation progress when reading in full and can stop without losing earlier results", async () => {
  vi.mocked(api.readingLevels)
    .mockResolvedValueOnce([levelExample])
    .mockImplementationOnce(
      (_doc, _lang, signal) =>
        new Promise((_, reject) => {
          signal!.addEventListener("abort", () => reject(new Error("stopped")));
        }),
    );
  const action = (label: string) =>
    Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === label,
    )!;
  await renderFoldablePaper();
  await click("要点");
  await click("AI 提炼");
  await act(async () => action("继续提炼").click());
  await click("全文");
  expect(host.textContent).toContain("1/2");
  expect(host.querySelector(".level-paragraph")).toBeNull();
  await click("AI 提炼");
  await act(async () => action("停止提炼").click());
  expect(vi.mocked(api.readingLevels).mock.calls[1][2]?.aborted).toBe(true);
  await click("要点");
  expect(host.textContent).toContain(levelExample.takeaway);
  expect(api.readingLevels).toHaveBeenCalledTimes(2);
});

it("keeps translation previews in the shared reflow and full-text rows", async () => {
  await renderFoldablePaper([], "reflow");
  const saved = fixture.translations[0];
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        ...saved,
        sequence: 1,
        sentences: [{ source: "First sentence.", target: "临时译文" }],
      },
    }),
  );
  const preview = () => host.querySelector("[data-preview]")?.textContent;
  expect(preview()).toBe("临时译文");
  await click("分层阅读");
  await click("全文");
  expect(preview()).toBe("临时译文");
  await act(async () => fixture.push!({ event: "translation", data: saved }));
  expect(preview()).toBeUndefined();
  expect(host.textContent).toContain("第一句。");
});

it("opens levels from the guide without changing the bilingual reflow toolbar", async () => {
  await renderFoldablePaper([], "reflow");
  const row = () => host.querySelector('[data-reflow-block="p1-b1"]')!;
  expect(host.querySelector(".reading-levels")).toBeNull();
  expect(row().textContent).toContain("First sentence.");
  expect(row().textContent).toContain("第一句。");
  expect(api.readingLevels).not.toHaveBeenCalled();
  const count = fixture.mounts;
  expect(host.querySelectorAll('[role="tab"]')).toHaveLength(4);
  await click("分层阅读");
  expect(host.querySelector(".level-paper")).not.toBeNull();
  expect(row().textContent).not.toContain("First sentence.");
  await click("重排");
  expect(host.querySelector(".level-paper")).toBeNull();
  expect(row().textContent).toContain("First sentence.");
  expect(row().textContent).toContain("第一句。");
  expect(fixture.mounts).toBe(count);
});

it("keeps folded marks on their own text and returns to the annotated layer from PDF", async () => {
  vi.mocked(api.readingLevels)
    .mockResolvedValueOnce([levelExample])
    .mockResolvedValueOnce([levelExample]);
  await renderFoldablePaper();
  await click("要点");
  const node = host.querySelector(".level-takeaway")!;
  const text = document
    .createTreeWalker(node, NodeFilter.SHOW_TEXT)
    .nextNode()!;
  const range = document.createRange();
  range.setStart(text, 2);
  range.setEnd(text, 4);
  Object.assign(range, {
    getBoundingClientRect: () => new DOMRect(20, 50, 80, 20),
  });
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  events.selection.mockClear();
  await act(async () =>
    node.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
  );
  const selection = events.selection.mock.lastCall?.[0];
  expect(selection?.text).toBe("要点");
  expect(selection.location).toMatchObject({
    type: "pdf",
    page: 1,
    level: {
      detail: "point",
      side: "target",
      ranges: [{ blockId: "p1-b1", start: 2, end: 4 }],
    },
  });
  expect(selection.location.translation).toBeUndefined();
  expect(selection.location.sourceAnchors).toBeUndefined();
  await act(async () => fixture.setReadingMode!("source"));
  await act(async () => fixture.ready!.jumpToAnnotation!(selection.location));
  expect(host.querySelector(".level-paper")?.getAttribute("data-detail")).toBe(
    "point",
  );
  expect(host.querySelector(".level-takeaway")?.textContent).toBe(
    levelExample.takeaway,
  );
});

it("keeps physical level anchors when switching from a virtualized translation", async () => {
  const later = Array.from({ length: 100 }, (_, i) => ({
    id: `p2-b${i + 1}`,
    page: 2,
    label: "text",
    text: `Paragraph ${i + 1}.`,
    bounds: { x: 0.1, y: 0.2, width: 0.6, height: 0.2 },
  }));
  await renderFoldablePaper([], "reflow", 0, [], levelExample.source, later);
  expect(
    host.querySelector(".translation-document[data-virtualized]"),
  ).toBeTruthy();
  expect(host.querySelector(".pdf-virtual-spacer")).toBeTruthy();
  await act(async () => fixture.setReadingMode!("levels"));
  expect(
    host.querySelector(".translation-document[data-virtualized]"),
  ).toBeNull();
  expect(
    host.querySelectorAll(".level-paper > [data-reflow-block]"),
  ).toHaveLength(102);
  await act(async () => fixture.setReadingMode!("reflow"));
  expect(host.querySelector(".pdf-virtual-spacer")).toBeTruthy();
});

function joinedPaper(target = "跨页译文。") {
  const later: PDFBlock = {
    id: "p2-b1",
    page: 2,
    label: "text",
    text: "Continuation text.",
    bounds: { x: 0.1, y: 0.2, width: 0.6, height: 0.2 },
  };
  const owner = structuredClone(fixture.translations[0]);
  owner.group = { generation: "joined", members: [owner.blockId, later.id] };
  owner.sentences.push({
    source: later.text,
    target,
    parts: [
      {
        blockId: later.id,
        sourceHash: "hash2",
        page: later.page,
        start: 0,
        end: later.text.length,
        text: later.text,
      },
    ],
  });
  const continuation = {
    ...owner,
    blockId: later.id,
    sourceHash: "hash2",
    sentences: [],
  };
  return async (hits: SearchResult[] = [], theme = defaultTheme) => {
    await renderFoldablePaper(
      hits,
      "levels",
      0,
      [],
      levelExample.source,
      [later],
      theme,
    );
    await act(async () =>
      fixture.push!({ event: "snapshot", data: [owner, continuation] }),
    );
  };
}

it.each([
  ["全文", "source"],
  ["展开此段", "source"],
  ["全文", "jump"],
  ["展开此段", "update"],
])(
  "tracks the physical page of the visible joined sentence in %s until %s",
  async (detail, action) => {
    const render = joinedPaper();
    await render();
    if (detail === "展开此段") await click("要点");
    await click(detail);
    await click("对照原文");
    await act(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    const pane = host.querySelector<HTMLElement>(".translation-document")!;
    const row = pane.querySelector<HTMLElement>('[data-reflow-block="p1-b1"]')!;
    const sentence = row.querySelector<HTMLElement>('[data-sentence="2"]')!;
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
    row.getBoundingClientRect = () => new DOMRect(0, 0, 600, 450);
    sentence.getBoundingClientRect = () => new DOMRect(0, 200, 600, 200);
    events.location.mockClear();
    await act(async () => {
      pane.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: 100 }),
      );
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise(requestAnimationFrame);
    });
    expect(fixture.ready!.getLocation()).toMatchObject({
      page: 2,
      reflowBlockId: "p2-b1",
    });
    expect(events.location).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 2,
        reflowPosition: { page: 2, blockId: "p2-b1" },
      }),
      expect.any(Number),
    );
    expect(adapter.hoverBlock).toHaveBeenLastCalledWith("p2-b1");
    expect(row.hasAttribute("data-compared")).toBe(true);

    // Toggling comparison rewraps the translation. Restore its midpoint
    // even though the physical continuation has a separate row below.
    const later = pane.querySelector<HTMLElement>(
      '[data-reflow-block="p2-b1"]',
    )!;
    later.getBoundingClientRect = () =>
      new DOMRect(0, 1000 - pane.scrollTop, 600, 100);
    sentence.getBoundingClientRect = () =>
      new DOMRect(0, 600 - pane.scrollTop, 600, 320);
    const toggle = async (action: string) => {
      pane.scrollTop = 0;
      await click(action);
      await act(async () => {
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      });
    };
    for (const action of ["关闭原文对照", "对照原文"]) {
      await toggle(action);
      expect(pane.scrollTop).toBe(460);
      expect(fixture.ready!.getLocation()).toMatchObject({
        page: 2,
        reflowBlockId: "p2-b1",
      });
    }
    expect(row.hasAttribute("data-compared")).toBe(true);
    expect(adapter.hoverBlock).toHaveBeenLastCalledWith("p2-b1");
    const larger = { ...defaultTheme, translationFontSize: 1.3 };
    for (const theme of [larger, { ...larger, lineHeight: 2 }]) {
      pane.scrollTop = 0;
      await render([], theme);
      expect(pane.scrollTop).toBe(460);
      expect(fixture.ready!.getLocation()).toMatchObject({
        page: 2,
        reflowBlockId: "p2-b1",
      });
    }
    if (action === "source") {
      await click("切换到原文");
    } else if (action === "jump") {
      // Even the same physical position now belongs to a new jump.
      await act(async () => fixture.ready!.goTo(fixture.ready!.getLocation()));
    } else {
      await joinedPaper("更新的译文。")([], larger);
    }
    await toggle("关闭原文对照");
    expect(pane.scrollTop).toBe(750);
  },
);

it("scrolls to the joined translation mark while comparing its physical page", async () => {
  const render = joinedPaper();
  await render();
  await click("全文");
  await click("对照原文");
  const sentence = host.querySelector<HTMLElement>(
    '[data-translation-block="p1-b1"] [data-sentence="2"]',
  )!;
  const { location } = await selectPaper(sentence);
  expect(location).toMatchObject({
    page: 2,
    translation: { blockId: "p1-b1", sentenceIndexes: [2] },
  });
  await click("要点");
  await click("切换到原文");
  await click("思维导图");
  expect(host.querySelector(".paper-map")).not.toBeNull();
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.dataset.sentence === "2"
        ? new DOMRect(0, 900 - pane.scrollTop, 600, 20)
        : new DOMRect();
    });
  try {
    await act(async () => fixture.ready!.jumpToAnnotation!(location));
    expect(host.querySelector(".paper-map")).toBeNull();
    expect(pane.scrollTop).toBe(600);
  } finally {
    rect.mockRestore();
  }
  expect(fixture.ready!.getLocation()).toMatchObject({
    page: 2,
    reflowBlockId: "p2-b1",
  });
  expect(adapter.hoverBlock).toHaveBeenLastCalledWith("p2-b1");
  expect(
    host.querySelector('[data-reflow-block="p1-b1"][data-compared]'),
  ).not.toBeNull();
});

it("expands the physical source hit of a joined translation in levels", async () => {
  const render = joinedPaper();
  await render();
  await click("要点");
  await act(async () => fixture.setReadingMode!("reflow"));
  const hits = await fixture.ready!.search("Continuation");
  expect(hits.map((hit) => hit.blockId)).toEqual(["p1-b1"]);
  await render(hits);
  await act(async () => fixture.ready!.focusLocation!(hits[0].location));
  expect(
    host.querySelector("[data-search-hit]")?.getAttribute("data-reflow-block"),
  ).toBe("p2-b1");
  expect(
    host.querySelector("[data-search-hit] [data-reflow-source]")?.textContent,
  ).toContain("Continuation text.");
  expect(fixture.ready!.getLocation()).toMatchObject({
    page: 2,
    reflowBlockId: "p2-b1",
  });
});

it("keeps physical paragraphs separate in levels when translations join them", async () => {
  const owner = fixture.translations[0];
  const group = { generation: "joined", members: ["p1-b1", "p1-b2"] };
  owner.group = group;
  owner.sentences.push({
    source: "A second paragraph. Some other text.",
    target: "第二段。",
  });
  fixture.translations.push({
    ...owner,
    blockId: "p1-b2",
    sentences: [],
  });
  await renderFoldablePaper();
  await click("切换到原文");
  await click("全文");
  const rows = host.querySelectorAll("[data-reflow-source]");
  expect(Array.from(rows, (r) => r.textContent?.trim())).toEqual([
    levelExample.source,
    "A second paragraph. Some other text.",
  ]);
  const selection = await selectPaper(rows[0], rows[1]);
  expect(selection.location).toMatchObject({
    sourceAnchors: [{ blockId: "p1-b1" }, { blockId: "p1-b2" }],
  });
});

it("keeps unparsed comparison jumps for bookmarks and page navigation", async () => {
  await renderFoldablePaper();
  await click("对照原文");
  const reader = fixture.ready!;
  const target = { type: "pdf" as const, page: 5, y: 0.36 };
  await act(async () => reader.goTo(target));
  expect(reader.getLocation()).toMatchObject(target);
  await act(async () => reader.next());
  expect(adapter.goTo).toHaveBeenLastCalledWith({ type: "pdf", page: 6 });
  expect(reader.getLocation()).toMatchObject({ page: 6 });
  adapter.getPageCount = () => 6;
  try {
    await act(async () => reader.next());
    expect(reader.getLocation()).toMatchObject({ page: 6 });
  } finally {
    delete adapter.getPageCount;
  }
  await act(async () => reader.previous());
  expect(adapter.goTo).toHaveBeenLastCalledWith({ type: "pdf", page: 5 });
  await act(async () => reader.goTo({ type: "pdf", page: 1 }));
  expect(reader.getLocation()).toMatchObject({
    page: 1,
    reflowBlockId: "p1-b1",
  });
});

it("navigates an unparsed page only when the comparison PDF is visible", async () => {
  await renderFoldablePaper();
  const target = { type: "pdf" as const, page: 2 };
  vi.mocked(adapter.goTo).mockClear();
  await act(async () => fixture.ready!.goTo(target));
  expect(adapter.goTo).not.toHaveBeenCalled();
  await click("对照原文");
  await act(async () => fixture.ready!.goTo(target));
  expect(adapter.goTo).toHaveBeenCalledWith(target);
  expect(events.location).toHaveBeenCalledWith(target, expect.any(Number));
});

it("shows the original PDF beside the active layer and follows the paragraph without remounting", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([levelExample]);
  await renderFoldablePaper();
  await click("要点");
  const mounts = fixture.mounts;
  await click("对照原文");
  expect(
    host.querySelector(".translation-panes")?.getAttribute("data-mode"),
  ).toBe("parallel");
  expect(host.querySelector(".translation-source")?.hasAttribute("inert")).toBe(
    false,
  );
  const row = host.querySelector<HTMLElement>('[data-reflow-block="p1-b1"]')!;
  const isNear = vi.fn(() => false);
  adapter.isNear = isNear;
  try {
    await act(async () =>
      row.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
    );
    expect(adapter.hoverBlock).toHaveBeenCalledWith("p1-b1");
    expect(isNear).toHaveBeenCalledWith(
      { type: "pdf", page: 1, x: expect.closeTo(0.45), y: 0.35 },
      "point",
    );
    expect(adapter.followBlock).toHaveBeenCalledWith({
      blockId: "p1-b1",
      fraction: 0.5,
    });
  } finally {
    delete adapter.isNear;
  }
  await click("关闭原文对照");
  expect(
    host.querySelector(".translation-panes")?.getAttribute("data-mode"),
  ).toBe("translation");
  expect(host.querySelector(".level-paper")?.getAttribute("data-detail")).toBe(
    "point",
  );
  expect(fixture.mounts).toBe(mounts);
});

const allInsights = [
  levelExample,
  {
    ...levelExample,
    blockId: "p1-b2",
    source: "A second paragraph. Some other text.",
    topic: "另一项发现",
    evidence: ["Some other text."],
  },
];
const mapExample = [
  {
    title: "跨段比较",
    points: [
      {
        title: "共同观察",
        summary: "两个实验都观察到加速。",
        sources: ["p1-b1", "p1-b2"],
      },
    ],
  },
];

it("opens the map directly from the paper guide and keeps it in sync with the article", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  await renderFoldablePaper([], "source");
  const original = fixture.ready;
  const active = () =>
    host
      .querySelector(".paper-guide-action[aria-pressed=true]")
      ?.getAttribute("aria-label");
  expect(active()).toBeUndefined();
  expect(api.readingLevels).not.toHaveBeenCalled();
  await click("思维导图");
  expect(active()).toBe("思维导图");
  expect(host.querySelector(".paper-map")).not.toBeNull();
  await click("分层阅读");
  expect(active()).toBe("分层阅读");
  expect(host.querySelector(".paper-map")).toBeNull();
  expect(
    host.querySelector(".reading-levels [aria-label=思维导图]"),
  ).toBeNull();
  await click("要点");
  await click("思维导图");
  await click("返回正文");
  expect(host.querySelector(".level-paper")?.getAttribute("data-detail")).toBe(
    "point",
  );
  expect(active()).toBe("分层阅读");
  await click("思维导图");
  await click("原文");
  expect(active()).toBeUndefined();
  expect(host.querySelector(".paper-map")).toBeNull();
  expect(fixture.ready).toBe(original);
  expect(api.readingLevels).toHaveBeenCalledTimes(1);
  expect(api.translate).not.toHaveBeenCalled();
});

it("keeps the map open next to the same PDF while inspecting source blocks", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap).mockResolvedValueOnce(mapExample);
  await renderFoldablePaper();
  const mounts = fixture.mounts;
  await click("思维导图");
  const map = host.querySelector(".paper-map")!;
  expect(map.parentElement).toBe(
    host.querySelector(".translation-document")!.parentElement,
  );
  expect(map.querySelector(".level-compare")).toBeTruthy();
  await click("对照原文");
  expect(
    host.querySelector(".translation-panes")?.getAttribute("data-mode"),
  ).toBe("parallel");
  for (const mode of ["结构导图", "智能导图"]) {
    await click(mode);
    const leaf = host.querySelectorAll<HTMLButtonElement>(".map-leaf")[1];
    await act(async () => leaf.focus());
    expect(adapter.hoverBlock).toHaveBeenLastCalledWith("p1-b2");
    await act(async () => leaf.click());
    expect(host.querySelector(".paper-map")).toBeTruthy();
  }
  const canvas = host.querySelector(".map-canvas");
  await click("关闭原文对照");
  expect(host.querySelector(".map-canvas")).toBe(canvas);
  expect(fixture.mounts).toBe(mounts);
});

it("keeps the structure usable while waiting for all paper insights", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([levelExample]);
  await renderFoldablePaper();
  await click("思维导图");
  await click("智能导图");
  expect(host.querySelector(".map-prompt")?.textContent).toContain(
    "完成 AI 提炼",
  );
  expect(api.readingMap).not.toHaveBeenCalled();
  await click("结构导图");
  expect(host.querySelectorAll(".map-leaf")).toHaveLength(2);
});

it("generates only on request and navigates through the original block anchors", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(mapExample);
  await renderFoldablePaper();
  await click("思维导图");
  await click("放大");
  const scale = host.querySelector(".map-zoom")?.textContent;
  await click("智能导图");
  expect(api.readingMap).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.readingMap).mock.calls[0][3]).toBe(false);
  await click("生成智能导图");
  expect(vi.mocked(api.readingMap).mock.calls[1][3]).toBe(true);
  expect(host.querySelector(".map-claim")?.textContent).toContain("观察到加速");
  await click("结构导图");
  expect(host.querySelector(".map-zoom")?.textContent).toBe(scale);
  await click("智能导图");
  const leaves = host.querySelectorAll<HTMLButtonElement>(".map-leaf");
  expect(leaves).toHaveLength(2);
  await act(async () => leaves[1].click());
  expect(
    host
      .querySelector("[data-map-destination]")
      ?.getAttribute("data-reflow-block"),
  ).toBe("p1-b2");
  expect(host.querySelector(".level-paper")?.getAttribute("data-detail")).toBe(
    "key",
  );
  expect(api.readingMap).toHaveBeenCalledTimes(2);
});

const linkedBranches = [
  {
    title: "实验",
    points: [
      { title: "设置", summary: "实验条件", sources: ["p1-b1"] },
      { title: "结论", summary: "实验结论", sources: ["p1-b2"] },
    ],
  },
];
const linkedPair = {
  from: { blockId: "p1-b1", index: 0 },
  to: { blockId: "p1-b2", index: 0 },
  kind: "limit" as const,
  reason: "实验条件限制结论的适用范围。",
};
it("opens a link on demand, swaps its focus and reveals the exact source excerpt", async () => {
  const second: TranslationBlock = {
    blockId: "p1-b2",
    sourceHash: "hash2",
    status: "complete",
    sentences: [
      { source: "A second paragraph.", target: "第二段。" },
      { source: "Some other text.", target: "其他内容。" },
    ],
  };
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap).mockResolvedValueOnce(linkedBranches);
  vi.mocked(api.readingLinks)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([linkedPair]);
  await renderFoldablePaper();
  await act(async () =>
    fixture.push!({
      event: "snapshot",
      data: [...fixture.translations, second],
    }),
  );
  await click("思维导图");
  expect(api.readingLinks).not.toHaveBeenCalled();
  await click("证据链");
  expect(api.readingLinks).toHaveBeenCalledTimes(1);
  expect(api.readingLinks).toHaveBeenCalledWith(
    "doc",
    "zh",
    expect.any(AbortSignal),
    false,
  );
  await click("生成证据链");
  expect(api.readingLinks).toHaveBeenLastCalledWith(
    "doc",
    "zh",
    expect.any(AbortSignal),
    true,
  );
  expect(host.querySelector(".chain-reason")?.textContent).toContain(
    linkedPair.reason,
  );
  const quotes = () =>
    Array.from(
      host.querySelectorAll(".chain-quotes blockquote"),
      (el) => el.textContent,
    );
  expect(quotes()).toEqual(["Second sentence.", "Some other text."]);
  await click("查看译文");
  expect(quotes()).toEqual(["第二句。", "其他内容。"]);
  await click("查看原句");
  expect(host.querySelector(".chain-peer")?.getAttribute("aria-label")).toBe(
    "设置 限制 结论",
  );
  await click("以另一端为中心");
  expect(host.querySelector(".chain-focus")?.textContent).toContain("实验结论");
  expect(host.querySelector(".chain-peer")?.getAttribute("aria-label")).toBe(
    "设置 限制 结论",
  );
  expect(quotes()).toEqual(["Second sentence.", "Some other text."]);
  await act(async () =>
    host
      .querySelectorAll<HTMLButtonElement>(".chain-citation button")[1]
      .click(),
  );
  expect(
    host
      .querySelector("[data-map-destination]")
      ?.getAttribute("data-reflow-block"),
  ).toBe("p1-b2");
  expect(host.querySelector("[data-link-quote]")?.textContent?.trim()).toBe(
    "Some other text.",
  );
  expect(api.readingLinks).toHaveBeenCalledTimes(2);
});

it("prioritizes a cited original sentence until the translation hit is revisited", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap).mockResolvedValueOnce(linkedBranches);
  vi.mocked(api.readingLinks).mockResolvedValueOnce([linkedPair]);
  await renderFoldablePaper();
  const hits = await fixture.ready!.search("第二句");
  await renderFoldablePaper(hits);
  const focus = () => fixture.ready!.focusLocation!(hits[0].location);
  const row = () => host.querySelector('[data-reflow-block="p1-b1"]')!;
  await act(focus);
  expect(row().textContent).toContain("第二句。");
  await click("全文");
  await click("思维导图");
  await click("证据链");
  vi.useFakeTimers();
  try {
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".chain-citation button")!.click(),
    );
    expect(row().querySelector("[data-link-quote]")?.textContent?.trim()).toBe(
      "Second sentence.",
    );
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(row().hasAttribute("data-map-destination")).toBe(false);
    expect(row().querySelector(".level-quotes")?.textContent).toContain(
      "Second sentence.",
    );
  } finally {
    vi.useRealTimers();
  }
  expect(row().hasAttribute("data-search-hit")).toBe(false);
  await act(focus);
  expect(row().hasAttribute("data-search-hit")).toBe(true);
  expect(row().textContent).toContain("第二句。");
});

it("rejects stale link anchors and aborts generation when leaving the chain", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap).mockResolvedValueOnce(linkedBranches);
  vi.mocked(api.readingLinks)
    .mockResolvedValueOnce([
      { ...linkedPair, to: { blockId: "p1-b2", index: 55 } },
    ])
    .mockResolvedValueOnce(null)
    .mockImplementationOnce(() => new Promise(() => {}));
  await renderFoldablePaper();
  await click("思维导图");
  await click("证据链");
  expect(host.querySelector(".map-prompt")?.textContent).toContain("已变更");
  expect(host.querySelector(".chain-peer")).toBeNull();
  await click("结构导图");
  await click("证据链");
  await click("生成证据链");
  await click("智能导图");
  expect(vi.mocked(api.readingLinks).mock.calls[2][2].aborted).toBe(true);
  expect(host.querySelector(".map-claim")?.textContent).toContain("实验条件");
});

it("moves through all cached links and returns to the selected map point", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([
    ...allInsights,
    {
      ...levelExample,
      blockId: "p1-b3",
      source: "More evidence 3.",
      evidence: ["More evidence 3."],
    },
  ]);
  vi.mocked(api.readingMap).mockResolvedValueOnce([
    ...linkedBranches,
    {
      title: "补充实验",
      points: [{ title: "消融", summary: "消融结果", sources: ["p1-b3"] }],
    },
  ]);
  vi.mocked(api.readingLinks).mockResolvedValueOnce([
    linkedPair,
    {
      ...linkedPair,
      from: { blockId: "p1-b3", index: 0 },
      kind: "support",
      reason: "复现结果",
    },
  ]);
  await renderFoldablePaper([], "levels", 1);
  await click("思维导图");
  await click("证据链");
  expect(host.querySelectorAll(".chain-peer")).toHaveLength(2);
  await click("对照原文");
  expect(adapter.hoverBlock).toHaveBeenCalledWith("p1-b2");
  await click("下一条关联");
  expect(host.querySelector(".chain-reason")?.textContent).toContain(
    "复现结果",
  );
  await click("以另一端为中心");
  expect(adapter.hoverBlock).toHaveBeenCalledWith("p1-b3");
  await click("在智能导图中查看");
  expect(host.querySelector(".map-link-preview")?.textContent).toContain(
    "复现结果",
  );
  expect(host.querySelectorAll(".map-node[data-linked]")).toHaveLength(2);
  await click("关闭关联");
  expect(host.querySelector(".map-claim")?.textContent).toContain("消融结果");
  expect(api.readingLinks).toHaveBeenCalledTimes(1);
});

it("connects visible claims and preserves the selected link and expanded tree on a round trip", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap).mockResolvedValueOnce(linkedBranches);
  vi.mocked(api.readingLinks).mockResolvedValueOnce([linkedPair]);
  await renderFoldablePaper();
  await click("思维导图");
  await click("智能导图");
  expect(host.querySelectorAll(".map-link-count")).toHaveLength(2);
  expect(host.querySelector(".map-arc")?.getAttribute("data-kind")).toBe(
    "limit",
  );
  expect(host.querySelectorAll(".map-leaf")).toHaveLength(1);
  await click("结论 · 1 条关联");
  expect(host.querySelector(".map-link-preview")?.textContent).toContain(
    linkedPair.reason,
  );
  await click("关联依据");
  expect(host.querySelector(".chain-focus")?.textContent).toContain("实验结论");
  await click("智能导图");
  expect(host.querySelector(".map-link-preview")?.textContent).toContain(
    linkedPair.reason,
  );
  await click("关闭关联");
  expect(host.querySelectorAll(".map-leaf")).toHaveLength(1);
  expect(api.readingLinks).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.readingLinks).mock.calls[0][3]).toBe(false);
});

it("exposes only cited paragraphs in Topics and Points and opens their exact map pair", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([
    ...allInsights,
    {
      ...levelExample,
      blockId: "p1-b3",
      source: "More evidence 3.",
      evidence: ["More evidence 3."],
    },
  ]);
  vi.mocked(api.readingMap).mockResolvedValueOnce([
    {
      title: "实验",
      points: [
        { ...linkedBranches[0].points[0], sources: ["p1-b1", "p1-b3"] },
        linkedBranches[0].points[1],
      ],
    },
  ]);
  vi.mocked(api.readingLinks).mockResolvedValueOnce([linkedPair]);
  await renderFoldablePaper([], "levels", 1);
  await click("要点");
  expect(host.querySelectorAll(".level-links")).toHaveLength(2);
  expect(
    host.querySelector('[data-reflow-block="p1-b3"] .level-links'),
  ).toBeNull();
  await click("1 条关联");
  const popup = () => document.querySelector(".level-link-list")!;
  expect(popup().textContent).toContain(linkedPair.reason);
  await act(async () =>
    popup().querySelector<HTMLButtonElement>("[data-kind] button")!.click(),
  );
  expect(
    host
      .querySelector("[data-map-destination]")
      ?.getAttribute("data-reflow-block"),
  ).toBe("p1-b2");
  expect(host.querySelector(".level-paper")?.getAttribute("data-detail")).toBe(
    "point",
  );
  await click("主题");
  await click("1 条关联");
  await act(async () =>
    popup()
      .querySelector<HTMLButtonElement>('[aria-label="在智能导图中查看"]')!
      .click(),
  );
  expect(host.querySelector(".map-link-preview")?.textContent).toContain(
    linkedPair.reason,
  );
  expect(api.readingLinks).toHaveBeenCalledTimes(1);
});

it("remembers the selected argument independently of the current reading location", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap).mockResolvedValueOnce([
    {
      title: "实验",
      points: [
        { title: "一", summary: "对照实验", sources: ["p1-b1"] },
        { title: "二", summary: "验证实验", sources: ["p1-b2"] },
      ],
    },
  ]);
  await renderFoldablePaper();
  await click("思维导图");
  await click("智能导图");
  await act(async () =>
    host
      .querySelectorAll<HTMLButtonElement>(".map-section[data-claim]")[1]
      .click(),
  );
  expect(host.querySelector(".map-claim")?.textContent).toBe("验证实验");
  await click("结构导图");
  await click("智能导图");
  expect(host.querySelector(".map-claim")?.textContent).toBe("验证实验");
  await click("定位阅读位置");
  expect(host.querySelector(".map-claim")?.textContent).toBe("对照实验");
});

it("shares the saved map between Topics and Points without rewriting the paragraph", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap).mockResolvedValueOnce(mapExample);
  await renderFoldablePaper();
  expect(host.querySelector(".level-index")).toBeNull();
  await click("主题");
  await click("跨段归纳");
  expect(document.querySelector(".level-arguments")?.textContent).toContain(
    "共同观察",
  );
  await click("跨段归纳");
  await click("要点");
  expect(host.querySelector(".level-takeaway")?.textContent).toBe(
    levelExample.takeaway,
  );
  await click("跨段归纳");
  const point = document.querySelector<HTMLButtonElement>(
    ".level-arguments button",
  )!;
  expect(point.textContent).toContain("观察到加速");
  await act(async () => point.click());
  expect(
    host.querySelector("[data-selected].map-section")?.textContent,
  ).toContain("共同观察");
  expect(api.readingMap).toHaveBeenCalledTimes(1);
});

it("aborts an unfinished map and allows a retry after a failed generation", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce(allInsights);
  vi.mocked(api.readingMap)
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("导图失败"))
    .mockImplementationOnce(() => new Promise(() => {}));
  await renderFoldablePaper();
  await click("思维导图");
  await click("智能导图");
  await click("生成智能导图");
  expect(host.querySelector(".map-prompt [role=alert]")?.textContent).toBe(
    "导图失败",
  );
  await click("生成智能导图");
  await click("停止生成");
  expect(vi.mocked(api.readingMap).mock.calls[2][2].aborted).toBe(true);
});

it("typesets inline math in topic buttons and leaves prices alone", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([
    { ...levelExample, topic: "秩 $r$ 和 $W_q$ 的成本从 $10 到 $20" },
  ]);
  await renderFoldablePaper();
  await click("思维导图");
  await act(async () => vi.dynamicImportSettled());
  const node = host.querySelector(".map-leaf")!;
  expect(
    Array.from(node.querySelectorAll("[data-tex]"), (el) =>
      el.getAttribute("data-tex"),
    ),
  ).toEqual(["r", "W_q"]);
  expect(node.textContent).toContain("从 $10 到 $20");
});

it("pages a long branch, opens the exact paragraph and restores its group", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([levelExample]);
  await renderFoldablePaper([], "levels", 9);
  await click("思维导图");
  const leaves = () => host.querySelectorAll<HTMLButtonElement>(".map-leaf");
  expect(leaves().length).toBe(6);
  await click("下一组");
  expect(leaves().length).toBe(5);
  expect(host.querySelector(".map-pager")?.textContent).toBe("2 / 2");
  await act(async () => leaves()[4].click());
  expect(
    host
      .querySelector("[data-map-destination]")
      ?.getAttribute("data-reflow-block"),
  ).toBe("p1-b11");
  await click("思维导图");
  expect(host.querySelector(".map-pager")?.textContent).toBe("2 / 2");
  await click("上一组");
  await click("定位阅读位置");
  expect(host.querySelector(".map-pager")?.textContent).toBe("2 / 2");
  expect(api.readingLevels).toHaveBeenCalledTimes(1);
});

it("reopens a topic at Key, preserving the map and the original PDF adapter", async () => {
  vi.mocked(api.readingLevels).mockResolvedValueOnce([levelExample]);
  await renderFoldablePaper();
  const original = fixture.ready;
  await click("主题");
  await click("思维导图");
  const section = () => host.querySelector<HTMLButtonElement>(".map-section")!;
  const leaf = () => host.querySelector<HTMLButtonElement>(".map-leaf");
  expect(leaf()?.textContent).toContain(levelExample.topic);
  expect(leaf()?.getAttribute("aria-current")).toBe("location");
  expect(host.querySelector(".paper-map .level-ai")?.textContent).toContain(
    "AI 1/2",
  );
  await click("AI 提炼");
  expect(document.body.textContent).toContain("继续提炼");
  expect(api.readingLevels).toHaveBeenCalledTimes(1);
  await click("AI 提炼");
  await click("放大");
  const scale = host.querySelector(".map-zoom")?.textContent;
  const viewport = host.querySelector<HTMLElement>(".map-viewport")!;
  await act(async () => section().click());
  expect(leaf()).toBeNull();
  viewport.scrollTop = 82;
  await click("返回正文");
  expect(host.querySelector(".level-paper")?.getAttribute("data-detail")).toBe(
    "topic",
  );
  await click("思维导图");
  expect(section().getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector(".map-zoom")?.textContent).toBe(scale);
  expect(host.querySelector(".map-viewport")?.scrollTop).toBe(82);
  await act(async () => section().click());
  await act(async () => leaf()!.click());
  expect(host.querySelector(".paper-map")).toBeNull();
  expect(host.querySelector(".level-paper")?.getAttribute("data-detail")).toBe(
    "key",
  );
  expect(host.textContent).toContain(levelExample.reason);
  expect(events.location).toHaveBeenCalledWith(
    expect.objectContaining({ reflowBlockId: "p1-b1" }),
    expect.any(Number),
  );
  expect(fixture.ready).toBe(original);
  expect(
    host
      .querySelector("[data-map-destination]")
      ?.getAttribute("data-reflow-block"),
  ).toBe("p1-b1");
  await click("思维导图");
  await act(async () => {
    host
      .querySelector(".map-viewport")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
  });
  expect(host.querySelector(".paper-map")).toBeNull();
  expect(api.readingLevels).toHaveBeenCalledTimes(1);
});

async function selectPaper(
  first: Element,
  last = first,
  backward = false,
  partial = false,
) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  const firstText = (element: Element) =>
    document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!;
  const start = partial ? firstText(first) : first;
  const end = partial ? firstText(last) : last;
  const from = partial ? 1 : 0;
  const to = partial ? 3 : last.childNodes.length;
  if (backward) selection.setBaseAndExtent(end, to, start, from);
  else selection.setBaseAndExtent(start, from, end, to);
  Object.assign(selection.getRangeAt(0), {
    getBoundingClientRect: () => new DOMRect(10, 10, 100, 20),
  });
  await act(async () =>
    (backward ? first : last).dispatchEvent(
      new MouseEvent("pointerup", { bubbles: true }),
    ),
  );
  return fixture.ready!.getSelection()!;
}

it.each(["看原句", "暂无对应译文，查看原文"])(
  "restores nonadjacent source marks from %s in the excerpt and original",
  async (action) => {
    const source = "First sentence. Omitted sentence. Second sentence.";
    const evidence = ["First sentence.", "Second sentence."];
    fixture.translations[0].sentences = [{ source, target: "合并译文。" }];
    vi.mocked(api.readingLevels).mockResolvedValueOnce([
      { ...levelExample, source, evidence },
    ]);
    await renderFoldablePaper([], "levels", 0, [], source);
    await click(action === "看原句" ? "要点" : "简述");
    await click(action);
    const excerpt = host.querySelector(
      '[data-reflow-block="p1-b1"] [data-reflow-source]',
    );
    expect(excerpt).toBeTruthy();
    const selection = await selectPaper(excerpt!);
    expect(selection.location).toMatchObject({
      sourceAnchors: evidence.map((source) => ({ blockId: "p1-b1", source })),
    });
    const ranges = () =>
      pdfSourceMarkRanges(
        host,
        { kind: "highlight", location: selection.location } as Parameters<
          typeof pdfSourceMarkRanges
        >[1],
        [{ id: "p1-b1", page: 1, text: source } as PDFBlock],
        adapter,
      ).map((r) => r.toString().trim());
    expect(ranges()).toEqual(evidence);
    await click("切换到原文");
    await click("全文");
    expect(ranges()).toEqual(evidence);
  },
);

it.each([
  ["Models win. Models win.", "Models win.", "Models"],
  [
    "First sentence. Models use $x$ in tests.",
    "Models use $x$ in tests.",
    "Models",
  ],
  [
    "First sentence. Models use $x$ in tests.",
    "Models use $x$ in tests.",
    "tests",
  ],
])(
  "anchors the selected evidence in %s at %s (%s)",
  async (source, quote, word) => {
    const row = {
      ...levelExample,
      source,
      evidence: [quote],
      evidenceIndexes: [1],
    };
    vi.mocked(api.readingLevels).mockResolvedValueOnce([row]);
    await renderFoldablePaper([], "levels", 0, [], source);
    await click("要点");
    await click("看原句");
    const sentence = host.querySelector(
      ".level-quotes [data-source-sentence]",
    )!;
    const walker = document.createTreeWalker(sentence, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && !node.textContent?.includes(word)) node = walker.nextNode();
    const offset = node!.textContent!.indexOf(word);
    const range = document.createRange();
    range.setStart(node!, offset);
    range.setEnd(node!, offset + word.length);
    Object.assign(range, { getBoundingClientRect: () => new DOMRect() });
    window.getSelection()!.addRange(range);
    await act(async () =>
      sentence.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
    );
    const { location } = fixture.ready!.getSelection()!;
    expect(location).toMatchObject({
      sourceAnchors: [
        { text: source, start: source.lastIndexOf(word), source: word },
      ],
    });
    const painted = pdfSourceMarkRanges(
      host,
      { kind: "highlight", location } as Parameters<
        typeof pdfSourceMarkRanges
      >[1],
      [{ id: "p1-b1", page: 1, text: source } as PDFBlock],
      adapter,
    );
    expect(painted.map((r) => r.toString())).toEqual([word]);
  },
);

it("keeps a repeated word in the original evidence sentence when switching to full text", async () => {
  const source = "Models need data. Models improve models.";
  const evidence = ["Models improve models."];
  fixture.translations[0].sentences = [{ source, target: "合并译文。" }];
  vi.mocked(api.readingLevels).mockResolvedValueOnce([
    { ...levelExample, source, evidence },
  ]);
  await renderFoldablePaper([], "levels", 0, [], source);
  await click("要点");
  await click("看原句");
  const sentence = host.querySelector(".level-quotes [data-source-sentence]")!;
  const range = document.createRange();
  range.setStart(sentence.firstChild!, 0);
  range.setEnd(sentence.firstChild!, 6);
  Object.assign(range, { getBoundingClientRect: () => new DOMRect() });
  window.getSelection()!.addRange(range);
  await act(async () =>
    sentence.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
  );
  const { location } = fixture.ready!.getSelection()!;
  const ranges = () =>
    pdfSourceMarkRanges(
      host,
      { kind: "highlight", location } as Parameters<
        typeof pdfSourceMarkRanges
      >[1],
      [{ id: "p1-b1", page: 1, text: source } as PDFBlock],
      adapter,
    );
  expect(ranges()[0].toString()).toBe("Models");
  await click("切换到原文");
  await click("全文");
  const prefix = document.createRange();
  prefix.selectNodeContents(host.querySelector("[data-reflow-source]")!);
  prefix.setEnd(ranges()[0].startContainer, ranges()[0].startOffset);
  expect(prefix.toString()).toBe("Models need data. ");
});

it("keeps mixed folded and expanded selection text in reading order", async () => {
  await renderFoldablePaper();
  await click("切换到原文");
  await click("要点");
  await click("展开此段");
  const first = host.querySelector("[data-reflow-source]")!;
  const last = host.querySelector("[data-level-excerpt]")!;
  const selection = await selectPaper(first, last);
  expect(selection.text).toBe(
    [first, last].map((node) => node.textContent!.trim()).join("\n\n"),
  );
  expect(selection.parts).toHaveLength(2);
});

async function renderBilingualPaper() {
  await renderFoldablePaper();
  await act(async () =>
    fixture.push!({
      event: "translation",
      data: {
        blockId: "p1-b2",
        sourceHash: "hash2",
        status: "complete",
        sentences: [
          {
            source: "A second paragraph. Some other text.",
            target: "第三句。",
          },
        ],
      },
    }),
  );
}

async function saveLevelNote(
  kind: "note" | "question",
  selection: ReaderSelection,
) {
  const prepared = await fixture.ready!.prepareAnnotation!(selection);
  const saved: Annotation[] = [];
  // Workspace saves a single written annotation, unlike independent highlights.
  await saveAnnotationParts(
    pdfNoteSelection(prepared),
    async (part) => {
      const [input] = annotationRequests(
        kind,
        part,
        selection.location,
        "Comment",
        "#e6b94c",
      );
      return JSON.parse(
        JSON.stringify({
          ...input,
          id: "saved",
          documentId: "doc",
          createdAt: "now",
        }),
      ) as Annotation;
    },
    (row) => saved.push(row),
    () => {},
  );
  return saved;
}

async function renderMixedPaper(extra = 0) {
  const text = [
    levelExample.source,
    "A second paragraph. Some other text.",
    ...(extra ? ["More evidence 3."] : []),
  ];
  const blocks = text.map(
    (text, i) => ({ id: "p1-b" + (i + 1), page: 1, text }) as PDFBlock,
  );
  fixture.translations = [
    fixture.translations[0],
    ...blocks.slice(1).map((block, i): TranslationBlock => ({
      blockId: block.id,
      sourceHash: "hash" + (i + 2),
      status: "complete",
      sentences: [
        { source: block.text, target: i ? "更多证据。" : "第三句。" },
      ],
    })),
  ];
  const render = (hits: SearchResult[] = [], saved: Annotation[] = []) =>
    renderFoldablePaper(hits, "levels", extra, saved);
  await render();
  await act(async () =>
    fixture.push!({ event: "snapshot", data: fixture.translations }),
  );
  return { blocks, render };
}

it.each([
  ["note", "source hit"],
  ["question", "source hit"],
  ["note", "translation hit"],
  ["question", "translation hit"],
  ["note", "quotes"],
  ["question", "quotes"],
] as const)(
  "restores mixed rows in a %s after reopening (%s)",
  async (kind, scenario) => {
    const sourceHit = scenario === "source hit";
    const quotes = scenario === "quotes";
    const extra = sourceHit ? 1 : 0;
    const { blocks, render } = await renderMixedPaper(extra);
    if (scenario === "translation hit") await click("切换到原文");
    await click("要点");
    if (quotes) {
      await click("看原句");
    } else {
      const hits = await fixture.ready!.search(sourceHit ? "First" : "第一句");
      expect(hits.map((h) => h.blockId)).toEqual(["p1-b1"]);
      await render(hits);
      if (sourceHit) await click("展开此段");
    }
    const first = host.querySelector(
      quotes
        ? "[data-level-excerpt]"
        : sourceHit
          ? "[data-reflow-source]"
          : "[data-translation-block]",
    )!;
    const last = host.querySelector(
      quotes ? ".level-quotes [data-reflow-source]" : "[data-level-excerpt]",
    )!;
    const saved = await saveLevelNote(kind, await selectPaper(first, last));
    expect(saved).toHaveLength(1);
    const highlights = () => [
      levelAnnotationRanges(host, saved).map(({ range }) => range.toString()),
      pdfSourceMarkRanges(host, saved[0], blocks, adapter).map((r) =>
        r.toString(),
      ),
      translatedAnnotationRanges(host, saved, fixture.translations).map(
        ({ range }) => range.toString(),
      ),
    ];
    const before = highlights();
    expect(before.map((ranges) => ranges.length)).toEqual(
      quotes ? [1, 2, 0] : sourceHit ? [1, 1, 1] : [1, 0, 1],
    );
    await act(async () => root.unmount());
    root = createRoot(host);
    await render([], saved);
    await act(async () => fixture.ready!.jumpToAnnotation!(saved[0].location));
    const after = highlights();
    expect(after.map((ranges) => ranges.length)).toEqual(
      before.map((ranges) => ranges.length),
    );
    expect(after).toEqual(before);
  },
);

it.each([
  ["note", "source"],
  ["question", "source"],
  ["note", "translation"],
  ["question", "translation"],
] as const)(
  "restores both highlights of one mixed level %s on the %s side",
  async (kind, side) => {
    await renderBilingualPaper();
    const source = side === "source";
    if (source) await click("切换到原文");
    await click("要点");
    await click("展开此段");
    const expanded = host.querySelector(
      source ? "[data-reflow-source]" : "[data-translation-block]",
    )!;
    const folded = host.querySelector("[data-level-excerpt]")!;
    const selection = await selectPaper(expanded, folded);
    const saved = await saveLevelNote(kind, selection);
    const quote = expanded.textContent!.trim();
    const excerpt = folded.textContent!.trim();
    expect(saved).toHaveLength(1);
    const [row] = saved;
    expect(row).toMatchObject({
      kind,
      note: "Comment",
      quote: [quote, excerpt].join("\n\n"),
    });
    expect(row.location).toMatchObject({
      level: { ranges: [{ blockId: "p1-b2" }] },
      ...(source
        ? { sourceAnchors: [{ blockId: "p1-b1" }] }
        : { translation: { ranges: [{ blockId: "p1-b1" }] } }),
    });
    await click("全文");
    await click(source ? "切换到译文" : "切换到原文");
    await renderFoldablePaper([], "levels", 0, saved);
    await act(async () => fixture.ready!.jumpToAnnotation!(row.location));
    expect(
      levelAnnotationRanges(host, saved).map(({ range }) =>
        range.toString().trim(),
      ),
    ).toEqual([excerpt]);
    const marks = source
      ? pdfSourceMarkRanges(
          host,
          row,
          [{ id: "p1-b1", page: 1, text: levelExample.source } as PDFBlock],
          adapter,
        )
      : translatedAnnotationRanges(host, saved, fixture.translations).map(
          ({ range }) => range,
        );
    expect(marks.map((range) => range.toString().trim()).join("")).toBe(quote);
  },
);

for (const partial of [false, true])
  it.each([
    ["note", "source", false],
    ["note", "source", true],
    ["question", "source", false],
    ["question", "source", true],
    ["note", "translation", false],
    ["note", "translation", true],
    ["question", "translation", false],
    ["question", "translation", true],
  ] as const)(
    `restores both expanded languages of a %s without a folded excerpt (%s first, backward=%s, partial=${partial})`,
    async (kind, firstSide, backward) => {
      const { blocks, render } = await renderMixedPaper();
      const sourceFirst = firstSide === "source";
      if (!sourceFirst) await click("切换到原文");
      await click("要点");
      const hits = await fixture.ready!.search(
        sourceFirst ? "First" : "第一句",
      );
      await render(hits);
      await click("展开此段");
      expect(host.querySelector("[data-level-excerpt]")).toBeNull();
      const source = host.querySelector("[data-reflow-source]")!;
      const target = host.querySelector("[data-translation-block]")!;
      const [first, last] = sourceFirst ? [source, target] : [target, source];
      const selection = await selectPaper(first, last, backward, partial);
      const firstText = first.textContent!.slice(partial ? 1 : 0).trim();
      const lastText = last
        .textContent!.slice(0, partial ? 3 : undefined)
        .trim();
      const [sourceText, targetText] = sourceFirst
        ? [firstText, lastText]
        : [lastText, firstText];
      const marks = annotationRequests(
        "underline",
        selection,
        selection.location,
        "",
        "#e6b94c",
      );
      expect(marks.map((mark) => mark.quote)).toEqual([sourceText, targetText]);
      expect(marks[0].location).not.toHaveProperty("translation");
      expect(marks[1].location).not.toHaveProperty("sourceAnchors");
      const saved = await saveLevelNote(kind, selection);
      expect(saved).toHaveLength(1);
      expect(saved[0].location).not.toHaveProperty("level");
      expect(saved[0]).toMatchObject({ kind, quote: selection.text });
      expect(saved[0].quote).toContain(sourceText);
      expect(saved[0].quote).toContain(targetText);
      await act(async () => root.unmount());
      root = createRoot(host);
      await render([], saved);
      await click("切换到原文");
      await act(async () =>
        fixture.ready!.jumpToAnnotation!(saved[0].location),
      );
      expect
        .soft(
          pdfSourceMarkRanges(host, saved[0], blocks, adapter)
            .map((range) => range.toString().trim())
            .join(""),
        )
        .toBe(sourceText);
      expect
        .soft(
          translatedAnnotationRanges(host, saved, fixture.translations)
            .map(({ range }) => range.toString().trim())
            .join(""),
        )
        .toBe(targetText);
      expect.soft(saved[0].location).toMatchObject({
        sourceAnchors: [{ blockId: sourceFirst ? "p1-b1" : "p1-b2" }],
        translation: { ranges: [{ blockId: sourceFirst ? "p1-b2" : "p1-b1" }] },
      });
    },
  );

it.each(["source", "translation"])(
  "keeps a single expanded %s selection on its own side",
  async (side) => {
    await renderMixedPaper();
    const source = side === "source";
    if (source) await click("切换到原文");
    await click("全文");
    const row = host.querySelector(
      source ? "[data-reflow-source]" : "[data-translation-block]",
    )!;
    const selection = await selectPaper(row);
    expect(selection.parts).toBeUndefined();
    const saved = await saveLevelNote("note", selection);
    expect(saved).toHaveLength(1);
    expect(saved[0].location).toHaveProperty(
      source ? "sourceAnchors" : "translation",
    );
    expect(saved[0].location).not.toHaveProperty(
      source ? "translation" : "sourceAnchors",
    );
  },
);

it.each(["source", "translation"])(
  "restores all paragraphs of a %s mark over hits on the other side",
  async (side) => {
    await renderBilingualPaper();
    await click("全文");
    const source = side === "source";
    if (source) await click("切换到原文");
    const selector = source
      ? "[data-reflow-source]"
      : "[data-translation-block]";
    const rows = host.querySelectorAll(selector);
    const { location } = await selectPaper(rows[0], rows[1]);
    const hits = await fixture.ready!.search(source ? "第三句" : "Some other");
    await renderFoldablePaper(hits);
    expect(host.querySelectorAll(selector)).toHaveLength(1);
    await act(async () => fixture.ready!.jumpToAnnotation!(location));
    expect(host.querySelectorAll(selector)).toHaveLength(2);
    await act(async () => fixture.ready!.focusLocation!(hits[0].location));
    expect(host.querySelectorAll(selector)).toHaveLength(1);
  },
);

it("restores every folded annotation range over search hits until search resumes", async () => {
  await renderBilingualPaper();
  await click("切换到原文");
  await click("要点");
  const rows = host.querySelectorAll("[data-level-excerpt]");
  const { location } = await selectPaper(rows[0], rows[1]);
  const hits = await fixture.ready!.search("句");
  await renderFoldablePaper(hits);
  await act(async () => fixture.ready!.focusLocation!(hits[0].location));
  expect(host.querySelectorAll("[data-level-excerpt]")).toHaveLength(0);

  await act(async () => fixture.ready!.jumpToAnnotation!(location));
  const marks = levelAnnotationRanges(host, [
    { kind: "highlight", location } as Parameters<
      typeof levelAnnotationRanges
    >[1][number],
  ]);
  expect(marks.map(({ range }) => range.toString())).toEqual(
    Array.from(rows, (node) => node.textContent),
  );
  // Expanding the first paragraph moves the nearby second hit down.
  useReaderStore.getState().setTheme({ reducedMotion: true });
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const second = host.querySelector<HTMLElement>(
    '[data-reflow-block="p1-b2"]',
  )!;
  pane.scrollTop = 0;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  second.getBoundingClientRect = () => {
    const top = host.querySelector("[data-level-excerpt]") ? 300 : 400;
    return new DOMRect(0, top - pane.scrollTop, 600, 40);
  };
  const nearby = hits.find((hit) => hit.blockId === "p1-b2")!.location;
  expect(fixture.ready!.isNear?.(nearby)).toBe(true);
  await act(async () => fixture.ready!.focusLocation!(nearby));
  expect(pane.scrollTop).toBe(120);
  expect(
    host.querySelector('[data-reflow-block="p1-b1"]')?.textContent,
  ).toContain("第一句。");
  await act(async () => fixture.ready!.jumpToAnnotation!(location));
  await renderFoldablePaper(await fixture.ready!.search("第三句"));
  expect(host.querySelectorAll("[data-level-excerpt]")).toHaveLength(1);
  expect(
    host.querySelector('[data-reflow-block="p1-b2"]')?.textContent,
  ).toContain("第三句。");
});

it("closes the map before measuring a repeated search hit", async () => {
  await renderFoldablePaper();
  const hits = await fixture.ready!.search("First");
  await renderFoldablePaper(hits);
  const focus = () => fixture.ready!.focusLocation!(hits[0].location);
  await act(focus);
  await click("思维导图");
  expect(host.querySelector(".paper-map")).not.toBeNull();
  const row = host.querySelector<HTMLElement>('[data-reflow-block="p1-b1"]')!;
  const measuredUnderMap: boolean[] = [];
  row.getBoundingClientRect = () => {
    measuredUnderMap.push(!!host.querySelector(".paper-map"));
    return new DOMRect(0, 300, 600, 40);
  };
  await act(focus);
  expect(measuredUnderMap).toContain(false);
  expect(measuredUnderMap).not.toContain(true);
});

it("keeps a retained translation readable and searchable after a failed retry", async () => {
  await renderFoldablePaper();
  const row = () => host.querySelector('[data-reflow-block="p1-b1"]')!;
  const failed = {
    ...fixture.translations[0],
    status: "failed" as const,
    error: "retry failed",
  };
  await act(async () => fixture.push!({ event: "snapshot", data: [failed] }));
  await click("全文");
  expect(row().textContent).toContain("第一句。");
  expect(row().textContent).toContain("retry failed");
  await click("切换到原文");
  expect(row().textContent).toContain("First sentence.");
  const hits = await fixture.ready!.search("第二句");
  expect(hits[0]?.side).toBe("translation");
  await renderFoldablePaper(hits);
  await act(async () => fixture.ready!.focusLocation!(hits[0].location));
  expect(row().textContent).toContain("第二句。");
  await renderFoldablePaper();
  await click("切换到译文");
  await act(async () =>
    fixture.push!({ event: "snapshot", data: [{ ...failed, sentences: [] }] }),
  );
  expect(row().textContent).toContain("First sentence.");
  expect(host.querySelector('[aria-label="切换到原文"]')).toBeNull();
});

it("follows either bilingual search hit and allows manual language changes", async () => {
  fixture.translations[0].sentences[0].target = "First 译文";
  await renderFoldablePaper();
  const hits = await fixture.ready!.search("First");
  expect(hits.map((hit) => hit.side)).toEqual(["source", "translation"]);
  await renderFoldablePaper(hits);
  const row = () =>
    host.querySelector('[data-reflow-block="p1-b1"]')!.textContent;
  expect(row()).toContain("First 译文");
  useReaderStore.getState().setTheme({ reducedMotion: true });
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const first = host.querySelector<HTMLElement>('[data-reflow-block="p1-b1"]')!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  first.getBoundingClientRect = () =>
    new DOMRect(
      0,
      300 - pane.scrollTop,
      600,
      row()?.includes("译文") ? 40 : 160,
    );
  await act(async () => fixture.ready!.focusLocation!(hits[0].location));
  expect(row()).toContain("First sentence.");
  expect(pane.scrollTop).toBe(80);
  await act(async () => fixture.ready!.focusLocation!(hits[1].location));
  expect(row()).toContain("First 译文");
  expect(pane.scrollTop).toBe(20);
  await click("切换到原文");
  expect(row()).toContain("First sentence.");
  await click("切换到译文");
  expect(row()).toContain("First 译文");
});

function observePaperRows() {
  let notify: IntersectionObserverCallback;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(row: Element) {
        if (row.hasAttribute("data-level-row")) notify = this.callback;
      }
      unobserve() {}
      disconnect() {}
    },
  );
  return async (isIntersecting: boolean, selector = "[data-level-row]") => {
    const entries = Array.from(
      host.querySelectorAll(selector),
      (target) =>
        ({
          target,
          isIntersecting,
          boundingClientRect: target.getBoundingClientRect(),
        }) as IntersectionObserverEntry,
    );
    await act(async () => notify(entries, {} as IntersectionObserver));
  };
}

it.each(["metaKey", "ctrlKey"])(
  "includes offscreen rows in %s+A and releases them after selection",
  async (modifier) => {
    const visible = observePaperRows();
    await renderFoldablePaper();
    await click("全文");
    await click("切换到原文");
    await visible(false);
    const pane = host.querySelector<HTMLElement>(".translation-document")!;
    const rows = () => pane.querySelectorAll("[data-reflow-source]");
    expect(rows()).toHaveLength(0);
    const keys = {
      key: "a",
      [modifier]: true,
      bubbles: true,
      cancelable: true,
    };
    await act(async () =>
      pane.dispatchEvent(new KeyboardEvent("keydown", keys)),
    );
    const selected = window.getSelection()!;
    expect(selected.toString()).toContain(levelExample.source);
    expect(selected.toString()).toContain("A second paragraph.");
    Object.assign(selected.getRangeAt(0), {
      getBoundingClientRect: () => new DOMRect(10, 10, 100, 20),
    });
    await act(async () => pane.dispatchEvent(new KeyboardEvent("keyup", keys)));
    expect(fixture.ready!.getSelection()?.location).toMatchObject({
      sourceAnchors: [{ blockId: "p1-b1" }, { blockId: "p1-b2" }],
    });
    await act(async () => {
      selected.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(rows()).toHaveLength(0);
  },
);

it.each(["selectionchange", "pointerup"])(
  "fills a virtual gap before reading an extended selection on %s",
  async (event) => {
    const visible = observePaperRows();
    const later = ["A third paragraph.", "Outside the selection."].map(
      (text, i) => ({
        id: `p2-b${i + 1}`,
        label: "text",
        page: 2,
        text,
        bounds: { x: 0.1, y: 0.2 + i * 0.4, width: 0.6, height: 0.2 },
      }),
    );
    await renderFoldablePaper([], "levels", 0, [], levelExample.source, later);
    await click("全文");
    await click("切换到原文");
    await visible(
      true,
      '[data-reflow-block="p1-b1"],[data-reflow-block="p2-b1"]',
    );
    const rows = () => host.querySelectorAll("[data-reflow-source]");
    expect(rows()).toHaveLength(2);
    const [first, last] = rows();
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(last, last.childNodes.length);
    Object.assign(range, {
      getBoundingClientRect: () => new DOMRect(10, 10, 100, 20),
    });
    window.getSelection()!.addRange(range);
    if (event === "selectionchange") {
      await act(async () =>
        document.dispatchEvent(new Event("selectionchange")),
      );
      expect(range.toString()).toContain("A second paragraph.");
    }
    await act(async () =>
      last.dispatchEvent(
        new MouseEvent("pointerup", { bubbles: true, shiftKey: true }),
      ),
    );
    expect(fixture.ready!.getSelection()?.location).toMatchObject({
      sourceAnchors: [
        { blockId: "p1-b1" },
        { blockId: "p1-b2" },
        { blockId: "p2-b1" },
      ],
    });
    expect(rows()).toHaveLength(3);
    range.setEnd(first, first.childNodes.length);
    await act(async () => document.dispatchEvent(new Event("selectionchange")));
    expect(rows()).toHaveLength(2);
  },
);

it("keeps selected rows mounted outside the viewport until selection clears", async () => {
  const visible = observePaperRows();
  await renderFoldablePaper();
  await visible(true);
  await click("切换到原文");
  await click("要点");
  const rows = host.querySelectorAll("[data-level-excerpt]");
  const range = document.createRange();
  range.setStart(rows[0], 0);
  range.setEnd(rows[1], rows[1].childNodes.length);
  window.getSelection()!.addRange(range);
  const text = range.toString();
  await visible(false);
  expect(range.toString()).toBe(text);
  await act(async () => {
    window.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(host.querySelectorAll("[data-level-excerpt]")).toHaveLength(0);
});

it("retains every paragraph referenced by a folded mark outside the viewport", async () => {
  const visible = observePaperRows();
  await renderFoldablePaper([], "levels", 0, [
    {
      id: "folded",
      kind: "highlight",
      location: {
        type: "pdf",
        page: 1,
        level: {
          detail: "point",
          side: "source",
          ranges: ["p1-b1", "p1-b2"].map((blockId) => ({
            blockId,
            start: 0,
            end: 1,
            text: "A",
          })),
        },
      },
    } as NonNullable<
      ComponentProps<typeof PDFReadingView>["annotations"]
    >[number],
  ]);
  await visible(true);
  await click("切换到原文");
  await click("要点");
  await visible(false);
  expect(host.querySelectorAll("[data-level-excerpt]")).toHaveLength(2);
});
