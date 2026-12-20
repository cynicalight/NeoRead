// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultTheme, type Document } from "@neoread/core";
import { readFileSync } from "node:fs";

const styles = readFileSync("apps/web/src/style.css", "utf8");

const fixture = vi.hoisted(() => ({
  dispatch: undefined as ((name: string, event?: unknown) => void) | undefined,
  reset: vi.fn(),
  refresh: vi.fn(),
  diagnostic: vi.fn(),
  viewerOptions: undefined as Record<string, unknown> | undefined,
  documentOptions: undefined as Record<string, unknown> | undefined,
}));
vi.mock("../diagnostics", () => ({ reportDiagnostic: fixture.diagnostic }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  AnnotationMode: { ENABLE: 1 },
  getDocument: (options: Record<string, unknown>) => {
    fixture.documentOptions = options;
    return {
      promise: Promise.resolve({ numPages: 1, getPage: async () => ({}) }),
      destroy: vi.fn(),
    };
  },
}));
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({
  EventBus: class {
    listeners = new Map<string, Set<(event?: unknown) => void>>();
    constructor() {
      fixture.dispatch = this.dispatch.bind(this);
    }
    on(name: string, callback: (event?: unknown) => void) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name)!.add(callback);
    }
    off(name: string, callback: (event?: unknown) => void) {
      this.listeners.get(name)?.delete(callback);
    }
    dispatch(name: string, event?: unknown) {
      this.listeners.get(name)?.forEach((callback) => callback(event));
    }
  },
  PDFLinkService: class {
    setViewer() {}
    setDocument() {}
  },
  PDFViewer: class {
    currentScale = 1;
    currentScaleValue = "page-width";
    constructor(options: Record<string, unknown>) {
      fixture.viewerOptions = options;
    }
    setDocument(doc: unknown) {
      if (doc) fixture.dispatch!("pagesinit");
    }
    getPageView() {
      return { reset: fixture.reset };
    }
    refresh = fixture.refresh;
  },
}));

import { PDFReaderAdapter } from "./pdf";
let host: HTMLDivElement;
let adapter: PDFReaderAdapter;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "Worker",
    vi.fn(() => {
      throw new Error("No pixel worker allowed");
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  adapter = new PDFReaderAdapter(host, {
    location: vi.fn(),
    selection: vi.fn(),
  });
});
afterEach(async () => {
  await adapter.destroy();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const doc = { id: "test", type: "pdf" } as Document;

/** A rendered page as PDF.js lays it out, and the sampled mean luminance. */
function renderedPage() {
  const div = document.createElement("div");
  div.className = "page";
  div.innerHTML = '<div class="canvasWrapper"><canvas></canvas></div>';
  host.append(div);
  return { div, canvas: div.querySelector("canvas")! };
}
// Module-level: the reader caches its probe context across tests. A bitmap
// keeps the luminance its canvas had when it was taken: one value for every
// pixel, or one per pixel of the 16×16 sample.
let luminance: number | number[] = 1;
let drawn: number | number[] = 1;
function stubSampling() {
  const close = vi.fn();
  const sample = vi.fn(
    async () => ({ close, luminance }) as unknown as ImageBitmap,
  );
  vi.stubGlobal("createImageBitmap", sample);
  // Only the 16×16 probe canvas gets a 2D context.
  const context = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(
      () =>
        ({
          clearRect() {},
          drawImage(bitmap: { luminance: number | number[] }) {
            drawn = bitmap.luminance;
          },
          getImageData: () => ({
            data: Uint8ClampedArray.from({ length: 16 * 16 * 4 }, (_, i) =>
              Math.round(
                (typeof drawn === "number" ? drawn : drawn[i >> 2]!) * 255,
              ),
            ),
          }),
        }) as unknown as CanvasRenderingContext2D,
    );
  return { sample, close, context };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

it("samples paper only once per dark full-page redraw and never hides a canvas", async () => {
  luminance = 1;
  const { sample, close, context } = stubSampling();
  adapter.preferTheme({ ...defaultTheme, mode: "light" });
  await adapter.open(doc);
  expect(fixture.documentOptions).toMatchObject({
    enableHWA: true,
    enableWebGPU: true,
  });
  const { div, canvas } = renderedPage();
  fixture.dispatch!("pagerendered", { pageNumber: 1, source: { div } });
  expect(sample).not.toHaveBeenCalled();
  await adapter.setTheme({ ...defaultTheme, mode: "dark" });
  fixture.dispatch!("pagerendered", {
    pageNumber: 1,
    isDetailView: true,
    source: { div },
  });
  expect(sample).not.toHaveBeenCalled();
  // Zoom steps rescale the existing canvas with CSS and redraw nothing.
  fixture.dispatch!("pagerendered", {
    pageNumber: 1,
    cssTransform: true,
    source: { div },
  });
  expect(sample).not.toHaveBeenCalled();
  fixture.dispatch!("pagerendered", { pageNumber: 1, source: { div } });
  // The bounded exception: one 16×16 downscale per full-page render.
  expect(sample).toHaveBeenCalledExactlyOnceWith(
    canvas,
    expect.objectContaining({ resizeWidth: 16, resizeHeight: 16 }),
  );
  await settle();
  // A cached canvas shown again (density cache hit) reuses its result.
  div.removeAttribute("data-light-paper");
  fixture.dispatch!("pagerendered", { pageNumber: 1, source: { div } });
  expect(sample).toHaveBeenCalledOnce();
  expect(div.hasAttribute("data-light-paper")).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  // The page canvas itself is never read through a 2D context.
  expect(context.mock.contexts).not.toContain(canvas);
  expect(Worker).not.toHaveBeenCalled();
  expect(styles).not.toContain("canvas:not([data-pdf-dark-ready])");
  expect(canvas.style.visibility).not.toBe("hidden");
});

it("marks pages that keep light paper in dark mode and clears them on leaving it", async () => {
  luminance = 0.9;
  stubSampling();
  adapter.preferTheme({ ...defaultTheme, mode: "dark" });
  await adapter.open(doc);
  const scan = renderedPage();
  const text = renderedPage();
  fixture.dispatch!("pagerendered", {
    pageNumber: 1,
    source: { div: scan.div },
  });
  await settle();
  luminance = 0.18;
  fixture.dispatch!("pagerendered", {
    pageNumber: 2,
    source: { div: text.div },
  });
  await settle();
  // Scanned and recolored pages in one document follow their own paper.
  expect(scan.div.hasAttribute("data-light-paper")).toBe(true);
  expect(text.div.hasAttribute("data-light-paper")).toBe(false);
  await adapter.setTheme({ ...defaultTheme, mode: "light" });
  expect(scan.div.hasAttribute("data-light-paper")).toBe(false);
});

it("judges paper by the median pixel, not a large photo or figure", async () => {
  stubSampling();
  adapter.preferTheme({ ...defaultTheme, mode: "dark" });
  await adapter.open(doc);
  // A scan with a dark photo over 45% of the page averages below one half.
  const scan = renderedPage();
  luminance = Array.from({ length: 256 }, (_, i) => (i < 115 ? 0 : 0.9));
  fixture.dispatch!("pagerendered", {
    pageNumber: 1,
    source: { div: scan.div },
  });
  await settle();
  expect(scan.div.hasAttribute("data-light-paper")).toBe(true);
  // Dark paper with a white figure over 45% of the page averages above it.
  const text = renderedPage();
  luminance = Array.from({ length: 256 }, (_, i) => (i < 115 ? 1 : 0.18));
  fixture.dispatch!("pagerendered", {
    pageNumber: 2,
    source: { div: text.div },
  });
  await settle();
  expect(text.div.hasAttribute("data-light-paper")).toBe(false);
});

it("drops paper samples superseded by a newer render or a theme change", async () => {
  luminance = 0.9;
  stubSampling();
  adapter.preferTheme({ ...defaultTheme, mode: "dark" });
  await adapter.open(doc);
  const { div } = renderedPage();
  fixture.dispatch!("pagerendered", { pageNumber: 1, source: { div } });
  await adapter.setTheme({ ...defaultTheme, mode: "light" });
  await settle();
  expect(div.hasAttribute("data-light-paper")).toBe(false);
  await adapter.setTheme({ ...defaultTheme, mode: "dark" });
  fixture.dispatch!("pagerendered", { pageNumber: 1, source: { div } });
  // The recolored redraw replaces the canvas before the first sample lands.
  div.querySelector("canvas")!.replaceWith(document.createElement("canvas"));
  luminance = 0.18;
  fixture.dispatch!("pagerendered", { pageNumber: 1, source: { div } });
  await settle();
  // Only the latest render's result counts.
  expect(div.hasAttribute("data-light-paper")).toBe(false);
});

it("does not reset canvases for repeated themes or incoming analysis blocks", async () => {
  const dark = { ...defaultTheme, mode: "dark" as const };
  adapter.preferTheme(dark);
  await adapter.open(doc);
  fixture.refresh.mockClear();
  await adapter.setTheme(dark);
  adapter.setBlocks([
    {
      id: "figure",
      page: 1,
      label: "image",
      text: "",
      bounds: { x: 0, y: 0, width: 1, height: 1 },
    },
  ]);
  await adapter.setTheme({ ...dark, pdfDarkImageMode: "invert" });
  expect(fixture.reset).not.toHaveBeenCalled();
  expect(fixture.refresh).not.toHaveBeenCalled();
});

it("refreshes once on palette changes without discarding completed canvases", async () => {
  adapter.preferTheme({ ...defaultTheme, mode: "dark" });
  await adapter.open(doc);
  fixture.refresh.mockClear();
  await adapter.setTheme({
    ...defaultTheme,
    mode: "dark",
    pdfDarkContrast: "high",
  });
  expect(fixture.reset).not.toHaveBeenCalled();
  expect(fixture.refresh).toHaveBeenCalledExactlyOnceWith(false, {
    pageColors: expect.objectContaining({
      background: "#000000",
      foreground: "#ffffff",
      mapColor: expect.any(Function),
    }),
  });
  await adapter.setTheme({ ...defaultTheme, mode: "light" });
  expect(fixture.refresh).toHaveBeenLastCalledWith(false, { pageColors: null });
});

it("reports only the first failed render with bounded metadata", async () => {
  adapter.preferTheme({ ...defaultTheme, mode: "dark" });
  await adapter.open(doc);
  fixture.dispatch!("pagerendered", {
    pageNumber: 1,
    isDetailView: true,
    error: new Error("private document text"),
  });
  fixture.dispatch!("pagerendered", {
    pageNumber: 1,
    error: new Error("repeat"),
  });
  expect(fixture.diagnostic).toHaveBeenCalledExactlyOnceWith({
    level: "error",
    event: "pdf.render.failed",
    detail: "pipeline=object-colors; layer=detail",
  });
});
