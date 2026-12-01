import { createCanvas } from "@napi-rs/canvas";
import type { PDFPageProxy } from "pdfjs-dist";
import type { Box } from "./layout";

/** Shared by layout analysis and visual reading; no layout model is required. */
export async function renderPage(
  page: PDFPageProxy,
  minLongEdge = 0,
  crop?: Box,
) {
  const original = page.getViewport({ scale: 1 });
  const scale = Math.min(
    Math.max(2, minLongEdge / Math.max(original.width, original.height)),
    Math.sqrt(4_000_000 / (original.width * original.height)),
    16384 / Math.max(original.width, original.height),
  );
  const viewport = page.getViewport({ scale });
  if (
    crop &&
    (!Object.values(crop).every(Number.isFinite) ||
      crop.x < 0 ||
      crop.y < 0 ||
      crop.width <= 0 ||
      crop.height <= 0 ||
      crop.x + crop.width > 1.000001 ||
      crop.y + crop.height > 1.000001)
  )
    throw new Error("Invalid crop bounds");
  const x = Math.floor((crop?.x ?? 0) * viewport.width);
  const y = Math.floor((crop?.y ?? 0) * viewport.height);
  const right = Math.ceil(
    Math.min(1, (crop?.x ?? 0) + (crop?.width ?? 1)) * viewport.width,
  );
  const bottom = Math.ceil(
    Math.min(1, (crop?.y ?? 0) + (crop?.height ?? 1)) * viewport.height,
  );
  const canvas = createCanvas(right - x, bottom - y);
  await page.render({
    canvas: canvas as unknown as HTMLCanvasElement,
    canvasContext: canvas.getContext(
      "2d",
    ) as unknown as CanvasRenderingContext2D,
    viewport,
    ...(crop ? { transform: [1, 0, 0, 1, -x, -y] } : {}),
    background: "white",
  }).promise;
  return { canvas, scale };
}
