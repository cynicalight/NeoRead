// @vitest-environment jsdom
import { act, type ReactNode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  defaultTheme,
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
  readerRenders: 0,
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
    annotate: vi.fn(),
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
    panels.readerRenders++;
    return props.pageNavigation;
  },
}));
vi.mock("./translation/EPUBReadingView", () => ({
  EPUBReadingView: (props: ComponentProps<typeof PDFReadingView>) => {
    panels.reader = props;
    return null;
  },
}));
vi.mock("./chat/AssistantPanel", () => ({ AssistantPanel: () => null }));
vi.mock("./ModelSelector", () => ({ ModelSelector: () => null }));
vi.mock("./DocumentOverview", () => ({ DocumentOverviewDialog: () => null }));
vi.mock("./ProcessingUsage", () => ({ ProcessingUsageDialog: () => null }));
vi.mock("./annotated-pdf-export", () => ({
  exportAnnotatedPDFWithToast: vi.fn(),
}));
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
beforeEach(() => {
  vi.clearAllMocks();
  useReaderStore.setState({ theme: defaultTheme });
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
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

it("updates the outline and page input without re-rendering the reader across PDF pages", async () => {
  vi.mocked(api.blocks).mockResolvedValueOnce(
    [0.1, 0.7, 0.1].map((y, i) => ({
      id: `heading-${i}`,
      page: i < 2 ? 1 : 2,
      label: "paragraph_title",
      text: `Section ${i + 1}`,
      bounds: { x: 0.1, y, width: 0.8, height: 0.05 },
    })),
  );
  await act(async () => render(0));
  await act(async () => {
    await vi.waitFor(() =>
      expect(api.annotations).toHaveBeenCalledWith(doc.id, expect.anything()),
    );
  });
  const heading = (name: string) =>
    host.querySelector<HTMLElement>(`[aria-label="目录：${name}"]`)!;
  const pageInput = host.querySelector<HTMLInputElement>(
    '[aria-label="跳转 PDF 页码"]',
  )!;
  const scroll = (page: number, y: number) =>
    act(async () =>
      panels.reader!.events.location({ type: "pdf", page, x: 0.1, y }, 0.5),
    );
  await scroll(1, 0.12);
  expect(pageInput.value).toBe("1");
  expect(heading("Section 1").classList.contains("selected")).toBe(true);
  const renders = panels.readerRenders;
  for (let i = 0; i < 30; i++) await scroll(1, 0.15 + i * 0.02);
  expect(heading("Section 2").classList.contains("selected")).toBe(true);
  expect(heading("Section 1").classList.contains("selected")).toBe(false);
  await scroll(2, 0.12);
  expect(pageInput.value).toBe("2");
  expect(heading("Section 3").classList.contains("selected")).toBe(true);
  expect(panels.readerRenders).toBe(renders);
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
  delete (Element.prototype as Partial<Element>).getAnimations;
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

it("saves the hovered sentence through the selection toolbar even with right-click selection actions", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  await act(async () =>
    render(0, { ...defaultTheme, selectionToolbarOnContextMenu: true }),
  );
  const hovered: ReaderSelection = {
    text: "译文。",
    anchor: { x: 30, top: 20, bottom: 40 },
    location: {
      type: "pdf",
      page: 1,
      translation: {
        blockId: "p1-b1",
        sourceHash: "hash",
        sentenceIndexes: [0],
        start: 0,
        end: 0,
        bilingual: true,
        wholeSentence: true,
        sourceText: "Original sentence.",
      },
    },
  };
  vi.mocked(api.annotate).mockImplementation(async (id, mark) => ({
    ...mark,
    id: "shared-sentence",
    documentId: id,
    createdAt: "",
  }));
  await act(async () => panels.reader!.events.sentenceHover!(hovered));
  expect(
    host.querySelector('.selection-bar [aria-label="添加批注"]'),
  ).not.toBeNull();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '.selection-bar [aria-label="黄色高亮"]',
      )!
      .click(),
  );
  expect(api.annotate).toHaveBeenCalledExactlyOnceWith(
    doc.id,
    expect.objectContaining({
      kind: "highlight",
      quote: hovered.text,
      location: hovered.location,
    }),
  );
  expect(host.querySelector(".selection-bar")).toBeNull();
  expect(window.getSelection()?.isCollapsed).toBe(true);
});
