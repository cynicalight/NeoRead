// @vitest-environment jsdom
import { useReaderStore } from "../store";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { PDFSentenceHover } from "./pdf-sentence-hover";
import { pdfPaperChange } from "../readers/pdf-paper";
let host: HTMLDivElement, hover: PDFSentenceHover;
const animations: { finish: () => void; cancel: ReturnType<typeof vi.fn> }[] =
  [];
const range = () => {
  const r = document.createRange();
  r.selectNodeContents(host.firstChild!);
  return r;
};
beforeEach(() => {
  useReaderStore.getState().setTheme({ reducedMotion: false });
  host = document.createElement("div");
  host.textContent = "sentence";
  document.body.append(host);
  host.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100);
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: vi.fn(() => [new DOMRect(10, 10, 120, 20)]),
  });
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value: vi.fn(() => {
      let finish!: () => void;
      const cancel = vi.fn(),
        finished = new Promise<void>((r) => {
          finish = r;
        });
      animations.push({ finish, cancel });
      return { finished, cancel };
    }),
  });
  hover = new PDFSentenceHover(host);
});
afterEach(() => {
  useReaderStore.getState().setTheme({ reducedMotion: false });
  hover.destroy();
  host.remove();
  animations.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).animate;
});
const layers = () => document.querySelectorAll(".neoread-sentence-hover-layer");
it("uses compositor opacity without ancestor style writes or JS animation frames", async () => {
  const writes = vi.spyOn(host.style, "setProperty");
  const frames = vi.spyOn(window, "requestAnimationFrame");
  hover.show("first", [range()]);
  expect(Element.prototype.animate).toHaveBeenCalledWith(
    [{ opacity: "0" }, { opacity: 1 }],
    expect.objectContaining({ duration: 160 }),
  );
  expect(layers()).toHaveLength(1);
  expect(layers()[0].parentElement).toBe(document.body);
  expect(writes).not.toHaveBeenCalled();
  expect(frames).not.toHaveBeenCalled();
  animations[0].finish();
  await Promise.resolve();
  expect(layers()).toHaveLength(1);
  hover.clear();
  expect(layers()).toHaveLength(1);
  animations.at(-1)!.finish();
  await Promise.resolve();
  expect(layers()).toHaveLength(0);
});
it("reuses a stationary sentence without geometry reads and crossfades a new sentence", async () => {
  hover.show("first", [range()]);
  const reads = Range.prototype.getClientRects as ReturnType<typeof vi.fn>;
  reads.mockClear();
  for (let i = 0; i < 30; i++) hover.show("first", [range()]);
  expect(reads).not.toHaveBeenCalled();
  hover.show("second", [range()]);
  expect(layers()).toHaveLength(2);
  animations[1].finish();
  await Promise.resolve();
  expect(layers()).toHaveLength(1);
  hover.invalidate();
  hover.show("second", [range()]);
  expect(layers()).toHaveLength(1);
  hover.clear(true);
  expect(layers()).toHaveLength(0);
});
it("clips highlights to the visible reader, honors reduced motion, and cleans up", () => {
  useReaderStore.getState().setTheme({ reducedMotion: true });
  vi.mocked(Range.prototype.getClientRects).mockReturnValue([
    new DOMRect(280, 10, 100, 20),
  ] as unknown as DOMRectList);
  hover.show("first", [range()]);
  expect((layers()[0] as HTMLElement).style.width).toBe("20px");
  expect(Element.prototype.animate).not.toHaveBeenCalled();
  hover.destroy();
  expect(layers()).toHaveLength(0);
});
it.each([false, true])(
  "joins raised footnote markers to their own line (wrapped: %s)",
  (wrap) => {
    host.innerHTML = 'Word<button class="pdf-footnote-ref">5,6</button>.';
    const marker = host.querySelector("button");
    if (!marker) throw new Error("Missing footnote");
    marker.getBoundingClientRect = () =>
      new DOMRect(wrap ? 0 : 50.5, 28, 22, 14);
    const ranges = Array.from(host.childNodes, (node) => {
      const part = document.createRange();
      part.selectNodeContents(node.firstChild ?? node);
      return part;
    });
    vi.mocked(Range.prototype.getClientRects).mockImplementation(function (
      this: Range,
    ) {
      return [
        this.startContainer === host.firstChild
          ? new DOMRect(0, wrap ? 3 : 30, 50.5, 17)
          : new DOMRect(wrap ? 22 : 72.5, 30, 16, 17),
      ] as unknown as DOMRectList;
    });
    hover.show("note", ranges);
    const layer = layers()[0];
    const line = layer?.lastElementChild;
    if (!(layer instanceof HTMLElement && line instanceof HTMLElement))
      throw new Error("Missing sentence highlight");
    expect(layer.children).toHaveLength(wrap ? 2 : 1);
    expect(parseFloat(layer.style.top) + parseFloat(line.style.top)).toBe(30);
    expect(line.style.height).toBe("17px");
    expect(line.style.width).toBe(wrap ? "38px" : "88.5px");
  },
);
it("clips a long note to both its scroll viewport and the reader", () => {
  host.innerHTML =
    '<div class="pdf-footnote-panel"><div data-slot="scroll-area-viewport">note</div></div>';
  const viewport = host.querySelector("[data-slot]")!;
  viewport.getBoundingClientRect = () => new DOMRect(5, 20, 150, 120);
  const note = document.createRange();
  note.selectNodeContents(viewport);
  vi.mocked(Range.prototype.getClientRects).mockReturnValue([
    new DOMRect(10, 10, 120, 150),
  ] as unknown as DOMRectList);
  hover.show("note", [note]);
  const layer = layers()[0] as HTMLElement;
  expect(layer.style.top).toBe("20px");
  expect(layer.style.height).toBe("80px");
});
it("blends each pane by its own paper and follows a page sampled during hover", () => {
  host.innerHTML =
    '<div class="pdf-container"><div class="page">original</div></div>' +
    '<div class="translation-document"><p>translation</p></div>';
  for (const pane of host.querySelectorAll<HTMLElement>(
    ".pdf-container, .translation-document",
  ))
    pane.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100);
  const page = host.querySelector(".page")!;
  const rangeOf = (selector: string) => {
    const r = document.createRange();
    r.selectNodeContents(host.querySelector(selector)!.firstChild!);
    return r;
  };
  const blends = () =>
    [...layers()].map((layer) => (layer as HTMLElement).style.mixBlendMode);
  host.dataset.theme = "dark";
  // Linked hover: recolored original and dark translation both brighten.
  hover.show("linked", [rangeOf(".page"), rangeOf(".translation-document p")]);
  expect(blends()).toEqual(["screen"]);
  // Sampling marks a scan mid-hover: the same sentence repaints, and the
  // translation keeps brightening its dark pane in a layer of its own.
  page.setAttribute("data-light-paper", "");
  hover.show("linked", [rangeOf(".page"), rangeOf(".translation-document p")]);
  expect(blends()).toEqual(["multiply", "screen"]);
  // A mark elsewhere leaves the hover alone; one under it repaints at once.
  const current = layers()[0];
  host.dispatchEvent(new Event(pdfPaperChange, { bubbles: true }));
  expect(layers()[0]).toBe(current);
  page.removeAttribute("data-light-paper");
  page.dispatchEvent(new Event(pdfPaperChange, { bubbles: true }));
  expect(blends()).toEqual(["screen"]);
  // Light theme darkens every pane.
  host.dataset.theme = "light";
  hover.show("light", [rangeOf(".page"), rangeOf(".translation-document p")]);
  expect(blends().slice(-1)).toEqual(["multiply"]);
});
