import { reducedMotion } from "../motion";
import {
  animatePDFScroll,
  blockFocusDuration,
  blockFocusProgress,
} from "./pdf-scroll";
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
  private indexedBlocks?: PDFBlock[];
  private blocksByPage = new Map<number, PDFBlock[]>();
  private blocksById = new Map<string, PDFBlock>();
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
  private async moveTo(
    left: number,
    top: number,
    operation: number,
    smooth = true,
  ) {
    this.moving = true;
    try {
      await animatePDFScroll(
        this.host,
        left,
        top,
        () => this.disposed || operation !== this.operation,
        () => {},
        smooth,
      );
    } finally {
      if (operation === this.operation) {
        this.moving = false;
        if (smooth) this.scrolled();
      }
    }
  }
  async goTo(
    page: number,
    point?: { x: number; y: number },
    loadedPage?: pdfjs.PDFPageProxy,
  ) {
    this.interrupt();
    const operation = ++this.operation;
    if (!(await this.preparePage(page, operation, loadedPage))) return false;
    const node = this.pageNode(page);
    if (!node || this.disposed || operation !== this.operation) return false;
    this.onFocus(null);
    const r = node.getBoundingClientRect(),
      v = this.host.getBoundingClientRect();
    await this.moveTo(
      this.host.scrollLeft + r.left - v.left + (point?.x ?? 0) * r.width,
      this.host.scrollTop + r.top - v.top + (point?.y ?? 0) * r.height - 24,
      operation,
    );
    return !this.disposed && operation === this.operation;
  }
  private pageNode(n: number) {
    return this.viewer.getPageView(n - 1)?.div as HTMLElement | undefined;
  }
  private async preparePage(
    n: number,
    operation: number,
    loadedPage?: pdfjs.PDFPageProxy,
  ) {
    const view = this.viewer.getPageView(n - 1);
    if (!view || this.disposed) return;
    if (view.pdfPage) return view.pdfPage;
    const page = loadedPage ?? (await this.page(n));
    if (this.disposed || operation !== this.operation) return;
    // Unloaded PDF.js views use the first page's dimensions as a placeholder.
    if (!view.pdfPage) view.setPdfPage(page);
    return page;
  }
  private scrolled = () => {
    if (!this.events.readingAnchor) return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (this.disposed || this.moving) return;
      const anchor = this.anchor();
      if (anchor) this.events.readingAnchor?.(anchor);
    });
  };
  anchor(): PDFReadingAnchor | undefined {
    this.indexBlocks();
    if (!this.blocksByPage.size) return;
    const viewport = this.host.getBoundingClientRect(),
      y = viewport.top + viewport.height * 0.5,
      x = viewport.left + viewport.width / 2;
    let best: PDFBlock | undefined,
      distance = Infinity,
      fraction = 0;
    const { views } = this.viewer._getVisiblePages() as {
      views: { id: number; view: { div: HTMLElement } }[];
    };
    // PDF.js orders visible pages by coverage. Keep the earlier page when
    // paragraph distances are tied, as with the parser's page order.
    for (const { id, view } of [...views].sort((a, b) => a.id - b.id)) {
      const blocks = this.blocksByPage.get(id);
      if (!blocks) continue;
      const r = view.div.getBoundingClientRect();
      if (r.bottom < viewport.top || r.top > viewport.bottom) continue;
      for (const b of blocks) {
        const bx = r.left + b.bounds.x * r.width,
          by = r.top + b.bounds.y * r.height,
          bw = b.bounds.width * r.width,
          bh = b.bounds.height * r.height;
        const d =
          Math.max(bx - x, x - bx - bw, 0) * 2 +
          Math.max(by - y, y - by - bh, 0);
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
  private indexBlocks() {
    const blocks = this.blocks();
    if (blocks === this.indexedBlocks) return;
    this.indexedBlocks = blocks;
    this.blocksByPage.clear();
    this.blocksById.clear();
    // Preserve the parser's reading order within each page.
    for (const block of blocks) {
      this.blocksById.set(block.id, block);
      if (isPDFPageDecoration(block) || !(block.image || block.text.trim()))
        continue;
      const page = this.blocksByPage.get(block.page) ?? [];
      page.push(block);
      this.blocksByPage.set(block.page, page);
    }
  }
  private blockById(id: string) {
    this.indexBlocks();
    return this.blocksById.get(id);
  }
  cancelMotion() {
    this.interrupt();
  }
  resizeViewport() {
    this.cancelMotion();
    if (this.host.classList.contains("pdf-block-reading")) this.updateInsets();
  }
  private updateInsets() {
    this.host.style.setProperty(
      "--reading-inset-x",
      `${this.host.clientWidth / 2}px`,
    );
    this.host.style.setProperty(
      "--reading-inset-y",
      `${this.host.clientHeight / 2}px`,
    );
    this.host.classList.add("pdf-block-reading");
  }
  async focusBlock(id: string, layout: "source" | "parallel" = "source") {
    const block = this.blockById(id);
    if (
      !block ||
      isPDFPageDecoration(block) ||
      !(block.image || block.text.trim()) ||
      this.disposed
    )
      return false;
    this.interrupt();
    const operation = ++this.operation;
    this.moving = true;
    try {
      const page = await this.preparePage(block.page, operation);
      if (!page || this.disposed || operation !== this.operation) return false;
      const node = this.pageNode(block.page);
      if (!node || !this.host.clientWidth || !this.host.clientHeight)
        return false;
      // PDF viewport dimensions are points; PDF.js displays them at 96 / 72 CSS pixels.
      // Read the current panel width after any asynchronous page load, on every click.
      const viewport = page.getViewport({ scale: 1 });
      const widthScale =
        (this.host.clientWidth - 32) /
        (viewport.width * (96 / 72) * block.bounds.width);
      const heightScale = block.image
        ? (this.host.clientHeight - 32) /
          (viewport.height * (96 / 72) * block.bounds.height)
        : Infinity;
      const fitScale =
        Math.floor(Math.min(widthScale, heightScale) * 100) / 100;
      const maxScale = layout === "source" ? 1.5 : 2;
      const scale = Math.min(maxScale, Math.max(0.1, fitScale));
      const initialScale = this.viewer.currentScale;
      const initial = node.getBoundingClientRect(),
        view = this.host.getBoundingClientRect();
      const fromX =
        initial.left -
        view.left +
        (block.bounds.x + block.bounds.width / 2) * initial.width;
      const fromY = initial.top - view.top + block.bounds.y * initial.height;
      this.onFocus(block.id);
      const element = this.viewer.viewer;
      if (!(element instanceof HTMLElement)) return false;
      const elementRect = element.getBoundingClientRect();
      const width = this.host.clientWidth,
        height = this.host.clientHeight;
      const originalTransform = element.style.transform;
      const originalOrigin = element.style.transformOrigin;
      const originalWillChange = element.style.willChange;
      const reduced = reducedMotion();
      const paired = layout === "parallel";
      const duration = paired ? blockFocusDuration : 240;
      let started: number | undefined;
      let ease = 0;
      let animationFrame = 0;
      await new Promise<void>((resolve) => {
        const settle = () => {
          this.settleFocus = undefined;
          cancelAnimationFrame(animationFrame);
          element.style.transform = originalTransform;
          element.style.transformOrigin = originalOrigin;
          element.style.willChange = originalWillChange;
          // Commit geometry once, including when input interrupts the motion.
          // Intermediate frames only transform the completed PDF canvas.
          if (ease > 0) {
            this.updateInsets();
            const zoom =
              Math.round((initialScale + (scale - initialScale) * ease) * 100) /
              100;
            const zoomed = Math.abs(this.viewer.currentScale - zoom) > 0.0001;
            if (zoomed)
              this.viewer.updateScale({
                scaleFactor: zoom / this.viewer.currentScale,
                drawingDelay: 300,
              });
            const r = node.getBoundingClientRect(),
              v = this.host.getBoundingClientRect();
            const targetY = Math.max(
              0,
              (this.host.clientHeight - block.bounds.height * r.height) / 2,
            );
            this.host.scrollLeft +=
              r.left -
              v.left +
              (block.bounds.x + block.bounds.width / 2) * r.width -
              (fromX + (this.host.clientWidth / 2 - fromX) * ease);
            this.host.scrollTop +=
              r.top -
              v.top +
              block.bounds.y * r.height -
              (fromY + (targetY - fromY) * ease);
            if (zoomed) this.viewer.refresh();
          }
          resolve();
        };
        this.settleFocus = settle;
        element.style.transformOrigin = `${initial.left + (block.bounds.x + block.bounds.width / 2) * initial.width - elementRect.left}px ${initial.top + block.bounds.y * initial.height - elementRect.top}px`;
        element.style.willChange = "transform";
        const frame = (now: number) => {
          started ??= now;
          const progress = reduced ? 1 : Math.min(1, (now - started) / duration);
          ease = paired ? blockFocusProgress(progress) : 1 - (1 - progress) ** 3;
          if (progress === 1) {
            settle();
            return;
          }
          const zoom = initialScale + (scale - initialScale) * ease;
          const targetY = Math.max(
            0,
            (height -
              (block.bounds.height * initial.height * zoom) / initialScale) /
              2,
          );
          element.style.transform = `translate(${(width / 2 - fromX) * ease}px, ${(targetY - fromY) * ease}px) scale(${zoom / initialScale})`;
          animationFrame = requestAnimationFrame(frame);
        };
        animationFrame = requestAnimationFrame(frame);
      });
      if (this.disposed || operation !== this.operation) return false;
      const anchor = this.anchor();
      if (anchor) this.events.readingAnchor?.(anchor);
      return true;
    } finally {
      if (operation === this.operation) {
        this.moving = false;
        this.onFocus(null);
      }
    }
  }
  async follow(anchor: PDFReadingAnchor, smooth = false) {
    const block = this.blockById(anchor.blockId);
    if (!block || isPDFPageDecoration(block)) return;
    this.interrupt();
    const operation = ++this.operation;
    if (
      !this.viewer.getPageView(block.page - 1)?.pdfPage &&
      !(await this.preparePage(block.page, operation))
    )
      return;
    if (this.disposed || operation !== this.operation) return;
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
      smooth,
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
    await this.follow(
      {
        blockId: block.id,
        fraction: Math.max(
          0,
          Math.min(
            1,
            ((top ?? block.bounds.y) - block.bounds.y) /
              (block.bounds.height || 1),
          ),
        ),
      },
      true,
    );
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
  async matchSentences(
    location: PDFLocation,
    translations: TranslationBlock[],
  ): Promise<PDFSentenceLink[]> {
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
        (t) => t.blockId === block.id && t.status === "complete",
      );
      if (!translation) continue;
      const node = this.pageNode(block.page);
      let prefix = "",
        reliable = !!node;
      const indexes: number[] = [];
      for (const [i, sentence] of translation.sentences.entries()) {
        const boxes = node
          ? this.domSentenceBoxes(
              node,
              block,
              [sentenceAnchor(sentence)],
              prefix.replace(/[\s\u00ad]/g, "").length,
            )
          : [];
        prefix += sentenceAnchor(sentence);
        if (!boxes.length) {
          reliable = false;
          break;
        }
        if (boxes.some((b) => selection.some((r) => overlap(b, r) > 0)))
          indexes.push(i);
      }
      if (reliable && indexes.length) {
        result.push({ blockId: block.id, sentenceIndexes: indexes });
      } else {
        const normalize = (text: string) =>
          text.toLowerCase().replace(/[\s\u00ad]/g, "");
        const needle = normalize(location.quote ?? "");
        const joined = translation.sentences
          .map((s) => normalize(sentenceAnchor(s)))
          .join("");
        const start = needle ? joined.indexOf(needle) : -1;
        // Missing geometry must not associate the entire paragraph or a repeated phrase.
        if (start < 0 || joined.indexOf(needle, start + 1) >= 0) continue;
        let offset = 0;
        const matches = translation.sentences.flatMap((sentence, i) => {
          const end = offset + normalize(sentenceAnchor(sentence)).length;
          const overlaps = offset < start + needle.length && end > start;
          offset = end;
          return overlaps ? [i] : [];
        });
        if (matches.length)
          result.push({ blockId: block.id, sentenceIndexes: matches });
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
    // Expand Latin ligatures only; keep mathematical letters distinct.
    const expandLigatures = (value: string) =>
      value.replace(/[\ufb00-\ufb06]/g, (c) => c.normalize("NFKC"));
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
        for (const char of expandLigatures(c.toLowerCase())) {
          chars.push(char);
          nodes.push({ node: text as Text, offset: i, group });
        }
      }
    }
    const joined = chars.join(""),
      ranges: Range[] = [];
    const normalize = (value: string) =>
      expandLigatures(value.toLowerCase().replace(/[\s\u00ad]/g, ""));
    for (const { start: i, end: cursor } of sentenceTextRanges(
      joined,
      normalize(block.text),
      sources.map(normalize),
      expandLigatures(
        block.text.toLowerCase().replace(/[\s\u00ad]/g, "").slice(0, startOffset),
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
