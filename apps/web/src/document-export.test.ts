import { afterEach, expect, it, vi } from "vitest";
import type { Annotation, PDFBlock } from "@neoread/core";
import { api } from "@neoread/api";
import { saveExportBlob } from "./download";
import { annotatedPDFBlob } from "./annotated-pdf-export";
import { originalEPUBBlob } from "./original-epub-export";
import { paper } from "./papers/fixtures";
import {
  selectedNotesMarkdown,
  exportOriginal,
  exportMarkdownFile,
  exportPlan,
  originalMarkdown,
} from "./document-export";
vi.mock("@neoread/api", () => ({
  randomUUID: () => crypto.randomUUID(),
  api: { blocks: vi.fn(), epubBlocks: vi.fn() },
  publicationURL: () => "/original.pdf",
}));
vi.mock("./download", async (original) => ({
  ...(await original<typeof import("./download")>()),
  saveExportBlob: vi.fn(),
  fileTitle: (s: string) => s,
}));
vi.mock("./annotated-pdf-export", () => ({ annotatedPDFBlob: vi.fn() }));
vi.mock("./original-epub-export", () => ({ originalEPUBBlob: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const doc = paper({ id: "doc", title: "Title" });
const block = (
  id: string,
  page: number,
  text: string,
  label = "text",
): PDFBlock => ({
  id,
  page,
  text,
  label,
  bounds: { x: 0, y: 0, width: 1, height: 1 },
});
it("exports original paragraphs in page order without page decorations", () => {
  const result = originalMarkdown(doc, [
    block("a", 1, "Original"),
    block("b", 1, "Header", "header"),
    block("c", 2, "Next"),
  ]);
  expect(result).toContain("## 第 1 页\n\nOriginal\n\n## 第 2 页\n\nNext");
  expect(result).not.toContain("Header");
  expect(() => originalMarkdown(doc, [])).toThrow("正文尚未解析");
});
it("downloads the original PDF with its annotations written in", async () => {
  const blob = new Blob(["annotated bytes"], { type: "application/pdf" });
  vi.mocked(annotatedPDFBlob).mockResolvedValue(blob);
  const signal = new AbortController().signal;
  await exportOriginal(doc, "pdf", signal, true);
  expect(annotatedPDFBlob).toHaveBeenCalledWith(doc, signal, true);
  expect(saveExportBlob).toHaveBeenCalledWith(blob, "Title-原文.pdf", signal);
  expect(api.blocks).not.toHaveBeenCalled();
});
it("passes excluded annotations on to the PDF copy", async () => {
  const blob = new Blob(["original bytes"], { type: "application/pdf" });
  vi.mocked(annotatedPDFBlob).mockResolvedValue(blob);
  const signal = new AbortController().signal;
  await exportOriginal(doc, "pdf", signal, false);
  expect(annotatedPDFBlob).toHaveBeenCalledWith(doc, signal, false);
  expect(saveExportBlob).toHaveBeenCalledWith(blob, "Title-原文.pdf", signal);
});
it("does not save an original PDF returned after cancellation", async () => {
  const controller = new AbortController();
  vi.mocked(annotatedPDFBlob).mockImplementation(async () => {
    controller.abort();
    return new Blob(["late"]);
  });
  await expect(
    exportOriginal(doc, "pdf", controller.signal, false),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(saveExportBlob).not.toHaveBeenCalled();
});
it("exports an original only as its own format", async () => {
  const epub = { ...doc, type: "epub" as const };
  const blob = new Blob(["epub"], { type: "application/epub+zip" });
  vi.mocked(originalEPUBBlob).mockResolvedValue(blob);
  const signal = new AbortController().signal;
  await exportOriginal(epub, "epub", signal, true);
  expect(originalEPUBBlob).toHaveBeenCalledWith(epub, signal);
  expect(saveExportBlob).toHaveBeenCalledWith(blob, "Title-原文.epub", signal);
  await expect(exportOriginal(epub, "pdf", signal, true)).rejects.toThrow(
    "原件不是 PDF",
  );
  await expect(exportOriginal(doc, "epub", signal, true)).rejects.toThrow(
    "原件不是 EPUB",
  );
  expect(annotatedPDFBlob).not.toHaveBeenCalled();
});
it("exports EPUB source Markdown using the same cancellation signal", async () => {
  vi.mocked(api.epubBlocks).mockResolvedValue([
    {
      id: "a",
      label: "text",
      text: "EPUB source",
      location: { type: "epub", href: "chapter.xhtml" },
    },
  ]);
  const signal = new AbortController().signal;
  await exportOriginal({ ...doc, type: "epub" }, "markdown", signal, true);
  expect(api.epubBlocks).toHaveBeenCalledWith(doc.id, signal);
  expect(await vi.mocked(saveExportBlob).mock.calls[0][0].text()).toContain(
    "EPUB source",
  );
  expect(saveExportBlob).toHaveBeenCalledWith(
    expect.any(Blob),
    "Title-原文.md",
    signal,
  );
});
it("includes question answers but excludes unrelated chat, bookmarks and other annotation kinds", () => {
  const question = {
    id: "q",
    kind: "question",
    location: { type: "pdf", page: 1 },
    quote: "quote",
    note: "question",
    answerId: "answer",
  } as Annotation;
  const result = selectedNotesMarkdown(
    doc,
    [question, { ...question, id: "h", kind: "highlight", quote: "excluded" }],
    [
      { id: "answer", role: "assistant", content: "answer text" },
      { id: "chat", role: "assistant", content: "unrelated chat" },
    ] as any,
    ["question"],
  );
  expect(result).toContain("answer text");
  expect(result).not.toContain("unrelated chat");
  expect(result).not.toContain("excluded");
});

it("cancels annotation PDF rendering without downloading a late native result", async () => {
  const controller = new AbortController();
  const cancel = vi.fn(async () => {});
  vi.stubGlobal("window", {
    neoreadDesktop: {
      cancelMarkdownPDF: cancel,
      markdownPDF: vi.fn(async () => {
        controller.abort();
        return new Uint8Array([1]);
      }),
    },
  });
  await expect(
    exportMarkdownFile("# 批注", "annotations", "pdf", controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalledOnce();
  expect(saveExportBlob).not.toHaveBeenCalled();
});

const subsets = <T>(items: readonly T[]): T[][] =>
  items.reduce<T[][]>(
    (all, item) => [...all, ...all.map((set) => [...set, item])],
    [[]],
  );
const allTargets = [
  "original",
  "translation",
  "annotations",
  "paperNote",
  "chat",
] as const;
const allFormats = ["pdf", "epub", "markdown", "zip"] as const;
const mixes = {
  pdf: [paper({ id: "a", type: "pdf" })],
  epub: [paper({ id: "b", type: "epub" })],
  mixed: [
    paper({ id: "a", type: "pdf" }),
    paper({ id: "b", type: "epub" }),
    paper({ id: "c", type: "pdf" }),
  ],
};
it("combines a pair per document and ignores a hidden bilingual option", () => {
  const targets = ["translation", "original", "paperNote"] as const;
  const plan = exportPlan(mixes.mixed, [...targets], ["markdown"], true);
  expect(plan).toEqual(
    mixes.mixed.flatMap((doc) => [
      { doc, target: "translation", format: "markdown", bilingual: true },
      { doc, target: "paperNote", format: "markdown" },
    ]),
  );
  for (const target of targets) {
    expect(exportPlan([doc], [target], ["markdown"], true)).toEqual([
      { doc, target, format: "markdown" },
    ]);
  }
});

it.each(Object.entries(mixes))(
  "plans the right files for every content and format choice (%s)",
  (_, documents) => {
    for (const targets of subsets(allTargets))
      for (const formats of subsets(allFormats)) {
        const plan = exportPlan(documents, targets, formats);
        const key = (s: (typeof plan)[number]) =>
          `${s.doc.id}/${s.format === "zip" ? "*" : s.target}/${s.format}`;
        // No file is planned twice.
        expect(new Set(plan.map(key)).size).toBe(plan.length);
        for (const doc of documents) {
          const steps = plan.filter((s) => s.doc === doc);
          // A ZIP bundles the whole selection once per document.
          expect(steps.filter((s) => s.format === "zip")).toHaveLength(
            formats.includes("zip") && targets.length ? 1 : 0,
          );
          for (const target of targets)
            for (const format of formats) {
              if (format === "zip") continue;
              const planned = steps.some(
                (s) => s.target === target && s.format === format,
              );
              // Originals keep their format (or become Markdown); everything
              // else is Markdown or PDF; EPUB is only ever an EPUB original.
              const expected =
                target === "original"
                  ? format === "markdown" || format === doc.type
                  : format !== "epub";
              expect(planned, `${doc.type} ${target} ${format}`).toBe(expected);
            }
          // Nothing outside the selection.
          for (const s of steps) {
            expect(targets).toContain(s.target);
            expect(formats).toContain(s.format);
          }
        }
      }
  },
);
