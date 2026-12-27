import { reducedMotion } from "../motion";
import { pdfHighlightBlend, pdfPaperChange } from "../readers/pdf-paper";
import { formulaAwareRects } from "./formula-highlight";
/**
 * Hover uses small composited layers; never animate inherited reader styles.
 * A fading layer is an isolated group, so each blend mode gets its own layer:
 * one sentence can span a scanned page (light paper) and the dark translation.
 */
type Hover = HTMLDivElement[];
export class PDFSentenceHover {
  private key = "";
  private blends = "";
  private current?: Hover;
  private outgoing?: Hover;
  private animations = new Map<HTMLElement, Animation>();
  private dirty = false;
  private ranges: Range[] = [];
  /**
   * A page's paper mark changed. show() compares blends, so only a change
   * under the hovered sentence repaints; other pages return early.
   */
  private onPaperChange = () => {
    if (this.current) this.show(this.key, this.ranges);
  };
  constructor(private host: HTMLElement) {
    host.addEventListener(pdfPaperChange, this.onPaperChange);
  }
  invalidate() {
    this.dirty = true;
  }
  /** PDF pages blend by their rendered paper; other panes by the theme. */
  private blend(element: Element | null | undefined) {
    const page = element?.closest(".pdf-container")
      ? element.closest(".page")
      : null;
    return pdfHighlightBlend(this.host.dataset.theme, page);
  }
  private remove(hover?: Hover) {
    for (const layer of hover ?? []) {
      this.animations.get(layer)?.cancel();
      this.animations.delete(layer);
      layer.remove();
    }
  }
  private fadeAll(hover: Hover, entering: boolean) {
    for (const layer of hover) this.fade(layer, entering);
  }
  private fade(layer: HTMLDivElement, entering: boolean) {
    if (!layer.animate || reducedMotion()) {
      if (!entering) this.remove([layer]);
      return;
    }
    const from = entering ? "0" : getComputedStyle(layer).opacity;
    this.animations.get(layer)?.cancel();
    const animation = layer.animate(
      [{ opacity: from }, { opacity: entering ? 1 : 0 }],
      { duration: 160, easing: "ease-out", fill: "forwards" },
    );
    this.animations.set(layer, animation);
    void animation.finished
      .then(() => {
        if (this.animations.get(layer) !== animation) return;
        this.animations.delete(layer);
        if (!entering) layer.remove();
        animation.cancel();
      })
      .catch(() => {});
  }
  show(key: string, ranges: Range[]) {
    const element = (range: Range) => {
      const start = range.startContainer;
      return start instanceof Element ? start : start.parentElement;
    };
    // A page sampled after the hover began changes its blend, not its geometry.
    const blends = ranges.map((range) => this.blend(element(range))).join();
    if (
      key === this.key &&
      this.current &&
      !this.dirty &&
      blends === this.blends
    )
      return;
    this.dirty = false;
    this.blends = blends;
    this.ranges = ranges;
    // Read all geometry before adding any DOM or starting animations.
    const hostBounds = this.host.getBoundingClientRect();
    const clips = new Map<Element, DOMRect>();
    // A formula hovers as one box, painted once across its text runs.
    const formulas = new Set<HTMLElement>();
    const boxes = ranges.flatMap((range) => {
      const start = element(range);
      if (start?.closest("[inert], [data-background]")) return [];
      const blend = this.blend(start);
      const pane =
        start?.closest(
          ".pdf-container, .epub-web-reader, .translation-document",
        ) ?? this.host;
      if (!clips.has(pane)) clips.set(pane, pane.getBoundingClientRect());
      const clip = clips.get(pane)!;
      const viewport = start?.closest(
        '.pdf-footnote-panel > [data-slot="scroll-area-viewport"]',
      );
      if (viewport && !clips.has(viewport))
        clips.set(viewport, viewport.getBoundingClientRect());
      const bounds = (viewport && clips.get(viewport)) ?? hostBounds;
      // The marker text range omits the button padding and sits above the baseline.
      const marker = start?.classList.contains("pdf-footnote-ref")
        ? start
        : null;
      const rects = marker
        ? [marker.getBoundingClientRect()]
        : formulaAwareRects([range], formulas);
      return rects.flatMap((rect) => {
        const left = Math.max(
            rect.left,
            clip.left,
            hostBounds.left,
            bounds.left,
          ),
          top = Math.max(rect.top, clip.top, hostBounds.top, bounds.top);
        const right = Math.min(
            rect.right,
            clip.right,
            hostBounds.right,
            bounds.right,
          ),
          bottom = Math.min(
            rect.bottom,
            clip.bottom,
            hostBounds.bottom,
            bounds.bottom,
          );
        return right > left && bottom > top
          ? [
              {
                left,
                top,
                width: right - left,
                height: bottom - top,
                blend,
                marker,
              },
            ]
          : [];
      });
    });
    if (!boxes.length) {
      this.clear();
      return;
    }
    // Use the touching text on this line, including when the marker wraps
    // with the punctuation. Paint a single box to avoid fractional seams.
    for (let i = boxes.length - 1; i >= 0; i--) {
      const mark = boxes[i];
      if (!mark?.marker) continue;
      const neighbor = (box: typeof mark | undefined) =>
        box &&
        !box.marker &&
        box.blend === mark.blend &&
        box.top < mark.top + mark.height &&
        box.top + box.height > mark.top &&
        (Math.abs(box.left + box.width - mark.left) < 1 ||
          Math.abs(mark.left + mark.width - box.left) < 1)
          ? box
          : undefined;
      const prev = neighbor(boxes[i - 1]),
        next = neighbor(boxes[i + 1]);
      const line = prev ?? next;
      if (!line) continue;
      const first = prev ?? mark,
        last = next ?? mark;
      const x = Math.min(first.left, mark.left, last.left);
      const end = Math.max(
        first.left + first.width,
        mark.left + mark.width,
        last.left + last.width,
      );
      boxes.splice(prev ? i - 1 : i, prev && next ? 3 : 2, {
        ...line,
        left: x,
        width: end - x,
      });
    }
    const hover = [...new Set(boxes.map((box) => box.blend))].map((blend) =>
      this.layer(
        boxes.filter((box) => box.blend === blend),
        blend,
      ),
    );
    const same = key === this.key;
    this.remove(this.outgoing);
    if (same) this.remove(this.current);
    else if (this.current) {
      this.outgoing = this.current;
      this.fadeAll(this.outgoing, false);
    }
    this.key = key;
    this.current = hover;
    document.body.append(...hover);
    if (!same) this.fadeAll(hover, true);
  }
  private layer(
    boxes: { left: number; top: number; width: number; height: number }[],
    blend: string,
  ) {
    const layer = document.createElement("div");
    layer.className = "neoread-sentence-hover-layer";
    layer.setAttribute("aria-hidden", "true");
    const left = Math.min(...boxes.map((b) => b.left)),
      top = Math.min(...boxes.map((b) => b.top));
    const right = Math.max(...boxes.map((b) => b.left + b.width)),
      bottom = Math.max(...boxes.map((b) => b.top + b.height));
    Object.assign(layer.style, {
      position: "fixed",
      left: `${left}px`,
      top: `${top}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
      pointerEvents: "none",
      zIndex: "7",
      contain: "strict",
      willChange: "opacity",
      mixBlendMode: blend,
    });
    for (const box of boxes) {
      const mark = document.createElement("div");
      mark.className = "neoread-sentence-hover-mark";
      Object.assign(mark.style, {
        position: "absolute",
        left: `${box.left - left}px`,
        top: `${box.top - top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      });
      layer.append(mark);
    }
    return layer;
  }
  clear(immediate = false) {
    this.key = "";
    this.ranges = [];
    if (immediate) {
      this.remove(this.current);
      this.remove(this.outgoing);
      this.current = undefined;
      this.outgoing = undefined;
      return;
    }
    if (this.current) {
      this.remove(this.outgoing);
      this.outgoing = this.current;
      this.current = undefined;
      this.fadeAll(this.outgoing, false);
    }
  }
  destroy() {
    this.host.removeEventListener(pdfPaperChange, this.onPaperChange);
    this.clear(true);
  }
}
