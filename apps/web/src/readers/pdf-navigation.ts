import { reducedMotion } from "../motion";
import { animatePDFScroll } from "./pdf-scroll";
import { sentenceTextRanges } from "./pdf-sentence-matching";
import * as pdfjs from "pdfjs-dist";
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import { isPDFPageDecoration, sentenceAnchor } from "@neoread/core";
import type {
  PDFBlock,
  PDFReadingAnchor,
  ReaderEvents,
  PDFLocation,
  PDFPassage,
  PDFSentenceLink,
  TranslationBlock,
} from "@neoread/core";
import { overlap, type Box } from "./pdf-reading";

export class PDFReadingNavigation {
  private moving = false;
  private disposed = false;
  private frame = 0;
  private operation = 0;
  private settleFocus?: () => void;
  private focus: PDFPassage[] = [];
  private linkedRanges: Range[] = [];
  private cachedBlocksSource?: PDFBlock[];
  private cachedReadable: PDFBlock[] = [];
  private cachedByPage = new Map<number, PDFBlock[]>();
  private cachedPages: number[] = [];
  get isNavigating() {
    return this.moving;
  }
  constructor(
    private host: HTMLElement,
    private viewer: PDFViewer,
    private page: (n: number) => Promise<pdfjs.PDFPageProxy>,
    private blocks: () => PDFBlock[],
    private events: ReaderEvents,
    private onFocus: (blockId: string | null) => void = () => {},
    /** Called once a motion ends, to capture the view's reading anchor. */
    private onSettled: () => void = () => {},
  ) {
    host.addEventListener("pointerdown", this.interrupt);
    host.addEventListener("scroll", this.scrolled, { passive: true });
    host.addEventListener("wheel", this.interrupt, { passive: true });
  }
  private interrupt = () => {
    this.settleFocus?.();
    this.operation++;
    this.moving = false;
    this.onFocus(null);
  };
  private async moveTo(left: number, top: number, operation: number) {
    this.moving = true;
    try {
      await animatePDFScroll(
        this.host,
        left,
        top,
        () => this.disposed || operation !== this.operation,
        () => {},
      );
    } finally {
      if (operation === this.operation) {
        this.moving = false;
        this.scrolled();
        this.onSettled();
      }
    }
  }
  async goTo(page: number, point?: { x: number; y: number }) {
    this.interrupt();
    const operation = ++this.operation;
    const node = this.pageNode(page);
    if (!node || this.disposed || operation !== this.operation) return false;
    this.onFocus(null);
    const r = node.getBoundingClientRect(),
      v = this.host.getBoundingClientRect();
    const targetLeft =
      this.host.scrollLeft + r.left - v.left + (point?.x ?? 0) * r.width;
    const targetTop =
      this.host.scrollTop + r.top - v.top + (point?.y ?? 0) * r.height - 24;
    const span = this.host.clientHeight;
    // Far cross-page jumps (e.g. TOC jumps) land directly without animating
    // across intermediate pages and triggering redundant PDF.js page renders.
    if (span > 0 && Math.abs(targetTop - this.host.scrollTop) > span * 2) {
      const maxLeft = Math.max(0, this.host.scrollWidth - this.host.clientWidth);
      const maxTop = Math.max(0, this.host.scrollHeight - this.host.clientHeight);
      this.host.scrollLeft = Math.max(0, Math.min(maxLeft, targetLeft));
      this.host.scrollTop = Math.max(0, Math.min(maxTop, targetTop));
      this.scrolled();
      this.onSettled();
      return true;
    }
    await this.moveTo(targetLeft, targetTop, operation);
    return !this.disposed && operation === this.operation;
  }
  /**
   * Scrolls at once with the zoom kept, as Zotero's navigateToPosition does
   * for annotations: the area's top lands just above the view center.
   * Horizontally the view stays put while the area is fully in it; otherwise
   * the area is centered, or its left edge shown when wider than the view.
   */
  jumpTo(page: number, area: { x: number; y: number; right?: number }) {
    this.interrupt();
    this.operation++;
    const node = this.pageNode(page);
    if (!node || this.disposed) return false;
    this.onFocus(null);
    const r = node.getBoundingClientRect(),
      v = this.host.getBoundingClientRect();
    const origin = this.host.scrollLeft + r.left - v.left;
    const left = origin + area.x * r.width,
      right = origin + (area.right ?? area.x) * r.width,
      y = this.host.scrollTop + r.top - v.top + area.y * r.height;
    const width = this.host.clientWidth;
    // The browser keeps both offsets within the scrollable range.
    if (left < this.host.scrollLeft || right > this.host.scrollLeft + width)
      this.host.scrollLeft =
        right - left <= width - 20 ? (left + right) / 2 - width / 2 : left - 10;
    this.host.scrollTop = y - this.host.clientHeight / 2 - 5;
    this.scrolled();
    this.onSettled();
    return true;
  }
  private pageNode(n: number) {
    return this.viewer.getPageView(n - 1)?.div as HTMLElement | undefined;
  }
  private held = false;
  /**
   * Withholds reading-position reports while a zoom gesture rescales the pages
   * under the view; releasing sends the position it ends on.
   */
  holdAnchor(held: boolean) {
    this.held = held;
    if (!held) this.scrolled();
  }
  private scrolled = () => {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (this.disposed || this.moving || this.held) return;
      const anchor = this.anchor();
      if (anchor) this.events.readingAnchor?.(anchor);
    });
  };
  anchor(): PDFReadingAnchor | undefined {
    const byPage = this.readableByPage();
    if (!byPage.size) return undefined;
    const viewport = this.host.getBoundingClientRect(),
      y = viewport.top + viewport.height * 0.5,
      x = viewport.left + viewport.width / 2;
    const visiblePages: { page: number; rect: DOMRect }[] = [];
    const current = Math.max(1, this.viewer.currentPageNumber || 1);
    const checkPage = (pageNum: number): "above" | "visible" | "below" | "missing" => {
      const node = this.pageNode(pageNum);
      if (!node) return "missing";
      const r = node.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return "missing";
      if (r.bottom < viewport.top) return "above";
      if (r.top > viewport.bottom) return "below";
      if (byPage.has(pageNum)) visiblePages.push({ page: pageNum, rect: r });
      return "visible";
    };
    const centerPos = checkPage(current);
    if (centerPos !== "missing") {
      // Expand outward from currentPageNumber until outside the viewport.
      for (let p = current - 1; p >= 1; p--) {
        const pos = checkPage(p);
        if (pos === "above") break;
        if (pos === "missing" && current - p > 4) break;
      }
      for (let p = current + 1; p <= current + 50; p++) {
        const pos = checkPage(p);
        if (pos === "below" || pos === "missing") break;
      }
    }
    // Fallback if currentPageNumber was stale during a fast scroll jump.
    if (!visiblePages.length) {
      for (const pageNum of this.cachedPages) {
        const node = this.pageNode(pageNum);
        if (!node) continue;
        const r = node.getBoundingClientRect();
        if (r.bottom < viewport.top) continue;
        if (r.top > viewport.bottom) break;
        visiblePages.push({ page: pageNum, rect: r });
      }
    }
    let best: PDFBlock | undefined,
      distance = Infinity,
      fraction = 0;
    for (const { page, rect: r } of visiblePages) {
      const pageBlocks = byPage.get(page);
      if (!pageBlocks) continue;
      for (const b of pageBlocks) {
        const bx = r.left + b.bounds.x * r.width,
          by = r.top + b.bounds.y * r.height,
          bw = b.bounds.width * r.width,
          bh = b.bounds.height * r.height;
        const d =
          Math.max(bx - x, x - bx - bw, 0) * 2 + Math.max(by - y, y - by - bh, 0);
        if (d < distance) {
          distance = d;
          best = b;
          fraction = Math.max(0, Math.min(1, (y - by) / (bh || 1)));
        }
      }
    }
    return best ? { blockId: best.id, fraction } : undefined;
  }
  stop() {
    this.interrupt();
    if (!this.host.classList.contains("pdf-block-reading")) return;
    const page = this.pageNode(this.viewer.currentPageNumber);
    const before = page?.getBoundingClientRect();
    this.host.classList.remove("pdf-block-reading");
    if (page && before) {
      const after = page.getBoundingClientRect();
      this.host.scrollLeft += after.left - before.left;
      this.host.scrollTop += after.top - before.top;
    }
  }
  private ensureBlockIndex() {
    const source = this.blocks();
    if (source === this.cachedBlocksSource) return;
    this.cachedBlocksSource = source;
    this.cachedReadable = source
      .filter((b) => !isPDFPageDecoration(b) && (b.image || b.text.trim()))
      .sort((a, b) => a.page - b.page);
    const byPage = new Map<number, PDFBlock[]>();
    for (const b of this.cachedReadable) {
      let list = byPage.get(b.page);
      if (!list) {
        list = [];
        byPage.set(b.page, list);
      }
      list.push(b);
    }
    this.cachedByPage = byPage;
    this.cachedPages = Array.from(byPage.keys());
  }
  private readableBlocks() {
    this.ensureBlockIndex();
    return this.cachedReadable;
  }
  private readableByPage() {
    this.ensureBlockIndex();
    return this.cachedByPage;
  }
  cancelMotion() {
    this.interrupt();
  }
  resizeViewport() {
    this.cancelMotion();
    if (this.host.classList.contains("pdf-block-reading")) this.updateInsets();
  }
  private updateInsets() {
    // Set on the pages element, where the variables are registered as not
    // inherited: on the scroll container every text span inherited them, and
    // the first focus recomputed the style of the whole document.
    const style = ((this.viewer.viewer as HTMLElement | null) ?? this.host)
      .style;
    style.setProperty("--reading-inset-x", `${this.host.clientWidth / 2}px`);
    style.setProperty("--reading-inset-y", `${this.host.clientHeight / 2}px`);
    this.host.classList.add("pdf-block-reading");
  }
  async focusBlock(id: string, layout: "source" | "parallel" = "source") {
    const block = this.readableBlocks().find((b) => b.id === id);
    if (!block || this.disposed) return false;
    this.interrupt();
    const operation = ++this.operation;
    this.moving = true;
    try {
      const page = await this.page(block.page);
      if (this.disposed || operation !== this.operation) return false;
      const node = this.pageNode(block.page);
      if (!node || !this.host.clientWidth || !this.host.clientHeight)
        return false;
      // PDF viewport dimensions are points; PDF.js displays them at 96 / 72 CSS pixels.
      // Read the current panel width after any asynchronous page load, on every click.
      const viewport = page.getViewport({ scale: 1 });
      const cssWidth = viewport.width * (96 / 72) * block.bounds.width;
      const cssHeight = viewport.height * (96 / 72) * block.bounds.height;
      const widthScale = (this.host.clientWidth - 32) / cssWidth;
      const heightScale = block.image
        ? (this.host.clientHeight - 32) / cssHeight
        : Infinity;
      const fitScale =
        Math.floor(Math.min(widthScale, heightScale) * 100) / 100;
      const maxScale = layout === "source" ? 1.5 : 2;
      const scale = Math.min(maxScale, Math.max(0.1, fitScale));
      const initialScale = this.viewer.currentScale;
      const fitsCurrentScale =
        cssWidth * initialScale <= this.host.clientWidth - 8 &&
        (!block.image ||
          cssHeight * initialScale <= this.host.clientHeight - 8);
      // Within 5% of the target zoom, keep the current scale: a PDF.js resize
      // re-renders every visible page, which flashes blur for no visible gain.
      const panOnly =
        initialScale > 0 &&
        Math.abs(scale - initialScale) <= initialScale * 0.05 + 1e-9 &&
        fitsCurrentScale;
      const target = panOnly ? initialScale : scale;
      const before = node.getBoundingClientRect(),
        view = this.host.getBoundingClientRect();
      const fromX =
        before.left -
        view.left +
        (block.bounds.x + block.bounds.width / 2) * before.width;
      const fromY = before.top - view.top + block.bounds.y * before.height;
      // Lay out the target zoom before the motion starts. PDF.js then renders
      // the sharper pages while the motion runs, and the motion scales the new
      // canvas down instead of blowing up the old one, so the text stays
      // crisp. Committing the zoom afterwards serialized the render behind the
      // motion and, with its drawing delay, kept the stretched canvas longer.
      if (Math.abs(target - initialScale) > 1e-9)
        this.viewer.updateScale({ scaleFactor: target / initialScale });
      this.updateInsets();
      this.onFocus(block.id);
      const element = this.viewer.viewer;
      if (!(element instanceof HTMLElement)) return false;
      const start = node.getBoundingClientRect(),
        elementRect = element.getBoundingClientRect();
      const width = this.host.clientWidth,
        height = this.host.clientHeight;
      // Viewport-relative, like `fromX`/`fromY`; the transform origin needs
      // the element's own box instead.
      const centerX =
        start.left -
        view.left +
        (block.bounds.x + block.bounds.width / 2) * start.width;
      const topY = start.top - view.top + block.bounds.y * start.height;
      // A move that keeps the zoom scrolls the real container, exactly like a
      // wheel scroll: no layer transform, so the pages never go blurry. Only
      // pages already rendered can be reached this way, which a pan is.
      if (panOnly) {
        const toY = Math.max(
          0,
          (height - block.bounds.height * start.height) / 2,
        );
        await animatePDFScroll(
          this.host,
          this.host.scrollLeft + centerX - width / 2,
          this.host.scrollTop + topY - toY,
          () => this.disposed || operation !== this.operation,
          () => {},
        );
        if (this.disposed || operation !== this.operation) return false;
        const anchor = this.anchor();
        if (anchor) this.events.readingAnchor?.(anchor);
        return true;
      }
      const originalTransform = element.style.transform;
      const originalOrigin = element.style.transformOrigin;
      const originalWillChange = element.style.willChange;
      const reduced = reducedMotion();
      // The layout is already at the target zoom; undo it with a CSS scale so
      // the first frame matches the old view, then grow it back to 1.
      const shrink = initialScale / target;
      const originX = centerX + view.left - elementRect.left,
        originY = topY + view.top - elementRect.top;
      let started: number | undefined;
      let ease = 0;
      let animationFrame = 0;
      let finishMotion!: () => void;
      const promise = new Promise<void>((resolve) => {
        finishMotion = resolve;
      });
      const settle = () => {
        this.settleFocus = undefined;
        cancelAnimationFrame(animationFrame);
        // Where the motion shows the block, including its final frame or the
        // frame input interrupted. Dropping the transform must leave the block
        // there: reading it again from the layout would jump.
        const shown = ease > 0 ? node.getBoundingClientRect() : undefined;
        element.style.transform = originalTransform;
        element.style.transformOrigin = originalOrigin;
        element.style.willChange = originalWillChange;
        // Intermediate frames only transform the finished pages.
        if (ease > 0) {
          const r = node.getBoundingClientRect();
          const offsetX = block.bounds.x + block.bounds.width / 2;
          // A panel resized mid-motion moved the pages under the frame the
          // motion drew; center from the fresh layout instead of following it.
          const resized =
            this.host.clientWidth !== width ||
            this.host.clientHeight !== height;
          if (resized) {
            this.host.scrollLeft +=
              r.left -
              view.left +
              offsetX * r.width -
              this.host.clientWidth / 2;
            this.host.scrollTop +=
              r.top -
              view.top +
              block.bounds.y * r.height -
              Math.max(
                0,
                (this.host.clientHeight - block.bounds.height * r.height) / 2,
              );
          } else {
            this.host.scrollLeft +=
              r.left +
              offsetX * r.width -
              (shown!.left + offsetX * shown!.width);
            this.host.scrollTop +=
              r.top +
              block.bounds.y * r.height -
              (shown!.top + block.bounds.y * shown!.height);
          }
        }
        finishMotion();
      };
      this.settleFocus = settle;
      element.style.transformOrigin = `${originX}px ${originY}px`;
      element.style.willChange = "transform";
      const frame = (now: number) => {
        started ??= now;
        const progress = reduced ? 1 : Math.min(1, (now - started) / 240);
        ease = 1 - (1 - progress) ** 3;
        const scale = shrink + (1 - shrink) * ease;
        // Follow the live panel size: the commit keeps the block where the
        // last frame shows it, so a resize mid-motion must already be in it.
        const targetX = this.host.clientWidth / 2;
        const targetY = Math.max(
          0,
          (this.host.clientHeight -
            block.bounds.height * start.height * scale) /
            2,
        );
        // The transform origin is the block's own point, so a translate moves
        // it verbatim: start on the old screen position, end centered.
        const x = fromX + (targetX - fromX) * ease;
        const y = fromY + (targetY - fromY) * ease;
        element.style.transform = `translate(${x - centerX}px, ${y - topY}px) scale(${scale})`;
        if (progress === 1) {
          settle();
          return;
        }
        animationFrame = requestAnimationFrame(frame);
      };
      animationFrame = requestAnimationFrame(frame);
      await promise;
      if (this.disposed || operation !== this.operation) return false;
      const anchor = this.anchor();
      if (anchor) this.events.readingAnchor?.(anchor);
      return true;
    } finally {
      if (operation === this.operation) {
        this.moving = false;
        this.onFocus(null);
        this.onSettled();
      }
    }
  }
  async follow(anchor: PDFReadingAnchor) {
    const block = this.blocks().find((b) => b.id === anchor.blockId);
    if (!block || isPDFPageDecoration(block)) return;
    this.interrupt();
    const operation = ++this.operation;
    const node = this.pageNode(block.page);
    if (!node) return;
    const r = node.getBoundingClientRect(),
      v = this.host.getBoundingClientRect();
    let left = this.host.scrollLeft;
    const x = r.left + block.bounds.x * r.width;
    if (x > v.right || x + block.bounds.width * r.width < v.left)
      left += x - v.left - 16;
    await this.moveTo(
      left,
      this.host.scrollTop +
        r.top -
        v.top +
        (block.bounds.y + anchor.fraction * block.bounds.height) * r.height -
        this.host.clientHeight * 0.5,
      operation,
    );
  }
  focusSentences(blockId: string, sources: string[], scroll = false) {
    return this.focusPassages(
      sources.length ? [{ blockId, sources }] : [],
      scroll,
    );
  }
  async focusPassages(passages: PDFPassage[], scroll = false) {
    if (this.disposed) return;
    this.focus = passages;
    this.paintFocus();
    const first = passages[0];
    if (!scroll || !first) return;
    const block = this.blocks().find((b) => b.id === first.blockId);
    if (!block) return;
    const node = this.pageNode(block.page);
    const top = node
      ? this.domSentenceBoxes(node, block, first.sources, first.sourceOffset)[0]
          ?.y
      : undefined;
    // An unrendered sentence can still scroll to its paragraph. It must never
    // use that paragraph's bounds as the visible sentence highlight.
    await this.follow({
      blockId: block.id,
      fraction: Math.max(
        0,
        Math.min(
          1,
          ((top ?? block.bounds.y) - block.bounds.y) /
            (block.bounds.height || 1),
        ),
      ),
    });
    if (!this.disposed && this.focus === passages) this.paintFocus();
  }
  sentenceRanges(passages: PDFPassage[]): Range[] {
    if (this.disposed) return [];
    return passages.flatMap((passage) => {
      const block = this.blocks().find((b) => b.id === passage.blockId);
      const node = block && this.pageNode(block.page);
      if (!block || !node) return [];
      return this.domSentenceRanges(
        node,
        block,
        passage.sources,
        passage.sourceOffset,
      ).flatMap((range) => {
        // A cross-node Range includes PDF.js <br> nodes, whose highlight can
        // extend to the text-layer edge. Restrict every fragment to one text run.
        const walker = document.createTreeWalker(
          node.querySelector(".textLayer")!,
          NodeFilter.SHOW_TEXT,
        );
        const fragments: Range[] = [];
        let text: Node | null;
        while ((text = walker.nextNode())) {
          if (!range.intersectsNode(text)) continue;
          const start = text === range.startContainer ? range.startOffset : 0;
          const end =
            text === range.endContainer
              ? range.endOffset
              : (text.textContent?.length ?? 0);
          if (end <= start) continue;
          const fragment = document.createRange();
          fragment.setStart(text, start);
          fragment.setEnd(text, end);
          fragments.push(fragment);
        }
        return fragments;
      });
    });
  }
  private clearLinkedRanges() {
    const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
    const highlight = registry?.get("neoread-linked-sentences");
    if (highlight) {
      for (const range of this.linkedRanges) highlight.delete(range);
      if (!highlight.size) registry!.delete("neoread-linked-sentences");
    }
    this.linkedRanges = [];
  }
  private paintFocus() {
    this.clearLinkedRanges();
    if (
      this.disposed ||
      typeof Highlight === "undefined" ||
      typeof CSS === "undefined" ||
      !CSS.highlights
    )
      return;
    for (const passage of this.focus) {
      const block = this.blocks().find((b) => b.id === passage.blockId);
      if (!block || !passage.sources.length) continue;
      const node = this.pageNode(block.page);
      if (!node) continue;
      this.linkedRanges.push(
        ...this.domSentenceRanges(
          node,
          block,
          passage.sources,
          passage.sourceOffset,
        ),
      );
    }
    if (!this.linkedRanges.length) return;
    const highlight =
      CSS.highlights.get("neoread-linked-sentences") ?? new Highlight();
    for (const range of this.linkedRanges) highlight.add(range);
    CSS.highlights.set("neoread-linked-sentences", highlight);
  }
  matchSentences(
    location: PDFLocation,
    translations: TranslationBlock[],
  ): PDFSentenceLink[] {
    const selection = location.rects ?? [],
      result: PDFSentenceLink[] = [];
    for (const block of this.blocks()) {
      if (isPDFPageDecoration(block)) continue;
      if (
        block.page !== location.page ||
        !selection.some((r) => overlap(r, block.bounds) > 0)
      )
        continue;
      const translation = translations.find(
        (t) =>
          t.status === "complete" &&
          t.sentences.length &&
          (t.blockId === block.id || t.group?.members.includes(block.id)),
      );
      if (!translation) continue;
      const local = translation.sentences.map(
        (s) =>
          s.parts?.find((p) => p.blockId === block.id)?.text ??
          (translation.group ? "" : sentenceAnchor(s)),
      );
      const node = this.pageNode(block.page);
      let prefix = "",
        reliable = !!node;
      const indexes: number[] = [];
      for (const [i, text] of local.entries()) {
        if (!text) continue;
        const boxes = node
          ? this.domSentenceBoxes(
              node,
              block,
              [text],
              prefix.replace(/[\s\u00ad]/g, "").length,
            )
          : [];
        prefix += text;
        if (!boxes.length) {
          reliable = false;
          break;
        }
        // Font boxes can bleed onto the next line or touch at a glyph edge.
        if (
          boxes.some((b) =>
            selection.some(
              (r) =>
                Math.min(b.y + b.height, r.y + r.height) - Math.max(b.y, r.y) >=
                  Math.min(b.height, r.height) / 2 &&
                Math.min(b.x + b.width, r.x + r.width) - Math.max(b.x, r.x) >
                  Math.min(b.width, r.width) * 0.01,
            ),
          )
        )
          indexes.push(i);
      }
      if (reliable) {
        if (indexes.length)
          result.push({
            blockId: translation.blockId,
            sentenceIndexes: indexes,
          });
      } else {
        const normalize = (text: string) =>
          text.toLowerCase().replace(/[\s\u00ad]/g, "");
        const needle = normalize(location.quote ?? "");
        const joined = local.map(normalize).join("");
        const start = needle ? joined.indexOf(needle) : -1;
        // Missing geometry must not associate the entire paragraph or a repeated phrase.
        if (start < 0 || joined.indexOf(needle, start + 1) >= 0) continue;
        let offset = 0;
        const matches = local.flatMap((text, i) => {
          if (!text) return [];
          const end = offset + normalize(text).length;
          const overlaps = offset < start + needle.length && end > start;
          offset = end;
          return overlaps ? [i] : [];
        });
        if (matches.length)
          result.push({
            blockId: translation.blockId,
            sentenceIndexes: matches,
          });
      }
    }
    return result;
  }
  private domSentenceBoxes(
    node: HTMLElement,
    block: PDFBlock,
    sources: string[],
    startOffset = 0,
  ): Box[] {
    const page = node.getBoundingClientRect();
    return this.domSentenceRanges(node, block, sources, startOffset).flatMap(
      (range) =>
        Array.from(range.getClientRects())
          .filter((r) => r.width && r.height)
          .map((r) => ({
            x: (r.left - page.left) / page.width,
            y: (r.top - page.top) / page.height,
            width: r.width / page.width,
            height: r.height / page.height,
          })),
    );
  }
  private domSentenceRanges(
    node: HTMLElement,
    block: PDFBlock,
    sources: string[],
    startOffset = 0,
  ): Range[] {
    const page = node.getBoundingClientRect();
    if (!page.width) return [];
    // Fold the micro sign to Greek mu and expand Latin ligatures only.
    // Applying NFKC to all text would also collapse distinct math letters.
    const normalizeGlyphs = (value: string) =>
      value.replace(/[\u00b5\ufb00-\ufb06]/g, (c) => c.normalize("NFKC"));
    const nodes: Array<{ node: Text; offset: number; group: number }> = [],
      chars: string[] = [];
    const walker = document.createTreeWalker(
      node.querySelector(".textLayer") ?? document.createElement("div"),
      NodeFilter.SHOW_TEXT,
    );
    let text: Node | null,
      group = 0;
    while ((text = walker.nextNode())) {
      const parent = text.parentElement,
        r = parent?.getBoundingClientRect();
      if (!r) {
        group++;
        continue;
      }
      const b = {
        x: (r.left - page.left) / page.width,
        y: (r.top - page.top) / page.height,
        width: r.width / page.width,
        height: r.height / page.height,
      };
      // Parser bounds can cut through a PDF.js line. Include one line of
      // vertical context; sentence text, not this box, determines the highlight.
      const region = {
        ...block.bounds,
        y: block.bounds.y - b.height,
        height: block.bounds.height + 2 * b.height,
      };
      if (overlap(b, region) / (b.width * b.height || 1) < 0.5) {
        group++;
        continue;
      }
      for (let i = 0; i < (text.textContent?.length ?? 0); i++) {
        const c = text.textContent![i];
        if (/[\s\u00ad]/.test(c)) continue;
        for (const char of normalizeGlyphs(c.toLowerCase())) {
          chars.push(char);
          nodes.push({ node: text as Text, offset: i, group });
        }
      }
    }
    const joined = chars.join(""),
      ranges: Range[] = [];
    const normalize = (value: string) =>
      normalizeGlyphs(value.toLowerCase().replace(/[\s\u00ad]/g, ""));
    for (const { start: i, end: cursor } of sentenceTextRanges(
      joined,
      normalize(block.text),
      sources.map(normalize),
      normalizeGlyphs(
        block.text
          .toLowerCase()
          .replace(/[\s\u00ad]/g, "")
          .slice(0, startOffset),
      ).length,
    )) {
      // PDF DOM order can interleave columns. Never let a Range bridge text
      // nodes that were excluded from this paragraph during matching.
      for (let start = i; start < cursor;) {
        let end = start + 1;
        while (end < cursor && nodes[end].group === nodes[start].group) end++;
        const a = nodes[start],
          z = nodes[end - 1];
        const range = document.createRange();
        range.setStart(a.node, a.offset);
        range.setEnd(z.node, z.offset + 1);
        ranges.push(range);
        start = end;
      }
    }
    return ranges;
  }
  repaint() {
    this.paintFocus();
  }
  destroy() {
    this.stop();
    this.disposed = true;
    this.clearLinkedRanges();
    cancelAnimationFrame(this.frame);
    this.host.removeEventListener("pointerdown", this.interrupt);
    this.host.removeEventListener("scroll", this.scrolled);
    this.host.removeEventListener("wheel", this.interrupt);
  }
}
