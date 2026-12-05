import koffi from "koffi";
import { fileURLToPath } from "node:url";
import specification from "../pdfium.json";

const bgra = 4; // FPDFBitmap_BGRA
const annotations = 0x01; // FPDF_ANNOT
const rgbaOrder = 0x10; // FPDF_REVERSE_BYTE_ORDER

/**
 * A thin binding: every member is one PDFium C function, called as PDFium
 * documents it. Documents, pages and bitmaps are opaque native pointers.
 */
export interface PDFium {
  lastError(): number;
  openDocument(data: Uint8Array, size: number, password: null): unknown;
  closeDocument(document: unknown): void;
  loadPage(document: unknown, index: number): unknown;
  closePage(page: unknown): void;
  createBitmap(
    width: number,
    height: number,
    format: number,
    pixels: Uint8ClampedArray,
    stride: number,
  ): unknown;
  fillRect(
    bitmap: unknown,
    left: number,
    top: number,
    width: number,
    height: number,
    color: number,
  ): number;
  renderPage(
    bitmap: unknown,
    page: unknown,
    x: number,
    y: number,
    width: number,
    height: number,
    rotate: number,
    flags: number,
  ): void;
  destroyBitmap(bitmap: unknown): void;
}

function load(): PDFium {
  const platforms: Record<string, { member: string } | undefined> =
    specification.platforms;
  const member = platforms[`${process.platform}-${process.arch}`]?.member;
  if (!member) throw new Error("此平台没有内置 PDFium");
  // Resolve beside the worker, independent of cwd and the user's library.
  // Tests point NEOREAD_PDFIUM at the build cache.
  const library = koffi.load(
    process.env.NEOREAD_PDFIUM ??
      fileURLToPath(
        new URL(
          `./pdfium/${member.slice(member.lastIndexOf("/") + 1)}`,
          import.meta.url,
        ),
      ),
  );
  library.func("void FPDF_InitLibrary()")();
  return {
    lastError: library.func("unsigned long FPDF_GetLastError()"),
    openDocument: library.func(
      "void *FPDF_LoadMemDocument64(const void *data, size_t size, const char *password)",
    ),
    closeDocument: library.func("void FPDF_CloseDocument(void *document)"),
    loadPage: library.func("void *FPDF_LoadPage(void *document, int index)"),
    closePage: library.func("void FPDF_ClosePage(void *page)"),
    createBitmap: library.func(
      "void *FPDFBitmap_CreateEx(int width, int height, int format, void *first_scan, int stride)",
    ),
    fillRect: library.func(
      "int FPDFBitmap_FillRect(void *bitmap, int left, int top, int width, int height, uint32_t color)",
    ),
    renderPage: library.func(
      "void FPDF_RenderPageBitmap(void *bitmap, void *page, int start_x, int start_y, int size_x, int size_y, int rotate, int flags)",
    ),
    destroyBitmap: library.func("void FPDFBitmap_Destroy(void *bitmap)"),
  };
}

let loaded: PDFium | undefined;

/** Loads the native library once; later calls reuse it. */
export function loadPDFium(): PDFium {
  return (loaded ??= load());
}

export class PDFiumDocument {
  readonly #pdfium = loadPDFium();
  readonly #document: unknown;
  // PDFium reads the PDF in place until the document closes. Holding the
  // bytes here keeps a collection from freeing them under it.
  #data: Uint8Array | undefined;

  constructor(data: Uint8Array) {
    this.#data = data;
    this.#document = this.#pdfium.openDocument(data, data.byteLength, null);
    if (!this.#document)
      throw new Error(
        `PDFium 无法打开此 PDF（错误 ${this.#pdfium.lastError()}）`,
      );
  }

  /** RGBA pixels of a 1-based page on white, stretched to width × height. */
  render(page: number, width: number, height: number) {
    const pdfium = this.#pdfium;
    const handle = pdfium.loadPage(this.#document, page - 1);
    if (!handle) throw new Error(`PDFium 无法读取第 ${page} 页`);
    // PDFium draws straight into these bytes; nothing is copied out of it.
    const pixels = new Uint8ClampedArray(width * height * 4);
    const bitmap = pdfium.createBitmap(width, height, bgra, pixels, width * 4);
    try {
      if (!bitmap) throw new Error(`PDFium 无法绘制第 ${page} 页`);
      pdfium.fillRect(bitmap, 0, 0, width, height, 0xffffffff);
      pdfium.renderPage(
        bitmap,
        handle,
        0,
        0,
        width,
        height,
        0,
        annotations | rgbaOrder,
      );
    } finally {
      if (bitmap) pdfium.destroyBitmap(bitmap);
      pdfium.closePage(handle);
    }
    return pixels;
  }

  close() {
    this.#pdfium.closeDocument(this.#document);
    this.#data = undefined;
  }
}
