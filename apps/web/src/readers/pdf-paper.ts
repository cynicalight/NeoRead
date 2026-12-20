/**
 * Dark PDF rendering recolors vector paper and ink, but never bitmaps, so a
 * scanned page keeps its white paper. Highlights must multiply on such a page
 * and screen on recolored dark paper; `data-light-paper` on `.page` says which.
 *
 * This is the one deliberate, bounded exception to never reading back a
 * completed page canvas: only in dark mode, once per full-page render (never
 * for detail canvases), downscaled to 16×16 by an asynchronous
 * createImageBitmap and read as 16×16 pixels. The snapshot and the read still
 * run on the main thread. Until a page is sampled it keeps the dark-paper
 * default.
 */
const size = 16;
let probe: CanvasRenderingContext2D | null = null;
/** Bubbles from a `.page` whose paper mark changed, so open overlays repaint. */
export const pdfPaperChange = "neoread:paperchange";
function mark(page: HTMLElement, light: boolean) {
  if (page.hasAttribute("data-light-paper") === light) return;
  page.toggleAttribute("data-light-paper", light);
  page.dispatchEvent(new Event(pdfPaperChange, { bubbles: true }));
}

export class PDFPaperProbe {
  private renders = new WeakMap<HTMLElement, number>();
  /** A drawn canvas never changes; PDF.js's density cache shows it again. */
  private papers = new WeakMap<HTMLCanvasElement, boolean>();
  constructor(private dark: () => boolean) {}
  sample(page: HTMLElement) {
    const render = (this.renders.get(page) ?? 0) + 1;
    this.renders.set(page, render);
    const canvas = page.querySelector<HTMLCanvasElement>(
      ":scope > .canvasWrapper > canvas",
    );
    if (!this.dark() || !canvas || typeof createImageBitmap !== "function")
      return;
    const known = this.papers.get(canvas);
    if (known !== undefined) {
      mark(page, known);
      return;
    }
    void createImageBitmap(canvas, {
      resizeWidth: size,
      resizeHeight: size,
      resizeQuality: "medium",
    })
      .then((bitmap) => {
        try {
          // A newer render, a recycled page or a theme change supersedes it.
          if (
            this.renders.get(page) !== render ||
            !page.isConnected ||
            !this.dark()
          )
            return;
          const light = lightness(bitmap);
          if (light === undefined) return;
          this.papers.set(canvas, light > 0.5);
          mark(page, light > 0.5);
        } finally {
          bitmap.close();
        }
      })
      .catch(() => {});
  }
  /** Leaving dark mode; samples in flight see it and are dropped. */
  clear(host: HTMLElement) {
    for (const page of host.querySelectorAll<HTMLElement>(
      ".page[data-light-paper]",
    ))
      mark(page, false);
  }
}

/**
 * Median relative luminance, 0–1: the paper behind most of the page, so a large
 * dark photo on a scan or a white figure on dark paper does not decide it.
 */
function lightness(bitmap: ImageBitmap) {
  if (!probe) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    probe = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!probe) return undefined;
  probe.clearRect(0, 0, size, size);
  probe.drawImage(bitmap, 0, 0, size, size);
  const data = probe.getImageData(0, 0, size, size).data;
  const values: number[] = [];
  for (let i = 0; i + 2 < data.length; i += 4)
    values.push(
      0.2126 * (data[i] ?? 0) +
        0.7152 * (data[i + 1] ?? 0) +
        0.0722 * (data[i + 2] ?? 0),
    );
  values.sort((a, b) => a - b);
  return (values[values.length >> 1] ?? 0) / 255;
}

/** Highlights brighten dark paper and darken light paper. */
export function pdfHighlightBlend(
  theme: string | undefined,
  page: Element | null | undefined,
) {
  return theme === "dark" && !page?.hasAttribute("data-light-paper")
    ? "screen"
    : "multiply";
}
