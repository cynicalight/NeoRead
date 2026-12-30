import type {
  Annotation,
  PDFBlock,
  ReaderAnnotationTarget,
} from "@neoread/core";
import {
  createFigureNoteMarker,
  figureNotes,
  setFigureNoteIds,
} from "./figure-notes";
import {
  addNoteAnchorSource,
  noteAnchorsChanged,
  visibleIn,
  type NoteAnchorElement,
} from "./note-anchors";

import { paintInk, PDFInk } from "./pdf-ink";

type Rect = { x: number; y: number; width: number; height: number };

/** Labels that mark a rendered math formula block. */
const formulaLabels: Record<string, true> = {
  display_formula: true,
  inline_formula: true,
};

/**
 * A text run belongs to a formula block when its center lies inside the
 * block's bounds, or the overlap covers at least half of the run. PDF.js text
 * spans and the layout model's bounds share 1-3px edges; requiring one of
 * these keeps adjacent prose out of the formula's merged box.
 */
function rectInFormula(rect: Rect, bounds: Rect): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  if (
    cx >= bounds.x &&
    cx <= bounds.x + bounds.width &&
    cy >= bounds.y &&
    cy <= bounds.y + bounds.height
  )
    return true;
  const ox = Math.max(
    0,
    Math.min(rect.x + rect.width, bounds.x + bounds.width) -
      Math.max(rect.x, bounds.x),
  );
  const oy = Math.max(
    0,
    Math.min(rect.y + rect.height, bounds.y + bounds.height) -
      Math.max(rect.y, bounds.y),
  );
  return (ox * oy) / (rect.width * rect.height) >= 0.5;
}

/**
 * Merges the annotation rects that fall inside a formula block into one rect
 * covering the whole block, so the highlight/underline paints one continuous
 * box instead of one strip per formula glyph. Other rects pass through
 * unchanged.
 */
/** Positive when the two boxes overlap vertically. */
function verticalOverlap(a: Rect, b: Rect): number {
  return Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
}

/** Positive when the two boxes overlap horizontally. */
function horizontalOverlap(a: Rect, b: Rect): number {
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
}

/** The smallest rectangle covering every rect in the list. */
function envelope(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y,
  };
}

/**
 * Merges the annotation rects that share one visual line into a single rect
 * per line. A formula's superscripts, subscripts, sum/integral limits and
 * stacked fractions ride above or below the line's text rather than forming
 * their own line, so painting each glyph box left highlights and underlines
 * fragmented into uneven strips. The merged line spans the union of its
 * fragments — leftmost to rightmost edge, topmost to bottommost edge — which
 * paints one continuous highlight and one underline at the line's bottom.
 */
function mergeLineRects(rects: Rect[]): Rect[] {
  const valid = rects.filter((r) => r.width > 0 && r.height > 0);
  if (valid.length <= 1) return valid;

  // Run height is the median rect height: subscripts and superscripts are set
  // noticeably smaller than the text they ride on.
  const heights = valid.map((r) => r.height).sort((a, b) => a - b);
  const run = heights[Math.floor(heights.length / 2)];
  if (run === undefined) return valid;

  // Split into the runs on the baseline and the marks that ride above/below.
  const main: Rect[] = [];
  const small: Rect[] = [];
  for (const rect of valid) (rect.height >= run * 0.75 ? main : small).push(rect);

  // Cluster baseline runs into visual lines. Runs on one line overlap
  // vertically — a stacked fraction's numerator and denominator meet the text
  // that bridges them — while neighbouring lines leave a full line-spacing
  // gap, so this never merges two prose lines together.
  main.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Rect[][] = [];
  for (const rect of main) {
    let line = lines.find((members) =>
      members.some((member) => verticalOverlap(member, rect) > -run * 0.1),
    );
    if (!line) lines.push((line = []));
    line.push(rect);
  }

  // Attach each small mark to the line of the run it sits above or below: a
  // subscript follows its base and a sum/integral limit follows its operator,
  // so they line up horizontally. Marks without an overlapping run fall back
  // to the nearest line.
  for (const rect of small) {
    let target: Rect[] | undefined;
    let bestOverlap = -Infinity;
    let bestGap = Infinity;
    for (const line of lines) {
      for (const member of line) {
        const overlap = horizontalOverlap(member, rect);
        const gap = Math.max(0, -verticalOverlap(member, rect));
        // Prefer the run this mark lines up with horizontally (a subscript
        // follows its base, a limit follows its operator); among ties pick the
        // one it sits closest to vertically.
        if (overlap > bestOverlap || (overlap === bestOverlap && gap < bestGap)) {
          bestOverlap = overlap;
          bestGap = gap;
          target = line;
        }
      }
    }
    target?.push(rect);
  }

  return lines
    .map((members) => envelope(members))
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

function mergeFormulaRects(rects: Rect[], blocks: PDFBlock[]): Rect[] {
  if (!blocks.length || !rects.length) return rects;
  const result: Rect[] = [];
  const emitted = new Set<PDFBlock>();
  for (const rect of rects) {
    const block = blocks.find((b) => rectInFormula(rect, b.bounds));
    if (!block) {
      result.push(rect);
      continue;
    }
    if (emitted.has(block)) continue;
    emitted.add(block);
    result.push({ ...block.bounds });
  }
  return result;
}

// Observe the text layer without intercepting text selection or PDF links.
export class PDFAnnotationLayer {
  readonly ink: PDFInk;
  private annotations: Annotation[] = [];
  private blocks: PDFBlock[] = [];
  /** Formula blocks grouped by page, for merging formula runs at paint time. */
  private formulaBlocks = new Map<number, PDFBlock[]>();
  /** Annotations on image blocks: a corner badge, without a tint over the image. */
  private figures = new Set<string>();
  /** Noted image blocks; matched when annotations or blocks change, not per page render. */
  private figureBlocks = new Map<string, string[]>();
  private pressed?: { x: number; y: number };
  private hoveredElements = new Set<HTMLElement>();
  private geometryStyles = new WeakMap<
    HTMLElement,
    { input: string; cssText: string }
  >();
  private removeNoteAnchors: () => void;
  /**
   * Always-shown cards, inside the scroll container beside the pages: they
   * scroll with the page on the compositor and the container clips them.
   * PDF.js never clears it and reader listeners skip the cards.
   */
  private cardLayer = document.createElement("div");
  /** Live annotation ends, stable per annotation so positioning can subscribe. */
  private noteEnds = new Map<
    string,
    {
      page: Element;
      /** The note marker at the annotation's last line. */
      anchor: NoteAnchorElement;
      /** The annotation's first line, where a new card opens above it. */
      start: NoteAnchorElement;
    }
  >();
  constructor(
    private host: HTMLElement,
    private activate: (target: ReaderAnnotationTarget) => void,
    private hover: (target: ReaderAnnotationTarget | null) => void = () => {},
  ) {
    this.ink = new PDFInk(host);
    host.addEventListener("pointermove", this.move);
    host.addEventListener("pointerleave", this.clear);
    host.addEventListener("pointerdown", this.press);
    host.addEventListener("click", this.click, true);
    host.addEventListener("scroll", this.clear, { passive: true });
    this.cardLayer.className = "neoread-card-layer";
    host.append(this.cardLayer);
    this.removeNoteAnchors = addNoteAnchorSource((id) => {
      const end = this.noteEnd(id);
      const rect = end && visibleIn(host, end.anchor.getBoundingClientRect());
      if (!end || !rect) return;
      // PDF.js sets --scale-factor to the zoom times 96/72 CSS px per point.
      const factor = parseFloat(
        getComputedStyle(end.page).getPropertyValue("--scale-factor"),
      );
      // Zoomed pages scroll sideways; the layer clips cards at their width.
      const width = `${host.querySelector(":scope > .pdfViewer")?.scrollWidth ?? 0}px`;
      if (this.cardLayer.style.minWidth !== width)
        this.cardLayer.style.minWidth = width;
      return {
        rect,
        scale: factor > 0 ? factor / (96 / 72) : 1,
        element: end.anchor,
        start: end.start,
        container: this.cardLayer,
      };
    });
  }
  /**
   * Where the note marker sits, computed from the page rather than read from
   * the marker: PDF.js removes markers while it re-renders a zoomed page, but
   * keeps the page element.
   */
  private noteEnd(id: string) {
    const annotation = this.annotations.find((item) => item.id === id);
    if (annotation?.location.type !== "pdf" || !annotation.note?.trim()) return;
    const page = this.host.querySelector(
      `.page[data-page-number="${annotation.location.page}"]`,
    );
    if (!page) return;
    let end = this.noteEnds.get(id);
    if (end?.page !== page) {
      const boxOf = (last: boolean) => {
        const current = this.annotations.find((item) => item.id === id);
        const rects = current ? this.displayRects(current) : [];
        return last ? rects.at(-1) : rects[0];
      };
      const marker = () => {
        const rect = boxOf(true);
        if (!rect) return new DOMRect();
        const bounds = page.getBoundingClientRect();
        // Matches .neoread-note-marker: 9px square, raised by 5px.
        return new DOMRect(
          bounds.left + (rect.x + rect.width) * bounds.width,
          bounds.top + rect.y * bounds.height - 5,
          9,
          9,
        );
      };
      const firstLine = () => {
        const rect = boxOf(false);
        if (!rect) return new DOMRect();
        const bounds = page.getBoundingClientRect();
        return new DOMRect(
          bounds.left + rect.x * bounds.width,
          bounds.top + rect.y * bounds.height,
          rect.width * bounds.width,
          rect.height * bounds.height,
        );
      };
      end = {
        page,
        anchor: { contextElement: page, getBoundingClientRect: marker },
        start: { contextElement: page, getBoundingClientRect: firstLine },
      };
      this.noteEnds.set(id, end);
    }
    return end;
  }
  setAnnotations(annotations: Annotation[]) {
    this.annotations = annotations;
    this.matchFigures();
  }
  setBlocks(blocks: PDFBlock[]) {
    this.blocks = blocks;
    this.formulaBlocks.clear();
    for (const block of blocks) {
      if (!formulaLabels[block.label]) continue;
      const { width, height } = block.bounds;
      if (width <= 0 || height <= 0) continue;
      const page = this.formulaBlocks.get(block.page) ?? [];
      page.push(block);
      this.formulaBlocks.set(block.page, page);
    }
    this.matchFigures();
  }
  private matchFigures() {
    this.figureBlocks = figureNotes(this.annotations, this.blocks);
    this.figures = new Set([...this.figureBlocks.values()].flat());
    this.paint();
  }
  /** Rects to paint and hit-test an annotation, merged into visual lines. */
  private displayRects(annotation: Annotation): Rect[] {
    if (annotation.location.type !== "pdf") return [];
    const lines = mergeLineRects(annotation.location.rects ?? []);
    const blocks = this.formulaBlocks.get(annotation.location.page) ?? [];
    return blocks.length ? mergeFormulaRects(lines, blocks) : lines;
  }
  paint = () => {
    const figures = this.figureBlocks;
    const byPage = new Map<number, Annotation[]>();
    const strokes = new Map<number, Annotation[]>();
    for (const annotation of this.annotations) {
      if (annotation.location.type !== "pdf" || annotation.kind === "bookmark")
        continue;
      const pages = annotation.kind === "ink" ? strokes : byPage;
      const annotations = pages.get(annotation.location.page) ?? [];
      annotations.push(annotation);
      pages.set(annotation.location.page, annotations);
    }

    // Reconcile against the current page DOM, so page resets/replacements need
    // no cache invalidation and detached pages are never retained by the layer.
    for (const page of this.host.querySelectorAll<HTMLElement>(
      ".page[data-page-number]",
    )) {
      paintInk(page, strokes.get(Number(page.dataset.pageNumber)));
      const remaining = new Map<string, HTMLElement>();
      for (const child of Array.from(page.children)) {
        if (
          child instanceof HTMLElement &&
          child.classList.contains("neoread-annotation")
        ) {
          remaining.set(child.dataset.annotationId!, child);
        }
      }
      const ordered: HTMLElement[] = [];
      for (const annotation of byPage.get(Number(page.dataset.pageNumber)) ??
        []) {
        if (annotation.location.type !== "pdf") continue;
        const rects = this.displayRects(annotation);
        if (!rects.length || this.figures.has(annotation.id)) continue;
        let group = remaining.get(annotation.id);
        remaining.delete(annotation.id);
        if (!group) {
          group = document.createElement("div");
          group.className = "neoread-annotation";
          group.dataset.annotationId = annotation.id;
        }
        const color = annotation.color || "#facc15";
        if (group.style.getPropertyValue("--annotation-color") !== color)
          group.style.setProperty("--annotation-color", color);
        // Composite the entire annotation once, including overlapping rects.
        // Keep unchanged children and their hover state across repaints.
        rects.forEach((rect, index) => {
          let el = group.children[index] as HTMLElement | undefined;
          if (!el) {
            el = document.createElement("div");
            el.className = "neoread-highlight";
            group.append(el);
          }
          if (el.dataset.annotationId !== annotation.id)
            el.dataset.annotationId = annotation.id;
          if (el.dataset.kind !== annotation.kind)
            el.dataset.kind = annotation.kind;
          const geometry = {
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: rect.height,
          };
          // CSSOM may round percentages on readback. Compare the last input
          // and its serialized result to avoid repeatedly invoking setters.
          // Weak keys allow removed rectangles to be garbage-collected.
          const input = [rect.x, rect.y, rect.width, rect.height].join(",");
          const previous = this.geometryStyles.get(el);
          if (
            previous?.input === input &&
            previous.cssText === el.style.cssText
          )
            return;
          for (const property of ["left", "top", "width", "height"] as const) {
            const value = `${geometry[property] * 100}%`;
            if (el.style[property] !== value) el.style[property] = value;
          }
          this.geometryStyles.set(el, { input, cssText: el.style.cssText });
        });
        while (group.children.length > rects.length)
          group.lastElementChild!.remove();
        ordered.push(group);
      }
      for (const group of remaining.values()) group.remove();
      this.placeNotes(page, byPage.get(Number(page.dataset.pageNumber)) ?? []);
      this.placeFigures(page, figures);
      let next = page.querySelector<HTMLElement>(
        ":scope > .neoread-annotation",
      );
      for (const group of ordered) {
        if (group !== next) {
          // Avoid disconnecting existing groups (and restarting transitions)
          // where state-preserving moves are supported.
          if (
            group.parentElement === page &&
            "moveBefore" in page &&
            typeof page.moveBefore === "function"
          )
            page.moveBefore(group, next);
          else page.insertBefore(group, next);
        }
        next = group.nextElementSibling as HTMLElement | null;
        while (next && !next.classList.contains("neoread-annotation"))
          next = next.nextElementSibling as HTMLElement | null;
      }
    }
    noteAnchorsChanged();
  };
  /** Marks the end of each annotation that has a note. */
  private placeNotes(page: HTMLElement, annotations: Annotation[]) {
    const stale = new Map<string, HTMLElement>();
    for (const marker of page.querySelectorAll<HTMLElement>(
      ":scope > .neoread-note-marker",
    ))
      stale.set(marker.dataset.annotationId!, marker);
    for (const annotation of annotations) {
      if (
        annotation.location.type !== "pdf" ||
        !annotation.note?.trim() ||
        this.figures.has(annotation.id)
      )
        continue;
      const rect = this.displayRects(annotation).at(-1);
      if (!rect) continue;
      let marker = stale.get(annotation.id);
      stale.delete(annotation.id);
      if (!marker) {
        marker = document.createElement("span");
        marker.className = "neoread-note-marker";
        marker.dataset.annotationId = annotation.id;
        marker.setAttribute("aria-hidden", "true");
        page.append(marker);
      }
      const left = `${(rect.x + rect.width) * 100}%`,
        top = `${rect.y * 100}%`,
        color = annotation.color || "#facc15";
      if (marker.style.left !== left) marker.style.left = left;
      if (marker.style.top !== top) marker.style.top = top;
      if (marker.style.getPropertyValue("--annotation-color") !== color)
        marker.style.setProperty("--annotation-color", color);
    }
    for (const marker of stale.values()) marker.remove();
  }
  /** One badge per noted figure, inside the image's top-right corner. */
  private placeFigures(page: HTMLElement, figures: Map<string, string[]>) {
    const number = Number(page.dataset.pageNumber);
    const stale = new Map<string, HTMLElement>();
    for (const marker of page.querySelectorAll<HTMLElement>(
      ":scope > .figure-note-marker",
    ))
      stale.set(marker.dataset.blockId!, marker);
    for (const [blockId, ids] of figures) {
      const block = this.blocks.find((b) => b.id === blockId);
      if (block?.page !== number) continue;
      let marker = stale.get(blockId);
      stale.delete(blockId);
      if (marker) setFigureNoteIds(marker, ids);
      else {
        marker = createFigureNoteMarker(ids, () => ({
          hover: this.hover,
          select: this.activate,
        }));
        marker.dataset.blockId = blockId;
        page.append(marker);
      }
      const { x, y, width } = block.bounds;
      // The badge's CSS centers it on this corner.
      const right = `${(1 - x - width) * 100}%`,
        top = `${y * 100}%`,
        color =
          this.annotations.find((a) => a.id === ids[0])?.color || "#facc15";
      if (marker.style.right !== right) marker.style.right = right;
      if (marker.style.top !== top) marker.style.top = top;
      if (marker.style.getPropertyValue("--annotation-color") !== color)
        marker.style.setProperty("--annotation-color", color);
    }
    for (const marker of stale.values()) marker.remove();
  }
  clear = () => {
    this.pressed = undefined;
    if (this.hoveredElements.size === 0) return;
    for (const el of this.hoveredElements) el.removeAttribute("data-hovered");
    this.hoveredElements.clear();
  };
  private find(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("a, button, input, textarea, [data-block-action]"))
      return;
    const page = target?.closest<HTMLElement>(".page[data-page-number]");
    if (!page || !this.host.contains(page)) return;
    const bounds = page.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const ids: string[] = [];
    let hit;
    for (const annotation of this.annotations) {
      // Figures open from their badge; the image itself keeps block actions.
      if (
        annotation.kind === "bookmark" ||
        annotation.kind === "ink" ||
        annotation.location.type !== "pdf" ||
        annotation.location.page !== Number(page.dataset.pageNumber) ||
        this.figures.has(annotation.id)
      )
        continue;
      const rect = this.displayRects(annotation).find(
        (r) =>
          x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height,
      );
      if (rect) {
        ids.push(annotation.id);
        hit = rect;
      }
    }
    if (!hit) return;
    // Every box of the matched annotations, so the card opens above the
    // highlight's first line whichever line the pointer is on.
    const boxes = this.annotations
      .filter((annotation) => ids.includes(annotation.id))
      .flatMap((annotation) => this.displayRects(annotation));
    return {
      ids,
      anchor: {
        x: event.clientX,
        top: bounds.top + Math.min(...boxes.map((r) => r.y)) * bounds.height,
        bottom:
          bounds.top +
          Math.max(...boxes.map((r) => r.y + r.height)) * bounds.height,
      },
    };
  }
  private move = (event: PointerEvent) => {
    const hit =
      !event.buttons && !window.getSelection()?.toString().trim()
        ? this.find(event)
        : undefined;
    const hitIds = hit ? new Set(hit.ids) : null;
    for (const el of this.hoveredElements) {
      const id = el.dataset.annotationId;
      if (!el.isConnected || !id || !hitIds?.has(id)) {
        el.removeAttribute("data-hovered");
        this.hoveredElements.delete(el);
      }
    }
    if (!hitIds?.size) return;
    const page =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(".page[data-page-number]")
        : null;
    const scope = page && this.host.contains(page) ? page : this.host;
    for (const el of scope.querySelectorAll<HTMLElement>(".neoread-highlight")) {
      const id = el.dataset.annotationId;
      if (id && hitIds.has(id)) {
        el.setAttribute("data-hovered", "");
        this.hoveredElements.add(el);
      }
    }
  };
  private press = (event: PointerEvent) => {
    this.clear();
    if (event.button === 0 && this.find(event))
      this.pressed = { x: event.clientX, y: event.clientY };
  };
  private click = (event: MouseEvent) => {
    const pressed = this.pressed;
    this.pressed = undefined;
    if (
      !pressed ||
      event.button !== 0 ||
      Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5 ||
      window.getSelection()?.toString().trim()
    )
      return;
    const hit = this.find(event);
    if (!hit) return;
    event.preventDefault();
    event.stopPropagation();
    this.activate(hit);
  };
  destroy() {
    this.ink.setTool();
    this.removeNoteAnchors();
    this.cardLayer.remove();
    this.clear();
    this.host.removeEventListener("pointermove", this.move);
    this.host.removeEventListener("pointerleave", this.clear);
    this.host.removeEventListener("pointerdown", this.press);
    this.host.removeEventListener("click", this.click, true);
    this.host.removeEventListener("scroll", this.clear);
    this.host
      .querySelectorAll(".neoread-annotation, .figure-note-marker")
      .forEach((el) => el.remove());
  }
}
