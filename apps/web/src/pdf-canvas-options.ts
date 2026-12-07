import type { DocumentInitParameters } from "pdfjs-dist/types/src/display/api";

export type PDFCanvasDocumentParameters = DocumentInitParameters & {
  /** Supported by pdfjs-dist 6.x runtime (`build/pdf.mjs`), omitted from upstream `.d.ts`. */
  enableWebGPU?: boolean;
};

/**
 * Browser PDF.js document options for canvas rendering: points at the bundled
 * font/CMap/WASM assets and enables GPU 2D rasterization (`enableHWA`, i.e.
 * `willReadFrequently: false`) plus WebGPU mesh-shading shaders (`enableWebGPU`).
 */
export function pdfCanvasDocument(
  params: PDFCanvasDocumentParameters,
): DocumentInitParameters {
  return {
    cMapUrl: "/pdf-assets/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdf-assets/standard_fonts/",
    wasmUrl: "/pdf-assets/wasm/",
    enableHWA: true,
    enableWebGPU: true,
    ...params,
  } as DocumentInitParameters;
}
