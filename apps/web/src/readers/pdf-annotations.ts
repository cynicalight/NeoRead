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

/** A rect together with its position in the original selection. */
type IndexedRect = { rect: Rect; index: number; formula?: boolean };

/** Take the vertical band occupying the most text width, not the tallest
 * glyph or the most numerous fragments (PDF.js can split limits by glyph). */
function textBand(members: IndexedRect[], fallback: Rect): Rect {
  if (members.length === 1) return members[0]?.rect ?? fallback;
  const widths = new Map<string, number>();
  const hasText = members.some((member) => !member.formula);
  let best = fallback;
  let maxWidth = 0;
  for (const { rect, formula } of members) {
    if (formula && hasText) continue;
    const key = `${rect.y.toFixed(4)}:${rect.height.toFixed(4)}`;
    const width = (widths.get(key) ?? 0) + rect.width;
    widths.set(key, width);
    if (width > maxWidth) {
      maxWidth = width;
      best = rect;
    }
  }
  return best;
}

/**
 * Horizontal gap (as a fraction of the page width) still joined into one
 * line. Word spaces fall below this; the gutter between columns is far wider,
 * so same-height text in two columns stays apart.
 */
const wordGap = 0.01;
/** Float tolerance so a gap measured at exactly the threshold still joins. */
const eps = 1e-6;

/** Positive when the two boxes overlap vertically, negative when they gap. */
function verticalOverlap(a: Rect, b: Rect): number {
  return Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
}

/** Negative when the two boxes overlap horizontally, otherwise the gap. */
function horizontalGap(a: Rect, b: Rect): number {
  return Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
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

/** Two baseline runs share a line: same baseline and horizontally adjacent. */
function sameLine(a: Rect, b: Rect): boolean {
  return (
    verticalOverlap(a, b) > Math.min(a.height, b.height) / 2 &&
    horizontalGap(a, b) <= wordGap + eps
  );
}

/** Groups baseline runs into visual lines by adjacency (union-find). */
function clusterByLine(items: IndexedRect[]): IndexedRect[][] {
  const parent = new Map<number, number>();
  const find = (index: number): number => {
    let root = index;
    for (;;) {
      const next = parent.get(root);
      if (next === undefined || next === root) return root;
      parent.set(root, parent.get(next) ?? next);
      root = next;
    }
  };
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (b === undefined || !sameLine(a.rect, b.rect)) continue;
      const ri = find(i);
      const rj = find(j);
      if (ri !== rj) parent.set(ri, rj);
    }
  }
  const groups = new Map<number, IndexedRect[]>();
  items.forEach((item, index) => {
    const root = find(index);
    const members = groups.get(root);
    if (members) members.push(item);
    else groups.set(root, [item]);
  });
  return [...groups.values()];
}

/**
 * Merges the annotation rects that share one visual line into a single rect
 * per line, in reading order. A formula's superscripts, subscripts and
 * sum/integral limits ride above or below the line's text instead of forming
 * their own line, so painting each glyph box left highlights and underlines
 * fragmented into uneven strips. All fragments contribute horizontal extent;
 * the dominant text band sets the highlight height and underline baseline.
 */
function mergeIndexed(items: IndexedRect[]): IndexedRect[] {
  const valid = items.filter(({ rect }) => rect.width > 0 && rect.height > 0);
  if (valid.length <= 1) return valid;

  // Run height is the median rect height: subscripts and superscripts are set
  // noticeably smaller than the text they ride on.
  const heights = valid.map(({ rect }) => rect.height).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)];
  const tallest = heights.at(-1);
  if (median === undefined || tallest === undefined) return valid;
  // A selection of one variable and a long subscript has more script glyphs
  // than bases. Recover the base size without promoting a double-height ∑.
  const run = tallest <= median * 1.8 ? tallest : median;

  // Split into the runs on the baseline and the marks that ride above/below.
  const main: IndexedRect[] = [];
  const marks: IndexedRect[] = [];
  for (const item of valid)
    (item.rect.height >= run * 0.75 && item.rect.height <= run * 1.35
      ? main
      : marks).push(item);

  // Cluster baseline runs into visual lines. Runs on one line overlap
  // vertically and sit side by side; neighbouring prose lines leave a full
  // line-spacing gap, and the gutter between columns exceeds `wordGap`, so
  // neither is merged together.
  const lines = clusterByLine(main);

  // Attach each small mark to the nearest line, capped vertically to half a
  // run height and horizontally to the word gap: a subscript sits just below
  // its base and a sum/integral limit just above or below its operator, while
  // a same-height small run in the other column stays apart. Marks with no
  // nearby line are clustered on their own baseline afterwards.
  const orphans: IndexedRect[] = [];
  // Attach operators first so their limits can find the same line.
  marks.sort((a, b) => b.rect.height - a.rect.height);
  for (const item of marks) {
    const rect = item.rect;
    let target: IndexedRect[] | undefined;
    let bestVDist = Infinity;
    let bestHDist = Infinity;
    let bestCenter = Infinity;
    for (const line of lines) {
      const box = envelope(line.map((member) => member.rect));
      const vGap = Math.max(
        0,
        box.y - (rect.y + rect.height),
        rect.y - (box.y + box.height),
      );
      if (vGap > run * 0.5) continue;
      const hGap = Math.min(
        ...line.map((member) => horizontalGap(member.rect, rect)),
      );
      if (hGap > wordGap + eps) continue;
      const center = Math.abs(box.y + box.height / 2 - rect.y - rect.height / 2);
      if (vGap < bestVDist || (vGap === bestVDist &&
          (center < bestCenter || (center === bestCenter && hGap < bestHDist)))) {
        bestCenter = center;
        bestVDist = vGap;
        bestHDist = hGap;
        target = line;
      }
    }
    if (target) target.push(item);
    else orphans.push(item);
  }
  lines.push(...clusterByLine(orphans));

  const lineBand = (members: IndexedRect[]): IndexedRect => {
    if (members.length === 1 && members[0]) return members[0];
    const box = envelope(members.map((member) => member.rect));
    const baseline = members.filter(({ rect }) =>
      rect.height >= run * 0.75 && rect.height <= run * 1.35,
    );
    const { y, height } = textBand(baseline.length ? baseline : members, box);
    return {
      rect: { ...box, y, height },
      index: Math.min(...members.map((member) => member.index)),
    };
  };
  const bands = lines.map(lineBand);
  // A subscript can fill the gap between its base and the next comma.
  // Join those now-adjacent bands without enlarging them vertically.
  return (bands.length > 1 && marks.length
    ? clusterByLine(bands).map(lineBand)
    : bands
  ).sort((a, b) => a.index - b.index);
}

/** Within a display block, numerators and denominators can be separated
 * horizontally from the equation's baseline. Split on vertical whitespace
 * between normal-size runs, not the horizontal word gap used for prose. */
function displayBands(runs: IndexedRect[], bounds: Rect): IndexedRect[] {
  const height = textBand(runs, bounds).height;
  const normal = runs.filter(({ rect }) =>
    rect.height >= height * 0.75 && rect.height <= height * 1.35,
  ).sort((a, b) => a.rect.y - b.rect.y);
  const groups: IndexedRect[][] = [];
  let lastTop = -Infinity;
  for (const run of normal) {
    const prev = groups.at(-1);
    if (!prev || run.rect.y - lastTop > height * 0.85) groups.push([run]);
    else prev.push(run);
    lastTop = run.rect.y;
  }
  return groups.map((group) => {
    const { y, height } = textBand(group, bounds);
    return {
      rect: { ...bounds, y, height },
      index: Math.min(...group.map((item) => item.index)),
    };
  });
}

// Observe the text layer without intercepting text selection or PDF links.
export class PDFAnnotationLayer {
  readonly ink: PDFInk;
  private annotations: Annotation[] = [];
  private rectCache = new Map<Annotation, Rect[]>();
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
        textMarker: this.figures.has(id)
          ? undefined
          : {
              point: { x: rect.left, y: rect.top + 5 },
              element: end.page.querySelector<HTMLElement>(
                `:scope > .neoread-note-marker[data-annotation-id="${CSS.escape(id)}"]`,
              ),
            },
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
    const cached = this.rectCache.get(annotation);
    if (cached) return cached;
    const result = this.computeDisplayRects(annotation);
    this.rectCache.set(annotation, result);
    return result;
  }
  private computeDisplayRects(annotation: Annotation): Rect[] {
    if (annotation.location.type !== "pdf") return [];
    const rects = annotation.location.rects ?? [];
    const blocks = this.formulaBlocks.get(annotation.location.page) ?? [];

    // Distinguish formula-block rects from free prose and inline rects before
    // merging, so expanding a formula to its block bounds never clips the
    // prose on the same line. Standalone display formulas are emitted as-is;
    // only inline formulas and prose merge by visual line, so a tall display
    // block never skews the run size and swallows adjacent prose lines.
    const standalone: IndexedRect[] = [];
    const items: IndexedRect[] = [];
    const formulaRuns = new Map<PDFBlock, [IndexedRect, ...IndexedRect[]]>();
    for (let index = 0; index < rects.length; index++) {
      const rect = rects[index];
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      const block = blocks.find((candidate) =>
        rectInFormula(rect, candidate.bounds),
      );
      if (!block) {
        items.push({ rect, index });
        continue;
      }
      const runs = formulaRuns.get(block);
      if (runs) runs.push({ rect, index });
      else formulaRuns.set(block, [{ rect, index }]);
    }
    for (const [block, runs] of formulaRuns) {
      if (block.label === "display_formula") {
        standalone.push(...displayBands(runs, block.bounds));
        continue;
      }
      const { y, height } = textBand(runs, block.bounds);
      const box = {
        rect: { ...block.bounds, y, height },
        index: runs[0].index,
        formula: true,
      };
      items.push(box);
    }
    return [...standalone, ...mergeIndexed(items)]
      .sort((a, b) => a.index - b.index)
      .map((item) => item.rect);
  }
  paint = () => {
    this.rectCache.clear();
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
