// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Annotation, DocumentChatSession, Message } from "@neoread/core";
import { api } from "@neoread/api";
import { copyText } from "./chat/clipboard";
import { readPaperNote } from "./paper-note-state";
import { saveExportBlob } from "./download";
import { exportTranslatedPDF } from "./translated-pdf-export";
import {
  exportMarkdownFile,
  exportOriginal,
  exportPlan,
  type ExportChoice,
  type ExportTarget,
} from "./document-export";
import { ExportDocumentDialog } from "./ExportDocumentDialog";
import { paper } from "./papers/fixtures";
vi.mock("@neoread/api", () => ({
  randomUUID: () => crypto.randomUUID(),
  api: {
    exportTranslation: vi.fn(),
    exportMarkdownArchive: vi.fn(),
    annotations: vi.fn(),
    chatSessions: vi.fn(),
    sessionMessages: vi.fn(),
    messages: vi.fn(),
  },
}));
vi.mock("./chat/clipboard", () => ({ copyText: vi.fn() }));
vi.mock("./paper-note-state", () => ({ readPaperNote: vi.fn() }));
vi.mock("./download", async (original) => ({
  ...(await original<typeof import("./download")>()),
  saveExportBlob: vi.fn(),
  fileTitle: (title: string) => title,
}));
vi.mock("./translated-pdf-export", () => ({ exportTranslatedPDF: vi.fn() }));
vi.mock("./document-export", async (original) => ({
  ...(await original<typeof import("./document-export")>()),
  exportMarkdownFile: vi.fn(),
  exportOriginal: vi.fn(),
}));
const doc = paper({ id: "doc", title: "论文" });
const imagePath = `assets/${"a".repeat(64)}.png`;
const archiveFormat = "含图ZIP";
const annotations: Annotation[] = (
  ["note", "underline", "highlight", "question"] as const
).map((kind, i) => ({
  id: String(i),
  documentId: doc.id,
  kind,
  location: { type: "pdf", page: 1 },
  quote: `${kind}-quote`,
  note: `${kind}-note${kind === "note" ? `\n\n![annotation](${imagePath})` : ""}`,
  color: "#fff",
  createdAt: "",
}));
const sessions: DocumentChatSession[] = ["标准对话", "另一场对话"].map(
  (title, i) => ({
    id: `session-${i}`,
    title,
    documentId: doc.id,
    provider: "api",
    createdAt: "2026-11-24T10:00:00Z",
    updatedAt: "2026-11-24T10:00:00Z",
  }),
);
const chatMessage = (sessionId: string, content: string): Message => ({
  id: `message-${sessionId}`,
  documentId: doc.id,
  sessionId,
  content,
  role: "assistant",
  createdAt: "2026-11-24T10:10:00Z",
});
let root: Root, host: HTMLDivElement;
const close = vi.fn();
const activeDialog = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
const button = (text: string) =>
  [...activeDialog().querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent?.trim() === text,
  )!;
const selectFormat = async (label: string) => {
  for (const format of ["Markdown", "PDF", archiveFormat])
    if (
      (button(format).getAttribute("aria-pressed") === "true") !==
      (format === label)
    )
      await act(async () => button(format).click());
};
const selectTarget = async (label: string) => {
  for (const target of ["批注", "笔记", "Agent 对话", "原文", "译文"])
    if (
      (button(target).getAttribute("aria-pressed") === "true") !==
      (target === label)
    )
      await act(async () => button(target).click());
};
const exportTarget = async (label: string) => {
  await selectTarget(label);
  await act(async () => button("导出").click());
};
const mount = async (load = false) =>
  act(async () =>
    root.render(
      <ExportDocumentDialog
        documents={[doc]}
        annotations={load ? undefined : annotations}
        onClose={close}
      />,
    ),
  );
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.mocked(exportMarkdownFile).mockResolvedValue("download");
  vi.mocked(exportOriginal).mockResolvedValue("download");
  vi.mocked(exportTranslatedPDF).mockResolvedValue({ delivery: "download" });
  vi.mocked(api.exportTranslation).mockResolvedValue(new Blob(["译文"]));
  vi.mocked(api.annotations).mockResolvedValue(annotations);
  vi.mocked(api.chatSessions).mockResolvedValue(sessions);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  vi.mocked(api.messages).mockResolvedValue([]);
  vi.mocked(readPaperNote).mockResolvedValue(`![paper](${imagePath})`);
  vi.mocked(copyText).mockResolvedValue(true);
  vi.mocked(api.exportMarkdownArchive).mockResolvedValue(new Blob(["archive"]));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
it("keeps only the four annotation kinds and separates original and translation", async () => {
  await mount();
  await selectTarget("批注");
  expect(
    [...document.querySelectorAll('[role="checkbox"]')].map((el) =>
      el.getAttribute("aria-label"),
    ),
  ).toEqual(["批注", "划线", "高亮", "问题"]);
  for (const text of [
    "论文信息",
    "AI 对话",
    "书签",
    "包含译文中的原文图片",
    "保存为 Markdown",
    "按 Markdown 默认字号",
  ])
    expect(document.body.textContent).not.toContain(text);
  expect(button("笔记")).toBeTruthy();
  expect(button("原文")).toBeTruthy();
  expect(button("译文")).toBeTruthy();
});
it.each(["Markdown", "PDF"])(
  "exports only selected annotations as %s",
  async (label) => {
    await mount();
    await selectTarget("批注");
    for (const name of ["批注", "高亮", "问题"])
      await act(async () =>
        document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!.click(),
      );
    await selectFormat(label);
    await exportTarget("批注");
    expect(exportMarkdownFile).toHaveBeenCalledWith(
      expect.stringContaining("underline-quote"),
      "论文-批注",
      label === "PDF" ? "pdf" : "markdown",
      expect.any(AbortSignal),
    );
    const markdown = vi.mocked(exportMarkdownFile).mock.calls[0][0];
    for (const excluded of ["note-quote", "highlight-quote", "question-quote"])
      expect(markdown).not.toContain(excluded);
    expect(close).toHaveBeenCalledOnce();
  },
);

it.each(["Markdown", "PDF"])("exports only the selected Agent sessions as %s", async (format) => {
  vi.mocked(api.sessionMessages).mockImplementation(async (_, id) => [
    chatMessage(id, `回答来自 ${id}`),
    { ...chatMessage(id, "另一篇的回答"), documentId: "other" },
    { ...chatMessage(id, "没有焦点的回答"), documentId: "" },
  ]);
  await mount();
  await selectTarget("Agent 对话");
  await selectFormat(format);
  const checks = [
    ...activeDialog().querySelectorAll<HTMLElement>('[role="checkbox"]'),
  ];
  expect(checks.map((check) => check.getAttribute("aria-checked"))).toEqual([
    "true",
    "true",
  ]);
  await act(async () => checks[0].click());
  await act(async () => checks[1].click());
  expect(button("导出").disabled).toBe(true);
  await act(async () => checks[1].click());
  await act(async () => button("导出").click());
  expect(api.sessionMessages).toHaveBeenCalledExactlyOnceWith(
    "",
    sessions[1].id,
    expect.any(AbortSignal),
  );
  expect(exportMarkdownFile).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("### 另一场对话 · 2026-11-24\n\n**Agent：**\n\n回答来自 session-1"),
    "论文-Agent 对话",
    format === "PDF" ? "pdf" : "markdown",
    expect.any(AbortSignal),
  );
  expect(vi.mocked(exportMarkdownFile).mock.calls[0][0]).not.toContain("标准对话");
  expect(vi.mocked(exportMarkdownFile).mock.calls[0]![0]).not.toMatch(/另一篇的回答|没有焦点的回答/);
});

it("omits unrelated session headings and keeps legacy exports without session rows", async () => {
  vi.mocked(api.chatSessions).mockResolvedValue([]);
  vi.mocked(api.messages).mockResolvedValue([
    { ...chatMessage("", "旧回答"), sessionId: undefined },
    { ...chatMessage("", "另一篇"), documentId: "other" },
  ]);
  await mount();
  await exportTarget("Agent 对话");
  const markdown = vi.mocked(exportMarkdownFile).mock.calls[0]![0];
  expect(markdown).toContain("旧回答");
  expect(markdown).not.toContain("另一篇");
  expect(api.sessionMessages).not.toHaveBeenCalled();
});

it("resolves a question's answer from a non-default session", async () => {
  const answer = chatMessage(sessions[1].id, "另一场对话中的回答");
  vi.mocked(api.annotations).mockResolvedValue(
    annotations.map((mark) =>
      mark.kind === "question" ? { ...mark, answerId: answer.id } : mark,
    ),
  );
  vi.mocked(api.sessionMessages).mockImplementation(async (_, id) =>
    id === sessions[1].id ? [answer] : [],
  );
  await mount(true);
  await exportTarget("批注");
  expect(api.sessionMessages).toHaveBeenCalledTimes(2);
  expect(vi.mocked(exportMarkdownFile).mock.calls[0][0]).toContain(
    "**AI 答：**\n\n另一场对话中的回答",
  );
});
it("disables annotation formats when no kinds are selected", async () => {
  await mount();
  await selectTarget("批注");
  for (const checkbox of document.querySelectorAll<HTMLElement>(
    '[role="checkbox"]',
  ))
    await act(async () => checkbox.click());
  expect(button("导出").disabled).toBe(true);
  await selectTarget("原文");
  expect(button("导出").disabled).toBe(false);
});
it.each(["Markdown", "PDF"])(
  "exports original as %s",
  async (label) => {
    await mount();
    await selectFormat(label);
    await exportTarget("原文");
    expect(exportOriginal).toHaveBeenCalledWith(
      doc,
      label === "PDF" ? "pdf" : "markdown",
      expect.any(AbortSignal),
      true,
    );
    expect(exportMarkdownFile).not.toHaveBeenCalled();
    expect(api.exportTranslation).not.toHaveBeenCalled();
  },
);
it("offers excluding annotations from the original PDF only", async () => {
  await mount();
  await selectTarget("原文");
  await selectFormat("Markdown");
  const option = () =>
    [...activeDialog().querySelectorAll("label")].find((el) =>
      el.textContent?.includes("原文 PDF 包含批注"),
    );
  expect(option()).toBeUndefined();
  await selectFormat("PDF");
  await act(async () =>
    option()!.querySelector<HTMLElement>('[role="checkbox"]')!.click(),
  );
  await act(async () => button("导出").click());
  expect(exportOriginal).toHaveBeenCalledWith(
    doc,
    "pdf",
    expect.any(AbortSignal),
    false,
  );
});
it.each(["Markdown", "PDF"])("exports translation as %s", async (label) => {
  await mount();
  await selectFormat(label);
  await exportTarget("译文");
  if (label === "PDF")
    expect(exportTranslatedPDF).toHaveBeenCalledWith(
      doc,
      expect.any(AbortSignal),
      expect.any(Function),
    );
  else {
    expect(api.exportTranslation).toHaveBeenCalledWith(
      doc.id,
      "markdown",
      expect.any(AbortSignal),
    );
    expect(saveExportBlob).toHaveBeenCalledOnce();
  }
  expect(exportOriginal).not.toHaveBeenCalled();
  expect(exportMarkdownFile).not.toHaveBeenCalled();
});
it("cancels a format request and prevents its late download", async () => {
  let finish!: (blob: Blob) => void;
  vi.mocked(api.exportTranslation).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await mount();
  await exportTarget("译文");
  await selectFormat("Markdown");
  const signal = vi.mocked(api.exportTranslation).mock.calls[0][2]!;
  await act(async () =>
    activeDialog()
      .querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!
      .click(),
  );
  expect(signal.aborted).toBe(true);
  await act(async () => finish(new Blob(["late"])));
  expect(saveExportBlob).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(button("原文")).toBeTruthy();
});
it("keeps an export error visible and allows retry", async () => {
  vi.mocked(exportOriginal).mockRejectedValueOnce(new Error("正文尚未解析"));
  await mount();
  await exportTarget("原文");
  await selectFormat("Markdown");
  expect(activeDialog().textContent).toContain("正文尚未解析");
  expect(button("Markdown").disabled).toBe(false);
  expect(close).not.toHaveBeenCalled();
});

it("selects both formats inline and closes only after both finish", async () => {
  let finish!: (delivery: "download") => void;
  vi.mocked(exportOriginal)
    .mockResolvedValueOnce("download")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  await mount();
  await act(async () => button("PDF").click());
  expect(button("Markdown").getAttribute("aria-pressed")).toBe("true");
  expect(button("PDF").getAttribute("aria-pressed")).toBe("true");
  expect(exportOriginal).not.toHaveBeenCalled();
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await exportTarget("原文");
  expect(vi.mocked(exportOriginal).mock.calls.map((call) => call[1])).toEqual([
    "markdown",
    "pdf",
  ]);
  expect(close).not.toHaveBeenCalled();
  await act(async () => finish("download"));
  expect(close).toHaveBeenCalledOnce();
});
it("disables all exports when all formats are deselected", async () => {
  await mount();
  await act(async () => button("Markdown").click());
  expect(button("导出").disabled).toBe(true);
});
it("cancels the batch without starting the remaining format", async () => {
  let finish!: (blob: Blob) => void;
  vi.mocked(api.exportTranslation).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await mount();
  await act(async () => button("PDF").click());
  await exportTarget("译文");
  await act(async () =>
    activeDialog()
      .querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!
      .click(),
  );
  await act(async () => finish(new Blob(["late"])));
  expect(saveExportBlob).not.toHaveBeenCalled();
  expect(exportTranslatedPDF).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

const bilingualOption = () =>
  [...activeDialog().querySelectorAll("label")]
    .find((el) => el.textContent?.includes("双语对照 Markdown"))
    ?.querySelector<HTMLElement>('[role="checkbox"]');

it("combines only the two Markdown files when requested", async () => {
  await mount();
  expect(bilingualOption()).toBeUndefined();
  await act(async () => button("译文").click());
  expect(bilingualOption()?.getAttribute("aria-checked")).toBe("false");
  await act(async () => bilingualOption()!.click());
  await act(async () => button("PDF").click());
  await act(async () => button(archiveFormat).click());
  await act(async () => button("导出").click());
  const signal = expect.any(AbortSignal);
  expect(api.exportTranslation).toHaveBeenCalledExactlyOnceWith(
    doc.id,
    "bilingual",
    signal,
  );
  expect(exportOriginal).toHaveBeenCalledExactlyOnceWith(
    doc,
    "pdf",
    signal,
    true,
  );
  expect(exportTranslatedPDF).toHaveBeenCalledOnce();
  expect(api.exportMarkdownArchive).toHaveBeenCalledExactlyOnceWith(
    doc.id,
    ["original", "translation"],
    "",
    signal,
  );
  expect(saveExportBlob).toHaveBeenCalledWith(
    expect.any(Blob),
    "论文-双语对照.md",
    signal,
  );
  expect(close).toHaveBeenCalledOnce();
});

it("keeps the dialog open without saving when there is no translation", async () => {
  vi.mocked(api.exportTranslation).mockRejectedValueOnce(
    new Error("还没有可导出的已完成译文"),
  );
  await mount();
  await act(async () => button("译文").click());
  await act(async () => bilingualOption()!.click());
  await act(async () => button("导出").click());
  expect(activeDialog().querySelector('[role="alert"]')?.textContent).toContain(
    "还没有可导出的已完成译文",
  );
  expect(saveExportBlob).not.toHaveBeenCalled();
  expect(exportOriginal).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("exports all selected contents in both formats with one action", async () => {
  await mount(true);
  await act(async () => button("批注").click());
  await act(async () => button("译文").click());
  await act(async () => button("PDF").click());
  await act(async () => button("导出").click());
  expect(exportOriginal).toHaveBeenCalledTimes(2);
  expect(exportMarkdownFile).toHaveBeenCalledTimes(2);
  expect(api.annotations).toHaveBeenCalledExactlyOnceWith(
    doc.id,
    expect.any(AbortSignal),
  );
  expect(api.exportTranslation).toHaveBeenCalledOnce();
  expect(exportTranslatedPDF).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
it("does not export after closing while annotation data is loading", async () => {
  let finish!: (value: Annotation[]) => void;
  vi.mocked(api.annotations).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await mount(true);
  await exportTarget("批注");
  const signal = vi.mocked(api.annotations).mock.calls[0][1]!;
  await act(async () =>
    activeDialog()
      .querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!
      .click(),
  );
  expect(signal.aborted).toBe(true);
  await act(async () => finish(annotations));
  expect(exportMarkdownFile).not.toHaveBeenCalled();
});
it("keeps data loading failures retryable", async () => {
  vi.mocked(api.annotations).mockRejectedValueOnce(new Error("读取批注失败"));
  await mount(true);
  await exportTarget("批注");
  expect(activeDialog().textContent).toContain("读取批注失败");
  expect(exportMarkdownFile).not.toHaveBeenCalled();
  await act(async () => button("导出").click());
  expect(exportMarkdownFile).toHaveBeenCalledOnce();
});
it("waits for each of four exports before starting the next", async () => {
  let finish!: (delivery: "download") => void;
  vi.mocked(exportOriginal).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  let saveTranslation!: () => void;
  vi.mocked(saveExportBlob).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        saveTranslation = resolve;
      }),
  );
  await mount();
  await act(async () => button("译文").click());
  await act(async () => button("PDF").click());
  await act(async () => button("导出").click());
  expect(exportOriginal).toHaveBeenCalledTimes(1);
  expect(api.exportTranslation).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await act(async () => finish("download"));
  expect(exportOriginal).toHaveBeenCalledTimes(2);
  expect(saveExportBlob).toHaveBeenCalledOnce();
  expect(exportTranslatedPDF).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await act(async () => saveTranslation());
  expect(exportTranslatedPDF).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
it("stops the remaining files when a native save is cancelled", async () => {
  vi.mocked(saveExportBlob).mockRejectedValueOnce(
    new DOMException("已取消导出", "AbortError"),
  );
  await mount();
  await selectTarget("译文");
  await act(async () => button("PDF").click());
  await act(async () => button("导出").click());
  expect(exportTranslatedPDF).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(activeDialog().querySelector('[role="alert"]')).toBeNull();
  expect(button("导出").disabled).toBe(false);
});
it("requires at least one content selection", async () => {
  await mount();
  await act(async () => button("原文").click());
  expect(button("导出").disabled).toBe(true);
});

it("downloads one archive for the selected original, translation, paper note, and annotation kinds", async () => {
  await mount();
  for (const target of ["笔记", "批注", "译文"])
    await act(async () => button(target).click());
  await act(async () =>
    document.querySelector<HTMLElement>('[aria-label="高亮"]')!.click(),
  );
  await selectFormat(archiveFormat);
  await act(async () => button("导出").click());
  const [[id, sources, notes, signal]] = vi.mocked(api.exportMarkdownArchive)
    .mock.calls;
  expect(id).toBe(doc.id);
  expect(sources).toEqual(["original", "translation"]);
  expect(notes).toContain(`## 论文笔记\n\n![paper](${imagePath})`);
  expect(notes).toContain(`![annotation](${imagePath})`);
  expect(notes).not.toContain("highlight-note");
  expect(notes).not.toContain("# 论文\n");
  expect(api.exportMarkdownArchive).toHaveBeenCalledOnce();
  expect(saveExportBlob).toHaveBeenCalledExactlyOnceWith(
    expect.any(Blob),
    "论文.zip",
    signal,
  );
  expect(exportOriginal).not.toHaveBeenCalled();
  expect(exportMarkdownFile).not.toHaveBeenCalled();
  expect(api.exportTranslation).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it("copies selected notes as plain Markdown without requesting an archive", async () => {
  await mount();
  await selectTarget("笔记");
  await act(async () => button("批注").click());
  await selectFormat(archiveFormat);
  await act(async () => button("复制 Markdown").click());
  expect(copyText).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(`![paper](${imagePath})`),
    "已复制 Markdown",
  );
  expect(vi.mocked(copyText).mock.calls[0][0]).toContain(
    `![annotation](${imagePath})`,
  );
  expect(api.exportMarkdownArchive).not.toHaveBeenCalled();
  expect(saveExportBlob).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("reports a failed notes-only archive without a download and permits retry", async () => {
  vi.mocked(api.exportMarkdownArchive).mockRejectedValueOnce(
    new Error("无法打包导出图片，请重试"),
  );
  await mount();
  await selectFormat(archiveFormat);
  await exportTarget("笔记");
  expect(activeDialog().querySelector('[role="alert"]')?.textContent).toContain(
    "无法打包导出图片",
  );
  expect(saveExportBlob).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await act(async () => button("导出").click());
  expect(api.exportMarkdownArchive).toHaveBeenLastCalledWith(
    doc.id,
    [],
    expect.stringContaining(`# 论文\n\n## 论文笔记\n\n![paper](${imagePath})`),
    expect.any(AbortSignal),
  );
  expect(saveExportBlob).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

const book = paper({ id: "book", title: "图书", type: "epub" });
const formatLabelsShown = () =>
  [
    ...activeDialog().querySelectorAll<HTMLButtonElement>(
      '[aria-label="导出格式"] button',
    ),
  ].map((el) => el.textContent.trim());
it.each([
  ["PDF", [doc], ["PDF", "Markdown", archiveFormat]],
  ["EPUB", [book], ["EPUB", "Markdown", archiveFormat]],
  ["mixed", [doc, book], ["PDF", "EPUB", "Markdown", archiveFormat]],
])("offers the source formats of a %s selection", async (_, documents, labels) => {
  await act(async () =>
    root.render(
      <ExportDocumentDialog
        documents={documents}
        annotations={annotations}
        onClose={close}
      />,
    ),
  );
  expect(formatLabelsShown()).toEqual(labels);
});
it("exports each original only as its own format in a mixed selection", async () => {
  await act(async () =>
    root.render(
      <ExportDocumentDialog
        documents={[doc, book]}
        annotations={annotations}
        onClose={close}
      />,
    ),
  );
  await act(async () => button("Markdown").click());
  await act(async () => button("PDF").click());
  await act(async () => button("EPUB").click());
  await act(async () => button("导出").click());
  expect(
    vi.mocked(exportOriginal).mock.calls.map(([d, format]) => [d.id, format]),
  ).toEqual([
    ["doc", "pdf"],
    ["book", "epub"],
  ]);
  expect(close).toHaveBeenCalledOnce();
});
it("disables EPUB unless the original is selected", async () => {
  await act(async () =>
    root.render(
      <ExportDocumentDialog
        documents={[book]}
        annotations={annotations}
        onClose={close}
      />,
    ),
  );
  await act(async () => button("Markdown").click());
  await act(async () => button("EPUB").click());
  expect(button("导出").disabled).toBe(false);
  await selectTarget("笔记");
  expect(button("EPUB").disabled).toBe(true);
  expect(button("导出").disabled).toBe(true);
});

// Whatever the user picks, each planned file reaches the exporter for its
// content and format, once, and nothing else is exported.
it("exports exactly the planned files for random selections", async () => {
  const contents = ["原文", "译文", "批注", "笔记", "Agent 对话"];
  const targetOf: Record<string, ExportTarget> = {
    原文: "original",
    译文: "translation",
    批注: "annotations",
    笔记: "paperNote",
    "Agent 对话": "chat",
  };
  const fromFile: Record<string, ExportTarget> = {
    论文笔记: "paperNote",
    批注: "annotations",
    "Agent 对话": "chat",
  };
  const formatOf: Record<string, ExportChoice> = {
    PDF: "pdf",
    EPUB: "epub",
    Markdown: "markdown",
    [archiveFormat]: "zip",
  };
  const mixes = [
    [doc],
    [book],
    [doc, book, paper({ id: "doc2", title: "论文二" })],
  ];
  vi.mocked(api.sessionMessages).mockImplementation(async (_, id) =>
    mixes[2]!.map(({ id: documentId }) => ({ ...chatMessage(id, "回答"), documentId })),
  );
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let run = 0; run < 45; run++) {
    const documents = mixes[run % mixes.length] ?? [doc];
    const byTitle = new Map(documents.map((d) => [d.title, d]));
    vi.clearAllMocks();
    await act(async () =>
      root.render(
        <ExportDocumentDialog
          key={run}
          documents={documents}
          annotations={documents.length > 1 ? undefined : annotations}
          onClose={close}
        />,
      ),
    );
    for (const label of [...contents, ...formatLabelsShown()])
      if (random() < 0.5) await act(async () => button(label).click());
    const pressed = (labels: string[]) =>
      labels.filter((l) => button(l).getAttribute("aria-pressed") === "true");
    const targets = pressed(contents).flatMap((l) => targetOf[l] ?? []);
    const formats = pressed(formatLabelsShown()).flatMap(
      (l) => formatOf[l] ?? [],
    );
    const plan = exportPlan(documents, targets, formats);
    const want = plan
      .map(
        (s) => `${s.doc.id}/${s.format === "zip" ? "*" : s.target}/${s.format}`,
      )
      .sort();
    expect(button("导出").disabled).toBe(!plan.length);
    if (!plan.length) continue;
    await act(async () => button("导出").click());
    const got = [
      ...vi
        .mocked(exportOriginal)
        .mock.calls.map(([d, f]) => `${d.id}/original/${f}`),
      ...vi
        .mocked(exportTranslatedPDF)
        .mock.calls.map(([d]) => `${d.id}/translation/pdf`),
      ...vi
        .mocked(api.exportTranslation)
        .mock.calls.map(([id, f]) => `${id}/translation/${f}`),
      ...vi.mocked(exportMarkdownFile).mock.calls.map(([, name, f]) => {
        const title = [...byTitle.keys()].find((t) =>
          name.startsWith(`${t}-`),
        )!;
        return `${byTitle.get(title)!.id}/${fromFile[name.slice(title.length + 1)]}/${f}`;
      }),
      ...vi
        .mocked(api.exportMarkdownArchive)
        .mock.calls.map(([id]) => `${id}/*/zip`),
    ].sort();
    expect(got, `${targets.join()} × ${formats.join()}`).toEqual(want);
    expect(activeDialog().querySelector('[role="alert"]')).toBeNull();
  }
});
