import type {
  Annotation,
  Document,
  Message,
  PDFBlock,
  EPUBReadingBlock,
} from "@neoread/core";
import { randomUUID, api } from "@neoread/api";
import { saveExportBlob, exportCancelled, fileTitle } from "./download";
import { notesMarkdown, type ChatExportSession } from "./notes-export";
import { reportDiagnostic } from "./diagnostics";
import { annotatedPDFBlob } from "./annotated-pdf-export";
import { originalEPUBBlob } from "./original-epub-export";
import { t } from "./i18n";

export const annotationExportKinds = () =>
  ({
    note: t("批注"),
    underline: t("划线"),
    highlight: t("高亮"),
    question: t("问题"),
  }) as const;
export type AnnotationExportKind = keyof ReturnType<
  typeof annotationExportKinds
>;
export type ExportFormat = "markdown" | "pdf";
/** An original is exported as itself (PDF or EPUB) or as Markdown. */
export type OriginalFormat = ExportFormat | "epub";
export type ExportTarget =
  "annotations" | "paperNote" | "chat" | "original" | "translation";
/** A format the export dialog offers; ZIP bundles a document's selection. */
export type ExportChoice = OriginalFormat | "zip";
export interface ExportStep {
  doc: Document;
  target: ExportTarget;
  format: ExportChoice;
  bilingual?: boolean;
}

/**
 * The files one export produces, in order: each document's selected contents
 * in each selected format. An original exports only as its own format or as
 * Markdown, so EPUB applies to EPUB originals alone; a ZIP holds a document's
 * whole selection once. A bilingual step replaces just the two source
 * Markdown files for that document.
 */
export function exportPlan(
  documents: Document[],
  targets: ExportTarget[],
  formats: ExportChoice[],
  combineMarkdown = false,
): ExportStep[] {
  const bilingual =
    combineMarkdown &&
    targets.includes("original") &&
    targets.includes("translation");
  const steps: ExportStep[] = [];
  for (const doc of documents)
    for (const target of targets)
      for (const format of formats) {
        if (format === "zip" && target !== targets[0]) continue;
        if (
          format === "epub"
            ? target !== "original" || doc.type !== "epub"
            : format === "pdf" && target === "original" && doc.type !== "pdf"
        )
          continue;
        if (bilingual && format === "markdown") {
          if (target === "original") continue;
          if (target === "translation") {
            steps.push({ doc, target, format, bilingual: true });
            continue;
          }
        }
        steps.push({ doc, target, format });
      }
  return steps;
}

export function selectedNotesMarkdown(
  doc: Document,
  annotations: Annotation[],
  messages: Message[],
  kinds: AnnotationExportKind[],
  link?: (annotation: Annotation) => string,
  options: {
    paperNote?: string;
    chat?: ChatExportSession[];
    includeTitle?: boolean;
  } = {},
) {
  return notesMarkdown(
    doc,
    {
      annotations: annotations.filter((a) =>
        kinds.includes(a.kind as AnnotationExportKind),
      ),
      messages,
      paperNote: options.paperNote ?? "",
      chat: options.chat,
    },
    ["paperNote", "notes", "highlights", "questions"],
    link,
    options,
  );
}

export function originalMarkdown(
  doc: Document,
  blocks: (PDFBlock | EPUBReadingBlock)[],
) {
  const out = [`# ${doc.title.replace(/[\r\n]/g, " ")}`];
  let page = 0;
  let count = 0;
  for (const block of blocks) {
    if (["header", "footer", "number"].includes(block.label)) continue;
    if (!block.text.trim() && !block.image) continue;
    if ("page" in block && block.page !== page) {
      page = block.page;
      out.push(t("## 第 {{page}} 页", { page }));
    }
    if (block.image) out.push(t("> [图片]"));
    if (block.text.trim()) {
      const heading = ["doc_title", "paragraph_title"].includes(block.label)
        ? "### "
        : "";
      out.push(heading + block.text.trim());
    }
    count++;
  }
  if (!count) throw new Error(t("正文尚未解析，暂时无法导出 Markdown"));
  return out.join("\n\n") + "\n";
}

export async function exportMarkdownFile(
  markdown: string,
  filename: string,
  format: ExportFormat,
  signal: AbortSignal,
): Promise<"download" | "print"> {
  signal.throwIfAborted();
  if (format === "markdown") {
    await saveExportBlob(
      new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
      `${filename}.md`,
      signal,
    );
    return "download";
  }
  const requestId = randomUUID();
  const started = performance.now();
  const report = (result: string) =>
    reportDiagnostic({
      level: result === "failed" ? "error" : "info",
      event: `markdown.pdf_export.${result}`,
      requestId,
      durationMs: Math.round(performance.now() - started),
    });
  report("start");
  try {
    const engine = await import("./markdown-pdf");
    signal.throwIfAborted();
    const html = engine.markdownPrintHTML(markdown, filename);
    const desktop = window.neoreadDesktop;
    if (!desktop?.markdownPDF) {
      await engine.printMarkdownInBrowser(html, signal, filename);
      report("print_dialog_closed");
      return "print";
    }
    const cancel = () => {
      void desktop.cancelMarkdownPDF?.(requestId).catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    let bytes: Uint8Array;
    try {
      bytes = await desktop.markdownPDF(requestId, html);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    signal.throwIfAborted();
    await saveExportBlob(
      new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
      `${filename}.pdf`,
      signal,
    );
    report(
      window.neoreadDesktop?.saveExportFile ? "saved" : "download_requested",
    );
    return "download";
  } catch (error) {
    report(exportCancelled(error, signal) ? "cancelled" : "failed");
    throw error;
  }
}

/**
 * Exports the original as its own format or as Markdown. Own-format files
 * carry the edited table of contents and bookmarks; PDF copies also carry
 * NeoRead's annotations when `annotations` is set.
 */
export async function exportOriginal(
  doc: Document,
  format: OriginalFormat,
  signal: AbortSignal,
  annotations: boolean,
) {
  signal.throwIfAborted();
  if (format !== "markdown") {
    if (format !== doc.type)
      throw new Error(
        t("原件不是 {{format}}", { format: format.toUpperCase() }),
      );
    const blob =
      doc.type === "pdf"
        ? await annotatedPDFBlob(doc, signal, annotations)
        : await originalEPUBBlob(doc, signal);
    signal.throwIfAborted();
    await saveExportBlob(
      blob,
      `${fileTitle(doc.title)}-${t("原文")}.${format}`,
      signal,
    );
    return "download" as const;
  }
  const blocks =
    doc.type === "pdf"
      ? await api.blocks(doc.id, signal)
      : await api.epubBlocks(doc.id, signal);
  signal.throwIfAborted();
  return exportMarkdownFile(
    originalMarkdown(doc, blocks),
    `${fileTitle(doc.title)}-${t("原文")}`,
    format,
    signal,
  );
}
