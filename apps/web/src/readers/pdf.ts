import { searchExcerpt } from "./search-excerpt";
import { reportDiagnostic } from "../diagnostics";
import { PDFResizeObserver } from "./pdf-resize";
import { readPDFOutline } from "./pdf-outline";
import { PDFFigureLinks } from "./pdf-figure-links";
import { selectionContext } from "./selection-context";
import { selectionAnchor, isSelectionToolbar } from "./selection-anchor";
import { pdfQuotePoint } from "./pdf-reference-location";
import { PDFBlockOverlay, referenceBlock } from "./pdf-blocks";
import { PDFReadingNavigation } from "./pdf-navigation";
import { PDFViewport } from "./pdf-viewport";
import { PDFZoomPreview } from "./pdf-zoom-preview";
import { reducedMotion } from "../motion";
import { PDFLocationHighlight } from "./pdf-location-highlight";
import { PDFAnnotationLayer } from "./pdf-annotations";
import { PDFLinkPreview } from "./pdf-link-preview";
import { PDFOCRText } from "./pdf-ocr-text";
import { PDFTextLayerScale } from "./pdf-text-scale";
import * as pdfjs from "pdfjs-dist";
import {
  EventBus,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/web/pdf_viewer.mjs";
import workerURL from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import type {
  Annotation,
  PDFBlock,
  Document,
  DocumentLocation,
  PDFLocation,
  ReaderAdapter,
  ReaderEvents,
  ReaderSelection,
  ReaderTheme,
  SearchResult,
  TOCItem,
} from "@neoread/core";
import { publicationURL } from "@neoread/api";
import { zoomCommand } from "@neoread/core";
import { selectSentence } from "./sentence-selection";
import { installPDFExternalLinks } from "./pdf-external-links";
import { resolvePDFCitation } from "./pdf-citations";
import { pdfObjectColors } from "./pdf-dark-mode";
import { PDFPaperProbe } from "./pdf-paper";
import { defaultTheme, installPDFMathFontText } from "@neoread/core";
import { pdfCanvasDocument } from "../pdf-canvas-options";
import { t } from "../i18n";
import { installOverlayScrollbar } from "../overlay-scrollbar";
pdfjs.GlobalWorkerOptions.workerSrc = workerURL;
/** Milliseconds without zoom input before the pages take the previewed scale. */
const zoomSettle = 200;
/** Scale ratio of one wheel notch or one key press. */
const zoomStep = 1.1;
/** Milliseconds a whole zoom step eases over instead of cutting to its size. */
const zoomGlide = 80;

/**
 * Selection rects clipped to their text-layer span. PDF.js sizes each span to
 * the PDF font's em box, while text rects use the taller content area of the
 * fallback font (1.15-1.4 em), which made highlights overflow the glyphs.
 */
function textLayerRects(range: Range, page: Element) {
  const spans = Array.from(
    page.querySelectorAll(".textLayer span:not(.markedContent)"),
  )
    .filter((span) => range.intersectsNode(span))
    .map((span) => span.getBoundingClientRect());
  return Array.from(range.getClientRects()).map((r) => {
    let box: DOMRect | undefined,
      best = 0;
    for (const span of spans) {
      const overlap =
        Math.max(
          0,
          Math.min(r.right, span.right) - Math.max(r.left, span.left),
        ) *
        Math.max(
          0,
          Math.min(r.bottom, span.bottom) - Math.max(r.top, span.top),
        );
      if (overlap > best) [box, best] = [span, overlap];
    }
    if (!box) return r;
    const left = Math.max(r.left, box.left),
      top = Math.max(r.top, box.top);
    return new DOMRect(
      left,
      top,
      Math.min(r.right, box.right) - left,
      Math.min(r.bottom, box.bottom) - top,
    );
  });
}

export class PDFReaderAdapter implements ReaderAdapter {
  private pdf?: pdfjs.PDFDocumentProxy;
  private task?: pdfjs.PDFDocumentLoadingTask;
  private viewer: PDFViewer;
  private bus = new EventBus();
  private links: PDFLinkService;
  private location: PDFLocation = { type: "pdf", page: 1 };
  private selection: ReaderSelection | null = null;
  private annotationLayer: PDFAnnotationLayer;
  private locationHighlight: PDFLocationHighlight;
  private linkPreview: PDFLinkPreview;
  private removeExternalLinks: () => void;
  private removeScrollbar: () => void;
  private texts = new Map<number, string>();
  private resize: PDFResizeObserver;
  private viewportFrame = 0;
  private viewport: PDFViewport;
  private resizingViewport = false;
  private fitWidth = true;
  private pendingFit = false;
  private sourceZoom?: {
    width: number;
    scale: number;
    fitWidth: boolean;
    position: ReturnType<PDFViewport["position"]>;
  };
  private appliedZoom?: ReaderTheme["zoom"];
  private zoomPreview: PDFZoomPreview;
  /** The scale a zoom gesture heads to, before PDF.js rounds it. */
  private zoomTarget?: number;
  /** The scale the pages took when the last gesture settled. */
  private zoomCommitted?: number;
  private zoomPoint = { x: 0, y: 0 };
  private zoomSettling?: ReturnType<typeof setTimeout>;
  /** Whether Control or Command is physically held; a pinch only claims so. */
  private modifierDown = false;
  private zoomWheelAt = 0;
  private disposed = false;
  private renderErrorReported = false;
  private navigationRequest = 0;
  private blocks: PDFBlockOverlay;
  private blockData: PDFBlock[] = [];
  private selecting = false;
  private navigation: PDFReadingNavigation;
  private pointer?: { x: number; y: number };
  private theme: ReaderTheme = defaultTheme;
  private textScale: PDFTextLayerScale;
  private figureLinks: PDFFigureLinks;
  private ocrText: PDFOCRText;
  private paper = new PDFPaperProbe(() => this.theme.mode === "dark");
  constructor(
    private container: HTMLElement,
    private events: ReaderEvents,
  ) {
    container.classList.add("pdf-container");
    this.removeExternalLinks = installPDFExternalLinks(container);
    this.removeScrollbar = installOverlayScrollbar(container);
    this.figureLinks = new PDFFigureLinks(
      container,
      () => this.blockData,
      (block) => {
        this.linkPreview.hide();
        this.events.internalLink?.(this.getLocation());
        if (this.events.blockFocus) this.events.blockFocus(block);
        else void this.focusBlock(block.id, "source");
      },
    );
    this.locationHighlight = new PDFLocationHighlight(container);
    this.annotationLayer = new PDFAnnotationLayer(
      container,
      (target) => this.events.annotation?.(target),
      (target) => this.events.annotationHover?.(target),
    );
    this.linkPreview = new PDFLinkPreview(
      container,
      () => this.pdf,
      (preview) => this.events.linkPreview?.(preview),
      () => this.events.internalLink?.(this.getLocation()),
      () => this.theme,
    );
    this.blocks = new PDFBlockOverlay(
      container,
      (block, action) => this.events.blockAction?.(block, action),
      (block) => this.events.blockHover?.(block),
      (block) => {
        if (this.events.blockFocus) this.events.blockFocus(block);
        else void this.focusBlock(block.id, "source");
        return true;
      },
    );
    const viewer = document.createElement("div");
    viewer.className = "pdfViewer";
    // Let even the last page's column end reach the viewport midpoint.
    viewer.style.paddingBottom = `${container.clientHeight / 2}px`;
    container.append(viewer);
    this.links = new PDFLinkService({
      eventBus: this.bus,
      externalLinkTarget: 2,
    });
    this.viewer = new PDFViewer({
      container: container as HTMLDivElement,
      viewer,
      eventBus: this.bus,
      linkService: this.links,
      textLayerMode: 1,
      pageColors: pdfObjectColors(this.theme) ?? undefined,
      annotationMode: pdfjs.AnnotationMode.ENABLE,
      removePageBorders: true,
      // Cap each PDF canvas so large zoom levels cannot allocate dozens of
      // megapixel textures. PDF.js keeps detail rendering for the visible area.
      maxCanvasPixels: 4 * 1024 * 1024,
      maxCanvasDim: 4096,
      imagesRightClickMinSize: -1,
    });
    this.links.setViewer(this.viewer);
    this.viewport = new PDFViewport(container, this.viewer);
    this.zoomPreview = new PDFZoomPreview(container, viewer);
    this.ocrText = new PDFOCRText(container, (page) => {
      const dims = this.viewer.getPageView(page - 1)?.viewport?.rawDims as
        { pageWidth: number; pageHeight: number } | undefined;
      return dims && { width: dims.pageWidth, height: dims.pageHeight };
    });
    this.textScale = new PDFTextLayerScale(
      container,
      () => this.viewer.currentScale,
    );
    this.bus.on("scalechanging", () => {
      if (this.disposed) return;
      this.announceZoom();
      this.textScale.update();
      if (!this.resizingViewport) this.viewport.scaleChanged();
    });
    this.bus.on("pagesinit", () => {
      // PDFViewer resets lang during setup. Explicitly mark it unknown before
      // text rendering to match PDF.js's measurement canvas and stop inheriting
      // the app's zh-CN font choice. PDF metadata may supply the language later.
      viewer.lang = "";
    });
    this.navigation = new PDFReadingNavigation(
      container,
      this.viewer,
      (n) => this.pdf!.getPage(n),
      () => this.blockData,
      this.events,
      (blockId) => this.blocks.setFocusBlock(blockId),
      // A navigation scrolls every frame, so its per-frame scroll handler skips
      // the viewport capture; take it once when the motion settles.
      () => this.viewport.remember(),
    );
    this.bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      this.location = { type: "pdf", page: pageNumber };
      this.events.location(
        this.location,
        pageNumber / (this.pdf?.numPages || 1),
      );
    });
    // The loading spinner is only for pages with no completed frame. A page's
    // first render can show a partly drawn canvas, so a canvas element alone
    // does not count; redraws keep the previous frame on screen until done.
    const markPainted = ({ source }: { source?: { div?: HTMLElement } }) => {
      const div = source?.div;
      div?.toggleAttribute(
        "data-painted",
        !!div.querySelector(":scope > .canvasWrapper > canvas"),
      );
    };
    this.bus.on("pagerender", markPainted);
    this.bus.on(
      "pagerendered",
      (event: {
        cssTransform?: boolean;
        error?: unknown;
        isDetailView?: boolean;
        source?: { div?: HTMLElement };
      }) => {
        markPainted(event);
        if (event?.error && !this.renderErrorReported) {
          this.renderErrorReported = true;
          reportDiagnostic({
            level: "error",
            event: "pdf.render.failed",
            detail: `pipeline=${pdfObjectColors(this.theme) ? "object-colors" : "original"}; layer=${event.isDetailView ? "detail" : "page"}`,
          });
        }
        // A detail canvas sharpens part of a page already laid out; overlays
        // are positioned relative to the page and need no repaint.
        if (event?.isDetailView) return;
        // A CSS-only rescale (zoom steps) redraws nothing: keep the sample.
        if (event.source?.div && !event.error && !event.cssTransform)
          this.paper.sample(event.source.div);
        this.paintHighlights();
        this.locationHighlight.paint();
        this.navigation.repaint();
        this.blocks.repaint();
      },
    );
    this.bus.on("textlayerrendered", (event?: { pageNumber?: number }) => {
      const page = event?.pageNumber;
      const div = page
        ? (this.viewer.getPageView(page - 1)?.div as HTMLElement | undefined)
        : undefined;
      const layer = div?.querySelector<HTMLElement>(":scope > .textLayer");
      if (layer) this.textScale.pin(layer);
      // Scan lines join the text layer before anything searches its text.
      if (page) this.ocrText.paint(page);
      this.navigation.repaint();
      this.figureLinks.repaint(event?.pageNumber);
      this.locationHighlight.paint();
    });
    document.addEventListener("mouseup", this.onMouseUp);
    document.addEventListener("pointerdown", this.onPointerDown);
    document.addEventListener("selectionchange", this.onSelectionChange);
    document.addEventListener("keydown", this.onKeyDown);
    document.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    container.addEventListener("wheel", this.onWheel, { passive: false });
    container.addEventListener("scroll", this.onScroll, {
      passive: true,
    });
    this.resize = new PDFResizeObserver(
      container,
      () => {
        if (
          this.disposed ||
          !this.pdf ||
          container.closest("[inert], [data-background]")
        )
          return;
        viewer.style.paddingBottom = `${container.clientHeight / 2}px`;
        // Previewed pages overflow as the laid-out ones will, and a scrollbar
        // they bring changes the view's height alone. That is no panel
        // resize: the gesture stays a preview and takes the size as it settles.
        if (
          this.zoomPreview.active &&
          this.viewport.width === container.clientWidth
        )
          return;
        // A manual zoom is saved as the document's own before the panel
        // rescales it.
        this.settleZoom();
        this.fitRevealedPane();
        this.resizingViewport = true;
        let result;
        try {
          result = this.viewport.resize(
            this.fitWidth,
            () => this.navigation.resizeViewport(),
            this.navigation.isNavigating,
          );
        } finally {
          this.resizingViewport = false;
        }
        if (!result) return;
        this.clearSelection();
        this.zoomTarget = undefined;
        if (
          !this.fitWidth &&
          (result.scaleChanged || result.widthRatio !== 1)
        ) {
          this.appliedZoom = result.scale;
          this.events.zoom?.(result.scale, "layout", result.widthRatio);
        }
      },
      () => this.viewport.cancelAnimation(),
    );
  }
  preferTheme(theme: ReaderTheme) {
    this.theme = theme;
    this.viewer.pageColors = pdfObjectColors(theme);
    this.container.dataset.theme = theme.mode;
    this.container.dataset.darkContrast = theme.pdfDarkContrast ?? "soft";
  }
  async open(doc: Document) {
    this.task = pdfjs.getDocument(
      pdfCanvasDocument({
        url: publicationURL(doc.id, "original.pdf"),
        // Fetch via HTTP Range requests on demand rather than downloading
        // multi-megabyte PDFs up front before the first page can render.
        disableStream: true,
        disableAutoFetch: true,
        rangeChunkSize: 262144,
        // Glyph names identify renumbered math-font codes; processor text
        // uses the same option, so both restore identical text.
        fontExtraProperties: true,
      }),
    );
    this.pdf = await this.task.promise;
    if (this.disposed) return;
    // Restores math-font text in the text layer before any page renders.
    installPDFMathFontText(await this.pdf.getPage(1));
    if (this.disposed) return;
    const initialized = new Promise<void>((resolve) => {
      const ready = () => {
        this.bus.off("pagesinit", ready);
        resolve();
      };
      this.bus.on("pagesinit", ready);
    });
    this.viewer.setDocument(this.pdf);
    this.links.setDocument(this.pdf);
    await initialized;
    if (this.disposed) return;
    if (this.container.clientWidth)
      this.viewer.currentScaleValue = "page-width";
    if (doc.progress?.type === "pdf") await this.goTo(doc.progress);
    else this.events.location(this.location, 1 / this.pdf.numPages);
  }
  async getTOC(): Promise<TOCItem[]> {
    return this.pdf ? readPDFOutline(this.pdf) : [];
  }
  getPageCount() {
    return this.pdf?.numPages ?? 0;
  }
  getLocation(): PDFLocation {
    const viewport = this.container.getBoundingClientRect();
    let page = this.location.page;
    const node = this.viewer.getPageView(page - 1)?.div as HTMLElement | undefined;
    let bounds = node?.getBoundingClientRect();
    // A completed outline jump can still name the previous page after the
    // viewport has moved. Save the page under the top edge for link history.
    if (bounds && (bounds.bottom <= viewport.top || bounds.top > viewport.top)) {
      const visible = this.container.ownerDocument
        .elementFromPoint(viewport.left + viewport.width / 2, viewport.top + 1)
        ?.closest<HTMLElement>(".page[data-page-number]");
      if (visible && this.container.contains(visible)) {
        page = Number(visible.dataset.pageNumber);
        bounds = visible.getBoundingClientRect();
      }
    }
    if (!bounds?.height || !bounds.width) return { type: "pdf", page };
    return {
      type: "pdf",
      page,
      x: Math.max(0, Math.min(1, (viewport.left - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (viewport.top - bounds.top) / bounds.height)),
    };
  }
  isNear(
    location: DocumentLocation,
    target: "viewport" | "point" = "viewport",
  ) {
    if (location.type !== "pdf") return false;
    const page = this.viewer.getPageView(location.page - 1)?.div as
      HTMLElement | undefined;
    const bounds = page?.getBoundingClientRect();
    if (!bounds?.height) return false;
    const view = this.container.getBoundingClientRect();
    const top = bounds.top + (location.y ?? 0) * bounds.height;
    if (target === "point") {
      if (top < view.top || top > view.bottom) return false;
      if (location.x === undefined) return true;
      const x = bounds.left + location.x * bounds.width;
      return x >= view.left && x <= view.right;
    }
    const overlap =
      Math.min(view.bottom, top + view.height) - Math.max(view.top, top);
    return overlap > view.height / 2;
  }
  goTo(location: DocumentLocation) {
    return this.navigate(location, false);
  }
  jumpToAnnotation(location: DocumentLocation) {
    return this.navigate(location, true);
  }
  private async navigate(location: DocumentLocation, jump: boolean) {
    this.viewport.cancelAnimation();
    this.settleZoom();
    if (location.type !== "pdf" || !this.pdf) return;
    this.locationHighlight.clear();
    const request = ++this.navigationRequest;
    this.clearSelection();
    const page = Math.max(1, Math.min(this.pdf.numPages, location.page));
    const pdfPage = await this.pdf.getPage(page);
    if (this.disposed || request !== this.navigationRequest) return;
    const viewport = pdfPage.getViewport({ scale: 1 });
    // An annotation's union of rects, like Zotero's bounding rect.
    const rects = location.rects?.length ? location.rects : undefined;
    let point = rects
      ? {
          x: Math.min(...rects.map((r) => r.x)),
          y: Math.min(...rects.map((r) => r.y)),
          right: Math.max(...rects.map((r) => r.x + r.width)),
        }
      : location.x !== undefined || location.y !== undefined
        ? { x: location.x ?? 0, y: location.y ?? 0 }
        : undefined;
    if (!point && location.quote) {
      const content = await pdfPage.getTextContent();
      point = pdfQuotePoint(
        content.items.filter((item) => "str" in item),
        location.quote,
        viewport,
      );
    }
    if (this.disposed || request !== this.navigationRequest) return;
    const completed = jump
      ? this.navigation.jumpTo(page, point ?? { x: 0, y: 0 })
      : await this.navigation.goTo(page, point);
    if (!completed || this.disposed || request !== this.navigationRequest)
      return;
    this.location = { ...location, page };
    this.events.location(this.location, page / this.pdf.numPages);
  }
  async next() {
    await this.goTo({ type: "pdf", page: this.location.page + 1 });
  }
  async previous() {
    await this.goTo({ type: "pdf", page: this.location.page - 1 });
  }
  private async pageText(page: number) {
    if (!this.texts.has(page) && this.pdf) {
      const p = await this.pdf.getPage(page);
      const content = await p.getTextContent();
      this.texts.set(
        page,
        content.items.map((item) => ("str" in item ? item.str : "")).join(" "),
      );
    }
    return this.texts.get(page) || "";
  }
  async search(query: string): Promise<SearchResult[]> {
    const results: SearchResult[] = [];
    if (!query.trim() || !this.pdf) return results;
    const needle = query.trim().toLocaleLowerCase();
    // OCR is not part of PDF.js's text layer. Its stored page coordinates
    // remain valid even while that page is outside the rendered viewport.
    const scanHits = new Map<number, SearchResult>();
    for (const block of this.blockData) {
      if (!block.ocr || scanHits.has(block.page)) continue;
      const at = block.text.toLocaleLowerCase().indexOf(needle);
      if (at < 0) continue;
      scanHits.set(block.page, {
        id: `${block.page}`,
        blockId: block.id,
        excerpt: searchExcerpt(block.text, at, at + query.trim().length),
        location: {
          type: "pdf",
          page: block.page,
          quote: query.trim(),
          rects: [block.bounds],
        },
      });
    }
    for (let page = 1; page <= this.pdf.numPages && !this.disposed; page++) {
      const scan = scanHits.get(page);
      if (scan) {
        results.push(scan);
        if (results.length >= 100) break;
        continue;
      }
      const text = await this.pageText(page);
      const index = text.toLocaleLowerCase().indexOf(needle);
      if (index >= 0)
        results.push({
          id: `${page}`,
          excerpt: searchExcerpt(text, index, index + query.trim().length),
          location: {
            type: "pdf",
            page,
            quote: query.trim(),
            quoteContext: { text, start: index },
          },
        });
      if (results.length >= 100) break;
    }
    return results;
  }
  private clearState = () => {
    if (!this.selection) return;
    this.selection = null;
    this.events.selection(null);
  };
  clearSelection = () => {
    this.events.annotation?.(null);
    this.annotationLayer.clear();
    const sel = window.getSelection();
    if (sel?.anchorNode && this.container.contains(sel.anchorNode))
      sel.removeAllRanges();
    this.clearState();
  };
  private onScroll = () => {
    cancelAnimationFrame(this.viewportFrame);
    // A focus or navigation motion moves the view every frame; dropping the
    // selection and hit-testing the viewport on each of those frames made the
    // motion stutter, and both are stale once it settles.
    if (this.navigation.isNavigating) return;
    this.clearSelection();
    this.viewportFrame = requestAnimationFrame(() => this.viewport.remember());
  };
  private onPointerDown = (event: PointerEvent) => {
    this.viewport.cancelAnimation();
    this.settleZoom();
    if (isSelectionToolbar(event.target)) return;
    this.locationHighlight.clear();
    this.events.annotation?.(null);
    this.pointer = undefined;
    this.selecting =
      event.target instanceof Node && this.container.contains(event.target);
    if (this.selecting) this.clearState();
    else this.clearSelection();
  };
  private onKeyUp = (event: KeyboardEvent) => {
    this.modifierDown = event.ctrlKey || event.metaKey;
  };
  private onBlur = () => {
    this.modifierDown = false;
  };
  private onKeyDown = (event: KeyboardEvent) => {
    this.modifierDown = event.ctrlKey || event.metaKey;
    this.selecting = false;
    this.pointer = undefined;
    if (event.key === "Escape") this.clearSelection();
    const command = zoomCommand(event);
    if (!command || event.defaultPrevented || !this.canZoom(event.target))
      return;
    event.preventDefault();
    this.viewport.cancelAnimation();
    this.navigation.cancelMotion();
    if (command === "width") {
      this.navigation.stop();
      this.clearSelection();
      this.fitWidth = true;
      this.appliedZoom = "width";
      this.zoomTarget = undefined;
      this.settleZoom(false);
      this.viewer.currentScaleValue = "page-width";
      this.viewport.reset();
      this.events.zoom?.("width");
      return;
    }
    const view = this.container.getBoundingClientRect();
    this.zoomTo(
      this.zoomBase() * (command === "in" ? zoomStep : 1 / zoomStep),
      view.left + view.width / 2,
      view.top + view.height / 2,
      true,
    );
  };
  private canZoom(target: EventTarget | null) {
    if (
      !this.pdf ||
      this.disposed ||
      !this.container.isConnected ||
      this.container.closest("[inert], [data-background]")
    )
      return false;
    if (
      document.querySelector(
        '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
      )
    )
      return false;
    return !(
      target instanceof Element &&
      target.closest(
        'input, textarea, select, .translation-document, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"], [role="alertdialog"]',
      )
    );
  }
  /** The scale the next zoom step starts from. */
  private zoomBase() {
    // A focus or a layout change can rescale the pages between gestures. Keep
    // the fraction PDF.js rounded away only while they still have our scale.
    if (
      !this.zoomPreview.active &&
      this.viewer.currentScale !== this.zoomCommitted
    )
      this.zoomTarget = undefined;
    return this.zoomTarget ?? this.viewer.currentScale;
  }
  /**
   * Shows the pages at `scale` around the client point (`x`, `y`) right away,
   * as a transform of what is painted; `settleZoom` lays them out once the
   * gesture rests. Whole steps glide to their size instead of cutting.
   */
  private zoomTo(scale: number, x: number, y: number, glide: boolean) {
    const target = Math.min(5, Math.max(0.25, scale));
    if (!Number.isFinite(target)) return;
    let page: HTMLElement | undefined;
    if (!this.zoomPreview.active) {
      this.announceZoom();
      this.navigation.stop();
      this.clearSelection();
      this.fitWidth = false;
      // The reading position moves with every step and re-renders the app
      // around the reader; it is reported where the gesture settles.
      this.navigation.holdAnchor(true);
      page = this.pageAt(x, y);
    }
    this.zoomTarget = target;
    this.zoomPoint = { x, y };
    // PDF.js lays pages out at whole percents; preview the scale it will take.
    this.zoomPreview.show(
      Math.round(target * 100) / 100 / this.viewer.currentScale,
      x,
      y,
      glide && !reducedMotion() ? zoomGlide : 0,
      page,
    );
    clearTimeout(this.zoomSettling);
    this.zoomSettling = setTimeout(this.settleZoom, zoomSettle);
  }
  /**
   * Tells overlays placed in client coordinates (the sentence hover) that the
   * pages are about to move under them: at a gesture's first step and at
   * every layout scale change.
   */
  private announceZoom() {
    this.container.dispatchEvent(new Event("neoread:zoom", { bubbles: true }));
  }
  private pageAt(x: number, y: number) {
    const hit = document
      .elementFromPoint?.(x, y)
      ?.closest<HTMLElement>(".page");
    return hit && this.container.contains(hit)
      ? hit
      : (this.viewer.getPageView(this.viewer.currentPageNumber - 1)?.div as
          HTMLElement | undefined);
  }
  /**
   * Ends a zoom gesture still being previewed: the pages take its scale, with
   * the zoom point where the preview shows it, and the zoom is reported.
   * Without `apply` the preview is dropped for a zoom chosen elsewhere.
   */
  private settleZoom = (apply = true) => {
    if (this.zoomSettling === undefined) return;
    clearTimeout(this.zoomSettling);
    this.zoomSettling = undefined;
    if (apply) {
      const { x, y } = this.zoomPoint;
      const ratio = this.zoomPreview.ratio;
      // Measure where the glide ends, not where it is.
      this.zoomPreview.show(ratio, x, y);
      const page = this.pageAt(x, y);
      const shown = page?.getBoundingClientRect();
      this.zoomPreview.clear();
      if (ratio !== 1) this.viewer.updateScale({ scaleFactor: ratio });
      if (page && shown?.width && shown.height) {
        // Page boxes round to whole pixels and the gaps between pages do not
        // scale, so place the page from where the preview showed it.
        const rect = page.getBoundingClientRect();
        this.container.scrollLeft +=
          rect.left + ((x - shown.left) / shown.width) * rect.width - x;
        this.container.scrollTop +=
          rect.top + ((y - shown.top) / shown.height) * rect.height - y;
      }
      this.zoomCommitted = this.viewer.currentScale;
      this.viewport.zoomed();
    } else this.zoomPreview.clear();
    this.navigation.holdAnchor(false);
    const applied = this.viewer.currentScale;
    if (!apply || this.appliedZoom === applied) return;
    this.appliedZoom = applied;
    this.events.zoom?.(applied);
  };
  private onWheel = (event: WheelEvent) => {
    this.viewport.cancelAnimation();
    // Chromium reports trackpad pinch as Ctrl+wheel; macOS Cmd+wheel uses metaKey.
    if (
      !(event.ctrlKey || event.metaKey) ||
      event.defaultPrevented ||
      !this.canZoom(event.target)
    ) {
      // Scrolling needs the real extent of the zoomed pages.
      this.settleZoom();
      return;
    }
    event.preventDefault();
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
    const gap = event.timeStamp - this.zoomWheelAt;
    this.zoomWheelAt = event.timeStamp;
    const size = Math.abs(event.deltaY);
    let steps: number;
    let notch = false;
    if (
      event.ctrlKey &&
      !event.metaKey &&
      !this.modifierDown &&
      event.deltaMode === 0
    ) {
      // A pinch follows the fingers: its deltas stay proportional, and one
      // event changes the scale by at most 20%.
      steps =
        (Math.min(100, size) / 100) * (Math.log(1.2) / Math.log(zoomStep));
    } else {
      // A wheel turned with the key held moves in notches, each one step
      // whatever delta the system's wheel acceleration gives it. Windows
      // reports 100 per notch; macOS scales a notch by its speed, leaving a
      // fraction that touch surfaces, which report whole pixels, do not. Their
      // streams, and events too close together to be notches, stay
      // proportional.
      const whole = Number.isInteger(event.deltaY);
      notch = event.deltaMode !== 0 || size >= 100 || (!whole && gap > 20);
      steps = !notch
        ? size / 100
        : whole && event.deltaMode === 0
          ? Math.round(size / 100)
          : 1;
    }
    this.zoomTo(
      this.zoomBase() * zoomStep ** (-Math.sign(event.deltaY) * steps),
      event.clientX,
      event.clientY,
      notch,
    );
  };
  private onMouseUp = (event: MouseEvent) => {
    this.selecting = false;
    if (!isSelectionToolbar(event.target)) {
      // A double click selects the whole sentence instead of one word.
      const layer =
        event.detail === 2 && event.target instanceof Element
          ? event.target.closest(".textLayer")
          : null;
      if (layer && this.container.contains(layer))
        selectSentence(window.getSelection(), layer);
      this.pointer = { x: event.clientX, y: event.clientY };
      this.onSelection();
    }
  };
  private onSelectionChange = () => {
    if (!this.selecting) this.onSelection();
  };
  private onSelection = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim();
    if (!sel?.rangeCount || sel.isCollapsed || !text) return this.clearState();
    const range = sel.getRangeAt(0);
    const start =
      range.startContainer instanceof Element
        ? range.startContainer
        : range.startContainer.parentElement;
    const end =
      range.endContainer instanceof Element
        ? range.endContainer
        : range.endContainer.parentElement;
    const page = start?.closest<HTMLElement>(".page");
    if (
      !page ||
      !this.container.contains(page) ||
      end?.closest(".page") !== page
    )
      return this.clearState();
    const bounds = page.getBoundingClientRect();
    const rects = textLayerRects(range, page)
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({
        x: (r.x - bounds.x) / bounds.width,
        y: (r.y - bounds.y) / bounds.height,
        width: r.width / bounds.width,
        height: r.height / bounds.height,
      }));
    this.selection = {
      context: selectionContext(
        range,
        page.querySelector(".textLayer") ?? page,
      ),
      text,
      anchor: selectionAnchor(sel, this.pointer),
      location: {
        type: "pdf",
        page: Number(page.dataset.pageNumber),
        quote: text,
        rects,
      },
    };
    this.events.selection(this.selection);
  };
  getSelection() {
    return this.selection;
  }
  setInkTool(tool?: Parameters<NonNullable<ReaderAdapter["setInkTool"]>>[0]) {
    this.annotationLayer.ink.setTool(tool);
  }
  async highlight(annotations: Annotation[]) {
    this.annotationLayer.setAnnotations(annotations);
  }
  private paintHighlights() {
    this.annotationLayer.paint();
  }
  async setTheme(theme: ReaderTheme) {
    const previous = this.theme;
    const colorsChanged = pdfObjectColors(previous) !== pdfObjectColors(theme);
    this.theme = theme;
    const pageColors = pdfObjectColors(theme);
    this.viewer.pageColors = pageColors;
    this.container
      .querySelector<HTMLElement>(".pdfViewer")
      ?.style.setProperty(
        "--page-bg-color",
        pageColors?.background ?? "#ffffff",
      );
    if (colorsChanged) this.linkPreview.invalidate();
    if (this.pdf && this.appliedZoom !== theme.zoom) {
      this.navigation.stop();
      this.fitWidth = theme.zoom === "width";
      this.appliedZoom = theme.zoom;
      this.zoomTarget = undefined;
      // A zoom chosen elsewhere replaces a manual one not reported yet.
      this.settleZoom(false);
      // A collapsed pane would give PDF.js a zero-width page. A scroll
      // can then record the new pane size before the resize observer runs.
      this.pendingFit = this.fitWidth && !this.container.clientWidth;
      if (!this.pendingFit) {
        this.viewer.currentScaleValue = this.fitWidth
          ? "page-width"
          : String(theme.zoom);
        this.viewport.reset();
      }
    }
    this.container.dataset.theme = theme.mode;
    this.container.dataset.darkContrast = theme.pdfDarkContrast ?? "soft";
    if (theme.mode !== "dark") this.paper.clear(this.container);
    if (this.pdf && colorsChanged) {
      // PDF.js keeps completed canvases until the recolored render is ready.
      this.viewer.refresh(false, { pageColors } as Parameters<
        PDFViewer["refresh"]
      >[1]);
    }
    this.clearSelection();
  }
  async getContext() {
    return this.pageText(this.location.page);
  }
  setBlocks(blocks: PDFBlock[]) {
    this.blockData = blocks;
    this.blocks.setBlocks(blocks);
    this.ocrText.setBlocks(blocks);
    this.figureLinks.repaint();
    this.annotationLayer.setBlocks(blocks);
  }
  async focusReference(location: DocumentLocation, text: string) {
    this.viewport.cancelAnimation();
    if (location.type !== "pdf" || this.disposed) return false;
    const block = referenceBlock(this.blockData, location, text);
    if (!block) return false;
    this.settleZoom();
    this.fitWidth = false;
    this.clearSelection();
    this.appliedZoom = this.viewer.currentScale;
    this.events.zoom?.(this.appliedZoom, "focus");
    this.viewport.reset();
    const reached = await this.navigation.focusBlock(block.id, "source");
    if (reached) {
      this.appliedZoom = this.viewer.currentScale;
      this.events.zoom?.(this.appliedZoom, "focus");
      this.viewport.reset();
      this.location = { ...location, page: block.page };
      this.events.location(
        this.location,
        block.page / (this.pdf?.numPages || 1),
      );
    }
    return reached;
  }
  flashReference(location: DocumentLocation, text: string) {
    if (location.type !== "pdf" || this.disposed) return;
    const block =
      referenceBlock(this.blockData, { ...location, quote: undefined }, "") ??
      referenceBlock(this.blockData, location, text);
    if (location.rects?.length || location.quote) {
      this.locationHighlight.show(
        location,
        text,
        block ? [block.bounds] : undefined,
      );
      return;
    }
    if (block) this.blocks.flashBlock(block.id);
    else this.locationHighlight.show(location, text);
  }
  setSearchBlocks(blockIds: string[]) {
    this.blocks.setSearchBlocks(blockIds);
  }
  async focusBlock(blockId: string, layout: "source" | "parallel") {
    this.viewport.cancelAnimation();
    if (!this.blockData.some((block) => block.id === blockId)) return;
    this.settleZoom();
    this.fitWidth = false;
    this.clearSelection();
    this.appliedZoom = this.viewer.currentScale;
    this.events.zoom?.(this.appliedZoom, "focus");
    this.viewport.reset();
    const reached = await this.navigation.focusBlock(blockId, layout);
    if (reached) {
      this.appliedZoom = this.viewer.currentScale;
      this.events.zoom?.(this.appliedZoom, "focus");
      this.viewport.reset();
    }
  }
  captureSourceZoom() {
    // Keep the first snapshot through rapid reversals, including hidden panes.
    if (this.sourceZoom || !this.container.clientWidth) return;
    // Snapshot the scale a zoom gesture still being previewed heads to.
    this.settleZoom();
    this.sourceZoom = {
      width: this.container.clientWidth,
      scale: this.viewer.currentScale,
      fitWidth: this.fitWidth,
      position: this.viewport.position(true),
    };
  }
  discardSourceZoom() {
    this.sourceZoom = undefined;
  }
  restoreSourceZoom(center: "saved" | "current" | "paragraph" = "saved") {
    const saved = this.sourceZoom;
    if (!saved || !this.container.clientWidth || this.disposed) return;
    const position =
      center === "current"
        ? this.viewport.position()
        : center === "saved"
          ? saved.position
          : undefined;
    this.sourceZoom = undefined;
    this.navigation.cancelMotion();
    this.viewport.cancelAnimation();
    this.navigation.resizeViewport();
    this.fitWidth = saved.fitWidth;
    this.zoomTarget = undefined;
    // The restored zoom replaces a manual one not reported yet.
    this.settleZoom(false);
    const zoom = saved.fitWidth
      ? "width"
      : Math.max(
          0.1,
          Math.min(5, (saved.scale * this.container.clientWidth) / saved.width),
        );
    this.appliedZoom = zoom;
    this.viewer.currentScaleValue =
      zoom === "width" ? "page-width" : String(zoom);
    const restored = position ? this.viewport.restorePosition(position) : false;
    if (!restored) this.viewport.reset();
    this.events.zoom?.(zoom, "focus");
    return restored;
  }
  cancelBlockFocus() {
    this.settleZoom();
    this.navigation.cancelMotion();
    this.viewport.cancelAnimation();
    // A second toggle can arrive at an intermediate width. Keep the original
    // zoom basis and reading point until the whole layout change has settled.
    this.viewport.remember();
  }
  private fitRevealedPane() {
    if (!this.pendingFit || !this.fitWidth || !this.container.clientWidth)
      return;
    this.pendingFit = false;
    this.viewer.currentScaleValue = "page-width";
    this.viewport.reset();
  }
  followBlock(anchor: import("@neoread/core").PDFReadingAnchor) {
    this.settleZoom();
    this.fitRevealedPane();
    return this.navigation.follow(anchor);
  }
  previewCitation(
    location: import("@neoread/core").PDFLocation,
    anchor: HTMLAnchorElement,
  ) {
    return this.linkPreview.previewLocation(location, anchor);
  }
  hideCitationPreview() {
    this.linkPreview.hide();
  }
  async resolveCitation(blockId: string, label: string) {
    const block = this.blockData.find((b) => b.id === blockId);
    if (this.pdf && block)
      return resolvePDFCitation(this.pdf, block, label, pdfjs.OPS);
  }
  sentenceRanges(passages: import("@neoread/core").PDFPassage[]) {
    return this.navigation.sentenceRanges(passages);
  }
  focusSentences(blockId: string, sources: string[], scroll = false) {
    if (scroll) this.settleZoom();
    return this.navigation.focusSentences(blockId, sources, scroll);
  }
  hoverBlock(blockId: string | null) {
    this.blocks.setLinkedBlock(blockId);
  }
  focusPassages(
    passages: import("@neoread/core").PDFPassage[],
    scroll = false,
  ) {
    if (scroll) this.settleZoom();
    return this.navigation.focusPassages(passages, scroll);
  }
  matchSentences(
    location: PDFLocation,
    translations: import("@neoread/core").TranslationBlock[],
  ) {
    return this.navigation.matchSentences(location, translations);
  }
  async renderBlockImage(
    blockId: string,
    signal: AbortSignal,
    width?: number,
    theme: ReaderTheme = this.theme,
  ): Promise<Blob> {
    const block = this.blockData.find((item) => item.id === blockId);
    if (!block || !this.pdf || this.disposed)
      throw new Error(t("图片位置不可用"));
    signal.throwIfAborted();
    const page = await this.pdf.getPage(block.page);
    signal.throwIfAborted();
    const base = page.getViewport({ scale: 1 });
    const bounds = block.bounds;
    const area = base.width * bounds.width * base.height * bounds.height;
    const scale = Math.min(
      6,
      Math.sqrt(8_000_000 / area),
      width ? width / (base.width * bounds.width) : Infinity,
    );
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(viewport.width * bounds.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height * bounds.height));
    const pageColors = pdfObjectColors(theme);
    const task = page.render({
      canvas,
      canvasContext: canvas.getContext("2d")!,
      viewport,
      transform: [
        1,
        0,
        0,
        1,
        -viewport.width * bounds.x,
        -viewport.height * bounds.y,
      ],
      annotationMode: pdfjs.AnnotationMode.DISABLE,
      background: pageColors?.background ?? "white",
      pageColors: pageColors ?? undefined,
    });
    const cancel = () => task.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await task.promise;
      signal.throwIfAborted();
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (blob) =>
            blob ? resolve(blob) : reject(new Error(t("无法生成原图预览"))),
          "image/png",
        ),
      );
    } finally {
      signal.removeEventListener("abort", cancel);
      canvas.width = canvas.height = 0;
    }
  }
  async destroy() {
    if (this.disposed) return;
    this.settleZoom();
    this.navigation.destroy();
    this.blocks.destroy();
    this.annotationLayer.destroy();
    this.locationHighlight.clear();
    this.linkPreview.destroy();
    this.removeExternalLinks();
    this.removeScrollbar();
    this.figureLinks.destroy();
    this.disposed = true;
    this.resize.disconnect();
    this.viewport.cancelAnimation();
    cancelAnimationFrame(this.viewportFrame);
    document.removeEventListener("mouseup", this.onMouseUp);
    document.removeEventListener("pointerdown", this.onPointerDown);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    document.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.container.removeEventListener("wheel", this.onWheel);
    this.container.removeEventListener("scroll", this.onScroll);
    this.clearSelection();
    this.viewer.setDocument(null as unknown as pdfjs.PDFDocumentProxy);
    await this.task?.destroy();
    this.container.replaceChildren();
  }
}
