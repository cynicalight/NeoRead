import type { BlockTool } from "../BlockActions";
import { searchExcerpt } from "./search-excerpt";
import { selectionContext } from "./selection-context";
import {
  annotationsAtPoint,
  type AnnotationRange,
} from "../translation/annotation-hover";
import {
  createFigureNoteMarker,
  figureNoteAttribute,
  figureNotes,
  setFigureNoteIds,
} from "./figure-notes";
import { api } from "@neoread/api";
import type {
  Annotation,
  Document,
  DocumentLocation,
  EPUBChapter,
  EPUBChapterLink,
  EPUBLocation,
  EPUBReadingBlock,
  ReaderAdapter,
  ReadingAnchor,
  ReaderEvents,
  ReaderSelection,
  ReaderTheme,
  SearchResult,
  TOCItem,
} from "@neoread/core";
import { toast } from "sonner";
import { openExternalLink } from "../reading-links";
import { sourceFont } from "../appearance";
import { epubTOC } from "../navigation-model";
import { defaultTheme } from "@neoread/core";
import { isSelectionToolbar, selectionAnchor } from "./selection-anchor";
import { sentenceBounds } from "./sentence-selection";
import {
  blockOffset,
  sourceEPUBSelection,
  blockRange,
  resolveEPUBLocation,
} from "./epub-web-location";
import { EPUBBlockOverlay, epubBlockRect } from "./epub-block-focus";
import { epubOrderKey } from "./card-blocks";
import { noteAnchorsChanged } from "./note-anchors";
import "./epub-web.css";
import { t } from "../i18n";

let sequence = 0;
const focusRule = "background-color: #3b82f666; color: inherit";
type Chapter = {
  info: EPUBChapter;
  weight: number;
  node: HTMLElement;
  loaded: boolean;
  pending?: Promise<void>;
};

export class EPUBReaderAdapter implements ReaderAdapter {
  private doc?: Document;
  private chapters: Chapter[] = [];
  private toc: EPUBChapterLink[] = [];
  private blocks: EPUBReadingBlock[] = [];
  private location: EPUBLocation = { type: "epub", href: "" };
  private theme = defaultTheme;
  private selection: ReaderSelection | null = null;
  private annotations: Annotation[] = [];
  private marks: AnnotationRange[] = [];
  /** Last range of each annotation that has note text. */
  private noted: { id: string; range: Range; color: string }[] = [];
  private noteLayer = document.createElement("div");
  /** Badges on noted images; images cannot hold children, so they sit here. */
  private figureLayer = document.createElement("div");
  private focus: EPUBLocation[] = [];
  /**
   * One CSS highlight per mark style, named once. Per-annotation names made
   * every repaint rewrite the stylesheet and restyle the whole document, at a
   * cost that grew with both the DOM and the number of annotations.
   */
  private names = new Map<string, string>();
  private prefix = `epub-web-${++sequence}`;
  private style = document.createElement("style");
  private abort = new AbortController();
  private observer?: IntersectionObserver;
  private resize?: ResizeObserver;
  private frame = 0;
  // Width changes reflow every loaded chapter each frame of a divider drag.
  // Keep the anchor fixed then and report once the width settles.
  private width = 0;
  private widthSettle?: ReturnType<typeof setTimeout>;
  private navigation = 0;
  private followOperation = 0;
  private restoring = false;
  private anchor?: { node: HTMLElement; top: number; range?: Range };
  // A navigation target stays where the jump placed it while the chapters and
  // images around it load and change height, until something else scrolls.
  private pin?: { node: HTMLElement; top: number; scroll: number };
  private unresolved = "";
  private disposed = false;
  private opening = true;
  private interacted = false;
  private selecting = false;
  private blockOverlay: EPUBBlockOverlay;

  constructor(
    private container: HTMLElement,
    private events: ReaderEvents,
  ) {
    container.classList.add("epub-web-reader");
    container.tabIndex = 0;
    container.setAttribute("aria-label", t("EPUB 正文"));
    document.head.append(this.style);
    this.blockOverlay = new EPUBBlockOverlay(
      container,
      (id) => this.events.epubBlockHover?.(id),
      (id) => {
        if (this.events.epubBlockFocus) this.events.epubBlockFocus(id);
        else void this.focusBlock(id);
      },
      () => this.blocks,
      (block, action) => this.events.epubBlockAction?.(block, action),
      // The renderer's tools carry React icons.
      (block) => (this.events.epubBlockTools?.(block) ?? []) as BlockTool[],
    );
    const signal = this.abort.signal;
    // A loading image has no size yet; place its badge once it has one.
    container.addEventListener(
      "load",
      (event) => {
        if (event.target instanceof HTMLImageElement) this.placeFigures();
      },
      { capture: true, signal },
    );
    container.addEventListener("scroll", this.onScroll, {
      passive: true,
      signal,
    });
    for (const name of ["wheel", "pointerdown", "keydown", "touchstart"])
      container.addEventListener(
        name,
        () => {
          this.cancelBlockFocus();
          if (name === "pointerdown") this.selecting = true;
          if (name === "wheel") this.clearSelection();
          this.interacted = true;
          this.pin = undefined;
          this.events.epubInteraction?.();
        },
        {
          passive: true,
          signal,
        },
      );
    document.addEventListener(
      "pointerup",
      () => {
        this.selecting = false;
      },
      { signal },
    );
    document.addEventListener(
      "pointercancel",
      () => {
        this.selecting = false;
      },
      { signal },
    );
    container.addEventListener(
      "pointerup",
      (event) => this.capture({ x: event.clientX, y: event.clientY }),
      { signal },
    );
    container.addEventListener("keyup", () => this.capture(), { signal });
    container.addEventListener(
      "dblclick",
      () => {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const current = selection.getRangeAt(0);
        const element =
          current.startContainer instanceof Element
            ? current.startContainer
            : current.startContainer.parentElement;
        // Reflowed translations inside a source paragraph select themselves.
        if (element?.closest("[data-translation-block]")) return;
        const id =
          element?.closest<HTMLElement>("[data-epub-run]")?.dataset.epubRun ??
          element?.closest<HTMLElement>("[data-epub-block]")?.dataset.epubBlock;
        const block = this.blocks.find((b) => b.id === id);
        if (!block) return;
        const bounds = sentenceBounds(
          block.text,
          blockOffset(
            container,
            block,
            current.startContainer,
            current.startOffset,
          ),
        );
        const range = bounds && blockRange(container, { block, ...bounds });
        if (range) {
          selection.removeAllRanges();
          selection.addRange(range);
          this.capture();
        }
      },
      { signal },
    );
    container.addEventListener("click", this.click, { signal });
    container.addEventListener("pointermove", this.hoverAnnotation, { signal });
    for (const name of ["pointerleave", "pointerdown", "scroll"])
      container.addEventListener(
        name,
        () => this.events.annotationHover?.(null),
        { signal },
      );
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (
          !container.contains(event.target as Node) &&
          !isSelectionToolbar(event.target)
        )
          this.clearSelection();
      },
      { signal },
    );
    document.addEventListener(
      "selectionchange",
      () => {
        if (this.selection && !window.getSelection()?.toString()) {
          this.selection = null;
          this.events.selection(null);
        }
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") this.clearSelection();
      },
      { signal },
    );
  }
  preferTheme(theme: ReaderTheme) {
    this.theme = theme;
    this.applyTheme();
  }
  async open(doc: Document) {
    this.doc = doc;
    const listing = await api.epubChapters(doc.id, this.abort.signal);
    if (this.disposed) return;
    this.toc = listing.toc ?? [];
    this.blocks = [];
    this.chapters = listing.chapters.map((info) => {
      const node = document.createElement("section");
      node.className = "epub-web-chapter";
      node.dataset.chapter = info.href;
      node.setAttribute(
        "aria-label",
        info.title || t("第 {{number}} 章", { number: info.index + 1 }),
      );
      node.style.height = `${this.estimate(info)}px`;
      node.setAttribute("aria-busy", "true");
      this.container.append(node);
      return {
        info: { ...info },
        weight: Math.max(1, info.characters),
        node,
        loaded: false,
      };
    });
    if (!this.chapters.length) throw new Error(t("这本 EPUB 没有可阅读的章节"));
    const initial =
      doc.progress?.type === "epub"
        ? doc.progress
        : { type: "epub" as const, href: this.chapters[0].info.href };
    try {
      await this.goTo(initial);
    } catch (error) {
      toast.error((error as Error).message);
      await this.goTo({
        type: "epub",
        href:
          this.chapter(initial.href)?.info.href ?? this.chapters[0].info.href,
        progression: initial.progression,
      });
    }
    if (this.disposed) return;
    if (typeof IntersectionObserver !== "undefined") {
      this.observer = new IntersectionObserver(
        (entries) => {
          if (!this.container.clientHeight || !this.container.clientWidth)
            return;
          for (const entry of entries)
            if (entry.isIntersecting) {
              const chapter = this.chapters.find(
                (c) => c.node === entry.target,
              );
              if (chapter)
                void this.load(chapter).catch((e) => toast.error(e.message));
            }
        },
        { root: this.container, rootMargin: "1200px 0px" },
      );
      for (const chapter of this.chapters) this.observer.observe(chapter.node);
    }
    if (typeof ResizeObserver !== "undefined") {
      this.width = this.container.clientWidth;
      this.resize = new ResizeObserver(() => {
        if (this.container.closest("[inert], [data-background]")) return;
        // Restore the scroll position before writing note markers so the
        // anchor read does not force a second layout.
        this.preserveAnchor();
        this.placeNotes();
        const width = this.container.clientWidth;
        if (width !== this.width) {
          this.width = width;
          clearTimeout(this.widthSettle);
          this.widthSettle = setTimeout(() => {
            this.widthSettle = undefined;
            this.onScroll();
          }, 150);
        } else if (this.widthSettle === undefined) this.onScroll();
      });
      for (const chapter of this.chapters) this.resize.observe(chapter.node);
      this.resize.observe(this.container);
    }
    this.report();
    this.opening = false;
  }
  private estimate(info: EPUBChapter) {
    const width = Math.max(
      240,
      this.container.clientWidth - this.theme.readingMargin * 2,
    );
    const font = this.theme.fontSize * 16;
    return Math.max(
      180,
      ((info.characters * font * 0.55) / width) * font * this.theme.lineHeight +
        info.blocks.length * font +
        info.blocks.filter((b) => b.image).length * 280 +
        48,
    );
  }
  private chapter(href: string) {
    const normalize = (value: string) => {
      try {
        return decodeURIComponent(value.split("#")[0]);
      } catch {
        return value.split("#")[0];
      }
    };
    return this.chapters.find(
      (c) => normalize(c.info.href) === normalize(href),
    );
  }
  private async load(chapter: Chapter) {
    if (chapter.loaded || this.disposed) return;
    if (chapter.pending) return chapter.pending;
    chapter.pending = (async () => {
      const { html, blocks } = await api.epubChapter(
        this.doc!.id,
        chapter.info.href,
        this.abort.signal,
      );
      if (this.disposed) return;
      if (blocks) {
        chapter.info.blocks = blocks;
        chapter.info.characters = blocks.reduce((n, b) => n + b.text.length, 0);
      }
      // Only the authenticated sanitizer endpoint supplies this inert template.
      const template = document.createElement("template");
      template.innerHTML = html;
      for (const element of template.content.querySelectorAll<HTMLElement>(
        "[id]",
      )) {
        element.dataset.epubFragment = element.id;
        element.removeAttribute("id");
      }
      // Publication order lets note cards find a paragraph again when its ID
      // changes, in this view and in the translation pane alike.
      const orders = new Map(
        chapter.info.blocks.flatMap((block) =>
          block.location.order
            ? [[block.id, epubOrderKey(block.location.order)] as const]
            : [],
        ),
      );
      for (const element of template.content.querySelectorAll<HTMLElement>(
        "[data-epub-block]",
      )) {
        const order = orders.get(element.dataset.epubBlock ?? "");
        if (order) element.dataset.epubOrder = order;
      }
      for (const image of template.content.querySelectorAll("img")) {
        image.decoding = "async";
        image.addEventListener("load", () => this.preserveAnchor(), {
          signal: this.abort.signal,
        });
      }
      this.rememberAnchor();
      chapter.node.replaceChildren(template.content);
      chapter.node.style.height = "";
      chapter.node.removeAttribute("aria-busy");
      chapter.loaded = true;
      this.refreshBlocks();
      this.preserveAnchor();
      this.rememberAnchor();
      this.paint();
      if (!this.restoring && !this.opening && this.interacted) this.report();
    })().finally(() => {
      chapter.pending = undefined;
    });
    return chapter.pending;
  }
  private unload(chapter: Chapter) {
    chapter.node.style.height = `${chapter.node.getBoundingClientRect().height || this.estimate(chapter.info)}px`;
    chapter.node.replaceChildren();
    chapter.loaded = false;
    chapter.info.blocks = [];
    this.refreshBlocks();
    this.paint();
  }
  private refreshBlocks() {
    this.blocks = this.chapters
      .filter((c) => c.loaded)
      .flatMap((c) => c.info.blocks);
    this.events.epubBlocksChanged?.(this.blocks);
  }
  getEPUBChapters() {
    return this.chapters.map((c) => ({
      ...c.info,
      characters: c.weight,
      blocks: [],
    }));
  }
  private rememberAnchor() {
    if (this.restoring || !this.container.clientHeight) return;
    const top = this.container.getBoundingClientRect().top;
    // Layout can shift in the same frame as the scroll event, before the
    // resize observer runs. Restore the pin to its place instead of measuring
    // the shifted one; only a scroll from elsewhere releases it.
    const pin = this.pin;
    if (
      pin?.node.isConnected &&
      Math.abs(this.container.scrollTop - pin.scroll) <= 1
    ) {
      const delta = pin.node.getBoundingClientRect().top - pin.top;
      if (Math.abs(delta) > 0.5) this.container.scrollTop += delta;
      pin.scroll = this.container.scrollTop;
      this.anchor = { node: pin.node, top: pin.top };
      return;
    }
    this.pin = undefined;
    const nodes = Array.from(
      this.container.querySelectorAll<HTMLElement>("[data-epub-block]"),
    );
    const node =
      nodes.find((n) => {
        const rect = n.getBoundingClientRect();
        return (
          rect.bottom > top && rect.top < top + this.container.clientHeight
        );
      }) ??
      this.chapters.find((c) => c.node.getBoundingClientRect().bottom > top)
        ?.node;
    if (!node) {
      this.anchor = undefined;
      return;
    }
    const block = this.blocks.find((b) => b.id === node.dataset.epubBlock);
    // Keep the actual visible character stable when a long paragraph reflows.
    // Its element top alone does not describe the reader's place inside it.
    const offset = block && this.visibleOffset(block, top);
    const range =
      block && offset !== undefined && offset < block.text.length
        ? blockRange(this.container, { block, start: offset, end: offset + 1 })
        : undefined;
    const textRect = range?.getClientRects()[0];
    this.anchor = {
      node,
      top: textRect?.top ?? node.getBoundingClientRect().top,
      ...(textRect ? { range } : {}),
    };
  }
  private preserveAnchor() {
    if (
      this.restoring ||
      !this.container.clientHeight ||
      !this.anchor?.node.isConnected
    )
      return;
    const delta =
      (this.anchor.range?.getClientRects()[0]?.top ??
        this.anchor.node.getBoundingClientRect().top) - this.anchor.top;
    if (Math.abs(delta) > 0.5) this.container.scrollTop += delta;
    if (this.pin?.node === this.anchor.node)
      this.pin.scroll = this.container.scrollTop;
  }
  private onScroll = () => {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (
        this.disposed ||
        this.restoring ||
        this.widthSettle !== undefined ||
        !this.container.clientHeight ||
        !this.container.clientWidth
      )
        return;
      this.rememberAnchor();
      if (this.interacted) this.report();
      // Keep distant chapters as measured placeholders. Selection/focus chapters
      // stay mounted so DOM ranges cannot disappear while the toolbar is open.
      const top = this.container.getBoundingClientRect().top,
        height = this.container.clientHeight;
      for (const chapter of this.chapters) {
        const rect = chapter.node.getBoundingClientRect();
        if (rect.bottom > top - 1200 && rect.top < top + height + 1200)
          void this.load(chapter).catch((e) => toast.error(e.message));
        else if (
          chapter.loaded &&
          !this.selection &&
          !this.selecting &&
          !this.focus.length &&
          (rect.bottom < top - 5000 || rect.top > top + height + 5000)
        ) {
          this.unload(chapter);
        }
      }
    });
  };
  private report() {
    if (!this.container.clientHeight) return;
    const top =
      this.container.getBoundingClientRect().top +
      this.container.clientHeight * 0.5;
    const atEnd =
      this.container.scrollHeight > this.container.clientHeight &&
      this.container.scrollTop + this.container.clientHeight >=
        this.container.scrollHeight - 2;
    const chapter = atEnd
      ? this.chapters.at(-1)
      : (this.chapters.find(
          (c) => c.node.getBoundingClientRect().bottom > top,
        ) ?? this.chapters.at(-1));
    if (!chapter?.loaded) return;
    // Reflowed translations stand in for source the reader hides.
    const elements = Array.from(
      chapter.node.querySelectorAll<HTMLElement>(
        "[data-epub-block], [data-reflow-block]",
      ),
    );
    const element = atEnd
      ? elements.at(-1)
      : elements.find((n) => n.getBoundingClientRect().bottom > top);
    const id = element?.dataset.epubBlock ?? element?.dataset.reflowBlock;
    const block = chapter.info.blocks.find((b) => b.id === id);
    const before = chapter.info.blocks
      .slice(0, block ? chapter.info.blocks.indexOf(block) : 0)
      .reduce((n, b) => n + b.text.length, 0);
    const rect = chapter.node.getBoundingClientRect();
    const offset = block
      ? atEnd
        ? block.text.length
        : this.visibleOffset(block, top)
      : 0;
    const progression = atEnd
      ? 1
      : block
        ? (before + offset) / Math.max(1, chapter.info.characters)
        : Math.max(0, Math.min(1, (top - rect.top) / Math.max(1, rect.height)));
    this.location = {
      type: "epub",
      href: chapter.info.href,
      progression,
      ...(block
        ? {
            blockId: block.id,
            order: block.location.order,
            start: offset,
            end: offset,
          }
        : {}),
    };
    this.emitLocation();
    if (block) this.reportReadingAnchor(block.id);
  }
  private reportReadingAnchor(id: string) {
    const rect = epubBlockRect(this.container, id);
    if (!rect) return;
    const middle =
      this.container.getBoundingClientRect().top +
      this.container.clientHeight / 2;
    this.events.epubReadingAnchor?.(
      id,
      Math.max(0, Math.min(1, (middle - rect.top) / (rect.height || 1))),
    );
  }
  private visibleOffset(block: EPUBReadingBlock, top: number) {
    // Hidden source text has no geometry; measure its visible translation.
    const whole = blockRange(this.container, {
      block,
      start: 0,
      end: block.text.length,
    });
    if (whole?.getClientRects && !whole.getClientRects().length) {
      const r = this.blockElement(block.id)?.getBoundingClientRect();
      if (!r?.height) return 0;
      const fraction = Math.max(0, Math.min(1, (top - r.top) / r.height));
      return Math.round(fraction * block.text.length);
    }
    let start = 0,
      end = block.text.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      const range = blockRange(this.container, {
        block,
        start: middle,
        end: middle + 1,
      });
      if (!range) return 0;
      if (range.getBoundingClientRect().bottom <= top) start = middle + 1;
      else end = middle;
    }
    return start;
  }
  private emitLocation() {
    if (this.opening) return;
    const chapter = this.chapter(this.location.href);
    const preceding = this.chapters
      .slice(0, chapter ? this.chapters.indexOf(chapter) : 0)
      .reduce((n, c) => n + c.weight, 0);
    const total = this.chapters.reduce((n, c) => n + c.weight, 0);
    this.events.location(
      this.location,
      Math.min(
        1,
        (preceding +
          (this.location.progression ?? 0) * (chapter?.weight ?? 1)) /
          Math.max(1, total),
      ),
    );
  }
  async getTOC(): Promise<TOCItem[]> {
    return epubTOC(
      this.toc.length ? this.toc : this.chapters.map((c) => c.info),
    );
  }
  getLocation() {
    return this.location;
  }
  async goTo(location: DocumentLocation) {
    this.cancelBlockFocus();
    if (location.type !== "epub" || this.disposed) return;
    const chapter = this.chapter(location.href);
    if (!chapter) throw new Error(t("该章节不属于当前书籍"));
    const revision = ++this.navigation;
    this.clearSelection();
    this.restoring = true;
    this.pin = undefined;
    try {
      await this.load(chapter);
      if (this.disposed || revision !== this.navigation) return;
      const canonical = { ...location, href: chapter.info.href };
      if (location.endBlockId && location.endBlockId !== location.blockId) {
        const start = this.chapters.indexOf(chapter);
        const endHref =
          location.endHref ??
          this.blocks.find((b) => b.id === location.endBlockId)?.location.href;
        let end = endHref
          ? this.chapters.findIndex((c) => c.info.href === endHref)
          : -1;
        // Older cross-chapter notes have only the end block ID. Look it up on
        // explicit navigation, discarding each candidate response immediately.
        if (!endHref)
          for (let i = start + 1; i < this.chapters.length; i++) {
            const candidate = this.chapters[i];
            const blocks = candidate.loaded
              ? candidate.info.blocks
              : ((
                  await api.epubChapter(
                    this.doc!.id,
                    candidate.info.href,
                    this.abort.signal,
                  )
                ).blocks ?? candidate.info.blocks);
            if (this.disposed || revision !== this.navigation) return;
            if (blocks.some((b) => b.id === location.endBlockId)) {
              end = i;
              break;
            }
          }
        if (end >= start)
          for (const part of this.chapters.slice(start + 1, end + 1)) {
            await this.load(part);
            if (this.disposed || revision !== this.navigation) return;
          }
      }
      const slices = resolveEPUBLocation(canonical, this.blocks);
      for (const href of new Set(
        slices.map((slice) => slice.block.location.href),
      )) {
        const part = this.chapter(href);
        if (part && part !== chapter) await this.load(part);
      }
      if (this.disposed || revision !== this.navigation) return;
      const range = slices[0] && blockRange(this.container, slices[0]);
      const progression = location.progression;
      let target: HTMLElement | undefined;
      const fragment = location.href.split("#").slice(1).join("#");
      if (fragment) {
        let decoded = fragment;
        try {
          decoded = decodeURIComponent(fragment);
        } catch {
          /* Keep literal malformed fragments. */
        }
        target = Array.from(
          chapter.node.querySelectorAll<HTMLElement>("[data-epub-fragment]"),
        ).find((n) => n.dataset.epubFragment === decoded);
      }
      if (
        !slices.length &&
        (location.unresolved || location.blockId || location.quote)
      )
        throw new Error(
          t("未能唯一定位这段原文，笔记已保留。请使用书内搜索。"),
        );
      if (fragment && !target) throw new Error(t("未能定位此目录条目"));
      const fragmentNode =
        target &&
        (target.closest<HTMLElement>("[data-epub-block]") ??
          Array.from(
            chapter.node.querySelectorAll<HTMLElement>("[data-epub-block]"),
          ).find(
            (node) =>
              target.contains(node) ||
              !!(
                target.compareDocumentPosition(node) &
                Node.DOCUMENT_POSITION_FOLLOWING
              ),
          ));
      const fragmentBlock =
        fragmentNode &&
        chapter.info.blocks.find(
          (block) => block.id === fragmentNode.dataset.epubBlock,
        );
      const element = slices[0] && this.blockElement(slices[0].block.id);
      const top =
        range && range.getClientRects().length
          ? range.getBoundingClientRect().top
          : (target ?? element ?? chapter.node).getBoundingClientRect().top;
      this.container.scrollTop +=
        top -
        this.container.getBoundingClientRect().top -
        this.container.clientHeight * 0.5;
      if (!slices.length && !target && progression)
        this.container.scrollTop +=
          chapter.node.getBoundingClientRect().height * progression;
      else {
        const node = element ?? target ?? chapter.node;
        this.pin = {
          node,
          top: node.getBoundingClientRect().top,
          scroll: this.container.scrollTop,
        };
      }
      const anchor =
        fragmentBlock ??
        slices[0]?.block ??
        (!progression && !location.href.includes("#")
          ? chapter.info.blocks[0]
          : undefined);
      this.location = {
        ...canonical,
        ...(anchor?.location.order ? { order: anchor.location.order } : {}),
        ...(fragmentBlock
          ? {
              blockId: fragmentBlock.id,
              start: 0,
              end: Math.min(1, fragmentBlock.text.length),
            }
          : {}),
        progression:
          progression ??
          (slices[0]
            ? chapter.info.blocks
                .slice(0, chapter.info.blocks.indexOf(slices[0].block))
                .reduce((n, b) => n + b.text.length, 0) /
              Math.max(1, chapter.info.characters)
            : 0),
      };
      // Search results and source notes use native selection; sync locations only
      // focus/scroll and must not open a toolbar over translated selections.
      if (range && location.quote && !location.translation && !this.opening) {
        const last = slices.at(-1)!;
        const end = blockRange(this.container, last);
        if (end) range.setEnd(end.endContainer, end.endOffset);
        const selected = window.getSelection();
        selected?.removeAllRanges();
        selected?.addRange(range);
        this.capture();
      }
      // Translation-only mode has no source viewport to drive the observers.
      if (!this.container.clientHeight && !this.opening) {
        const index = this.chapters.indexOf(chapter);
        for (const neighbor of this.chapters.slice(
          Math.max(0, index - 1),
          index + 2,
        )) {
          await this.load(neighbor);
          if (this.disposed || revision !== this.navigation) return;
        }
        if (!this.selection && !this.focus.length)
          for (const other of this.chapters) {
            if (
              other.loaded &&
              Math.abs(this.chapters.indexOf(other) - index) > 1
            )
              this.unload(other);
          }
      }
      this.emitLocation();
      if (slices[0]) this.reportReadingAnchor(slices[0].block.id);
    } finally {
      if (revision === this.navigation) {
        this.restoring = false;
        this.rememberAnchor();
      }
    }
  }
  private blockElement(id: string) {
    const nodes = Array.from(
      this.container.querySelectorAll<HTMLElement>(
        "[data-epub-block], [data-reflow-block]",
      ),
    ).filter((n) => (n.dataset.epubBlock ?? n.dataset.reflowBlock) === id);
    // Reflowed translation-only text hides the source; use what is visible.
    return nodes.find((n) => n.getClientRects().length) ?? nodes[0];
  }
  async next() {
    this.pin = undefined;
    this.container.scrollTop += this.container.clientHeight * 0.85;
    this.onScroll();
  }
  async previous() {
    this.pin = undefined;
    this.container.scrollTop -= this.container.clientHeight * 0.85;
    this.onScroll();
  }
  async search(query: string): Promise<SearchResult[]> {
    if (!this.doc || !query.trim()) return [];
    const hits = await api.search(this.doc.id, query);
    const hrefs = new Set(
      hits.flatMap((hit) =>
        hit.location.type === "epub" ? [hit.location.href.split("#")[0]] : [],
      ),
    );
    const results: SearchResult[] = [];
    const escaped = query
      .trim()
      .split(/\s+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    for (const chapter of this.chapters) {
      if (!hrefs.has(chapter.info.href)) continue;
      const blocks = chapter.loaded
        ? chapter.info.blocks
        : ((
            await api.epubChapter(
              this.doc.id,
              chapter.info.href,
              this.abort.signal,
            )
          ).blocks ?? chapter.info.blocks);
      let text = "";
      const spans = blocks
        .filter((block) => !block.image)
        .map((block) => {
          if (text) text += "\n\n";
          const start = text.length;
          text += block.text;
          return { block, start, end: text.length };
        });
      for (const match of text.matchAll(new RegExp(escaped, "giu"))) {
        const start = match.index,
          end = start + match[0].length;
        const first = spans.find((span) => span.end > start),
          last = spans.find((span) => span.end >= end);
        if (!first || !last) continue;
        results.push({
          id: `${first.block.id}:${start - first.start}`,
          excerpt: searchExcerpt(text, start, end),
          location: {
            type: "epub",
            href: chapter.info.href,
            blockId: first.block.id,
            order: first.block.location.order,
            start: start - first.start,
            end: end - last.start,
            quote: match[0],
            ...(first !== last ? { endBlockId: last.block.id } : {}),
          },
        });
        if (results.length >= 100) return results;
      }
    }
    return results;
  }
  private capture(pointer?: { x: number; y: number }) {
    const selected = window.getSelection();
    if (
      !selected?.rangeCount ||
      selected.isCollapsed ||
      !selected.toString().trim()
    )
      return;
    const range = selected.getRangeAt(0);
    if (
      !this.container.contains(range.startContainer) ||
      !this.container.contains(range.endContainer)
    )
      return;
    const chapter = this.chapters.find((c) =>
      c.node.contains(range.startContainer),
    );
    if (!chapter) return;
    // Only chapters the selection touches can contain its blocks.
    const candidates = this.chapters
      .filter((c) => c.loaded && range.intersectsNode(c.node))
      .flatMap((c) => c.info.blocks);
    const source = sourceEPUBSelection(this.container, range, candidates);
    if (!source) return;
    const firstIndex = chapter.info.blocks.findIndex(
      (b) => b.id === source.location.blockId,
    );
    source.location.progression =
      (chapter.info.blocks
        .slice(0, firstIndex)
        .reduce((n, b) => n + b.text.length, 0) +
        (source.location.start ?? 0)) /
      Math.max(1, chapter.info.characters);
    this.selection = {
      context: selectionContext(range, this.container),
      ...source,
      anchor: selectionAnchor(selected, pointer),
    };
    this.events.selection(this.selection);
  }
  getSelection() {
    return this.selection;
  }
  clearSelection = () => {
    if (this.selection) {
      const selected = window.getSelection();
      if (selected?.anchorNode && this.container.contains(selected.anchorNode))
        selected.removeAllRanges();
    }
    this.selection = null;
    this.events.selection(null);
  };
  private hoverAnnotation = (event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    // The badge reports its own annotation hover.
    if (target?.closest(`[${figureNoteAttribute}]`)) return;
    if (
      !target ||
      event.buttons ||
      window.getSelection()?.toString().trim() ||
      target.closest("a,button,input,textarea,[data-annotation-preview]")
    ) {
      this.events.annotationHover?.(null);
      return;
    }
    // Only the marked text itself opens the note, not the rest of its sentence.
    const { annotations: matches, rects } = annotationsAtPoint(
      this.container,
      this.annotations,
      this.marks,
      event.clientX,
      event.clientY,
    );
    this.events.annotationHover?.(
      matches.length
        ? {
            ids: matches.map((a) => a.id),
            anchor: {
              x: event.clientX,
              top: Math.min(...rects.map((r) => r.top)),
              bottom: Math.max(...rects.map((r) => r.bottom)),
            },
          }
        : null,
    );
  };
  private click = (event: MouseEvent) => {
    // A click the reader handles itself also ends a pending image double-click.
    if (!this.blockClick(event)) this.blockOverlay.claim();
  };
  /** Handles a reader click; whether it reached the block overlay. */
  private blockClick(event: MouseEvent) {
    // Annotation bubbles and cards in the scroll pane handle their own input.
    if (
      event.target instanceof Element &&
      event.target.closest(
        "[data-annotation-bubble], [data-annotation-preview]",
      )
    )
      return false;
    const link =
      event.target instanceof Element ? event.target.closest("a") : null;
    if (link && this.container.contains(link)) {
      event.preventDefault();
      event.stopPropagation();
      const href = link.getAttribute("href");
      if (!href) return false;
      if (/^(https?:|mailto:)/i.test(href)) {
        openExternalLink(href);
        return false;
      }
      if (!this.chapter(href)) {
        toast.error(t("此链接未指向可阅读的章节"));
        return false;
      }
      const origin = this.location;
      const pending = this.goTo({ type: "epub", href });
      const revision = this.navigation;
      void pending.then(
        () => {
          if (!this.disposed && revision === this.navigation)
            this.events.internalLink?.(origin);
        },
        (e) => toast.error(e.message),
      );
      return false;
    }
    if (window.getSelection()?.toString().trim()) return false;
    const hits = this.marks.filter((mark) =>
      Array.from(mark.range.getClientRects()).some(
        (r) =>
          event.clientX >= r.left &&
          event.clientX <= r.right &&
          event.clientY >= r.top &&
          event.clientY <= r.bottom,
      ),
    );
    this.events.annotation?.(
      hits.length
        ? {
            ids: [...new Set(hits.map((h) => h.annotation.id))],
            anchor: {
              x: event.clientX,
              top: event.clientY - 8,
              bottom: event.clientY + 8,
            },
          }
        : null,
    );
    // Marked text opens its annotation; any other click focuses the block.
    if (hits.length) return false;
    this.blockOverlay.click(event);
    return true;
  }
  async highlight(annotations: Annotation[]) {
    this.annotations = annotations;
    this.paint();
  }
  annotationRanges() {
    return this.marks;
  }
  private paint() {
    this.marks = [];
    this.noted = [];
    const groups = new Map<string, Range[]>(),
      unresolved: string[] = [];
    for (const annotation of this.annotations) {
      if (annotation.location.type !== "epub" || annotation.kind === "bookmark")
        continue;
      if (annotation.location.translation) continue;
      const location = {
        ...annotation.location,
        quote: annotation.location.quote || annotation.quote,
      };
      if (!this.chapter(location.href)?.loaded) continue;
      const slices = resolveEPUBLocation(location, this.blocks);
      if (
        !slices.length &&
        (!location.endBlockId ||
          this.blocks.some((b) => b.id === location.endBlockId))
      )
        unresolved.push(annotation.id);
      const ranges: Range[] = [];
      for (const slice of slices) {
        const range = blockRange(this.container, slice);
        if (range) {
          ranges.push(range);
          this.marks.push({ annotation, range });
        }
      }
      if (!ranges.length) continue;
      const tint = /^#[a-f\d]{6}$/i.test(annotation.color)
        ? annotation.color
        : "#facc15";
      const rule =
        annotation.kind === "underline"
          ? `text-decoration: underline ${tint} 2px`
          : `background-color: ${tint}66; color: inherit`;
      const group = groups.get(rule);
      if (group) group.push(...ranges);
      else groups.set(rule, ranges);
      if (annotation.note?.trim())
        this.noted.push({
          id: annotation.id,
          range: ranges[ranges.length - 1]!,
          color: annotation.color,
        });
    }
    for (const [rule, name] of this.names)
      if (!groups.has(rule)) globalThis.CSS?.highlights?.delete(name);
    for (const [rule, ranges] of groups) this.setHighlight(rule, ranges);
    this.paintFocus();
    this.placeNotes();
    const key = [...new Set(unresolved)].sort().join(",");
    if (key && key !== this.unresolved)
      toast.error(
        t("{{count}} 条批注暂时无法定位，已保留在笔记中。", {
          count: new Set(unresolved).size,
        }),
      );
    this.unresolved = key;
  }
  /** Focused passages draw over annotations without repainting them. */
  private paintFocus() {
    if (typeof Highlight === "undefined" || !globalThis.CSS?.highlights) return;
    // Its own name: a saved mark may use the same style string.
    const name = `${this.prefix}-focus`;
    if (!this.style.textContent) this.writeHighlightStyles();
    const ranges = this.focus.flatMap((location) =>
      resolveEPUBLocation(location, this.blocks).flatMap((slice) => {
        const range = blockRange(this.container, slice);
        return range ? [range] : [];
      }),
    );
    if (!ranges.length) {
      CSS.highlights.delete(name);
      return;
    }
    const highlight = new Highlight(...ranges);
    highlight.priority = 1;
    CSS.highlights.set(name, highlight);
  }
  private setHighlight(rule: string, ranges: Range[]) {
    if (typeof Highlight === "undefined" || !globalThis.CSS?.highlights) return;
    let name = this.names.get(rule);
    if (!name) {
      name = `${this.prefix}-${this.names.size}`;
      this.names.set(rule, name);
      // The stylesheet changes only when a new mark style first appears.
      this.writeHighlightStyles();
    }
    CSS.highlights.set(name, new Highlight(...ranges));
  }
  private writeHighlightStyles() {
    this.style.textContent = [
      `::highlight(${this.prefix}-focus) { ${focusRule} }`,
      ...Array.from(
        this.names,
        ([body, id]) => `::highlight(${id}) { ${body} }`,
      ),
    ].join("\n");
  }
  /** One badge in the top-right corner of each noted image. */
  private placeFigures() {
    const layer = this.figureLayer;
    const figures = figureNotes(this.annotations, this.blocks);
    if (!figures.size) {
      if (layer.parentElement) {
        layer.replaceChildren();
        layer.remove();
      }
      return;
    }
    const stale = new Map<string, HTMLElement>();
    for (const marker of layer.querySelectorAll<HTMLElement>(
      ":scope > .figure-note-marker",
    ))
      stale.set(marker.dataset.blockId!, marker);
    const view = this.container.getBoundingClientRect();
    for (const [id, ids] of figures) {
      const rect = epubBlockRect(this.container, id);
      if (!rect) continue;
      let marker = stale.get(id);
      stale.delete(id);
      if (marker) setFigureNoteIds(marker, ids);
      else {
        marker = createFigureNoteMarker(ids, () => ({
          hover: this.events.annotationHover,
          select: this.events.annotation,
        }));
        marker.dataset.blockId = id;
        layer.append(marker);
      }
      marker.style.left = `${rect.left + rect.width - view.left + this.container.scrollLeft}px`;
      marker.style.top = `${rect.top - view.top + this.container.scrollTop}px`;
      marker.style.setProperty(
        "--annotation-color",
        this.annotations.find((a) => a.id === ids[0])?.color || "#facc15",
      );
    }
    for (const marker of stale.values()) marker.remove();
    layer.className = "epub-web-figure-layer";
    if (layer.parentElement !== this.container) this.container.append(layer);
  }
  /** Marks the end of each annotation that has a note. */
  private placeNotes() {
    const layer = this.noteLayer;
    this.placeFigures();
    // Measuring would force a layout on every repaint; skip it without notes.
    if (!this.noted.length) {
      if (layer.parentElement) {
        layer.replaceChildren();
        layer.remove();
        noteAnchorsChanged();
      }
      return;
    }
    const view = this.container.getBoundingClientRect();
    const markers = this.noted.flatMap(({ id, range, color }) => {
      const rect = Array.from(range.getClientRects?.() ?? [])
        .filter((r) => r.width > 0 && r.height > 0)
        .at(-1);
      if (!rect) return [];
      const marker = document.createElement("span");
      marker.className = "neoread-note-marker";
      marker.dataset.annotationId = id;
      marker.style.setProperty("--annotation-color", color);
      marker.style.left = `${rect.right - view.left + this.container.scrollLeft}px`;
      marker.style.top = `${rect.top - view.top + this.container.scrollTop}px`;
      return [marker];
    });
    if (!markers.length) {
      if (layer.parentElement) {
        layer.replaceChildren();
        layer.remove();
        noteAnchorsChanged();
      }
      return;
    }
    layer.className = "epub-web-note-layer";
    layer.setAttribute("aria-hidden", "true");
    layer.replaceChildren(...markers);
    if (layer.parentElement !== this.container) this.container.append(layer);
    // Bubbles use the new marker element as well as its updated geometry.
    noteAnchorsChanged();
  }
  async focusEPUBLocations(locations: EPUBLocation[]) {
    // Every pointer, wheel and key input clears focus; most have none to clear.
    if (!locations.length && !this.focus.length) return;
    this.focus = locations;
    for (const location of locations) {
      const chapter = this.chapter(location.href);
      if (chapter) await this.load(chapter);
    }
    if (!this.disposed) this.paintFocus();
  }
  hoverBlock(blockId: string | null) {
    this.blockOverlay.setLinkedBlock(blockId);
  }
  async followBlock(anchor: ReadingAnchor) {
    const operation = ++this.followOperation;
    this.pin = undefined;
    this.blockOverlay.cancel();
    const block = this.blocks.find((b) => b.id === anchor.blockId);
    const chapter = block && this.chapter(block.location.href);
    if (!chapter || this.disposed) return;
    await this.load(chapter);
    const cancelled = () => this.disposed || operation !== this.followOperation;
    if (cancelled()) return;
    const rect = epubBlockRect(this.container, anchor.blockId);
    if (!rect) return;
    const view = this.container.getBoundingClientRect();
    // Scroll following runs every frame; an animation restarted each frame
    // would not move until scrolling stopped.
    this.container.scrollTop = Math.max(
      0,
      this.container.scrollTop +
        rect.top -
        view.top +
        rect.height * anchor.fraction -
        this.container.clientHeight / 2,
    );
    this.rememberAnchor();
  }
  async focusBlock(blockId: string) {
    this.cancelBlockFocus();
    const operation = this.followOperation;
    const block = this.blocks.find((b) => b.id === blockId);
    const chapter = block && this.chapter(block.location.href);
    if (!chapter || this.disposed) return;
    await this.load(chapter);
    if (!this.disposed && operation === this.followOperation)
      await this.blockOverlay.focus(blockId);
  }
  cancelBlockFocus() {
    this.followOperation++;
    this.blockOverlay.cancel();
  }
  refreshBlockTools() {
    this.blockOverlay.refresh();
  }
  setEPUBBlocks(_blocks: EPUBReadingBlock[]) {
    /* Sanitized chapter metadata owns the source block order. */
  }
  private applyTheme() {
    const palette = {
      light: ["#ffffff", "#27272a"],
      sepia: ["#f7f6f2", "#1f1e1d"],
      // Graphite, or the neutral dark page for pure black.
      dark:
        this.theme.pdfDarkContrast === "high"
          ? ["#202020", "#dededb"]
          : ["#2f2c2f", "#e4dfda"],
    }[this.theme.mode];
    Object.assign(this.container.style, {
      fontSize: `${this.theme.fontSize}rem`,
      fontFamily: sourceFont(this.theme.fontFamily),
      fontWeight: this.theme.fontWeight === "bold" ? "600" : "",
      lineHeight: String(this.theme.lineHeight),
      backgroundColor: palette[0],
      color: palette[1],
    });
    this.container.style.setProperty(
      "--reading-margin",
      `${this.theme.readingMargin}px`,
    );
  }
  async setTheme(theme: ReaderTheme) {
    this.rememberAnchor();
    this.theme = theme;
    this.applyTheme();
    for (const chapter of this.chapters)
      if (!chapter.loaded)
        chapter.node.style.height = `${this.estimate(chapter.info)}px`;
    this.preserveAnchor();
  }
  async getContext() {
    return (
      this.chapter(this.location.href)
        ?.info.blocks.filter((b) => !b.image)
        .map((b) => b.text)
        .join("\n\n")
        .slice(0, 24000) ?? ""
    );
  }
  async destroy() {
    this.events.annotationHover?.(null);
    this.disposed = true;
    this.followOperation++;
    this.navigation++;
    this.blockOverlay.destroy();
    this.abort.abort();
    this.observer?.disconnect();
    this.resize?.disconnect();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.widthSettle);
    for (const name of [...this.names.values(), `${this.prefix}-focus`])
      globalThis.CSS?.highlights?.delete(name);
    this.style.remove();
    this.clearSelection();
    this.container.replaceChildren();
  }
}
