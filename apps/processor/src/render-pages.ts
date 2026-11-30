import { DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { renderPage } from "./render-page";

Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
const { values } = parseArgs({
  options: {
    input: { type: "string" },
    output: { type: "string" },
    pages: { type: "string" },
    crop: { type: "string" },
  },
});
if (!values.input || !values.output || !values.pages)
  throw new Error("Usage: --input PDF --output DIRECTORY --pages 1,3");
const selected = [...new Set(values.pages.split(",").map(Number))];
if (!selected.length || selected.some((p) => !Number.isInteger(p) || p < 1))
  throw new Error("Invalid pages");
const crop = values.crop?.split(",").map(Number);
if (
  crop &&
  (selected.length !== 1 || crop.length !== 4 || !crop.every(Number.isFinite))
)
  throw new Error("Invalid crop");
const bounds = crop
  ? { x: crop[0], y: crop[1], width: crop[2], height: crop[3] }
  : undefined;
const require = createRequire(import.meta.url);
const assets = dirname(require.resolve("pdfjs-dist/package.json"));
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
const data = await readFile(values.input);
if (data.byteLength > 512 * 1024 * 1024) throw new Error("PDF exceeds 512 MB");
const task = getDocument({
  data: new Uint8Array(data),
  useSystemFonts: true,
  cMapUrl: join(assets, "cmaps") + "/",
  cMapPacked: true,
  standardFontDataUrl: join(assets, "standard_fonts") + "/",
  wasmUrl: join(assets, "wasm") + "/",
});
try {
  const pdf = await task.promise;
  if (selected.some((p) => p > pdf.numPages))
    throw new Error("Page outside PDF");
  for (const number of selected) {
    const page = await pdf.getPage(number);
    const { canvas } = await renderPage(page, 0, bounds);
    const image = canvas.toBuffer("image/png");
    await writeFile(join(values.output, `page-${number}.png`), image, {
      flag: "wx",
      mode: 0o600,
    });
    canvas.width = canvas.height = 1;
    page.cleanup();
  }
} finally {
  await task.destroy();
}
