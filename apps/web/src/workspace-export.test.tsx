// @vitest-environment jsdom
import { act, type ReactNode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  defaultTheme,
  selectionTools,
  type Processing,
  type ReaderSelection,
} from "@neoread/core";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { api } from "@neoread/api";
import { Workspace } from "./Workspace";
import { paper } from "./papers/fixtures";
import { useReaderStore } from "./store";
import type { ResizablePanelGroup } from "@neoread/ui/components/resizable";
import type { PDFReadingView } from "./translation/PDFReadingView";
import { scheduleProgress } from "./progress";
type GroupProps = ComponentProps<typeof ResizablePanelGroup>;

const panels = vi.hoisted(() => ({
  props: undefined as GroupProps | undefined,
  reader: undefined as ComponentProps<typeof PDFReadingView> | undefined,
}));

vi.mock("@neoread/api", () => ({
  api: {
    aiConfig: vi.fn(async () => ({
      primary: "",
      models: {},
      capabilities: {},
    })),
    recoverAnnotations: vi.fn(async () => ({ checked: true })),
    annotations: vi.fn(async () => []),
    annotationStream: vi.fn(async (_id, signal, callback) => {
      callback("revision");
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    }),
    annotate: vi.fn(),
    navigation: vi.fn(async () => ({ revision: 0, entries: {} })),
    messages: vi.fn(async () => []),
    blocks: vi.fn(async () => []),
    documentNote: vi.fn(async () => ({ body: "note", updatedAt: "" })),
    translations: vi.fn(async () => []),
    chatSessions: vi.fn(async () => []),
    skills: vi.fn(async () => []),
    sessionMessages: vi.fn(async () => []),
  },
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
    expect(document.activeElement?.getAttribute("aria-label")).toBe("向 AI 提问");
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
