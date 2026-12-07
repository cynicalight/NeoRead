// @vitest-environment jsdom
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The cache lives in our pdfjs-dist patch and is not exported; run its code.
const require = createRequire(import.meta.url);
const source = readFileSync(
  require.resolve("pdfjs-dist/web/pdf_viewer.mjs"),
  "utf8",
);
const cacheSource = source.slice(
  source.indexOf("const pageCanvasMeta = new WeakMap();"),
  source.indexOf("class PDFPageView extends BasePDFPageView {"),
);
const { Cache, meta } = new Function(
  `${cacheSource}; return { Cache: PDFPageCanvasCache, meta: pageCanvasMeta };`,
)() as {
  Cache: new (maxBytes: number) => {
    put(view: object, canvas: HTMLCanvasElement): boolean;
    take(
      view: object,
      density: number,
      variant: string,
    ): HTMLCanvasElement | null;
    purge(view: object): void;
  };
  meta: WeakMap<HTMLCanvasElement, { density: number; variant: string }>;
};

function drawn(density: number, variant = "0|0") {
  const canvas = document.createElement("canvas");
  canvas.width = 10;
  canvas.height = 10; // 400 bytes
  meta.set(canvas, { density, variant });
  return canvas;
}

it("returns the smallest canvas that is sharp enough, never a blurrier one", () => {
  const cache = new Cache(10_000);
  const view = {};
  const low = drawn(2.67),
    mid = drawn(4),
    high = drawn(8);
  for (const canvas of [low, mid, high]) expect(cache.put(view, canvas)).toBe(true);
  expect(cache.take(view, 3, "0|0")).toBe(mid);
  // Taken canvases belong to the page again.
  expect(cache.take(view, 3, "0|0")).toBe(null);
  expect(cache.take(view, 9, "0|0")).toBe(null);
  // More than twice the needed density wastes memory; redraw instead.
  expect(cache.take(view, 2, "0|0")).toBe(low);
  expect(cache.take(view, 4, "90|0")).toBe(null);
  expect(cache.take({}, 8, "0|0")).toBe(null);
});

it("evicts the oldest canvases past the byte budget and frees their pixels", () => {
  const cache = new Cache(1_000);
  const view = {};
  const first = drawn(2),
    second = drawn(3),
    third = drawn(4);
  cache.put(view, first);
  cache.put(view, second);
  cache.put(view, third);
  expect(first.width).toBe(0);
  expect(cache.take(view, 2, "0|0")).toBe(second);
  expect(cache.put(view, document.createElement("canvas"))).toBe(false);
  cache.purge(view);
  expect(third.width).toBe(0);
  expect(cache.take(view, 4, "0|0")).toBe(null);
});
