import { api, publicationURL } from "@neoread/api";
import { t } from "../i18n";

// Vision models downscale beyond about 2k pixels; small figures are drawn at
// least twice their size so thin lines and labels stay legible.
const MAX_SIDE = 2048;
const MIN_SIDE = 1024;

const prepared = new Map<string, Promise<void>>();

/**
 * The server cannot draw SVG, so the renderer rasterizes an SVG image block
 * once per session and stores the PNG that chat, preview and copy read.
 */
export function prepareEPUBImage(
  documentId: string,
  block: { id: string; image?: string },
): Promise<void> {
  if (!block.image || !/\.svg$/i.test(block.image)) return Promise.resolve();
  const key = `${documentId}\n${block.id}`;
  let job = prepared.get(key);
  if (!job) {
    job = rasterizeSVG(publicationURL(documentId, block.image)).then((png) =>
      api.saveEPUBImageRaster(documentId, block.id, png),
    );
    prepared.set(key, job);
    job.catch(() => prepared.delete(key));
  }
  return job;
}

/** Intrinsic size from width/height in px or the viewBox. */
export function svgSize(svg: Element) {
  const length = (name: string) => {
    const value = svg.getAttribute(name)?.trim();
    return value && /^\d*\.?\d+(px)?$/.test(value)
      ? Number.parseFloat(value)
      : 0;
  };
  const box = svg
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  let width = length("width");
  let height = length("height");
  if (box?.length === 4 && box[2] > 0 && box[3] > 0) {
    if (!width && !height) [width, height] = [box[2], box[3]];
    else if (!width) width = (height * box[2]) / box[3];
    else if (!height) height = (width * box[3]) / box[2];
  }
  return width > 0 && height > 0 ? { width, height } : undefined;
}

export async function rasterizeSVG(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(
      t("读取矢量图失败 ({{status}})", { status: response.status }),
    );
  const svg = new DOMParser().parseFromString(
    await response.text(),
    "image/svg+xml",
  ).documentElement;
  const size = svg.localName === "svg" ? svgSize(svg) : undefined;
  if (!size) throw new Error(t("无法确定矢量图尺寸"));
  const long = Math.max(size.width, size.height);
  const scale = Math.min(MAX_SIDE, Math.max(MIN_SIDE, long * 2)) / long;
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  // Draw at the target size instead of scaling a small bitmap; a viewBox keeps
  // the drawing scaling with the new width and height.
  if (!svg.hasAttribute("viewBox"))
    svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const source = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(svg)], {
      type: "image/svg+xml",
    }),
  );
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("无法绘制矢量图"));
    // Book figures assume a white page; transparency would turn dark.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    // The renderer's TypeScript lib predates Promise.withResolvers.
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error(t("无法生成图片")))),
        "image/png",
      ),
    );
  } finally {
    URL.revokeObjectURL(source);
  }
}
