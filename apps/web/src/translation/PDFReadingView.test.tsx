// @vitest-environment jsdom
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
import { api } from "@neoread/api";
import { mockClips } from "../speech/test-helpers";
import { SpeechPlayer } from "../speech/player";
import { ReadAloud } from "../speech/ReadAloud";
import {
  defaultTheme,
  type Document,
  type PDFBlock,
  type ReaderAdapter,
  type ReaderEvents,
  type ReaderTheme,
  type SearchResult,
  type TranslationBlock,
} from "@neoread/core";
import type { ReadingMode } from "./reading-mode";
const fixture = vi.hoisted(() => ({
  events: undefined as ReaderEvents | undefined,
  mounts: 0,
  setReadingMode: undefined as ((mode: ReadingMode) => void) | undefined,
  ready: undefined as ReaderAdapter | undefined,
  translations: [] as TranslationBlock[],
  push: undefined as
    | ((
        event:
          | { event: "snapshot"; data: TranslationBlock[] }
          | {
              event: "translation";
              data: TranslationBlock & { sequence?: number };
            }
          | {
              event: "preview";
              data: {
                blockId: string;
                sourceHash: string;
                sentences: TranslationBlock["sentences"];
                sequence?: number;
              };
            },
      ) => void)
    | undefined,
  signal: undefined as AbortSignal | undefined,
}));
vi.mock("@neoread/api", () => ({
  api: {
    speechConfig: vi.fn(async () => ({
      provider: "macos",
      revision: "test",
      model: "",
      voice: "",
      baseUrl: "",
      hasKey: false,
    })),
    synthesizeSpeech: vi.fn(async () => new Blob(["sample"])),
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
  blockImageURL: () => "",
  reportDiagnostic: vi.fn(),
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
import { PDFReadingView } from "./PDFReadingView";
import { EPUBBlockOverlay } from "../readers/epub-block-focus";
let root: Root, host: HTMLDivElement;
const events = { location: vi.fn(), selection: vi.fn(), readParagraph: vi.fn() };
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

it("reads only the clicked side in parallel and reflow, without changing selected text", async () => {
  const read = async (label: string) => {
    const button = host.querySelector<HTMLButtonElement>(
      `[aria-label="${label}"]`,
    )!;
    expect(button.textContent).toBe("");
    await act(async () => button.click());
  };
  await click("对照");
  expect(host.querySelector(".speech-paragraph")).toBeNull();
  await renderView({ ...defaultTheme, showSpeechButtons: true });
  expect(events.readParagraph).not.toHaveBeenCalled();
  await read("朗读这段译文");
  const target = { side: "translation" as const, blockId: "p1-b1", page: 1 };
  expect(events.readParagraph).toHaveBeenCalledExactlyOnceWith(target);
  const reader = fixture.ready!;
  expect(await reader.getSpeechPage!(1, true, "translation")).toEqual([
    { blockId: "p1-b1", text: "第一句。第二句。" },
  ]);
  await act(async () => reader.setSpeechParagraph!(target));
  expect(
    host.querySelector('[data-speaking="translation"] .translation-complete')
      ?.textContent,
  ).toBe("第一句。第二句。");
  await act(async () => reader.setSpeechParagraph!());
  expect(host.querySelector("[data-speaking]")).toBeNull();
  await click("重排");
  await read("朗读这段原文");
  const source = { ...target, side: "source" as const };
  expect(events.readParagraph).toHaveBeenLastCalledWith(source);
  expect(await reader.getSpeechPage!(1, true, "source")).toEqual([
    { blockId: "p1-b1", text: "First sentence. Second sentence." },
  ]);
  await act(async () => reader.setSpeechParagraph!(source));
  expect(
    host.querySelector('[data-speaking="source"] .reflow-source')?.textContent,
  ).toBe("First sentence. Second sentence.");
  await read("朗读这段译文");
  expect(events.readParagraph).toHaveBeenCalledTimes(3);
  await renderView({ ...defaultTheme, showSpeechButtons: false });
  expect(host.querySelector(".speech-paragraph")).toBeNull();
});

it.each(["source", "reflow"] as const)(
  "respects skipMath only in the reflowed source queue in %s mode",
  async (mode) => {
    const block = (label: string, text: string): PDFBlock => ({
      id: label,
      page: 1,
      label,
      text,
      bounds: { x: 0.1, y: 0.5, width: 0.3, height: 0.1 },
    });
    await renderView(
      { ...defaultTheme, sourceReflow: true, showSpeechButtons: true },
      [
        block("display_formula", "E=mc^2"),
        block("formula_number", "(1)"),
        block("inline_formula", "x+y"),
        { ...block("display_formula", ""), id: "blank" },
        block("header", "Journal"),
        block("text", "Next paragraph."),
      ],
    );
    await act(async () => fixture.setReadingMode!(mode));
    const reader = fixture.ready!;
    const first = {
      blockId: "p1-b1",
      text: "First sentence. Second sentence.",
    };
    const last = { blockId: "text", text: "Next paragraph." };
    expect(await reader.getSpeechPage!(1)).toEqual([first, last]);
    expect(await reader.getSpeechPage!(1, true, "source")).toEqual([
      first,
      last,
    ]);
    expect(await reader.getSpeechPage!(1, false, "source")).toEqual([
      first,
      { blockId: "display_formula", text: "E=mc^2" },
      { blockId: "formula_number", text: "(1)" },
      { blockId: "inline_formula", text: "x+y" },
      last,
    ]);
    expect(await reader.getSpeechPage!(1, false, "translation")).toEqual(
      mode === "source" ? [] : [{ blockId: "p1-b1", text: "第一句。第二句。" }],
    );
    const buttons = host.querySelectorAll('[aria-label="朗读这段原文"]');
    expect(buttons).toHaveLength(2);
    expect(
      host.querySelector('[data-label*="formula"] .speech-paragraph'),
    ).toBeNull();
  },
);

it.each(["source", "reflow"] as const)(
  "keeps reference blocks only in the reflowed source queue in %s mode",
  async (mode) => {
    const refBlock = (
      id: string,
      page: number,
      label: string,
      text: string,
    ): PDFBlock => ({
      id,
      page,
      label,
      text,
      bounds: { x: 0.1, y: 0.5, width: 0.8, height: 0.1 },
    });
    await renderView(
      { ...defaultTheme, sourceReflow: true, showSpeechButtons: true },
      [
        refBlock("p1-ref-title", 1, "reference", "References"),
        refBlock("p1-ref-1", 1, "reference_content", "[1] Vaswani et al. 2017."),
        refBlock("p2-ref-1", 2, "reference_content", "[2] Devlin et al. 2019."),
      ],
    );
    // Even if stale translations exist for preserved blocks, translation speech must skip them.
    await act(async () =>
      fixture.push!({
        event: "snapshot",
        data: [
          ...fixture.translations,
          {
            blockId: "p1-ref-1",
            sourceHash: "ref-hash",
            status: "complete",
            sentences: [
              {
                source: "[1] Vaswani et al. 2017.",
                target: "误译参考文献。",
              },
            ],
          },
        ],
      }),
    );
    await act(async () => fixture.setReadingMode!(mode));
    const reader = fixture.ready!;
    expect(await reader.getSpeechPage!(1, true, "source")).toEqual([
      { blockId: "p1-b1", text: "First sentence. Second sentence." },
      { blockId: "p1-ref-title", text: "References" },
      { blockId: "p1-ref-1", text: "[1] Vaswani et al. 2017." },
    ]);
    expect(await reader.getSpeechPage!(2, true, "source")).toEqual([
      { blockId: "p2-ref-1", text: "[2] Devlin et al. 2019." },
    ]);
    expect(await reader.getSpeechPage!(1, true, "translation")).toEqual(
      mode === "source" ? [] : [{ blockId: "p1-b1", text: "第一句。第二句。" }],
    );
    expect(reader.getSpeechBlockOrder!(1)).toEqual([
      "p1-b1",
      "p1-ref-title",
      "p1-ref-1",
    ]);
    expect(await reader.getSpeechPage!(2, true, "translation")).toEqual([]);
    for (const id of ["p1-ref-title", "p1-ref-1", "p2-ref-1"]) {
      expect(
        host.querySelector(
          `[data-reflow-block="${id}"] [aria-label="朗读这段原文"]`,
        ),
      ).not.toBeNull();
      expect(
        host.querySelector(
          `[data-reflow-block="${id}"] [aria-label="朗读这段译文"]`,
        ),
      ).toBeNull();
    }
    const refButton = host.querySelector<HTMLButtonElement>(
      '[data-reflow-block="p1-ref-1"] [aria-label="朗读这段原文"]',
    )!;
    await act(async () => refButton.click());
    expect(events.readParagraph).toHaveBeenLastCalledWith({
      side: "source",
      page: 1,
      blockId: "p1-ref-1",
    });
    await act(async () =>
      reader.setSpeechParagraph!({
        side: "source",
        page: 1,
        blockId: "p1-ref-1",
      }),
    );
    expect(
      host.querySelector('[data-speaking="source"] .reflow-original'),
    ).not.toBeNull();
  },
);

it.each(["source", "reflow"] as const)(
  "renders fallback text for imageless algorithm/chart blocks while excluding real charts and tables in %s mode",
  async (mode) => {
    const mkBlock = (
      id: string,
      label: string,
      text: string,
      image?: string,
    ): PDFBlock => ({
      id,
      page: 1,
      label,
      text,
      image,
      bounds: { x: 0.1, y: 0.5, width: 0.8, height: 0.1 },
    });
    await renderView(
      { ...defaultTheme, sourceReflow: true, showSpeechButtons: true },
      [
        mkBlock("p1-algo", "algorithm", "Body algorithm."),
        mkBlock("p1-chart-text", "chart", "Body chart."),
        mkBlock("p1-chart-img", "chart", "Image chart.", "chart.png"),
        mkBlock("p1-table", "table", "Raw table text."),
      ],
    );
    await act(async () => fixture.setReadingMode!(mode));
    const reader = fixture.ready!;
    expect(await reader.getSpeechPage!(1, true, "source")).toEqual([
      { blockId: "p1-b1", text: "First sentence. Second sentence." },
      { blockId: "p1-algo", text: "Body algorithm." },
      { blockId: "p1-chart-text", text: "Body chart." },
    ]);
    expect(await reader.getSpeechPage!(1, true, "translation")).toEqual(
      mode === "source" ? [] : [{ blockId: "p1-b1", text: "第一句。第二句。" }],
    );
    expect(reader.getSpeechBlockOrder!(1)).toEqual([
      "p1-b1",
      "p1-algo",
      "p1-chart-text",
      "p1-chart-img",
      "p1-table",
    ]);
    for (const [id, text] of [
      ["p1-algo", "Body algorithm."],
      ["p1-chart-text", "Body chart."],
    ]) {
      const row = host.querySelector(`[data-reflow-block="${id}"]`)!;
      expect(row.querySelector('[aria-label="朗读这段原文"]')).not.toBeNull();
      expect(row.querySelector('[aria-label="朗读这段译文"]')).toBeNull();
      expect(row.querySelector(".reflow-original")?.textContent).toContain(text);
    }
    for (const id of ["p1-chart-img", "p1-table"]) {
      const row = host.querySelector(`[data-reflow-block="${id}"]`)!;
      expect(row.querySelector('[aria-label="朗读这段原文"]')).toBeNull();
      expect(row.querySelector('[aria-label="朗读这段译文"]')).toBeNull();
    }
  },
);

it.each(["source", "reflow"] as const)(
  "maps paired formula_number speech highlight and scroll target to its display_formula row in %s mode",
  async (mode) => {
    await renderView(
      { ...defaultTheme, sourceReflow: true, showSpeechButtons: true },
      [
        {
          id: "eq-1",
          page: 1,
          label: "display_formula",
          text: "E=mc^2",
          bounds: { x: 0.1, y: 0.5, width: 0.5, height: 0.1 },
        },
        {
          id: "eq-num-1",
          page: 1,
          label: "formula_number",
          text: "(3)",
          bounds: { x: 0.65, y: 0.5, width: 0.1, height: 0.1 },
        },
      ],
    );
    await act(async () => fixture.setReadingMode!(mode));
    const reader = fixture.ready!;
    expect(host.querySelector('[data-reflow-block="eq-num-1"]')).toBeNull();
    expect(await reader.getSpeechPage!(1, false, "source")).toEqual([
      { blockId: "p1-b1", text: "First sentence. Second sentence." },
      { blockId: "eq-1", text: "E=mc^2" },
      { blockId: "eq-num-1", text: "(3)" },
    ]);
    const pane = host.querySelector<HTMLElement>(".translation-document")!;
    const formulaRow = host.querySelector<HTMLElement>(
      '[data-reflow-block="eq-1"]',
    )!;
    const original = formulaRow.querySelector<HTMLElement>(".reflow-original")!;
    pane.scrollTop = 0;
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 600, 400),
    );
    vi.spyOn(original, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 800, 600, 60),
    );
    await act(async () =>
      reader.setSpeechParagraph!({
        side: "source",
        page: 1,
        blockId: "eq-num-1",
      }),
    );
    expect(formulaRow.getAttribute("data-speaking")).toBe("source");
    expect(pane.scrollTop).toBeGreaterThan(0);
  },
);

it("hides the translation speech button and skips provisional preview blocks until finalized or withdrawn", async () => {
  await renderView({ ...defaultTheme, showSpeechButtons: true });
  await act(async () => fixture.setReadingMode!("parallel"));
  const reader = fixture.ready!;
  expect(
    host.querySelector('[data-translation-block="p1-b1"] [aria-label="朗读这段译文"]'),
  ).not.toBeNull();
  expect(await reader.getSpeechPage!(1, true, "translation")).toEqual([
    { blockId: "p1-b1", text: "第一句。第二句。" },
  ]);

  // Provisional preview replaces visible translation during re-translation.
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        blockId: "p1-b1",
        sourceHash: fixture.translations[0]!.sourceHash,
        sentences: [{ source: "First sentence.", target: "临时预览译文。" }],
        sequence: 1,
      },
    }),
  );
  expect(
    host.querySelector('[data-translation-block="p1-b1"] [data-preview="true"]'),
  ).not.toBeNull();
  expect(
    host.querySelector('[data-translation-block="p1-b1"] [aria-label="朗读这段译文"]'),
  ).toBeNull();
  expect(await reader.getSpeechPage!(1, true, "translation")).toEqual([]);

  // Final saved translation clears preview and restores both button and speech queue.
  await act(async () =>
    fixture.push!({
      event: "translation",
      data: {
        blockId: "p1-b1",
        sourceHash: fixture.translations[0]!.sourceHash,
        status: "complete",
        sentences: [{ source: "First sentence.", target: "最终新译文。" }],
        sequence: 2,
      },
    }),
  );
  expect(
    host.querySelector('[data-translation-block="p1-b1"] [aria-label="朗读这段译文"]'),
  ).not.toBeNull();
  expect(await reader.getSpeechPage!(1, true, "translation")).toEqual([
    { blockId: "p1-b1", text: "最终新译文。" },
  ]);
});

it("invalidates active or paused translation playback when the current block enters preview or updates, without interrupting unrelated blocks or source playback", async () => {
  const savedPageCount = adapter.getPageCount;
  adapter.getPageCount = () => 1;
  try {
  const clips = mockClips();
  const extraBlock: PDFBlock = {
    id: "p1-b2",
    page: 1,
    label: "text",
    text: "Second paragraph.",
    bounds: { x: 0.1, y: 0.5, width: 0.8, height: 0.1 },
  };
  await renderView(
    { ...defaultTheme, sourceReflow: true, showSpeechButtons: true },
    [extraBlock],
  );
  await act(async () =>
    fixture.push!({
      event: "snapshot",
      data: [
        ...fixture.translations,
        {
          blockId: "p1-b2",
          sourceHash: "hash-b2",
          status: "complete",
          sentences: [{ source: "Second paragraph.", target: "第二段译文。" }],
        },
      ],
    }),
  );
  await act(async () => fixture.setReadingMode!("reflow"));
  const reader = fixture.ready!;
  const synth = vi.mocked(api.synthesizeSpeech);
  synth.mockClear();
  const states: string[] = [];

  // 1) Active translation playback on p1-b1: preview on unrelated p1-b2 does NOT interrupt p1-b1;
  //    preview on p1-b1 immediately stops old audio, clears preview highlight, and skips to p1-b2.
  const activePlayer = new SpeechPlayer(
    {
      reader,
      highlight: false,
      start: { page: 1, side: "translation", blockId: "p1-b1" },
    },
    "test",
    1,
    (next) => {
      if (next) states.push(`${next.status}:${next.part?.text ?? ""}`);
    },
  );
  await act(async () => activePlayer.play());
  expect(clips[0].paused).toBe(false);
  expect(
    host.querySelector('[data-reflow-block="p1-b1"][data-speaking="translation"]'),
  ).not.toBeNull();

  // Preview on unrelated block p1-b2 must NOT interrupt p1-b1.
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        blockId: "p1-b2",
        sourceHash: "hash-b2",
        sentences: [{ source: "Second paragraph.", target: "乙预览。" }],
        sequence: 1,
      },
    }),
  );
  expect(clips[0].paused).toBe(false);
  // Restore p1-b2 before previewing p1-b1.
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        blockId: "p1-b2",
        sourceHash: "hash-b2",
        sentences: [],
        sequence: 2,
      },
    }),
  );
  expect(clips[0].paused).toBe(false);

  // Preview on currently playing block p1-b1: old audio stops, preview never gets [data-speaking="translation"], advances to p1-b2.
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        blockId: "p1-b1",
        sourceHash: fixture.translations[0]!.sourceHash,
        sentences: [{ source: "First sentence.", target: "甲临时预览。" }],
        sequence: 3,
      },
    }),
  );
  await vi.waitFor(() =>
    expect(
      host.querySelector(
        '[data-reflow-block="p1-b2"][data-speaking="translation"]',
      ),
    ).not.toBeNull(),
  );
  expect(clips[0].paused).toBe(true);
  expect(
    host.querySelector('[data-speaking="translation"] [data-preview]'),
  ).toBeNull();
  expect(states.at(-1)).toBe("playing:第二段译文。");
  activePlayer.stop();

  // Withdraw preview on p1-b1 so saved translation is back.
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        blockId: "p1-b1",
        sourceHash: fixture.translations[0]!.sourceHash,
        sentences: [],
        sequence: 4,
      },
    }),
  );

  // 2) Paused on p1-b1 -> preview pushed -> resume must NOT replay old p1-b1, skips to p1-b2.
  synth.mockClear();
  const pausedPreviewClips = mockClips();
  const pausedPreview = new SpeechPlayer(
    {
      reader,
      highlight: false,
      start: { page: 1, side: "translation", blockId: "p1-b1" },
    },
    "test",
    1,
    () => {},
  );
  await act(async () => pausedPreview.play());
  await act(async () => pausedPreview.pause());
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        blockId: "p1-b1",
        sourceHash: fixture.translations[0]!.sourceHash,
        sentences: [{ source: "First sentence.", target: "甲预览二。" }],
        sequence: 5,
      },
    }),
  );
  expect(
    host.querySelector('[data-speaking="translation"] [data-preview]'),
  ).toBeNull();
  const playsBeforeResume = pausedPreviewClips[0].play.mock.calls.length;
  await act(async () => pausedPreview.resume());
  await vi.waitFor(() =>
    expect(
      host.querySelector(
        '[data-reflow-block="p1-b2"][data-speaking="translation"]',
      ),
    ).not.toBeNull(),
  );
  expect(pausedPreviewClips[0].play).toHaveBeenCalledTimes(playsBeforeResume);
  pausedPreview.stop();

  // 3) Paused on p1-b1 -> new completed translation lands -> resume synthesizes & plays new p1-b1, never old p1-b1.
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        blockId: "p1-b1",
        sourceHash: fixture.translations[0]!.sourceHash,
        sentences: [],
        sequence: 6,
      },
    }),
  );
  synth.mockClear();
  const pausedUpdatedClips = mockClips();
  const pausedUpdated = new SpeechPlayer(
    {
      reader,
      highlight: false,
      start: { page: 1, side: "translation", blockId: "p1-b1" },
    },
    "test",
    1,
    () => {},
  );
  await act(async () => pausedUpdated.play());
  await act(async () => pausedUpdated.pause());
  await act(async () =>
    fixture.push!({
      event: "translation",
      data: {
        blockId: "p1-b1",
        sourceHash: fixture.translations[0]!.sourceHash,
        status: "complete",
        sentences: [{ source: "First sentence.", target: "全新落盘甲。" }],
        sequence: 7,
      },
    }),
  );
  const oldClipPlays = pausedUpdatedClips[0].play.mock.calls.length;
  await act(async () => pausedUpdated.resume());
  await vi.waitFor(() =>
    expect(synth.mock.calls.map(([input]) => input.text)).toContain(
      "全新落盘甲。",
    ),
  );
  expect(pausedUpdatedClips[0].play).toHaveBeenCalledTimes(oldClipPlays);
  pausedUpdated.stop();

  // 4) Source playback on p1-b1 is never interrupted by translation preview.
  const sourceClips = mockClips();
  const sourcePlayer = new SpeechPlayer(
    {
      reader,
      highlight: false,
      start: { page: 1, side: "source", blockId: "p1-b1" },
    },
    "test",
    1,
    () => {},
  );
  await act(async () => sourcePlayer.play());
  expect(sourceClips[0].paused).toBe(false);
  await act(async () =>
    fixture.push!({
      event: "preview",
      data: {
        blockId: "p1-b1",
        sourceHash: fixture.translations[0]!.sourceHash,
        sentences: [{ source: "First sentence.", target: "不影响原文。" }],
        sequence: 8,
      },
    }),
  );
  expect(sourceClips[0].paused).toBe(false);
  expect(
    host.querySelector('[data-reflow-block="p1-b1"][data-speaking="source"]'),
  ).not.toBeNull();
  sourcePlayer.stop();
  } finally {
    adapter.getPageCount = savedPageCount;
  }
});

it.each(["ready", "retry"])("translation page playback: %s", async (mode) => {
  vi.stubGlobal("neoreadDesktop", { platform: "darwin" });
  await click("译文");
  if (mode === "retry")
    await act(async () => fixture.push!({ event: "snapshot", data: [] }));
  const controls = document.createElement("div");
  const dock = createRoot(controls);
  const savedPageCount = adapter.getPageCount;
  adapter.getPageCount = () => 1;
  mockClips();
  try {
    await act(async () =>
      dock.render(
        <ReadAloud
          ref={null}
          reader={fixture.ready}
          pdf
          page={1}
          view="translation"
          highlight={false}
        />,
      ),
    );
    const press = async (label: string) =>
      act(async () =>
        controls
          .querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
          .click(),
      );
    await press("朗读");
    expect(controls.textContent).not.toContain("朗读原文");
    await press("从第 1 页连续朗读译文");
    if (mode === "retry") {
      expect(controls.querySelector('[role="alert"]')?.textContent).toContain(
        "没有可朗读的译文",
      );
      expect(host.querySelector("[data-speaking]")).toBeNull();
      await act(async () =>
        fixture.push!({ event: "translation", data: fixture.translations[0] }),
      );
      expect(api.synthesizeSpeech).not.toHaveBeenCalled();
      await press("重试");
      expect(controls.querySelector('[role="alert"]')).toBeNull();
    }
    expect(
      vi.mocked(api.synthesizeSpeech).mock.calls.map(([input]) => input.text),
    ).toEqual(["第一句。", "第二句。"]);
    const highlighted = host.querySelector(
      '.translation-document [data-speaking="translation"] .translation-complete',
    );
    expect(highlighted?.textContent).toBe("第一句。第二句。");
    expect(highlighted!.closest("[inert],[hidden]")).toBeNull();
    await press("停止朗读");
    expect(host.querySelector("[data-speaking]")).toBeNull();
  } finally {
    await act(async () => dock.unmount());
    adapter.getPageCount = savedPageCount;
  }
});

it("never substitutes source prose for missing or failed translated paragraphs", async () => {
  const block = {
    id: "pending",
    page: 2,
    label: "text",
    text: "never send this",
    bounds: { x: 0.1, y: 0.3, width: 0.6, height: 0.2 },
  };
  await renderView({ ...defaultTheme, showSpeechButtons: true }, [
    block,
    { ...block, id: "last" },
  ]);
  await click("译文");
  await act(async () =>
    fixture.push!({
      event: "snapshot",
      data: [
        ...fixture.translations,
        {
          blockId: "pending",
          sourceHash: "hash",
          status: "failed",
          sentences: [{ source: "private", target: "old" }],
        },
        {
          blockId: "last",
          sourceHash: "hash",
          status: "complete",
          sentences: [{ source: "private", target: "下一页。" }],
        },
      ],
    }),
  );
  expect(await fixture.ready!.getSpeechPage!(2, true, "translation")).toEqual([
    { blockId: "last", text: "下一页。" },
  ]);
  expect(
    host.querySelector('[data-translation-block="pending"] .speech-paragraph'),
  ).toBeNull();
});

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
    expect(events.location).toHaveBeenLastCalledWith(target, expect.any(Number));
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
