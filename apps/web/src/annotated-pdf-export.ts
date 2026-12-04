import { readPDFOutline } from "./readers/pdf-outline";
import { buildNavigation } from "./navigation-model";
import type { Document } from "@neoread/core";
import { api, publicationURL } from "@neoread/api";
import workerURL from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { annotatedPDF } from "./readers/pdf-export";
import { figureNotes } from "./readers/figure-notes";

/** A copy of the PDF with NeoRead's annotations and navigation written into it. */
export async function annotatedPDFBlob(doc: Document, signal: AbortSignal) {
  const [annotations, messages, navigation, blocks] = await Promise.all([
    api.annotations(doc.id, signal),
    api.messages(doc.id, signal),
    api.navigation(doc.id),
    api.blocks(doc.id, signal),
  ]);
  signal.throwIfAborted();
  const marks = annotations.filter(
    (a) => a.kind !== "bookmark" && a.location.type === "pdf",
  );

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
      navigation: async (pdf) =>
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
