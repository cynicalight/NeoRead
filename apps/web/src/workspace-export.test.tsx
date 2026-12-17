// @vitest-environment jsdom
import { act, type ReactNode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  defaultTheme,
  selectionTools,
  type Annotation,
  type PDFBlock,
  type Processing,
  type ReaderAdapter,
  type ReaderSelection,
} from "@neoread/core";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { api, watchChatRun } from "@neoread/api";
import { deferred, mockClips } from "./speech/test-helpers";
import { Workspace } from "./Workspace";
import { paper } from "./papers/fixtures";
import { useReaderStore } from "./store";
import { useAnnotationTool } from "./annotation-tool";
import type { ResizablePanelGroup } from "@neoread/ui/components/resizable";
import type { PDFReadingView } from "./translation/PDFReadingView";
import { scheduleProgress } from "./progress";
import type { ChatCommandInput } from "./chat/ChatCommandInput";
type GroupProps = ComponentProps<typeof ResizablePanelGroup>;

const panels = vi.hoisted(() => ({
  props: undefined as GroupProps | undefined,
  reader: undefined as ComponentProps<typeof PDFReadingView> | undefined,
  composer: undefined as ComponentProps<typeof ChatCommandInput> | undefined,
}));

vi.mock("@neoread/api", () => ({
  randomUUID: () => crypto.randomUUID(),
  RequestError: class extends Error {
    constructor(
      message: string,
      readonly code?: string,
      readonly pages?: number,
      readonly status?: number,
    ) {
      super(message);
    }
  },
  api: {
    aiConfig: vi.fn(async () => ({
      primary: "",
      models: {},
      capabilities: {},
    })),
    recoverAnnotations: vi.fn(async () => ({ checked: true })),
    annotations: vi.fn(async () => []),
    annotate: vi.fn(),
    updateAnnotation: vi.fn(),
    annotationStream: vi.fn(async (_id, signal, callback) => {
      callback("revision");
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    }),
    navigation: vi.fn(async () => ({ revision: 0, entries: {} })),
    messages: vi.fn(async () => []),
    blocks: vi.fn(async () => []),
    speechConfig: vi.fn(async () => ({
      provider: "fish",
      baseUrl: "https://api.fish.audio",
      model: "s3-pro",
      voice: "",
      revision: "v1",
      hasKey: true,
    })),
    synthesizeSpeech: vi.fn(() => new Promise(() => {})),
    documentNote: vi.fn(async () => ({ body: "note", updatedAt: "" })),
    translations: vi.fn(async () => []),
    chatSessions: vi.fn(async () => []),
    skills: vi.fn(async () => []),
    sessionMessages: vi.fn(async () => []),
    startChatRun: vi.fn(),
  },
  watchChatRun: vi.fn(),
  setDiagnosticReporter: vi.fn(),
  reportDiagnostic: vi.fn(),
  blockImageURL: vi.fn(),
  publicationURL: vi.fn(),
}));
vi.mock("./progress", () => ({
  scheduleProgress: vi.fn(),
  flushProgress: vi.fn(async () => {}),
}));
vi.mock("./translation/PDFReadingView", () => ({
  PDFReadingView: (props: ComponentProps<typeof PDFReadingView>) => {
    panels.reader = props;
    return null;
  },
}));
vi.mock("./translation/EPUBReadingView", () => ({
  EPUBReadingView: (props: ComponentProps<typeof PDFReadingView>) => {
    panels.reader = props;
    return null;
  },
}));
vi.mock("./chat/MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("./ModelSelector", () => ({ ModelSelector: () => null }));
vi.mock("./chat/ChatCommandInput", () => ({
  ChatCommandInput: (props: ComponentProps<typeof ChatCommandInput>) => {
    panels.composer = props;
    return <textarea ref={props.inputRef} value={props.value} readOnly />;
  },
}));
vi.mock("./DocumentOverview", () => ({ DocumentOverviewDialog: () => null }));
vi.mock("./ProcessingUsage", () => ({ ProcessingUsageDialog: () => null }));
vi.mock("./PaperNote", () => ({
  PaperNote: ({ active }: { active: boolean }) => (
    <div data-testid="paper-note" data-active={active} />
  ),
}));
vi.mock("./NotesPanel", () => ({
  NotesPanel: ({ onExport }: { onExport: () => void }) => (
    <button onClick={onExport}>导出</button>
  ),
}));
vi.mock("@neoread/ui/components/resizable", async () => {
  const { useRef } = await import("react");
  const Panel = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    ResizablePanel: Panel,
    ResizablePanelGroup: (props: GroupProps) => {
      panels.props = props;
      return <Panel>{props.children}</Panel>;
    },
    ResizableHandle: () => null,
    usePanelRef: () => useRef(null),
  };
});

const doc = paper({ id: "export-doc", title: "Export" });
const processing: Processing = {
  documentId: doc.id,
  phase: "ready",
  status: "complete",
  pagesDone: 1,
  pagesTotal: 1,
  translationsDone: 1,
  translationsTotal: 1,
  detail: "",
  updatedAt: "",
};
let root: Root, host: HTMLDivElement;
const render = (
  tick: number,
  theme = defaultTheme,
  document = doc,
  layoutRevision?: string,
  active = true,
) =>
  root.render(
    <TooltipProvider>
      <Workspace
        key={document.id}
        document={document}
        active={active}
        theme={theme}
        processing={{ ...processing, updatedAt: String(tick), layoutRevision }}
        onBack={() => {}}
        onSettings={() => {}}
      />
    </TooltipProvider>,
  );
const button = (text: string) =>
  [...document.querySelectorAll("button")].find(
    (el) => el.textContent?.trim() === text,
  )!;
const getAnimations = Element.prototype.getAnimations;
beforeEach(() => {
  Element.prototype.getAnimations = () => [];
  vi.clearAllMocks();
  vi.mocked(api.synthesizeSpeech).mockImplementation(() => new Promise(() => {}));
  useReaderStore.setState({ theme: defaultTheme, tabIds: [] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

it.each([
  ["pdf", "parallel"],
  ["pdf", "reflow"],
  ["pdf", "translation"],
  ["epub", "parallel"],
  ["epub", "reflow"],
  ["epub", "translation"],
] as const)("restores each %s document's %s mode after reopening", async (type, mode) => {
  const first = { ...doc, type };
  const second = { ...first, id: "other-doc" };
  await act(async () => render(0, defaultTheme, first));
  expect(panels.reader!.readingMode).toBe("source");
  await act(async () => panels.reader!.onReadingModeChange(mode));
  await act(async () => root.render(null));
  await act(async () => render(1, useReaderStore.getState().theme, second));
  expect(panels.reader!.readingMode).toBe("source");
  await act(async () => panels.reader!.onReadingModeChange("reflow"));
  const saved = JSON.parse(JSON.stringify(useReaderStore.getState().theme));
  await act(async () => root.render(null));
  useReaderStore.setState({ theme: saved });
  await act(async () => render(2, saved, first));
  expect(panels.reader!.readingMode).toBe(mode);
  expect(panels.reader!.theme.textReflow).toBe(mode === "reflow");
  await act(async () => panels.reader!.onReadingModeChange("source"));
  await act(async () => root.render(null));
  await act(async () => render(3, useReaderStore.getState().theme, first));
  expect(panels.reader!.readingMode).toBe("source");
  await act(async () => render(4, useReaderStore.getState().theme, second));
  expect(panels.reader!.readingMode).toBe("reflow");
});

it.each(["pdf", "epub"] as const)(
  "keeps the source mode while applying the source reflow preference only to PDF (%s)",
  async (type) => {
    const document = { ...doc, type };
    await act(async () => render(0, defaultTheme, document));
    expect(panels.reader!.theme.textReflow).toBe(false);
    await act(async () =>
      render(1, { ...defaultTheme, sourceReflow: true }, document),
    );
    expect(panels.reader!.readingMode).toBe("source");
    expect(panels.reader!.theme.textReflow).toBe(type === "pdf");
    await act(async () => panels.reader!.onReadingModeChange("parallel"));
    expect(panels.reader!.theme.textReflow).toBe(false);
  },
);

it("saves one latest PDF paragraph across mode switches despite an old global reflow preference", async () => {
  await act(async () => render(0, { ...defaultTheme, textReflow: true }));
  const original = { type: "pdf" as const, page: 4, x: 0.2, y: 0.6 };
  await act(async () => panels.reader!.events.location(original, 0.4));
  await act(async () => panels.reader!.onReadingModeChange("reflow"));
  await act(async () =>
    panels.reader!.events.location(
      { type: "pdf", page: 9, x: 0.3, y: 0.7, reflowBlockId: "p9-b4" },
      0.9,
    ),
  );
  const progress = {
    type: "pdf",
    page: 9,
    x: 0.3,
    y: 0.7,
    reflowPosition: { page: 9, blockId: "p9-b4" },
  };
  expect(scheduleProgress).toHaveBeenLastCalledWith(
    doc.id,
    { progress, percentage: 0.9 },
    expect.any(Function),
  );
  await act(async () => panels.reader!.onReadingModeChange("parallel"));
  const next = {
    type: "pdf" as const,
    page: 6,
    x: 0.1,
    y: 0.4,
    reflowPosition: { page: 6, blockId: "p6-b2" },
  };
  await act(async () => panels.reader!.events.location(next, 0.6));
  expect(scheduleProgress).toHaveBeenLastCalledWith(
    doc.id,
    {
      progress: next,
      percentage: 0.6,
    },
    expect.any(Function),
  );
});

it("restores user sidebar sizes and collapsed state without replacing expanded sizes with zero", async () => {
  function NeoRead() {
    const theme = useReaderStore((state) => state.theme);
    return (
      <TooltipProvider>
        <Workspace
          document={doc}
          theme={theme}
          onBack={() => {}}
          onSettings={() => {}}
        />
      </TooltipProvider>
    );
  }
  await act(async () => root.render(<NeoRead />));
  const change = (
    navigation: number,
    assistant: number,
    isUserInteraction: boolean,
  ) =>
    panels.props!.onLayoutChanged!(
      { navigation, assistant, reading: 100 - navigation - assistant },
      { isUserInteraction },
    );
  await act(async () => change(20, 32, true));
  await act(async () => change(0, 32, true));
  await act(async () => change(0, 40, false));
  expect(useReaderStore.getState().theme.readerLayout).toMatchObject({
    navigationWidth: 20,
    assistantWidth: 32,
    navigationOpen: false,
  });
  const saved = JSON.parse(JSON.stringify(useReaderStore.getState().theme));
  await act(async () => root.unmount());
  useReaderStore.setState({ theme: saved });
  root = createRoot(host);
  await act(async () => root.render(<NeoRead />));
  expect(panels.props!.defaultLayout).toEqual({
    navigation: 0,
    reading: 68,
    assistant: 32,
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="目录与搜索"]')!.click(),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Agent 与批注"]')!
      .click(),
  );
  expect(useReaderStore.getState().theme.readerLayout).toMatchObject({
    navigationWidth: 20,
    assistantWidth: 32,
    navigationOpen: true,
    assistantOpen: false,
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  Element.prototype.getAnimations = getAnimations;
});

it.each(["Close"])(
  "keeps one export dialog across progress refreshes and removes it with %s",
  async (close) => {
    await act(async () => render(0));
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((el) => el.textContent?.startsWith("批注"))!
        .click(),
    );
    await act(async () => button("导出").click());
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    const dialog = document.querySelector('[role="dialog"]');
    for (let tick = 1; tick <= 3; tick++) await act(async () => render(tick));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    await act(async () => button(close).click());
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    await act(async () => button("导出").click());
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  },
);

it("loads saved annotations without running recovery on open or progress updates", async () => {
  await act(async () => render(0));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  expect(api.annotations).toHaveBeenCalledWith(doc.id, expect.any(AbortSignal));
  expect(api.recoverAnnotations).not.toHaveBeenCalled();
  await act(async () => render(1));
  expect(api.recoverAnnotations).not.toHaveBeenCalled();
});

it("activates the independent note tab separately from annotations", async () => {
  await act(async () => render(0));
  const note = () => host.querySelector('[data-testid="paper-note"]');
  expect(note()?.getAttribute("data-active")).toBe("false");
  const tab = (name: string) =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (el) => el.textContent === name,
    )!;
  await act(async () => tab("笔记").click());
  expect(note()?.getAttribute("data-active")).toBe("true");
  await act(async () => tab("批注").click());
  expect(note()?.getAttribute("data-active")).toBe("false");
});

it("reads only the selection on explicit click and aborts on leaving the reader", async () => {
  await act(async () => render(0));
  await act(async () =>
    panels.reader!.events.selection({
      text: "只朗读选区。",
      context: { before: "private", after: "private" },
      location: { type: "pdf", page: 1 },
      anchor: { x: 90, top: 90, bottom: 120 },
    }),
  );
  expect(api.speechConfig).not.toHaveBeenCalled();
  const read = host.querySelector<HTMLButtonElement>(
    '[aria-label="朗读选中内容"]',
  )!;
  await act(async () => read.click());
  expect(api.synthesizeSpeech).toHaveBeenCalledExactlyOnceWith(
    { text: "只朗读选区。", revision: "v1" },
    expect.any(AbortSignal),
  );
  expect(document.querySelector('[aria-label="停止朗读"]')).not.toBeNull();
  const signal = vi.mocked(api.synthesizeSpeech).mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
});

it("only shows paragraph headphones in read-aloud mode and docks playback outside the document", async () => {
  await act(async () => render(0));
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!;
  expect(panels.reader!.theme.showSpeechButtons).toBe(false);
  expect(host.querySelector(".speech-controls")).toBeNull();
  await act(async () => toggle.click());
  expect(panels.reader!.theme.showSpeechButtons).toBe(true);
  expect(
    host.querySelector(".reading-pane > .speech-host > .speech-controls"),
  ).not.toBeNull();
  expect(api.synthesizeSpeech).not.toHaveBeenCalled();
  await act(async () =>
    render(1, { ...defaultTheme, showSpeechButtons: false }),
  );
  expect(panels.reader!.theme.showSpeechButtons).toBe(false);
  await act(async () => toggle.click());
  await act(async () => render(2));
  expect(panels.reader!.theme.showSpeechButtons).toBe(false);
  expect(host.querySelector(".speech-controls")).toBeNull();
});

it("keeps the bottom annotation dock above the read-aloud controls", async () => {
  const theme = {
    ...defaultTheme,
    annotationToolbarPosition: "bottom" as const,
  };
  useReaderStore.setState({ theme });
  await act(async () => render(0, theme));
  const pane = host.querySelector<HTMLElement>(".reading-pane")!;
  const speech = pane.querySelector<HTMLElement>(".speech-host")!;
  pane.getBoundingClientRect = () => new DOMRect(20, 30, 600, 500);
  speech.getBoundingClientRect = () =>
    speech.childElementCount ? new DOMRect(20, 470, 600, 60) : new DOMRect();
  await act(async () =>
    panels.reader!.onReady(
      { getLocation: () => undefined } as unknown as ReaderAdapter,
      [],
    ),
  );
  const dock = pane.querySelector<HTMLElement>(".annotation-tool-dock")!;
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!;
  const toggleAndWait = async () => {
    await act(async () => toggle.click());
    await act(
      async () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  };
  expect(dock.style.bottom).toBe("12px");
  await toggleAndWait();
  expect(speech.querySelector(".speech-controls")).not.toBeNull();
  expect(dock.style.bottom).toBe("72px");
  await toggleAndWait();
  expect(dock.style.bottom).toBe("12px");
});

it("cancels a pending paragraph when switching sides or clicking again", async () => {
  await act(async () => render(0));
  const reader = {
    getPageCount: () => 1,
    getSpeechPage: async (_page: number, _skip: boolean, side: string) => [
      {
        blockId: "one",
        text: side === "source" ? "First sentence." : "第一句。",
      },
    ],
  } as unknown as ReaderAdapter;
  await act(async () => panels.reader!.onReady(reader, []));
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
  );
  const read = panels.reader!.events.readParagraph!;
  const anchor = { blockId: "one", page: 1, side: "translation" as const };
  await act(async () => read({ ...anchor, side: "source" }));
  const calls = vi.mocked(api.synthesizeSpeech).mock.calls;
  expect(calls[0][0].text).toBe("First sentence.");
  await act(async () => read(anchor));
  expect(calls[0][1].aborted).toBe(true);
  expect(calls[1][0].text).toBe("第一句。");
  await act(async () => read(anchor));
  expect(calls[1][1].aborted).toBe(true);
  expect(calls).toHaveLength(2);
});

it("discards playing audio and its late prefetch when a new layout reuses the block ID", async () => {
  const clips = mockClips();
  const block = {
    id: "reused",
    page: 1,
    text: "旧版首句。旧版下一句。",
    label: "text",
    bounds: { x: 0.1, y: 0.3, width: 0.6, height: 0.2 },
  };
  const { promise: replacement, resolve: publish } = deferred<PDFBlock[]>();
  vi.mocked(api.blocks)
    .mockResolvedValueOnce([block])
    .mockReturnValueOnce(replacement);
  const { promise: prefetch, resolve: finish } = deferred<Blob>();
  const audio = new Blob(["audio"]);
  const synthesize = vi
    .mocked(api.synthesizeSpeech)
    .mockResolvedValueOnce(audio)
    .mockReturnValueOnce(prefetch)
    .mockResolvedValueOnce(audio);
  const mark = vi.fn();
  const reader = {
    getPageCount: () => 1,
    getSpeechPage: async () =>
      panels.reader!.blocks.map(({ id, text }) => ({ blockId: id, text })),
    setSpeechParagraph: mark,
    focusPassages: vi.fn(async () => {}),
  } as unknown as ReaderAdapter;
  await act(async () => render(0, defaultTheme, doc, "old"));
  await act(async () => panels.reader!.onReady(reader, []));
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="朗读"]')!.click(),
  );
  const anchor = { blockId: block.id, page: 1, side: "source" as const };
  const read = () => panels.reader!.events.readParagraph!(anchor);
  await act(async () => read());
  expect(mark).toHaveBeenLastCalledWith(anchor);
  const calls = synthesize.mock.calls;
  expect(calls.map(([input]) => input.text)).toEqual([
    "旧版首句。",
    "旧版下一句。",
  ]);
  const staleEnd = clips[0].onended!;
  await act(async () => render(1, defaultTheme, doc, "old"));
  expect(clips[0].paused).toBe(false);
  await act(async () => render(2, defaultTheme, doc, "new"));
  expect(clips[0].paused).toBe(true);
  expect(calls[1][1].aborted).toBe(true);
  expect(mark).toHaveBeenLastCalledWith();
  expect(panels.reader!.theme.showSpeechButtons).toBe(false);
  expect(
    host.querySelector<HTMLButtonElement>(
      '[aria-label="从第 1 页连续朗读原文"]',
    )!.disabled,
  ).toBe(true);
  expect(host.querySelector('[aria-label="从这段原文连续朗读"]')).toBeNull();
  await act(async () => read());
  expect(calls).toHaveLength(2);
  await act(async () => publish([{ ...block, text: "新版正文。" }]));
  expect(panels.reader!.theme.showSpeechButtons).toBe(true);
  expect(calls).toHaveLength(2);
  await act(async () => read());
  await act(async () => {
    finish(audio);
    staleEnd();
  });
  expect(calls.map(([input]) => input.text)).toEqual([
    "旧版首句。",
    "旧版下一句。",
    "新版正文。",
  ]);
  expect(clips).toHaveLength(2);
  expect(clips[1].paused).toBe(false);
  expect(mark).toHaveBeenLastCalledWith(anchor);
});

it("keeps read-aloud paused across leaving and re-entering the tab under real tab bar portals and isolates progress from readerTheme", async () => {
  const clips = mockClips();
  const diagnosticSettings = vi.fn();
  (window as unknown as { neoreadDesktop?: unknown }).neoreadDesktop = {
    diagnosticSettings,
  };
  vi.mocked(api.synthesizeSpeech).mockResolvedValue(new Blob(["audio"]));
  const actionsHost = document.createElement("div");
  actionsHost.id = "document-tabbar-actions";
  const navHost = document.createElement("div");
  navHost.id = "document-tabbar-nav";
  const tabToolsHost = document.createElement("div");
  tabToolsHost.id = `document-tab-tools-${doc.id}`;
  document.body.append(actionsHost, navHost, tabToolsHost);
  useReaderStore.setState({ theme: defaultTheme, tabIds: [doc.id] });

  const reader = {
    getPageCount: () => 2,
    getSpeechPage: async () => [
      { blockId: "p1-b1", text: "第一句。第二句。" },
    ],
    getLocation: () => ({ type: "pdf", page: 1 }),
    clearSelection: vi.fn(),
    setSpeechParagraph: vi.fn(),
    focusPassages: vi.fn(async () => {}),
  } as unknown as ReaderAdapter;
  try {
    await act(async () => render(0));
    await act(async () => render(0, useReaderStore.getState().theme));
    await act(async () => panels.reader!.onReady(reader, []));
    const toggle = actionsHost.querySelector<HTMLButtonElement>(
      '[aria-label="朗读"]',
    )!;
    expect(toggle).not.toBeNull();
    await act(async () => toggle.click());
    const themeBeforePlay = panels.reader!.theme;
    diagnosticSettings.mockClear();

    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[aria-label="从第 1 页连续朗读原文"]')!
        .click(),
    );
    expect(clips).toHaveLength(1);
    expect(clips[0].paused).toBe(false);
    expect(
      useReaderStore.getState().theme.documentSpeechProgress?.[doc.id],
    ).toEqual({
      page: 1,
      side: "source",
      blockId: "p1-b1",
      skipMath: true,
    });
    // Progress persistence must not trigger diagnostic IPC or change readerTheme reference.
    expect(diagnosticSettings).not.toHaveBeenCalled();
    await act(async () => render(1, useReaderStore.getState().theme));
    expect(panels.reader!.theme).toBe(themeBeforePlay);

    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="播放速度"]')!.click(),
    );
    const speed = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((item) => item.textContent === "1.5×")!;
    await act(async () => {
      speed.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      speed.click();
    });
    expect(useReaderStore.getState().theme.speechRate).toBe(1.5);
    expect(clips[0].playbackRate).toBe(1.5);
    expect(diagnosticSettings).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ documentSpeechProgress: expect.anything() }),
    );
    const savedTheme = useReaderStore.getState().theme;
    await act(async () => render(2, savedTheme));
    expect(panels.reader!.theme).toBe(themeBeforePlay);

    clips[0].currentTime = 12.5;
    await act(async () => render(3, savedTheme, doc, undefined, false));
    expect(clips).toHaveLength(1);
    expect(clips[0].paused).toBe(true);
    expect(clips[0].currentTime).toBe(12.5);
    expect(typeof clips[0].onended).toBe("function");
    expect(panels.reader!.theme.showSpeechButtons).toBe(false);

    await act(async () => render(4, savedTheme, doc, undefined, true));
    expect(clips).toHaveLength(1);
    expect(clips[0].paused).toBe(true);
    expect(clips[0].currentTime).toBe(12.5);
    expect(panels.reader!.theme.showSpeechButtons).toBe(true);
    expect(host.querySelector(".speech-controls")).not.toBeNull();
    expect(
      actionsHost.querySelector<HTMLButtonElement>(
        '[aria-label="朗读"][aria-pressed="true"]',
      ),
    ).not.toBeNull();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="继续"]')!.click(),
    );
    expect(clips).toHaveLength(1);
    expect(clips[0].paused).toBe(false);
    expect(clips[0].currentTime).toBe(12.5);
  } finally {
    delete (window as unknown as { neoreadDesktop?: unknown }).neoreadDesktop;
    actionsHost.remove();
    navHost.remove();
    tabToolsHost.remove();
  }
});

it("reads a translated footnote even when the selection starts with a symbol", async () => {
  await act(async () => render(0));
  const quote =
    "* 贡献相同。作者列出的顺序是随机的。Jakob 提议用自注意力取代 RNN。";
  const target = {
    blockId: "b",
    sourceHash: "hash",
    sentenceIndexes: [0],
    start: 0,
    end: quote.length,
  };
  await act(async () =>
    panels.reader!.events.selection({
      text: "*",
      location: {
        type: "pdf",
        page: 1,
        quote: "private source",
        translation: { ...target, ranges: [{ ...target, quote }] },
      },
      anchor: { x: 90, top: 90, bottom: 120 },
    }),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="朗读选中内容"]')!
      .click(),
  );
  expect(api.synthesizeSpeech).toHaveBeenCalledExactlyOnceWith(
    { text: "贡献相同。", revision: "v1" },
    expect.any(AbortSignal),
  );
});

it.each(["pdf", "epub"] as const)(
  "leaves hidden tools out of the %s selection toolbar",
  async (type) => {
    const document = { ...doc, type, id: `selection-tools-${type}` };
    const selection: ReaderSelection = {
      text: "selected text",
      location: { type: "pdf", page: 1 },
      anchor: { x: 100, top: 100, bottom: 120 },
    };
    const toolbar = () =>
      host.querySelector<HTMLElement>('[role="toolbar"].selection-bar');
    const hiddenQuestion = {
      ...defaultTheme,
      hiddenSelectionTools: ["question" as const],
    };
    await act(async () => render(0, hiddenQuestion, document));
    await act(async () => panels.reader!.events.selection(selection));
    expect(toolbar()?.querySelector('[aria-label="提问"]')).toBeNull();
    expect(toolbar()?.querySelector('[aria-label="问 AI"]')).not.toBeNull();
    await act(async () => render(1, defaultTheme, document));
    expect(toolbar()?.querySelector('[aria-label="提问"]')).not.toBeNull();
    const hiddenAll = {
      ...defaultTheme,
      hiddenSelectionTools: [...selectionTools],
    };
    await act(async () => render(2, hiddenAll, document));
    expect(toolbar()).toBeNull();
  },
);

const shortcutAnnotation = {
  id: "saved-highlight",
  documentId: "shortcut-draft-doc",
  kind: "highlight",
  location: { type: "pdf", page: 3 },
  quote: "highlighted passage",
  note: "",
  color: "#e6b94c",
  createdAt: "now",
} satisfies Annotation;
const draftedQuote: ReaderSelection = {
  text: "drafted quote",
  location: { type: "pdf", page: 1 },
  anchor: { x: 100, top: 100, bottom: 120 },
};
const clickIn = (toolbar: string, label: string) => {
  const control = host.querySelector<HTMLButtonElement>(
    `[role="toolbar"][aria-label="${toolbar}"] [aria-label="${label}"]`,
  );
  if (!control) throw new Error(`Missing ${label} in ${toolbar}`);
  control.click();
};
/** Mounts a reader whose composer holds unsent text, a skill, a figure and a quote. */
async function mountWithDraft() {
  const readerDoc = paper({ id: "shortcut-draft-doc" });
  vi.mocked(api.annotations).mockResolvedValueOnce([shortcutAnnotation]);
  vi.mocked(api.aiConfig).mockResolvedValueOnce({
    ...(await api.aiConfig()),
    primary: "codex",
  });
  vi.mocked(api.chatSessions).mockResolvedValue([
    {
      id: "shortcuts",
      documentId: readerDoc.id,
      provider: "codex",
      title: "",
      createdAt: "now",
      updatedAt: "now",
    },
  ]);
  const start = vi.mocked(api.startChatRun).mockImplementation(
    async (documentId, sessionId, input) => ({
      id: "shortcut-run",
      documentId,
      sessionId,
      userMessageId: input.userMessageId ?? "",
      provider: input.provider,
      status: "running",
      startedAt: "now",
    }),
  );
  vi.mocked(watchChatRun).mockImplementation(
    async (_doc, _session, _run, _signal, emit) => {
      emit({ event: "done", data: { ok: true } });
    },
  );
  await act(async () => render(0, defaultTheme, readerDoc));
  const reader = panels.reader;
  if (!reader) throw new Error("Reader is not mounted");
  await vi.waitFor(() =>
    expect(panels.composer?.sessionId).toBe("shortcuts"),
  );
  await act(async () => panels.composer!.onChange("unsent draft"));
  await act(async () => panels.composer!.onSkillChange("summarize"));
  const figure = {
    id: "figure-1",
    page: 2,
    image: "figure-1.png",
    label: "Figure 1",
    caption: "",
    text: "",
    bounds: [0, 0, 1, 1],
  } as unknown as PDFBlock;
  await act(async () => reader.events.blockAction?.(figure, "attach"));
  await act(async () => reader.events.selection(draftedQuote));
  await act(async () => clickIn("选中文字操作", "加入对话"));
  expectDraftUnchanged();
  return { readerDoc, reader, start };
}
function expectDraftUnchanged(quotes = draftedQuote.text) {
  expect(panels.composer!.value).toBe("unsent draft");
  expect(panels.composer!.skill).toBe("summarize");
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1);
  expect(host.querySelector(".quote-chips")?.textContent).toBe(quotes);
}
const shortcutRequest = (text: string) =>
  expect.objectContaining({
    prompt: "解释一下这段内容。",
    skill: undefined,
    attachments: [],
    references: [expect.objectContaining({ text })],
  });
const resetShortcutMocks = () => {
  vi.mocked(api.startChatRun).mockReset();
  vi.mocked(watchChatRun).mockReset();
  vi.mocked(api.chatSessions).mockResolvedValue([]);
};

it("asks about a selection with only that passage and keeps the composer draft", async () => {
  const { readerDoc, reader, start } = await mountWithDraft();
  const selected: ReaderSelection = {
    text: "selected passage",
    location: { type: "pdf", page: 2 },
    anchor: { x: 100, top: 100, bottom: 120 },
  };
  await act(async () => reader.events.selection(selected));
  await act(async () => clickIn("选中文字操作", "问 AI"));
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect(start).toHaveBeenCalledWith(
    readerDoc.id,
    "shortcuts",
    shortcutRequest(selected.text),
  );
  expectDraftUnchanged();
  resetShortcutMocks();
});

it("asks about a saved annotation like a selection, and quotes it without asking", async () => {
  const { readerDoc, reader, start } = await mountWithDraft();
  await act(async () => reader.events.selection(null));
  await act(async () =>
    reader.events.annotation?.({
      ids: [shortcutAnnotation.id],
      anchor: { x: 100, top: 100, bottom: 120 },
    }),
  );
  await act(async () => clickIn("批注操作", "加入对话"));
  expect(start).not.toHaveBeenCalled();
  expectDraftUnchanged(draftedQuote.text + shortcutAnnotation.quote);
  await act(async () => clickIn("批注操作", "问 AI"));
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect(start).toHaveBeenCalledWith(
    readerDoc.id,
    "shortcuts",
    shortcutRequest(shortcutAnnotation.quote),
  );
  expectDraftUnchanged(draftedQuote.text + shortcutAnnotation.quote);
  resetShortcutMocks();
});

it.each([true, false])(
  "focuses the question box after quoting a selection (Agent panel open: %s)",
  async (assistantOpen) => {
    const theme = {
      ...defaultTheme,
      readerLayout: { ...defaultTheme.readerLayout, assistantOpen },
    };
    await act(async () => render(0, theme));
    const selection: ReaderSelection = {
      text: "quoted passage",
      location: { type: "pdf", page: 1 },
      anchor: { x: 100, top: 100, bottom: 120 },
    };
    await act(async () => panels.reader!.events.selection(selection));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="加入对话"]')!.click(),
    );
    await act(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    const input = panels.composer?.inputRef.current;
    expect(input).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(host.querySelector(".quote-chips")?.textContent).toBe(selection.text);
  },
);

it("saves a quoted answer as one note, then jumps to it instead of saving again", async () => {
  const noteDoc = paper({ id: "answer-note-doc" });
  const location = { type: "pdf" as const, page: 2 };
  vi.mocked(api.chatSessions).mockResolvedValue([
    {
      id: "notes",
      documentId: noteDoc.id,
      provider: "codex",
      title: "",
      createdAt: "now",
      updatedAt: "now",
    },
  ]);
  vi.mocked(api.sessionMessages).mockResolvedValue([
    {
      id: "question",
      documentId: noteDoc.id,
      sessionId: "notes",
      role: "user",
      content: "Why?",
      createdAt: "now",
      references: [{ kind: "selection", text: "quoted passage", location }],
    },
    {
      id: "answer",
      documentId: noteDoc.id,
      sessionId: "notes",
      role: "assistant",
      content: "Because.",
      createdAt: "now",
    },
  ]);
  let loaded!: () => void;
  vi.mocked(api.annotations).mockImplementationOnce(
    () => new Promise((resolve) => (loaded = () => resolve([]))),
  );
  let saved!: (value: unknown) => void;
  vi.mocked(api.annotate)
    .mockRejectedValueOnce(new Error("save failed"))
    .mockImplementationOnce(
      (_id, input) =>
        new Promise((resolve) => {
          saved = () =>
            resolve({
              ...input,
              id: "note",
              documentId: noteDoc.id,
              createdAt: "now",
            });
        }),
    );
  await act(async () => render(0, defaultTheme, noteDoc));
  const jump = vi.fn(async () => {});
  await act(async () =>
    panels.reader!.onReady(
      { goTo: jump, jumpToAnnotation: jump } as never,
      [],
    ),
  );
  const noteButton = () =>
    host.querySelector<HTMLButtonElement>(".chat-annotate-button")!;
  // Until saved notes load, an existing note for this answer is unknown.
  expect(noteButton().disabled).toBe(true);
  await act(async () => loaded());
  expect(noteButton().disabled).toBe(false);
  expect(noteButton().getAttribute("aria-label")).toBe("记为批注");

  // A failed save leaves the button ready to retry.
  await act(async () => noteButton().click());
  expect(noteButton().disabled).toBe(false);
  expect(noteButton().getAttribute("aria-label")).toBe("记为批注");

  await act(async () => noteButton().click());
  // While the note is being saved, another click does not save it again.
  expect(noteButton().disabled).toBe(true);
  await act(async () => noteButton().click());
  expect(api.annotate).toHaveBeenCalledTimes(2);
  expect(api.annotate).toHaveBeenLastCalledWith(noteDoc.id, {
    kind: "note",
    location,
    quote: "quoted passage",
    note: "**Q**: Why?\n\n**A**: Because.",
    color: expect.any(String),
    answerId: "answer",
  });
  await act(async () => saved(undefined));
  expect(noteButton().getAttribute("aria-label")).toBe("查看批注");
  await act(async () => noteButton().click());
  expect(api.annotate).toHaveBeenCalledTimes(2);
  expect(jump).toHaveBeenCalledWith(location);
});

it("appends answers asked from a saved annotation to its note", async () => {
  const noteDoc = paper({ id: "annotation-question-doc" });
  const location = { type: "pdf" as const, page: 2 };
  const message = (id: string, extra: Record<string, unknown>) => ({
    id,
    documentId: noteDoc.id,
    sessionId: "notes",
    createdAt: "now",
    ...extra,
  });
  const fromAnnotation = (id: string, annotationId: string) =>
    message(id, {
      role: "user",
      content: "解释一下这段内容。",
      references: [
        { kind: "selection", text: "noted", location, annotationId },
      ],
    });
  vi.mocked(api.chatSessions).mockResolvedValue([
    {
      id: "notes",
      documentId: noteDoc.id,
      provider: "codex",
      title: "",
      createdAt: "now",
      updatedAt: "now",
    },
  ]);
  vi.mocked(api.sessionMessages).mockResolvedValue([
    // Asked AI from a highlight's popover.
    fromAnnotation("from-highlight", "highlight"),
    message("from-highlight-answer", {
      role: "assistant",
      content: "Noted answer.",
    }),
    // Quoted from a highlight that another window has since deleted.
    fromAnnotation("from-deleted", "deleted"),
    message("from-deleted-answer", { role: "assistant", content: "Gone." }),
    // Answered a reading question, saved before quotes recorded their origin.
    message("question", {
      role: "user",
      content: "回答一下我阅读时的这个问题：Why?",
      references: [{ kind: "selection", text: "asked", location }],
    }),
    message("question-answer", { role: "assistant", content: "Because." }),
  ] as never);
  const mark = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    documentId: noteDoc.id,
    kind: "highlight",
    location,
    quote: "noted",
    note: "",
    color: "#e6b94c",
    createdAt: "now",
    ...extra,
  });
  vi.mocked(api.annotations).mockResolvedValueOnce([
    // Appended before, but an edit elsewhere replaced the text since.
    mark("highlight", {
      note: "Rewritten.",
      answerIds: ["from-highlight-answer"],
    }),
    mark("deleted"),
    mark("question-note", {
      kind: "question",
      quote: "asked",
      note: "Why?",
      answerId: "question-answer",
    }),
  ] as never);
  const { RequestError } = await import("@neoread/api");
  vi.mocked(api.updateAnnotation).mockImplementation(
    async (_doc, annotation, patch) => {
      if (annotation === "deleted")
        throw new RequestError("标注不存在", undefined, undefined, 404);
      return mark(annotation, {
        note: patch.appendAnswer!.text,
        answerIds: [patch.appendAnswer!.id],
      }) as never;
    },
  );
  vi.mocked(api.annotate).mockImplementation(
    async (_doc, input) => ({
      ...input,
      id: "new-note",
      documentId: noteDoc.id,
      createdAt: "now",
    }),
  );
  await act(async () => render(0, defaultTheme, noteDoc));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const button = (id: string) =>
    host.querySelector<HTMLButtonElement>(
      `[data-message-id="${id}"] .chat-annotate-button`,
    );
  // A reading question's answer already belongs to that question.
  expect(button("question-answer")).toBeNull();
  expect(button("from-highlight-answer")?.getAttribute("aria-label")).toBe(
    "记为批注",
  );

  await act(async () => button("from-highlight-answer")!.click());
  expect(api.updateAnnotation).toHaveBeenCalledWith(noteDoc.id, "highlight", {
    appendAnswer: {
      id: "from-highlight-answer",
      text: "**Q**: 解释一下这段内容。\n\n**A**: Noted answer.",
    },
  });
  expect(api.annotate).not.toHaveBeenCalled();
  expect(button("from-highlight-answer")?.getAttribute("aria-label")).toBe(
    "查看批注",
  );

  // The deleted highlight's answer becomes a new note on the same text.
  await act(async () => button("from-deleted-answer")!.click());
  expect(api.annotate).toHaveBeenCalledWith(noteDoc.id, {
    kind: "note",
    location,
    quote: "noted",
    note: "**Q**: 解释一下这段内容。\n\n**A**: Gone.",
    color: expect.any(String),
    answerId: "from-deleted-answer",
  });
  expect(button("from-deleted-answer")?.getAttribute("aria-label")).toBe(
    "查看批注",
  );
});

it("marks pointer selections with the chosen annotation tool without the selection toolbar", async () => {
  useAnnotationTool.getState().setTool("select");
  onTestFinished(() => useAnnotationTool.getState().setTool("select"));
  const toolDoc = paper({ id: "annotation-tool-doc" });
  const pending: (() => void)[] = [];
  vi.mocked(api.annotate).mockImplementation(
    (_id, input) =>
      new Promise((resolve) =>
        pending.push(() =>
          resolve({
            ...input,
            id: `mark-${pending.length}`,
            documentId: toolDoc.id,
            createdAt: "now",
          }),
        ),
      ),
  );
  await act(async () => render(0, defaultTheme, toolDoc));
  const clearSelection = vi.fn();
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection,
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  const tool = (label: string) =>
    host.querySelector<HTMLButtonElement>(
      `[role="toolbar"][aria-label="标注工具"] [aria-label="${label}"]`,
    )!;
  const selectionBar = () =>
    host.querySelector('[role="toolbar"][aria-label="选中文字操作"]');
  const selected = (text: string, page: number): ReaderSelection => ({
    text,
    anchor: { x: 10, top: 10, bottom: 20 },
    location: { type: "pdf", page, quote: text },
  });
  const pointer = () => {
    window.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
  };
  expect(tool("选择").getAttribute("aria-pressed")).toBe("true");
  await act(async () => tool("高亮").click());
  expect(tool("高亮").getAttribute("aria-pressed")).toBe("true");

  // Two quick drags both save, one after the other; a repeated report of
  // the same drag does not save twice, and a word widened to its sentence by
  // a double click saves the sentence.
  pointer();
  await act(async () => panels.reader!.events.selection(selected("one", 1)));
  await act(async () => panels.reader!.events.selection(selected("one", 1)));
  await vi.waitFor(() => expect(api.annotate).toHaveBeenCalledTimes(1));
  pointer();
  await act(async () => {
    panels.reader!.events.selection(selected("tw", 2));
    panels.reader!.events.selection(selected("two", 2));
  });
  expect(selectionBar()).toBeNull();
  await vi.waitFor(() => expect(clearSelection).toHaveBeenCalledTimes(2));
  expect(api.annotate).toHaveBeenCalledTimes(1);
  await act(async () => pending[0]?.());
  await vi.waitFor(() => expect(api.annotate).toHaveBeenCalledTimes(2));
  await act(async () => pending[1]?.());
  // A new drag over the same passage, here to underline it, saves again.
  await act(async () => tool("下划线").click());
  pointer();
  await act(async () => panels.reader!.events.selection(selected("one", 1)));
  await vi.waitFor(() => expect(api.annotate).toHaveBeenCalledTimes(3));
  await act(async () => pending[2]?.());
  expect(vi.mocked(api.annotate).mock.calls.map(([, input]) => input)).toEqual([
    expect.objectContaining({ kind: "highlight", quote: "one" }),
    expect.objectContaining({ kind: "highlight", quote: "two" }),
    expect.objectContaining({ kind: "underline", quote: "one" }),
  ]);

  // A keyboard selection waits for Enter instead of saving at each step.
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true }),
  );
  await act(async () => panels.reader!.events.selection(selected("three", 3)));
  expect(api.annotate).toHaveBeenCalledTimes(3);
  expect(selectionBar()).toBeNull();
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })),
  );
  await vi.waitFor(() => expect(api.annotate).toHaveBeenCalledTimes(4));
  await act(async () => pending[3]?.());

  // Escape returns to selecting, where a drag offers the selection toolbar.
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
  );
  expect(tool("选择").getAttribute("aria-pressed")).toBe("true");
  pointer();
  await act(async () => panels.reader!.events.selection(selected("four", 4)));
  expect(selectionBar()).not.toBeNull();
  expect(api.annotate).toHaveBeenCalledTimes(4);
});

it("keeps the failed side of a tool selection for a retry with Enter", async () => {
  useAnnotationTool.getState().setTool("highlight");
  onTestFinished(() => useAnnotationTool.getState().setTool("select"));
  const toolDoc = paper({ id: "annotation-tool-retry-doc" });
  const saved = (input: object, id: string) => ({
    ...(input as Annotation),
    id,
    documentId: toolDoc.id,
    createdAt: "now",
  });
  vi.mocked(api.annotate)
    .mockImplementationOnce(async (_id, input) => saved(input, "source"))
    .mockRejectedValueOnce(new Error("save failed"))
    .mockImplementationOnce(async (_id, input) => saved(input, "retried"));
  await act(async () => render(0, defaultTheme, toolDoc));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  const side = (text: string, page: number) => ({
    text,
    location: { type: "pdf" as const, page, quote: text },
  });
  window.dispatchEvent(new MouseEvent("pointerdown"));
  window.dispatchEvent(new MouseEvent("pointerup"));
  await act(async () =>
    panels.reader!.events.selection({
      ...side("source", 1),
      anchor: { x: 10, top: 10, bottom: 20 },
      parts: [side("source", 1), side("translated", 1)],
    }),
  );
  await vi.waitFor(() => expect(api.annotate).toHaveBeenCalledTimes(2));
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })),
  );
  await vi.waitFor(() => expect(api.annotate).toHaveBeenCalledTimes(3));
  expect(vi.mocked(api.annotate).mock.calls[2]?.[1]).toEqual(
    expect.objectContaining({ kind: "highlight", quote: "translated" }),
  );
});

it("opens the note editor for a selection made with the note tool", async () => {
  useAnnotationTool.getState().setTool("note");
  onTestFinished(() => useAnnotationTool.getState().setTool("select"));
  const toolDoc = paper({ id: "annotation-note-tool-doc" });
  await act(async () => render(0, defaultTheme, toolDoc));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  window.dispatchEvent(new MouseEvent("pointerup"));
  await act(async () =>
    panels.reader!.events.selection({
      text: "noted",
      anchor: { x: 10, top: 10, bottom: 20 },
      location: { type: "pdf", page: 1, quote: "noted" },
    }),
  );
  expect(api.annotate).not.toHaveBeenCalled();
  expect(
    host.querySelector('[role="toolbar"][aria-label="选中文字操作"]'),
  ).toBeNull();
  // The note editor loads lazily, which can take a while on a busy runner.
  await vi.waitFor(
    () =>
      expect(document.querySelector('[aria-label="添加批注"]')).not.toBeNull(),
    { timeout: 8000 },
  );
});

it("hides the annotation tool bar on request and selects text as usual", async () => {
  useAnnotationTool.getState().setTool("highlight");
  onTestFinished(() => useAnnotationTool.getState().setTool("select"));
  const toolDoc = paper({ id: "annotation-tool-hidden-doc" });
  const theme = { ...defaultTheme, annotationToolbarShown: false };
  useReaderStore.setState({ theme });
  await act(async () => render(0, theme, toolDoc));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  expect(host.querySelector('[aria-label="标注工具"]')).toBeNull();
  expect(useAnnotationTool.getState().tool).toBe("select");
  window.dispatchEvent(new MouseEvent("pointerup"));
  await act(async () =>
    panels.reader!.events.selection({
      text: "plain",
      anchor: { x: 10, top: 10, bottom: 20 },
      location: { type: "pdf", page: 1, quote: "plain" },
    }),
  );
  expect(api.annotate).not.toHaveBeenCalled();
  expect(
    host.querySelector('[role="toolbar"][aria-label="选中文字操作"]'),
  ).not.toBeNull();
});
