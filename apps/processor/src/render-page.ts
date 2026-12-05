import { createCanvas, ImageData } from "@napi-rs/canvas";
import type { PDFPageProxy } from "pdfjs-dist";
import type { PDFiumDocument } from "./pdfium";

/**
 * Shared by layout analysis and visual reading; no layout model is required.
 * PDF.js sizes the page, so the pixels line up with its text coordinates;
 * PDFium draws them.
 */
export function renderPage(
  page: PDFPageProxy,
  pdfium: PDFiumDocument,
  minLongEdge = 0,
) {
  const original = page.getViewport({ scale: 1 });
  const scale = Math.min(
    Math.max(2, minLongEdge / Math.max(original.width, original.height)),
    Math.sqrt(4_000_000 / (original.width * original.height)),
    16384 / Math.max(original.width, original.height),
  );
  const viewport = page.getViewport({ scale });
  const width = Math.ceil(viewport.width),
    height = Math.ceil(viewport.height);
  const canvas = createCanvas(width, height);
  canvas
    .getContext("2d")
    .putImageData(
      new ImageData(
        pdfium.render(page.pageNumber, width, height),
        width,
        height,
      ),
      0,
      0,
    );
  return { canvas, scale };
}
