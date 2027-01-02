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
  type DocumentChatSession,
  type Message,
  type PDFBlock,
  type Processing,
  type ReaderAdapter,
  type ReaderSelection,
} from "@neoread/core";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { toast } from "sonner";
import { api, watchChatRun } from "@neoread/api";
import { Workspace } from "./Workspace";
import { paper } from "./papers/fixtures";
import { getChatSession, notifyChatSessionsChanged } from "./chat/session-registry";
import { useReaderStore } from "./store";
import { useAnnotationTool } from "./annotation-tool";
import type { ResizablePanelGroup } from "@neoread/ui/components/resizable";
import type { PDFReadingView } from "./translation/PDFReadingView";
import { scheduleProgress } from "./progress";
import type { ChatCommandInput } from "./chat/ChatCommandInput";
import * as epubImageRaster from "./readers/epub-image-raster";
type GroupProps = ComponentProps<typeof ResizablePanelGroup>;

const panels = vi.hoisted(() => ({
  props: undefined as GroupProps | undefined,
  reader: undefined as ComponentProps<typeof PDFReadingView> | undefined,
  composer: undefined as ComponentProps<typeof ChatCommandInput> | undefined,
}));

vi.mock("@lobehub/icons", () => import("./provider-icons.test-fixtures"));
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
    documentNote: vi.fn(async () => ({ body: "note", updatedAt: "" })),
    translations: vi.fn(async () => []),
    chatSessions: vi.fn(async () => []),
    chatSession: vi.fn(async (id: string) => ({ id })),
    createChatSession: vi.fn(),
    customPromptPreferences: vi.fn(async () => ({ prompts: [] })),
    chatWorkspaces: vi.fn(async () => []),
    workbenchArtifacts: vi.fn(async () => []),
    workbenchAutomationRunsForSession: vi.fn(async () => []),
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
const render = (tick: number, theme = defaultTheme, document = doc) =>
  root.render(
    <TooltipProvider>
      <Workspace
        key={document.id}
        document={document}
        theme={theme}
        processing={{ ...processing, updatedAt: String(tick) }}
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
  useReaderStore.setState({ theme: defaultTheme });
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

async function waitForAnnotationRequest(documentId: string) {
  await act(async () => {
    await vi.waitFor(() =>
      expect(api.annotations).toHaveBeenCalledWith(documentId, expect.any(AbortSignal)),
    );
  });
}

it("loads saved annotations without running recovery on open or progress updates", async () => {
  await act(async () => render(0));
  await waitForAnnotationRequest(doc.id);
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

it("keeps the current reader position and selected quote when mentioning another paper", async () => {
  const first = paper({ id: "first-focus", title: "First" });
  const second = paper({ id: "second-focus", title: "Second", author: "" });
  const previous = useReaderStore.getState();
  useReaderStore.setState({ documents: [first, second] });
  const sessions: DocumentChatSession[] = [];
  const messages: Message[] = [];
  const record = {
    id: "reader-first-turn", documentId: first.id, provider: "codex",
    title: "第一次提问", createdAt: "", updatedAt: "",
  };
  const originalConfig = await api.aiConfig();
  vi.mocked(api.aiConfig).mockResolvedValue({ ...originalConfig, primary: "codex" });
  onTestFinished(() => { vi.mocked(api.aiConfig).mockResolvedValue(originalConfig); });
  vi.mocked(api.chatSessions).mockImplementation(async () => [...sessions]);
  vi.mocked(api.createChatSession).mockImplementationOnce(async () => {
    sessions.push(record);
    return record;
  });
  vi.mocked(api.sessionMessages).mockImplementation(async () => [...messages]);
  vi.mocked(api.startChatRun).mockImplementation(async (documentId, sessionId, input) => {
    messages.push(
      { id: input.userMessageId!, sessionId, documentId, role: "user", content: input.prompt, createdAt: "" },
      { id: `answer-${messages.length}`, sessionId, documentId, role: "assistant", content: "回答", createdAt: "" },
    );
    return { id: `run-${messages.length}`, userMessageId: input.userMessageId!, documentId,
      sessionId, status: "running", provider: input.provider, startedAt: "" };
  });
  vi.mocked(watchChatRun).mockImplementation(async (_doc, _session, _run, _signal, emit) => {
    emit({ event: "done", data: { ok: true } });
  });
  onTestFinished(() => {
    useReaderStore.setState(previous);
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
    resetShortcutMocks();
  });
  await act(async () => render(0, defaultTheme, first));
  const position = { type: "pdf" as const, page: 7 };
  await act(async () => panels.reader!.onReady({
    getLocation: () => position, goTo: async () => {}, clearSelection: () => {},
  } as unknown as ReaderAdapter, []));
  expect(api.createChatSession).not.toHaveBeenCalled();
  const send = async (text: string) => {
    await act(async () => panels.composer!.onChange(text));
    await act(async () => panels.composer!.onSend());
  };
  await send("根据阅读位置回答");
  expect(api.createChatSession).toHaveBeenCalledExactlyOnceWith(first.id, "codex");
  expect(api.startChatRun).toHaveBeenLastCalledWith(first.id, record.id, expect.objectContaining({
    focusedDocumentId: first.id, readingLocation: position,
  }));
  await act(async () => panels.reader!.events.selection({
    text: "不应发往其他文档的引用", location: position, anchor: { x: 100, top: 100, bottom: 120 },
  }));
  await act(async () => clickIn("选中文字操作", "加入对话"));
  await send("与@《Second》 对比");
  expect(api.startChatRun).toHaveBeenLastCalledWith(first.id, record.id, expect.objectContaining({
    focusedDocumentId: first.id, readingLocation: position,
    references: [expect.objectContaining({ text: "不应发往其他文档的引用" })],
  }));
  const input = vi.mocked(api.startChatRun).mock.calls.at(-1)?.[2];
  expect(input?.documentIds).toBeUndefined();
  expect(input?.libraries).toBeUndefined();
  expect(api.startChatRun).toHaveBeenCalledTimes(2);
  expect(api.createChatSession).toHaveBeenCalledTimes(1);
});

it("keeps the quote added while another quote is being answered", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const readerDoc = paper({ id: "quote-draft-doc" });
  vi.mocked(api.aiConfig).mockResolvedValueOnce({
    ...(await api.aiConfig()),
    primary: "codex",
  });
  // The workspace polls the session list; keep answering every poll so a
  // slow run never falls back to an unloaded empty conversation.
  vi.mocked(api.chatSessions).mockResolvedValue([
    {
      id: "quotes",
      documentId: readerDoc.id,
      provider: "codex",
      title: "",
      createdAt: "now",
      updatedAt: "now",
    },
  ]);
  onTestFinished(() => {
    vi.mocked(api.chatSessions).mockImplementation(async () => []);
  });
  const start = vi.mocked(api.startChatRun).mockImplementationOnce(
    async (documentId, sessionId, input) => ({
      id: "quote-run",
      documentId,
      sessionId,
      userMessageId: input.userMessageId ?? "",
      provider: input.provider,
      status: "running",
      startedAt: "now",
    }),
  );
  let finish: (() => void) | undefined;
  vi.mocked(watchChatRun).mockImplementationOnce(
    async (_doc, _session, _run, _signal, emit) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      emit({ event: "done", data: { ok: true } });
    },
  );
  await act(async () => render(0, defaultTheme, readerDoc));
  const reader = panels.reader;
  if (!reader) throw new Error("Reader is not mounted");
  const selection = (text: string): ReaderSelection => ({
    text,
    location: { type: "pdf", page: 1 },
    anchor: { x: 100, top: 100, bottom: 120 },
  });
  const click = (label: string) => {
    const control = host.querySelector<HTMLButtonElement>(
      `[aria-label="${label}"]`,
    );
    if (!control) throw new Error(`Missing ${label}`);
    control.click();
  };
  const readyTimeout = { timeout: 10_000 };
  // Asking starts a run only once the AI provider and the saved conversation
  // have loaded; on a slow machine they can still be pending here.
  await vi.waitFor(() => {
    expect(useReaderStore.getState().aiConfig?.primary).toBe("codex");
    expect(getChatSession("quotes").getSnapshot().loaded).toBe(
      true,
    );
  }, readyTimeout);
  // The composer sends only once the reader has handed over its engine.
  await act(async () =>
    reader.onReady(
      {
        getLocation: () => undefined,
        getContext: async () => "",
        goTo: async () => {},
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  // Send the first quote from the composer, which clears what it sent.
  const first = selection("quote for this answer");
  await act(async () => reader.events.selection(first));
  await act(async () => click("加入对话"));
  await act(async () => panels.composer!.onChange("这段在说什么？"));
  await act(async () => panels.composer!.onSend());
  await vi.waitFor(() => {
    expect(start).toHaveBeenCalledWith(
      readerDoc.id,
      "quotes",
      expect.objectContaining({
        focusedDocumentId: readerDoc.id,
        references: [expect.objectContaining({ text: first.text })],
      }),
    );
    // The answer is streaming: its run is being watched until `finish`.
    expect(finish).toBeTypeOf("function");
  }, readyTimeout);
  const next = selection("quote for the next answer");
  await act(async () => reader.events.selection(next));
  await act(async () => click("加入对话"));
  await act(async () => finish?.());
  // Only the quote that was sent leaves the composer once the run is saved.
  await vi.waitFor(
    () =>
      expect(host.querySelector(".quote-chips")?.textContent).toBe(next.text),
    readyTimeout,
  );
});

it.each(["pdf", "epub"] as const)(
  "leaves hidden tools out of the %s selection toolbar",
  async (type) => {
    const document = { ...doc, type, id: `selection-tools-${type}` };
    const selection: ReaderSelection = {
      text: "selected text",
      location: type === "pdf"
        ? { type, page: 1 }
        : { type, href: "chapter.xhtml", blockId: "p1", start: 0, end: 13 },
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
    expect(toolbar()!.querySelector('[aria-label="提问"]')).toBeNull();
    expect(toolbar()!.querySelector('[aria-label="问 AI"]')).not.toBeNull();
    await act(async () => render(1, defaultTheme, document));
    expect(toolbar()!.querySelector('[aria-label="提问"]')).not.toBeNull();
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
  await waitForAnnotationRequest(readerDoc.id);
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
  await waitForAnnotationRequest(noteDoc.id);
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
    // Another book can contain a selection and even the same annotation ID.
    { ...fromAnnotation("foreign", "highlight"), documentId: "another-book" },
    message("foreign-answer", { documentId: "another-book", role: "assistant", content: "Foreign." }),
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
  await waitForAnnotationRequest(noteDoc.id);
  const button = (id: string) =>
    host.querySelector<HTMLButtonElement>(
      `[data-message-id="${id}"] .chat-annotate-button`,
    );
  // A reading question's answer already belongs to that question.
  expect(button("question-answer")).toBeNull();
  expect(button("foreign-answer")).toBeNull();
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

function LiveWorkspace({
  document = doc,
  active = true,
}: {
  document?: typeof doc;
  active?: boolean;
}) {
  const theme = useReaderStore((state) => state.theme);
  return (
    <TooltipProvider>
      <Workspace
        key={document.id}
        document={document}
        theme={theme}
        processing={processing}
        active={active}
        onBack={() => {}}
        onSettings={() => {}}
      />
    </TooltipProvider>
  );
}
const renderLive = (document = doc, active = true) => {
  root.render(<LiveWorkspace document={document} active={active} />);
};
const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

it("attaches a PDF figure to the chat composer, deduplicates, and warns past 4 attachments", async () => {
  const pdfDoc = paper({ id: "pdf-figure-attach-doc" });
  const toastInfo = vi.spyOn(toast, "info").mockImplementation(() => "");
  vi.mocked(api.chatSessions).mockResolvedValue([]);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  onTestFinished(() => {
    toastInfo.mockRestore();
    vi.mocked(api.chatSessions).mockResolvedValue([]);
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
  });
  useReaderStore.setState({
    theme: {
      ...defaultTheme,
      readerLayout: { ...defaultTheme.readerLayout!, assistantOpen: false },
    },
  });
  await act(async () => renderLive(pdfDoc));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => ({ type: "pdf", page: 1 }),
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  const makeFigure = (index: number): PDFBlock => ({
    id: `p1-fig-${index}`,
    page: 1,
    label: "image",
    text: `Figure ${index}`,
    caption: `Figure ${index}`,
    image: `assets/fig-${index}.png`,
    bounds: { x: 0.1, y: 0.1 * index, width: 0.5, height: 0.08 },
  });
  expect(
    host.querySelector('[data-tour="assistant"]')?.getAttribute("data-open"),
  ).toBe("false");

  // First attach opens the collapsed right sidebar, focuses composer, and does not send immediately.
  await act(async () => {
    panels.reader!.events.blockAction?.(makeFigure(1), "attach");
    await nextFrame();
  });
  expect(
    host.querySelector('[data-tour="assistant"]')?.getAttribute("data-open"),
  ).toBe("true");
  expect(useReaderStore.getState().theme.readerLayout?.assistantOpen).toBe(true);
  expect(document.activeElement).toBe(host.querySelector("textarea"));
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1);
  expect(api.startChatRun).not.toHaveBeenCalled();

  // Duplicate attach on the same figure does not add another chip.
  await act(async () => {
    panels.reader!.events.blockAction?.(makeFigure(1), "attach");
  });
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1);

  // Add figures 2..4, then a 5th triggers the 4-attachment limit notice.
  for (const idx of [2, 3, 4]) {
    await act(async () => {
      panels.reader!.events.blockAction?.(makeFigure(idx), "attach");
    });
  }
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(4);
  expect(toastInfo).not.toHaveBeenCalled();

  await act(async () => {
    panels.reader!.events.blockAction?.(makeFigure(5), "attach");
  });
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(4);
  expect(toastInfo).toHaveBeenCalledWith("每次最多添加 4 个附件。");
});

it("attaches an EPUB figure to the chat composer without sending immediately", async () => {
  const epubDoc = {
    ...paper({ id: "epub-figure-attach-doc" }),
    type: "epub" as const,
  };
  vi.mocked(api.chatSessions).mockResolvedValue([]);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  onTestFinished(() => {
    vi.mocked(api.chatSessions).mockResolvedValue([]);
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
  });
  await act(async () => render(0, defaultTheme, epubDoc));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  const figure = {
    id: "ch1-img1",
    chapterHref: "ch1.xhtml",
    label: "image",
    image: "images/diagram.png",
    text: "System diagram",
    location: { type: "epub", href: "ch1.xhtml", blockId: "ch1-img1" },
  };
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(figure as never, "attach");
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1),
  );
  expect(api.startChatRun).not.toHaveBeenCalled();
  // Repeating attach on the same figure deduplicates instead of adding a second chip.
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(figure as never, "attach");
    await Promise.resolve();
  });
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1);
});

it("routes a pending async EPUB SVG figure attach to the newly created initial session", async () => {
  const epubDoc = {
    ...paper({ id: "epub-svg-migrate-doc" }),
    type: "epub" as const,
  };
  const sessions: DocumentChatSession[] = [];
  const created: DocumentChatSession = {
    id: "sess-created-1",
    documentId: epubDoc.id,
    title: "新对话",
    provider: "api",
    createdAt: "2026-12-28T00:00:00Z",
    updatedAt: "2026-12-28T00:00:00Z",
  };
  const originalConfig = await api.aiConfig();
  vi.mocked(api.aiConfig).mockResolvedValue({
    ...originalConfig,
    primary: "api",
  });
  vi.mocked(api.chatSessions).mockImplementation(async () => [...sessions]);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  vi.mocked(api.createChatSession).mockImplementationOnce(async () => {
    sessions.push(created);
    return created;
  });
  vi.mocked(api.startChatRun).mockResolvedValueOnce({
    id: "run-1",
    documentId: epubDoc.id,
    sessionId: created.id,
    status: "running",
    provider: "api",
    startedAt: "",
  } as never);
  vi.mocked(watchChatRun).mockImplementationOnce(
    async (_doc, _session, _run, _signal, emit) => {
      emit({ event: "done", data: { ok: true } });
    },
  );

  let resolveRaster!: () => void;
  const rasterSpy = vi
    .spyOn(epubImageRaster, "prepareEPUBImage")
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveRaster = resolve;
        }),
    );
  onTestFinished(() => {
    rasterSpy.mockRestore();
    vi.mocked(api.aiConfig).mockResolvedValue(originalConfig);
    vi.mocked(api.chatSessions).mockResolvedValue([]);
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
    vi.mocked(api.createChatSession).mockReset();
    vi.mocked(api.startChatRun).mockReset();
    vi.mocked(watchChatRun).mockReset();
  });

  await act(async () => render(0, defaultTheme, epubDoc));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  // Wait for initial empty session catalog and aiConfig to settle.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  // Type a draft before any session exists, then click attach on an SVG figure.
  await act(async () => {
    panels.composer!.onChange("先问一个问题");
  });
  const svgFigure = {
    id: "ch1-svg1",
    chapterHref: "ch1.xhtml",
    label: "image",
    image: "images/chart.svg",
    text: "Vector chart",
    location: { type: "epub", href: "ch1.xhtml", blockId: "ch1-svg1" },
  };
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(svgFigure as never, "attach");
  });

  // Send the first message before SVG rasterization resolves, migrating drafts[""] -> sess-created-1.
  await act(async () => {
    panels.composer!.onSend();
    await Promise.resolve();
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(api.createChatSession).toHaveBeenCalledTimes(1),
  );

  // Now complete SVG conversion; the figure must appear on the newly created session's composer.
  await act(async () => {
    resolveRaster();
    await Promise.resolve();
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1),
  );

  // If that first session is no longer associated with this document and a subsequent
  // active session is removed so composerKey returns to "" while the first session stays
  // in sessionCatalog, a new figure quote must stay in the fresh local draft (""), not
  // redirect to the old session.
  const secondSession: DocumentChatSession = {
    id: "sess-created-2",
    documentId: epubDoc.id,
    title: "第二个对话",
    provider: "api",
    createdAt: "2026-12-28T00:01:00Z",
    updatedAt: "2026-12-28T00:01:00Z",
  };
  vi.mocked(api.createChatSession).mockImplementationOnce(async () => {
    sessions.push(secondSession);
    return secondSession;
  });
  await act(async () => {
    panels.composer!.onNew();
    await Promise.resolve();
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(host.querySelectorAll(".image-attachments img")).toHaveLength(0),
  );

  // Detach session 1 from this document and remove session 2 so refreshSessions falls
  // back to selectedId = "" while session 1 remains in sessionCatalog.
  sessions.splice(0, sessions.length, { ...created, documentId: "other-doc" });
  await act(async () => {
    notifyChatSessionsChanged();
    await Promise.resolve();
    await Promise.resolve();
  });

  const secondFigure = {
    id: "ch1-img2",
    chapterHref: "ch1.xhtml",
    label: "image",
    image: "images/second.png",
    text: "Second figure",
    location: { type: "epub", href: "ch1.xhtml", blockId: "ch1-img2" },
  };
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(secondFigure as never, "attach");
    await Promise.resolve();
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1),
  );

  // Start an async SVG attach on local draft "" (with 1 existing attachment) and switch
  // to a new session before rasterization finishes: the pending SVG must stay on its
  // originating "" draft instead of leaking into the newly created session.
  let resolveThirdRaster!: () => void;
  rasterSpy.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveThirdRaster = resolve;
      }),
  );
  const thirdSvgFigure = {
    id: "ch1-svg3",
    chapterHref: "ch1.xhtml",
    label: "image",
    image: "images/chart-3.svg",
    text: "Third vector chart",
    location: { type: "epub", href: "ch1.xhtml", blockId: "ch1-svg3" },
  };
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(thirdSvgFigure as never, "attach");
  });
  const thirdSession: DocumentChatSession = {
    id: "sess-created-3",
    documentId: epubDoc.id,
    title: "第三个对话",
    provider: "api",
    createdAt: "2026-12-28T00:02:00Z",
    updatedAt: "2026-12-28T00:02:00Z",
  };
  vi.mocked(api.createChatSession).mockImplementationOnce(async () => {
    sessions.push(thirdSession);
    return thirdSession;
  });
  await act(async () => {
    panels.composer!.onNew();
    await Promise.resolve();
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(host.querySelectorAll(".image-attachments img")).toHaveLength(0),
  );
  await act(async () => {
    resolveThirdRaster();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(0);
  expect(api.startChatRun).toHaveBeenCalledTimes(1);
});

it("keeps an in-flight EPUB SVG attach on its originating draft without disturbing a switched session", async () => {
  const epubDoc = {
    ...paper({ id: "epub-svg-switch-doc" }),
    type: "epub" as const,
  };
  const originSession: DocumentChatSession = {
    id: "sess-origin",
    documentId: epubDoc.id,
    title: "原始对话",
    provider: "api",
    createdAt: "2026-12-28T00:01:00Z",
    updatedAt: "2026-12-28T00:02:00Z",
  };
  const otherSession: DocumentChatSession = {
    id: "sess-other",
    documentId: epubDoc.id,
    title: "切换后的对话",
    provider: "api",
    createdAt: "2026-12-28T00:00:00Z",
    updatedAt: "2026-12-28T00:01:00Z",
  };
  const sessions = [originSession, otherSession];
  const originalConfig = await api.aiConfig();
  vi.mocked(api.aiConfig).mockResolvedValue({
    ...originalConfig,
    primary: "api",
  });
  vi.mocked(api.chatSessions).mockImplementation(async () => [...sessions]);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);

  let resolvePendingSvg!: () => void;
  const rasterSpy = vi
    .spyOn(epubImageRaster, "prepareEPUBImage")
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePendingSvg = resolve;
        }),
    );
  const toastInfo = vi.spyOn(toast, "info").mockImplementation(() => "");
  const outsideFocus = document.createElement("button");
  document.body.append(outsideFocus);
  onTestFinished(() => {
    outsideFocus.remove();
    rasterSpy.mockRestore();
    toastInfo.mockRestore();
    vi.mocked(api.aiConfig).mockResolvedValue(originalConfig);
    vi.mocked(api.chatSessions).mockResolvedValue([]);
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
  });

  await act(async () => renderLive(epubDoc));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );
  await vi.waitFor(() =>
    expect(
      host.querySelector('[aria-label="选择会话"]')?.textContent,
    ).toContain("原始对话"),
  );

  const switchSession = async (title: string) => {
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="选择会话"]')?.click();
    });
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll<HTMLButtonElement>("button")].find(
          (el) => el.getAttribute("title") === title,
        ),
      ).toBeDefined(),
    );
    await act(async () => {
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((el) => el.getAttribute("title") === title)!
        .click();
    });
    await vi.waitFor(() =>
      expect(
        host.querySelector('[aria-label="选择会话"]')?.textContent,
      ).toContain(title),
    );
  };

  // Start async SVG attach on sess-origin, then switch to sess-other, move to the Notes tab,
  // collapse the right sidebar, and focus an external control before SVG conversion finishes.
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(
      {
        id: "svg-bg-1",
        chapterHref: "ch1.xhtml",
        label: "image",
        image: "images/bg-1.svg",
        text: "Background SVG",
        location: { type: "epub", href: "ch1.xhtml", blockId: "svg-bg-1" },
      } as never,
      "attach",
    );
  });
  await switchSession("切换后的对话");
  await act(async () => {
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((el) => el.textContent?.startsWith("批注"))!
      .click();
  });
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('[aria-label="Agent 与批注"]')!
      .click();
  });
  const composerFocusSpy = vi.spyOn(
    host.querySelector("textarea")!,
    "focus",
  );
  outsideFocus.focus();
  expect(
    host.querySelector('[data-tour="assistant"]')?.getAttribute("data-open"),
  ).toBe("false");
  expect(useReaderStore.getState().theme.readerLayout?.assistantOpen).toBe(
    false,
  );
  toastInfo.mockClear();

  // Resolving the background SVG must not reopen the sidebar, switch tabs, steal focus, or toast.
  await act(async () => {
    resolvePendingSvg();
    await Promise.resolve();
    await Promise.resolve();
    await nextFrame();
  });
  expect(
    host.querySelector('[data-tour="assistant"]')?.getAttribute("data-open"),
  ).toBe("false");
  expect(useReaderStore.getState().theme.readerLayout?.assistantOpen).toBe(
    false,
  );
  expect(
    [
      ...host
        .querySelector('[data-tour="assistant"]')!
        .querySelectorAll<HTMLElement>('[role="tab"]'),
    ].find((el) => el.getAttribute("aria-selected") === "true")?.textContent,
  ).toMatch(/^批注/);
  expect(document.activeElement).toBe(outsideFocus);
  expect(composerFocusSpy).not.toHaveBeenCalled();
  expect(toastInfo).not.toHaveBeenCalled();
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(0);

  // Reopen the sidebar and switch back to sess-origin: the SVG was preserved on its originating draft.
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('[aria-label="Agent 与批注"]')!
      .click();
  });
  await act(async () => {
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((el) => el.textContent?.includes("Agent"))!
      .click();
  });
  await switchSession("原始对话");
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1);

  // Fill sess-origin to 4 attachments, trigger a 5th async SVG attach, switch away and close the
  // sidebar before rasterization finishes: the 4-attachment limit notice stays suppressed.
  for (const idx of [2, 3, 4]) {
    await act(async () => {
      panels.reader!.events.epubBlockAction?.(
        {
          id: `origin-img-${idx}`,
          chapterHref: "ch1.xhtml",
          label: "image",
          image: `images/origin-${idx}.png`,
          text: `Origin figure ${idx}`,
          location: {
            type: "epub",
            href: "ch1.xhtml",
            blockId: `origin-img-${idx}`,
          },
        } as never,
        "attach",
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  }
  await vi.waitFor(() =>
    expect(host.querySelectorAll(".image-attachments img")).toHaveLength(4),
  );
  let resolveOverflowSvg!: () => void;
  rasterSpy.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveOverflowSvg = resolve;
      }),
  );
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(
      {
        id: "origin-svg-5",
        chapterHref: "ch1.xhtml",
        label: "image",
        image: "images/origin-5.svg",
        text: "Overflow SVG",
        location: { type: "epub", href: "ch1.xhtml", blockId: "origin-svg-5" },
      } as never,
      "attach",
    );
  });
  await switchSession("切换后的对话");
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('[aria-label="Agent 与批注"]')!
      .click();
  });
  composerFocusSpy.mockClear();
  outsideFocus.focus();
  toastInfo.mockClear();

  await act(async () => {
    resolveOverflowSvg();
    await Promise.resolve();
    await Promise.resolve();
    await nextFrame();
  });
  expect(
    host.querySelector('[data-tour="assistant"]')?.getAttribute("data-open"),
  ).toBe("false");
  expect(document.activeElement).toBe(outsideFocus);
  expect(composerFocusSpy).not.toHaveBeenCalled();
  expect(toastInfo).not.toHaveBeenCalled();

  // Confirm sess-origin remained capped at 4 attachments.
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('[aria-label="Agent 与批注"]')!
      .click();
  });
  await switchSession("原始对话");
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(4);
});

it("keeps an in-flight EPUB SVG attach quiet when the document tab becomes inactive", async () => {
  const epubDoc = {
    ...paper({ id: "epub-svg-inactive-doc" }),
    type: "epub" as const,
  };
  vi.mocked(api.chatSessions).mockResolvedValue([]);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  let resolveSvg!: () => void;
  let resolveOverflow!: () => void;
  const rasterSpy = vi
    .spyOn(epubImageRaster, "prepareEPUBImage")
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSvg = resolve;
        }),
    );
  const toastInfo = vi.spyOn(toast, "info").mockImplementation(() => "");
  const outsideFocus = document.createElement("button");
  document.body.append(outsideFocus);
  onTestFinished(() => {
    outsideFocus.remove();
    rasterSpy.mockRestore();
    toastInfo.mockRestore();
    vi.mocked(api.chatSessions).mockResolvedValue([]);
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
  });

  await act(async () => renderLive(epubDoc, true));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );

  // Trigger SVG attach on active doc, then deactivate the tab and collapse shared right sidebar.
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(
      {
        id: "inactive-svg-1",
        chapterHref: "ch1.xhtml",
        label: "image",
        image: "images/inactive-1.svg",
        text: "Inactive SVG",
        location: { type: "epub", href: "ch1.xhtml", blockId: "inactive-svg-1" },
      } as never,
      "attach",
    );
  });
  await act(async () => renderLive(epubDoc, false));
  await act(async () => {
    useReaderStore.setState((state) => ({
      theme: {
        ...state.theme,
        readerLayout: { ...state.theme.readerLayout!, assistantOpen: false },
      },
    }));
  });
  const composerFocusSpy = vi.spyOn(host.querySelector("textarea")!, "focus");
  outsideFocus.focus();
  toastInfo.mockClear();

  await act(async () => {
    resolveSvg();
    await Promise.resolve();
    await Promise.resolve();
    await nextFrame();
  });
  expect(useReaderStore.getState().theme.readerLayout?.assistantOpen).toBe(
    false,
  );
  expect(document.activeElement).toBe(outsideFocus);
  expect(composerFocusSpy).not.toHaveBeenCalled();
  expect(toastInfo).not.toHaveBeenCalled();
  // The image was still recorded on this document's draft.
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(1);

  // Reactivate, fill to 4 attachments, start a 5th SVG attach, deactivate again:
  // overflow toast must stay quiet for the inactive document tab.
  await act(async () => renderLive(epubDoc, true));
  for (const idx of [2, 3, 4]) {
    await act(async () => {
      panels.reader!.events.epubBlockAction?.(
        {
          id: `inactive-img-${idx}`,
          chapterHref: "ch1.xhtml",
          label: "image",
          image: `images/inactive-${idx}.png`,
          text: `Inactive figure ${idx}`,
          location: {
            type: "epub",
            href: "ch1.xhtml",
            blockId: `inactive-img-${idx}`,
          },
        } as never,
        "attach",
      );
      await Promise.resolve();
    });
  }
  await vi.waitFor(() =>
    expect(host.querySelectorAll(".image-attachments img")).toHaveLength(4),
  );
  rasterSpy.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveOverflow = resolve;
      }),
  );
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(
      {
        id: "inactive-svg-5",
        chapterHref: "ch1.xhtml",
        label: "image",
        image: "images/inactive-5.svg",
        text: "Inactive overflow SVG",
        location: { type: "epub", href: "ch1.xhtml", blockId: "inactive-svg-5" },
      } as never,
      "attach",
    );
  });
  await act(async () => renderLive(epubDoc, false));
  toastInfo.mockClear();
  await act(async () => {
    resolveOverflow();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(toastInfo).not.toHaveBeenCalled();
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(4);
});

it("warns when concurrent async EPUB SVG attaches exceed 4 attachments before re-render", async () => {
  const epubDoc = {
    ...paper({ id: "epub-svg-concurrent-limit-doc" }),
    type: "epub" as const,
  };
  vi.mocked(api.chatSessions).mockResolvedValue([]);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  const toastInfo = vi.spyOn(toast, "info").mockImplementation(() => "");
  const resolvers: (() => void)[] = [];
  const rasterSpy = vi
    .spyOn(epubImageRaster, "prepareEPUBImage")
    .mockImplementation(async (_docId, block) => {
      if (block.image?.endsWith(".svg")) {
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
      }
    });
  onTestFinished(() => {
    rasterSpy.mockRestore();
    toastInfo.mockRestore();
    vi.mocked(api.chatSessions).mockResolvedValue([]);
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
  });

  await act(async () => renderLive(epubDoc, true));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );

  // Fill 3 PNG attachments first.
  for (const idx of [1, 2, 3]) {
    await act(async () => {
      panels.reader!.events.epubBlockAction?.(
        {
          id: `conc-img-${idx}`,
          chapterHref: "ch1.xhtml",
          label: "image",
          image: `images/conc-${idx}.png`,
          text: `Conc figure ${idx}`,
          location: {
            type: "epub",
            href: "ch1.xhtml",
            blockId: `conc-img-${idx}`,
          },
        } as never,
        "attach",
      );
      await Promise.resolve();
    });
  }
  await vi.waitFor(() =>
    expect(host.querySelectorAll(".image-attachments img")).toHaveLength(3),
  );

  // Start two SVG attaches concurrently and resolve both before React re-renders.
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(
      {
        id: "conc-svg-4",
        chapterHref: "ch1.xhtml",
        label: "image",
        image: "images/conc-4.svg",
        text: "Conc SVG 4",
        location: { type: "epub", href: "ch1.xhtml", blockId: "conc-svg-4" },
      } as never,
      "attach",
    );
    panels.reader!.events.epubBlockAction?.(
      {
        id: "conc-svg-5",
        chapterHref: "ch1.xhtml",
        label: "image",
        image: "images/conc-5.svg",
        text: "Conc SVG 5",
        location: { type: "epub", href: "ch1.xhtml", blockId: "conc-svg-5" },
      } as never,
      "attach",
    );
  });
  expect(resolvers).toHaveLength(2);
  toastInfo.mockClear();

  await act(async () => {
    resolvers[0]!();
    resolvers[1]!();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(host.querySelectorAll(".image-attachments img")).toHaveLength(4);
  expect(toastInfo).toHaveBeenCalledTimes(1);
  expect(toastInfo).toHaveBeenCalledWith("每次最多添加 4 个附件。");
});

it("ignores a pending async EPUB SVG figure attach after the workspace unmounts", async () => {
  const epubDoc = {
    ...paper({ id: "epub-svg-unmount-doc" }),
    type: "epub" as const,
  };
  vi.mocked(api.chatSessions).mockResolvedValue([]);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  let resolveSvg!: () => void;
  let rejectSvg!: (error: Error) => void;
  const rasterSpy = vi
    .spyOn(epubImageRaster, "prepareEPUBImage")
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSvg = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSvg = reject;
        }),
    );
  const toastInfo = vi.spyOn(toast, "info").mockImplementation(() => "");
  const toastError = vi.spyOn(toast, "error").mockImplementation(() => "");
  onTestFinished(() => {
    rasterSpy.mockRestore();
    toastInfo.mockRestore();
    toastError.mockRestore();
    vi.mocked(api.chatSessions).mockResolvedValue([]);
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
  });

  await act(async () => renderLive(epubDoc, true));
  await act(async () =>
    panels.reader!.onReady(
      {
        getLocation: () => undefined,
        clearSelection: () => {},
      } as unknown as ReaderAdapter,
      [],
    ),
  );

  // Trigger two pending SVG attaches, then directly unmount the tab (closing document A
  // without an intermediate active=false render) and collapse shared right sidebar (tab B).
  await act(async () => {
    panels.reader!.events.epubBlockAction?.(
      {
        id: "unmount-svg-1",
        chapterHref: "ch1.xhtml",
        label: "image",
        image: "images/unmount-1.svg",
        text: "Unmount SVG 1",
        location: { type: "epub", href: "ch1.xhtml", blockId: "unmount-svg-1" },
      } as never,
      "attach",
    );
    panels.reader!.events.epubBlockAction?.(
      {
        id: "unmount-svg-2",
        chapterHref: "ch1.xhtml",
        label: "image",
        image: "images/unmount-2.svg",
        text: "Unmount SVG 2",
        location: { type: "epub", href: "ch1.xhtml", blockId: "unmount-svg-2" },
      } as never,
      "attach",
    );
  });
  await act(async () => root.render(null));
  useReaderStore.setState((state) => ({
    theme: {
      ...state.theme,
      readerLayout: { ...state.theme.readerLayout!, assistantOpen: false },
    },
  }));
  toastInfo.mockClear();
  toastError.mockClear();

  await act(async () => {
    resolveSvg();
    rejectSvg(new Error("aborted"));
    await Promise.resolve();
    await Promise.resolve();
    await nextFrame();
  });
  expect(useReaderStore.getState().theme.readerLayout?.assistantOpen).toBe(
    false,
  );
  expect(toastInfo).not.toHaveBeenCalled();
  expect(toastError).not.toHaveBeenCalled();
});
