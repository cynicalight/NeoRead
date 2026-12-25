import { t } from "./i18n";
import { readPDFOutline } from "./readers/pdf-outline";
import { buildNavigation } from "./navigation-model";
import type { Document } from "@neoread/core";
import { api, publicationURL } from "@neoread/api";
import workerURL from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { annotatedPDF } from "./readers/pdf-export";
import { figureNotes } from "./readers/figure-notes";

/**
 * A copy of the PDF with NeoRead's navigation (edited outline and bookmarks)
 * written into it, plus its annotations when `marks` is set. Without either,
 * the original bytes are returned unchanged.
 */
export async function annotatedPDFBlob(
  doc: Document,
  signal: AbortSignal,
  includeMarks = true,
) {
  const [annotations, navigation] = await Promise.all([
    api.annotations(doc.id, signal),
    api.navigation(doc.id),
  ]);
  signal.throwIfAborted();
  const marks = includeMarks
    ? annotations.filter(
        (a) => a.kind !== "bookmark" && a.location.type === "pdf",
      )
    : [];
  const edited =
    Object.keys(navigation.entries).length > 0 ||
    annotations.some((a) => a.kind === "bookmark");
  if (!marks.length && !edited) {
    const response = await fetch(publicationURL(doc.id, "original.pdf"), {
      signal,
    });
    if (!response.ok) throw new Error(t("原文读取失败，请重试"));
    return response.blob();
  }
  const [messages, blocks] = await Promise.all([
    marks.length ? api.messages(doc.id, signal) : [],
    api.blocks(doc.id, signal),
  ]);
  signal.throwIfAborted();

  // Loaded on demand so the library does not carry the PDF engine.
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc ||= workerURL;
  const result = await annotatedPDF(
    pdfjs.getDocument,
    {
      url: publicationURL(doc.id, "original.pdf"),
      cMapUrl: "/pdf-assets/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdf-assets/standard_fonts/",
      wasmUrl: "/pdf-assets/wasm/",
    },
    marks,
    {
      answers: Object.fromEntries(messages.map((m) => [m.id, m.content])),
      figures: new Set([...figureNotes(marks, blocks).values()].flat()),
      // Keep the original bytes (including the outline) for annotation-only exports.
      navigation: !edited
        ? undefined
        : async (pdf) =>
            buildNavigation(
              await readPDFOutline(pdf),
              blocks,
              annotations,
              navigation,
            ).filter((item) => !item.id.startsWith("page-")),
    },
  );
  signal.throwIfAborted();
  return new Blob([result.bytes as Uint8Array<ArrayBuffer>], {
    type: "application/pdf",
  });
}
