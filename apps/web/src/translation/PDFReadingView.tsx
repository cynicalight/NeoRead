import { figureTarget } from "../readers/figure-references";
import { readerLayout, updateReaderLayout } from "../neoread-layout";
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useTranslations } from "./useTranslations";
import { createPortal, flushSync } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  Layers,
  ListCollapse,
  ListEnd,
  Move,
  Network,
} from "lucide-react";
import { usePDFMiddleScroll } from "./usePDFMiddleScroll";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import { pdfFootnotes } from "./pdf-footnotes";
import type {
  Annotation,
  Document as ReaderDocument,
  DocumentLocation,
  PDFBlock,
  PDFBlockAction,
  PDFLocation,
  PDFReadingAnchor,
  Processing,
  ReaderAdapter,
  ReaderAnnotationTarget,
  ReaderEvents,
  ReaderSelection,
  ReaderTheme,
  SearchResult,
  TOCItem,
  TranslationBlock,
  TranslationLocation,
} from "@neoread/core";
import { defaultTheme, isPDFPageDecoration } from "@neoread/core";
import { api } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { Popover, PopoverContent } from "@neoread/ui/components/popover";
import { toast } from "sonner";
import { ReaderView } from "../ReaderView";
import { overlap, ReadingSync } from "../readers/pdf-reading";
import { animatePDFScroll } from "../readers/pdf-scroll";
import { layoutSettled } from "../motion";
import { TranslationPanes } from "./TranslationPanes";
import { useSettledSourceFollow } from "./useSettledSourceFollow";
import { formulaNumbers, useFormulaSource } from "./formulaNumbers";
import {
  ReflowSource,
  showsOriginal,
  TranslationText,
} from "./TranslationText";
import { reflowBlockText, restoredSource } from "./reflow";
import { reflowSourceSelection } from "./reflow-selection";
import { flashReflowReference } from "./reflow-reference";
import { copyText } from "../chat/clipboard";
import { EPUBBlockOverlay } from "../readers/epub-block-focus";
import { DeferredBlockFocus } from "../readers/deferred-block-focus";
import {
  clearDoubleClickSelection,
  ImageDoubleClick,
} from "../readers/image-double-click";
import { blockImageCache } from "./block-images";
import { useSentenceMarks } from "./useSentenceMarks";
import { figureNotes } from "../readers/figure-notes";
import { FigureNoteMarker } from "./FigureNoteMarker";
import {
  selectedSideText,
  translatedSelection as captureTranslationSelection,
} from "./selection";
import { installTranslationSelectionHighlight } from "./selection-highlight";
import { sourceFont, translationFont } from "../appearance";
import { selectSentence } from "../readers/sentence-selection";
import { installCitationHover } from "../readers/citation-hover";
import { installOverlayScrollbar } from "../overlay-scrollbar";
import { numberedReference } from "../readers/pdf-citations";
import "./translation.css";

import { AssistanceControls } from "./AssistanceControls";
import { BookChapterControls } from "./BookChapterControls";
import { chapterRange, headingPages } from "./chapters";
import { useChapterTranslation } from "./chapterTranslation";
import { searchPDFBlocks } from "./pdf-search";
import {
  movesOntoToolbar,
  TranslationHover,
  translationBlockAction,
} from "./translation-block-actions";
import { originalAssets, paragraphTools } from "./paragraph-tools";
import type { BlockTool } from "../BlockActions";
import { useStableHandlers } from "./useStableHandlers";

import {
  PDF_VIRTUALIZE_THRESHOLD,
  PDF_VIRTUAL_MAX_SELECTION_SPAN,
  PDFVirtualMetrics,
} from "./pdf-virtual-list";
import { availableReadingModes, type ReadingMode } from "./reading-mode";
import { ReadingModeTabs } from "./ReadingModeTabs";
import { levelSelection } from "./level-annotations";
import { PaperLevelsView, type LevelJump } from "./ReadingLevels";
import { t } from "../i18n";
/** Scroll settling after a pinned jump or click does not move the chapter. */
const pinHold = 800;
const noTranslations: TranslationBlock[] = [];
const noOwners = new Map<string, string>();
const levelImage = ".level-paper img.translation-image";

function footnotePreview(note: PDFBlock, first?: string) {
  const text = note.text.trimStart();
  first = first?.trim();
  if (!first) return text || note.caption;
  const math = first.search(/\$[^$]+\$|\\\(|\\\[/);
  const target =
    math === 0 ? text : math > 0 ? first.slice(0, math).trimEnd() + "…" : first;
  // Keep the source marker even when an existing translation omitted it.
  const marker = /^(?:[\p{N}]+(?=\s|[.、])|[∗*†‡§¶※⁎⁑#]+)/u.exec(text)?.[0];
  return marker && !target.startsWith(marker) ? `${marker} ${target}` : target;
}

function focusNoteActions(trigger: HTMLElement) {
  const button = trigger
    .closest(".pdf-footnote-panel")
    ?.querySelector<HTMLElement>(".block-actions button:enabled");
  button?.focus();
  return !!button;
}

export const PDFReadingView = memo(function PDFReadingView({
  document: doc,
  active = true,
  theme,
  readingMode,
  nativeLanguage = false,
  onReadingModeChange,
  annotations,
  blocks,
  processing,
  toolbarHost,
  guideHost,
  autoCenterHost,
  pageNavigation,
  searchResults: results = [],
  searchQuery = "",
  onReady,
  events,
}: {
  document: ReaderDocument;
  active?: boolean;
  theme: ReaderTheme;
  readingMode: ReadingMode;
  /** The document is already in the reader's first language: no translation modes. */
  nativeLanguage?: boolean;
  onReadingModeChange: (mode: ReadingMode) => void;
  annotations: Annotation[];
  blocks: PDFBlock[];
  processing?: Processing;
  toolbarHost?: HTMLElement | null;
  guideHost?: HTMLElement | null;
  /** Where the sync toggle renders; null hides it, undefined keeps it in the toolbar. */
  autoCenterHost?: HTMLElement | null;
  pageNavigation?: ReactNode;
  sidebarsOpen?: { left: boolean; right: boolean };
  searchResults?: SearchResult[];
  searchQuery?: string;
  onReady: (adapter: ReaderAdapter, toc: TOCItem[]) => void;
  events: ReaderEvents;
}) {
  const { swapped, sourceWidth } = readerLayout(theme.readerLayout);
  // The PDF engine stays mounted, hidden, for outline, search and navigation.
  const layered = readingMode === "levels" && doc.library === "papers";
  // The ordinary reader joins source rows. Levels show each physical paragraph
  // separately, even when a search was started in the ordinary reader.
  const searchResults = useMemo(
    () =>
      layered
        ? results.map((hit) =>
            hit.side === "source" &&
            hit.location.type === "pdf" &&
            hit.location.reflowBlockId
              ? { ...hit, blockId: hit.location.reflowBlockId }
              : hit,
          )
        : results,
    [layered, results],
  );
  const [levelJump, setLevelJump] = useState<LevelJump>();
  useEffect(() => {
    if (!layered) setLevelJump(undefined);
  }, [layered]);
  useEffect(() => {
    if (results.length) setLevelJump(undefined);
  }, [results]);
  const [mapOpen, setMapOpen] = useState(false);
  const [comparePDF, setComparePDF] = useState(false);
  const comparing = layered && comparePDF;
  const [compareZoom, setCompareZoom] = useState<ReaderTheme["zoom"]>("width");
  const pdfTheme = useMemo(
    () => (comparing ? { ...theme, zoom: compareZoom } : theme),
    [theme, comparing, compareZoom],
  );
  const [levelToolbar, setLevelToolbar] = useState<HTMLDivElement | null>(null);
  const reflow = theme.textReflow === true || layered;
  const sourceOnly = reflow && readingMode === "source";
  const blockSelector = reflow
    ? "[data-reflow-block]"
    : "[data-translation-block]";
  const nodeBlockId = (node: HTMLElement) =>
    reflow ? node.dataset.reflowBlock : node.dataset.translationBlock;
  const mode =
    readingMode === "levels"
      ? "translation"
      : readingMode === "reflow"
        ? "parallel"
        : readingMode;
  const paneMode = reflow ? "translation" : mode;
  const [syncEnabled, setSyncEnabled] = useState(
    theme.pdfSyncScrollByDefault !== false,
  );
  const layoutRevision = processing?.layoutRevision;
  const {
    translations: streamed,
    previews,
    error,
  } = useTranslations(doc.id, undefined, active, layoutRevision);
  const [blockLayout, setBlockLayout] = useState({ blocks, layoutRevision });
  if (blockLayout.blocks !== blocks) setBlockLayout({ blocks, layoutRevision });
  const translations =
    blockLayout.layoutRevision === layoutRevision ? streamed : noTranslations;
  const [popup, setPopup] = useState<{ block: PDFBlock; rect: DOMRect }>();
  const [engine, setEngine] = useState<ReaderAdapter>();
  const [focusedBlock, setFocusedBlock] = useState<string>();
  const deferredFocus = useMemo(() => new DeferredBlockFocus(), []);
  const imageClicks = useMemo(() => new ImageDoubleClick(), []);
  useEffect(() => {
    const cancel = () => deferredFocus.cancel();
    document.addEventListener("pointerdown", cancel, true);
    return () => {
      document.removeEventListener("pointerdown", cancel, true);
      deferredFocus.cancel();
    };
  }, [deferredFocus]);
  const hoverOwner = useRef<"source" | "translation" | undefined>(undefined);
  const paragraphHover = useRef<TranslationHover<PDFBlock> | undefined>(
    undefined,
  );
  const hover = (origin: "source" | "translation", blockId?: string) => {
    if (reflow && origin === "source") return;
    if (!blockId && hoverOwner.current !== origin) return;
    hoverOwner.current = blockId ? origin : undefined;
    engine?.hoverBlock?.(
      !reflow && mode === "parallel" && origin === "translation"
        ? (blockId ?? null)
        : null,
    );
    // Source hovers mark the counterpart; only the translation side gets this
    // pane's toolbar, the source shows its own.
    paragraphHover.current?.set(
      pane.current,
      blockId,
      state.current.blocks,
      origin === "translation",
    );
  };
  const previousPaneMode = useRef(paneMode);
  const sourceView = useRef<{
    anchor: PDFReadingAnchor | undefined;
    changedFrom?: "source" | "translation";
  }>(undefined);
  const sourceReturnOperation = useRef<number>(undefined);
  const syncEnabledRef = useRef(syncEnabled);
  syncEnabledRef.current = syncEnabled;
  const explicitFocus = useRef({
    operation: 0,
    moving: false,
  });
  const root = useRef<HTMLDivElement>(null),
    pane = useRef<HTMLDivElement>(null),
    control = useRef(new ReadingSync()),
    side = useRef<"source" | "translation">("source"),
    reading = useRef<PDFReadingAnchor | undefined>(undefined);
  // The displayed sentence can be in a different row from its PDF anchor.
  const levelSentence = useRef<{
    anchor: PDFReadingAnchor;
    row: TranslationBlock;
    index: number;
    fraction: number;
  } | undefined>(undefined);
  // An unparsed page in the comparison PDF has no paragraph to anchor to.
  const unparsed = useRef<PDFLocation | undefined>(undefined);
  useLayoutEffect(() => {
    unparsed.current = undefined;
  }, [doc.id, comparing]);
  const scrollOrigin = usePDFMiddleScroll(
    root,
    active ? doc.id : undefined,
    mode,
    reflow,
  );
  const settled = useSettledSourceFollow(
    active && mode === "parallel" && !reflow && syncEnabled
      ? doc.id
      : undefined,
  );
  const pendingRestore = useRef(true);
  const progressSeeded = useRef(false);
  // The page whose chapter the book toolbar describes. A click or jump pins
  // it; afterwards scrolling moves it to the paragraph mid-view.
  const [chapterPage, setChapterPage] = useState(
    doc.progress?.type === "pdf" ? doc.progress.page : 1,
  );
  const pinnedAt = useRef(0);
  const pageTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pinPage = (page: number) => {
    pinnedAt.current = performance.now();
    clearTimeout(pageTimer.current);
    setChapterPage(page);
  };
  const driftPage = (page: number) => {
    if (performance.now() - pinnedAt.current < pinHold) return;
    clearTimeout(pageTimer.current);
    pageTimer.current = setTimeout(() => setChapterPage(page), 200);
  };
  useEffect(() => () => clearTimeout(pageTimer.current), []);
  const { blocksById, readablePages, maxBlockPage } = useMemo(() => {
    const byBlockId = new Map<string, PDFBlock>();
    const pages = new Set<number>();
    let maxPage = 1;
    for (const b of blocks) {
      byBlockId.set(b.id, b);
      if (b.page > maxPage) maxPage = b.page;
      if (!isPDFPageDecoration(b) && (b.image || b.text.trim())) {
        pages.add(b.page);
      }
    }
    return { blocksById: byBlockId, readablePages: pages, maxBlockPage: maxPage };
  }, [blocks]);
  const blockIndexRef = useRef({ blocksById, readablePages, maxBlockPage });
  blockIndexRef.current = { blocksById, readablePages, maxBlockPage };
  const recordReading = (anchor: PDFReadingAnchor) => {
    const block = blockIndexRef.current.blocksById.get(anchor.blockId);
    if (block) driftPage(block.page);
    reading.current = anchor;
    unparsed.current = undefined;
    progressSeeded.current = true;
  };
  const blockLocation = (block: PDFBlock, fraction = 0.5) => ({
    type: "pdf" as const,
    page: block.page,
    x: block.bounds.x,
    y: block.bounds.y + fraction * block.bounds.height,
    reflowPosition: { page: block.page, blockId: block.id },
    ...(state.current.reflow ? { reflowBlockId: block.id } : {}),
  });
  const publishReading = (anchor: PDFReadingAnchor) => {
    const block = blockIndexRef.current.blocksById.get(anchor.blockId);
    if (!block) return;
    state.current.events.location(
      blockLocation(block, anchor.fraction),
      block.page / (engine?.getPageCount?.() || blockIndexRef.current.maxBlockPage),
    );
  };
  const translationMotion = useRef({
    operation: 0,
    moving: false,
    blockId: "",
  });
  const pressedBlock = useRef<{ id: string; x: number; y: number } | undefined>(
    undefined,
  );
  const cancelTranslationMotion = () => {
    translationMotion.current.operation++;
    translationMotion.current.moving = false;
  };
  useLayoutEffect(() => {
    if (!active) return;
    const host = pane.current;
    if (!host) return;
    // Measure the panel, not the pane: the pane's own half-height padding
    // would keep it from shrinking when the panel gets shorter.
    const frame = host.parentElement ?? host;
    let height: number | undefined;
    let width: number | undefined;
    const resize = () => {
      const nextWidth = frame.clientWidth;
      const nextHeight = frame.clientHeight;
      const widthChanged = width !== undefined && nextWidth !== width;
      const heightChanged = nextHeight !== height;
      width = nextWidth;
      if (widthChanged && virtualizedRef.current) {
        const id = reading.current?.blockId;
        const node = id ? targetNode(id) : undefined;
        const before = node?.getBoundingClientRect().top;
        if (id && before !== undefined) {
          pendingAnchorRestore.current = { id, top: before };
        }
        virtualMetrics.invalidateMeasurements();
        setVirtualRevision((v) => v + 1);
        syncVirtualWindow(host);
      }
      if (!heightChanged) return;
      const initialized = height !== undefined;
      height = nextHeight;
      paneInsetTop.current = Math.max(32, height / 2);
      const id = reading.current?.blockId;
      const node = id ? targetNode(id) : undefined;
      const before = node?.getBoundingClientRect().top;
      host.style.setProperty("--translation-inset", `${height / 2}px`);
      if (initialized && node && before !== undefined)
        host.scrollTop += node.getBoundingClientRect().top - before;
      if (virtualizedRef.current) syncVirtualWindow(host);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(frame);
    return () => {
      observer.disconnect();
      cancelTranslationMotion();
    };
  }, [mode, doc.id, active, reflow]);
  const state = useRef({
    mode,
    blocks,
    translations,
    events,
    theme,
    reflow,
    processing,
    sourceOnly,
  });
  state.current = {
    mode,
    blocks,
    translations,
    events,
    theme,
    reflow,
    processing,
    sourceOnly,
  };
  const assets = originalAssets(theme);
  // Converting and retranslating live in the paragraph's hover capsule.
  const paragraphToolsFor = (block: PDFBlock): BlockTool[] => {
    const { translations, processing, sourceOnly, theme } = state.current;
    return paragraphTools(
      block,
      translations.find((t) => t.blockId === block.id),
      {
        paused:
          processing?.enabled === false || processing?.status === "paused",
        showTranslation: !sourceOnly,
        ...originalAssets(theme),
      },
    ).map((tool) => ({
      ...tool,
      run: () =>
        tool.action === "convert"
          ? rowEvents.convertTable(block.id)
          : rowEvents.retry(block.id),
    }));
  };
  useSentenceMarks(
    root,
    engine,
    blocks,
    translations,
    annotations,
    {
      linked: !sourceOnly && theme.linkTranslationAnnotations !== false,
      syncAnnotations: theme.syncTranslationAnnotations,
    },
    layered ? "levels" : mode,
    events,
    searchQuery,
    searchResults,
  );
  const byId = useMemo(
    () => new Map(translations.map((t) => [t.blockId, t])),
    [translations],
  );
  useEffect(() => {
    if (!active) return;
    useFormulaSource.setState({
      lookup: (id) => byId.get(id)?.formulaMarkdown,
    });
    return () => useFormulaSource.setState({ lookup: undefined });
  }, [active, byId]);
  const selecting = useRef(false),
    selection = useRef<ReaderSelection | null>(null),
    scrollFrame = useRef(0);
  const equationNumbers = useMemo(() => formulaNumbers(blocks), [blocks]);
  const imageTheme = `${theme.mode}:${theme.pdfDarkContrast ?? "soft"}`;
  const [imageCache, setImageCache] = useState<{
    theme: string;
    cache: ReturnType<typeof blockImageCache>;
  }>();
  useEffect(() => {
    if (!engine?.renderBlockImage) return;
    const imageThemeSnapshot = { ...theme };
    const cache = blockImageCache((id, signal, width) =>
      engine.renderBlockImage!(id, signal, width, imageThemeSnapshot),
    );
    setImageCache({ theme: imageTheme, cache });
    return () => cache.dispose();
  }, [engine, blocks, imageTheme]);
  const blockImages =
    imageCache?.theme === imageTheme ? imageCache.cache : undefined;
  const imageKey = `${imageTheme}:${blockImages ? "ready" : "pending"}`;
  const translationOwners = useMemo(() => {
    const result = new Map<string, string>();
    for (const row of translations) {
      const group = row.group;
      if (
        group &&
        group.members[0] === row.blockId &&
        row.sentences.length &&
        group.members.every(
          (id) => byId.get(id)?.group?.generation === group.generation,
        )
      ) {
        for (const id of group.members.slice(1)) result.set(id, row.blockId);
      }
    }
    if (!reflow)
      for (const [owner, sentences] of previews)
        for (const sentence of sentences)
          for (const part of sentence.parts ?? [])
            if (part.blockId !== owner) result.set(part.blockId, owner);
    return result;
  }, [translations, byId, previews, reflow]);
  // Levels keep physical source rows even when a translation spans pages.
  const owners = layered ? noOwners : translationOwners;
  const rows = useMemo(
    () =>
      blocks.filter(
        (b) => !isPDFPageDecoration(b) && !equationNumbers.pairedIds.has(b.id),
      ),
    [blocks, equationNumbers],
  );
  const [focusedHit, setFocusedHit] = useState<SearchResult>();
  const showTranslated = !sourceOnly && !nativeLanguage;
  // Levels keep physical footnote rows in the article's own supplement groups.
  const notes = useMemo(
    () =>
      pdfFootnotes(
        layered ? [] : rows,
        byId,
        previews,
        reflow,
        showTranslated && mode !== "source",
        owners,
      ),
    [layered, owners, rows, byId, previews, reflow, showTranslated, mode],
  );
  const visibleBlocks = layered ? rows : notes.ordered;
  useEffect(() => {
    if (!layered || !visibleBlocks.length) setMapOpen(false);
  }, [layered, visibleBlocks.length]);
  const typographyKey = `${theme.fontSize}|${theme.translationFontSize ?? ""}|${theme.lineHeight}|${theme.fontFamily}|${theme.translationFontFamily ?? ""}|${theme.formulaOriginal ? 1 : 0}|${theme.tableOriginal ? 1 : 0}`;
  // Levels virtualize paragraph content but keep every section as a stable
  // destination for jumps and extended selections.
  const virtualized = !layered && visibleBlocks.length > PDF_VIRTUALIZE_THRESHOLD;
  const virtualizedRef = useRef(virtualized);
  virtualizedRef.current = virtualized;
  const virtualMetrics = useMemo(() => new PDFVirtualMetrics(), []);
  const prevVirtualOwners = useRef(owners);
  const prevVisibleBlocks = useRef(visibleBlocks);
  const pendingListShift = useRef(0);
  useMemo(() => {
    const blocksChanged = prevVisibleBlocks.current !== visibleBlocks;
    const anchorId = reading.current?.blockId;
    const prevOwner = anchorId
      ? (prevVirtualOwners.current.get(anchorId) ?? anchorId)
      : undefined;
    const prevIdx =
      blocksChanged && prevOwner ? virtualMetrics.indexOf(prevOwner) : -1;
    const prevOffset = prevIdx >= 0 ? virtualMetrics.offsetOf(prevIdx) : -1;
    virtualMetrics.sync(layered ? [] : visibleBlocks, reflow);
    if (blocksChanged && prevOffset >= 0 && anchorId) {
      const nextOwner = owners.get(anchorId) ?? anchorId;
      const nextIdx = virtualMetrics.indexOf(nextOwner);
      if (nextIdx >= 0) {
        const delta = virtualMetrics.offsetOf(nextIdx) - prevOffset;
        if (Math.abs(delta) >= 1) pendingListShift.current += delta;
      }
    }
    prevVirtualOwners.current = owners;
    prevVisibleBlocks.current = visibleBlocks;
  }, [virtualMetrics, visibleBlocks, reflow, owners, layered]);
  const paneInsetTop = useRef(32);
  const [virtualWindow, setVirtualWindow] = useState<{
    start: number;
    end: number;
  }>({ start: 0, end: 40 });
  const [virtualRevision, setVirtualRevision] = useState(0);
  const [pinnedJumpBlock, setPinnedJumpBlock] = useState<string>();
  const [selectionSpan, setSelectionSpan] = useState<{
    startId: string;
    endId: string;
  } | null>(null);
  const virtualRowNodes = useRef(new Map<string, HTMLElement>());
  const rowResizeObserver = useRef<ResizeObserver | null>(null);
  const virtualScrollPending = useRef(false);
  const pendingAnchorRestore = useRef<{ id: string; top: number } | null>(null);
  const prevVirtualDocId = useRef(doc.id);
  const prevVirtualTypography = useRef(typographyKey);
  useEffect(() => {
    const docChanged = prevVirtualDocId.current !== doc.id;
    const typoChanged = prevVirtualTypography.current !== typographyKey;
    prevVirtualDocId.current = doc.id;
    prevVirtualTypography.current = typographyKey;
    if (!docChanged && !typoChanged) return;
    if (typoChanged && !docChanged && virtualizedRef.current) {
      const id = reading.current?.blockId;
      const node = id ? targetNode(id) : undefined;
      const before = node?.getBoundingClientRect().top;
      if (id && before !== undefined) {
        pendingAnchorRestore.current = { id, top: before };
      }
    }
    virtualMetrics.invalidateMeasurements();
    if (docChanged) {
      pendingAnchorRestore.current = null;
      setPinnedJumpBlock(undefined);
      setSelectionSpan(null);
      setVirtualWindow({ start: 0, end: 40 });
    }
    setVirtualRevision((v) => v + 1);
  }, [doc.id, typographyKey, virtualMetrics]);
  useLayoutEffect(() => {
    const host = pane.current;
    if (!host || !virtualizedRef.current) return;
    const restore = pendingAnchorRestore.current;
    if (restore) {
      const node = targetNode(restore.id);
      if (node) {
        pendingAnchorRestore.current = null;
        pendingListShift.current = 0;
        const delta = node.getBoundingClientRect().top - restore.top;
        if (Math.abs(delta) > 0.5) {
          host.scrollTop += delta;
          syncVirtualWindow(host);
        }
        return;
      }
    }
    const shift = pendingListShift.current;
    if (shift !== 0) {
      pendingListShift.current = 0;
      if (
        active &&
        !pendingRestore.current &&
        !translationMotion.current.moving &&
        !explicitFocus.current.moving
      ) {
        host.scrollTop = Math.max(0, host.scrollTop + shift);
        syncVirtualWindow(host);
      }
    }
  }, [virtualRevision, virtualWindow, visibleBlocks, active]);
  const syncVirtualWindow = useCallback(
    (host: HTMLElement) => {
      if (!virtualizedRef.current) return false;
      const listScrollTop = Math.max(0, host.scrollTop - paneInsetTop.current);
      const next = virtualMetrics.visibleRange(listScrollTop, host.clientHeight);
      let changed = false;
      setVirtualWindow((prev) => {
        if (prev.start === next.start && prev.end === next.end) return prev;
        changed = true;
        return next;
      });
      return changed;
    },
    [virtualMetrics],
  );
  useEffect(() => {
    if (!virtualized || !active || typeof ResizeObserver === "undefined") {
      rowResizeObserver.current?.disconnect();
      rowResizeObserver.current = null;
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const host = pane.current;
      if (!host) return;
      const updates: { id: string; height: number }[] = [];
      for (const entry of entries) {
        const el = entry.target;
        if (!(el instanceof HTMLElement)) continue;
        const id = el.dataset.virtualId;
        if (!id) continue;
        const height =
          entry.borderBoxSize[0]?.blockSize ??
          el.getBoundingClientRect().height;
        if (height > 0) updates.push({ id, height });
      }
      if (!updates.length) return;
      const listScrollTop = Math.max(0, host.scrollTop - paneInsetTop.current);
      const anchorIdx = virtualMetrics.findIndexAtOffset(listScrollTop);
      const { changed, aboveDelta } = virtualMetrics.applyMeasurements(
        updates,
        anchorIdx,
      );
      if (!changed) return;
      if (
        aboveDelta !== 0 &&
        !translationMotion.current.moving &&
        !explicitFocus.current.moving
      ) {
        host.scrollTop += aboveDelta;
      }
      setVirtualRevision((v) => v + 1);
    });
    rowResizeObserver.current = observer;
    for (const el of virtualRowNodes.current.values()) observer.observe(el);
    return () => {
      observer.disconnect();
      if (rowResizeObserver.current === observer)
        rowResizeObserver.current = null;
    };
  }, [virtualized, active, virtualMetrics, doc.id]);
  const bindVirtualRow = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const id = el.dataset.virtualId;
    if (!id) return;
    const prev = virtualRowNodes.current.get(id);
    if (prev === el) return;
    if (prev) rowResizeObserver.current?.unobserve(prev);
    virtualRowNodes.current.set(id, el);
    rowResizeObserver.current?.observe(el);
  }, []);
  useEffect(() => {
    // Prune detached nodes from virtualRowNodes on window change.
    for (const [id, el] of virtualRowNodes.current) {
      if (!el.isConnected) {
        rowResizeObserver.current?.unobserve(el);
        virtualRowNodes.current.delete(id);
      }
    }
  }, [virtualWindow, visibleBlocks, virtualized]);
  useEffect(() => {
    if (!virtualized || !active) return;
    const onSelectionChange = () => {
      const host = pane.current;
      const sel = window.getSelection();
      if (!host || !sel || !sel.rangeCount || sel.isCollapsed) {
        if (!selecting.current) setSelectionSpan(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const toBlockId = (node: Node) => {
        const el =
          node instanceof Element ? node : node.parentElement;
        const row = el?.closest<HTMLElement>("[data-virtual-id]");
        return row && host.contains(row) ? row.dataset.virtualId : undefined;
      };
      const startId = toBlockId(range.startContainer);
      const endId = toBlockId(range.endContainer);
      if (startId && endId) {
        setSelectionSpan((prev) =>
          prev && prev.startId === startId && prev.endId === endId
            ? prev
            : { startId, endId },
        );
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () =>
      document.removeEventListener("selectionchange", onSelectionChange);
  }, [virtualized, active]);
  // Absence means expanded, including notes matched after translations arrive.
  const [noteChoices, setNoteChoices] = useState(
    () => new Map<string, boolean>(),
  );
  const [noteDocument, setNoteDocument] = useState(doc.id);
  if (noteDocument !== doc.id) {
    setNoteDocument(doc.id);
    setNoteChoices(new Map());
  }
  const setNotesOpen = useCallback(
    (ids: Iterable<string>, expanded: boolean) => {
      setNoteChoices((previous) => {
        const next = new Map(previous);
        for (const id of ids) {
          next.delete(id);
          next.set(id, expanded);
        }
        return next;
      });
    },
    [],
  );
  const openNotes = useMemo(() => {
    const open = new Set(notes.ids);
    for (const [id, expanded] of noteChoices) {
      // Escape prioritizes the most recently opened note.
      if (open.delete(id) && expanded) open.add(id);
    }
    return open;
  }, [notes.ids, noteChoices]);
  const allOpen = openNotes.size === notes.ids.size;
  const noteButton = (note: PDFBlock, first?: string) => {
    const expanded = openNotes.has(note.id);
    return (
      <Button
        variant="ghost"
        className="pdf-footnote-toggle"
        aria-expanded={expanded}
        aria-label={expanded ? t("收起脚注") : t("展开脚注")}
        onClick={(event) => {
          event.stopPropagation();
          setNotesOpen([note.id], !expanded);
        }}
      >
        {!expanded &&
          (notes.ranges.has(owners.get(note.id) ?? note.id) ? (
            // Generated preview text must not shift saved paragraph offsets.
            <span
              className="truncate"
              data-note-preview={footnotePreview(note, first)}
            />
          ) : (
            <span className="truncate">{footnotePreview(note, first)}</span>
          ))}
        {expanded ? <ChevronDown /> : <ChevronRight />}
      </Button>
    );
  };
  const showNotes = mode !== "source" || reflow;
  const noteAction = allOpen ? t("收起全部脚注") : t("展开全部脚注");
  useEffect(() => {
    if (!active || !showNotes || !openNotes.size) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(
          '[role="dialog"], [data-slot="popover-content"], [role="menu"]',
        )
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, [contenteditable]")) return;
      const current =
        target?.closest<HTMLElement>("[data-footnote]")?.dataset.footnote;
      const id =
        current && openNotes.has(current)
          ? current
          : Array.from(openNotes).at(-1);
      if (id) {
        event.preventDefault();
        setNotesOpen([id], false);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [active, showNotes, openNotes, setNotesOpen]);
  const searchBlockIds = useMemo(
    () => [
      ...new Set(
        searchResults
          .map((result) => result.blockId)
          .filter((id): id is string => !!id),
      ),
    ],
    [searchResults],
  );
  const searchHits = useMemo(() => new Set(searchBlockIds), [searchBlockIds]);
  // Paragraphs whose current translation carries a saved translation mark.
  const targetMarks = useMemo(() => {
    const ids = new Set<string>();
    if (!layered) return ids;
    for (const annotation of annotations) {
      const mark =
        annotation.location.type === "pdf"
          ? annotation.location.translation
          : undefined;
      for (const range of mark ? (mark.ranges ?? [mark]) : [])
        if (
          range.sentenceIndexes.length &&
          range.sourceHash === byId.get(range.blockId)?.sourceHash
        )
          ids.add(range.blockId);
    }
    return ids;
  }, [annotations, byId, layered]);
  const levelMarks = useMemo(() => {
    const ids = new Set<string>();
    if (layered) {
      for (const { location } of annotations) {
        if (location.type !== "pdf") continue;
        for (const range of location.level?.ranges ?? [])
          ids.add(range.blockId);
      }
    }
    return ids;
  }, [annotations, layered]);
  const sourceMarks = useMemo(() => {
    const ids = new Set<string>();
    if (!layered) return ids;
    for (const { location } of annotations) {
      if (location.type !== "pdf") continue;
      for (const anchor of location.sourceAnchors ?? [])
        ids.add(anchor.blockId);
      for (const part of location.sentenceLink?.parts ?? [])
        ids.add(part.blockId);
      if (location.rects?.length) {
        for (const b of blocks)
          if (
            b.page === location.page &&
            location.rects.some((r) => overlap(r, b.bounds) > 0)
          )
            ids.add(b.id);
      }
    }
    return ids;
  }, [annotations, blocks, layered]);
  const figures = useMemo(
    () => figureNotes(annotations, blocks),
    [annotations, blocks],
  );
  useEffect(() => {
    engine?.setSearchBlocks?.(searchBlockIds);
  }, [engine, searchBlockIds]);
  useEffect(() => {
    if (pane.current) return installTranslationSelectionHighlight(pane.current);
  }, [mode, doc.id]);
  const translate = async (blockId: string, convert = false) => {
    try {
      if (convert) await api.convert(doc.id, blockId);
      else await api.translate(doc.id, blockId, true);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const targetNode = (id: string, translation?: TranslationLocation) => {
    // A translated sentence stays in the first row even when its source is
    // on a later page. Keep the physical anchor for progress and PDF comparison.
    const ownerId =
      layered && translation ? translation.blockId : (owners.get(id) ?? id);
    const row = virtualRowNodes.current.get(ownerId);
    if (row?.isConnected) {
      if (row.matches(blockSelector)) return row;
      return row.querySelector<HTMLElement>(blockSelector) ?? undefined;
    }
    const attr = reflow ? "data-reflow-block" : "data-translation-block";
    return (
      pane.current?.querySelector<HTMLElement>(
        `[${attr}=${JSON.stringify(ownerId)}]`,
      ) ?? undefined
    );
  };
  const joinedPosition = (node: HTMLElement, anchor: PDFReadingAnchor) => {
    const row = byId.get(nodeBlockId(node)!);
    if (layered || !row?.group) return;
    const block = blockIndexRef.current.blocksById.get(anchor.blockId);
    if (!block) return;
    const offset = anchor.fraction * block.text.length;
    let closest: { index: number; fraction: number } | undefined;
    let distance = Infinity;
    for (const [index, sentence] of row.sentences.entries()) {
      const parts = sentence.parts;
      if (!parts) continue;
      let preceding = 0;
      for (const part of parts) {
        if (part.blockId === block.id) {
          // Whitespace between sentences belongs to the nearest endpoint.
          const at = Math.max(part.start, Math.min(part.end, offset));
          const gap = Math.abs(at - offset);
          if (gap < distance) {
            const total = parts.reduce((n, p) => n + p.end - p.start, 0);
            if (!total) continue;
            closest = {
              index,
              fraction: (preceding + at - part.start) / total,
            };
            if (!gap) return closest;
            distance = gap;
          }
        }
        preceding += part.end - part.start;
      }
    }
    return closest;
  };
  // The folded article remains the reading surface. Highlight the actual PDF
  // block, scrolling the original only when that paragraph is out of view.
  const linkedRow = useRef<HTMLElement | undefined>(undefined);
  const mapPreview = useRef<string>(undefined);
  const compareBlock = useCallback(
    (id: string, row?: HTMLElement) => {
      if (!comparing || !engine) return;
      const block = blocksById.get(id);
      if (!block) return;
      if (
        linkedRow.current?.dataset.reflowBlock !==
          (row?.dataset.reflowBlock ?? id) ||
        !linkedRow.current?.isConnected
      ) {
        linkedRow.current?.removeAttribute("data-compared");
        linkedRow.current = row ?? targetNode(id);
        linkedRow.current?.setAttribute("data-compared", "");
      }
      engine.hoverBlock?.(id);
      if (
        !engine.isNear?.(
          {
            type: "pdf",
            page: block.page,
            x: block.bounds.x + block.bounds.width / 2,
            y: block.bounds.y + block.bounds.height / 2,
          },
          "point",
        )
      ) {
        control.current.following("source");
        void engine.followBlock?.({ blockId: id, fraction: 0.5 });
      }
    },
    [comparing, engine, blocksById, owners],
  );
  const previewBlock = useCallback(
    (id: string) => {
      if (mapOpen) mapPreview.current = id;
      compareBlock(id);
    },
    [mapOpen, compareBlock],
  );

  useEffect(() => {
    if (!layered || !engine || !active) return;
    if (!mapOpen) mapPreview.current = undefined;
    let cancelled = false;
    void layoutSettled().then(() => {
      if (cancelled) return;
      const anchor = reading.current;
      if (mapOpen) {
        const id =
          mapPreview.current ?? anchor?.blockId ?? visibleBlocks[0]?.id;
        if (id) compareBlock(id);
        return;
      }
      if (anchor) followTranslation(anchor);
      else if (!unparsed.current && visibleBlocks[0])
        compareBlock(visibleBlocks[0].id);
    });
    return () => {
      cancelled = true;
      linkedRow.current?.removeAttribute("data-compared");
      linkedRow.current = undefined;
      engine.hoverBlock?.(null);
    };
  }, [
    layered,
    mapOpen,
    comparing,
    engine,
    active,
    compareBlock,
    visibleBlocks,
    swapped,
  ]);
  const followTranslation = async (
    anchor: PDFReadingAnchor,
    translation?: TranslationLocation,
    options: { smooth?: boolean; center?: boolean } = {},
  ): Promise<void> => {
    const sentenceIndex = translation?.sentenceIndexes[0];
    const host = pane.current;
    if (!host) return;
    let node = targetNode(anchor.blockId, translation);
    let position: { index: number; fraction: number } | undefined;
    const saved = levelSentence.current;
    // Only restore this exact reading position while its translation is shown.
    // A new jump, changed translation or switch to source uses its own row.
    if (
      layered &&
      !translation &&
      saved?.anchor === anchor &&
      byId.get(saved.row.blockId) === saved.row
    ) {
      const owner = targetNode(saved.row.blockId);
      if (owner?.querySelector(`[data-sentence="${saved.index}"]`)) {
        node = owner;
        position = saved;
      }
    }
    let preLockedOperation: number | undefined;
    if (!node && virtualizedRef.current) {
      const ownerId = owners.get(anchor.blockId) ?? anchor.blockId;
      const idx = virtualMetrics.indexOf(ownerId);
      if (idx < 0) return;
      cancelTranslationMotion();
      const motion = translationMotion.current;
      preLockedOperation = motion.operation;
      motion.moving = true;
      motion.blockId = anchor.blockId;
      control.current.following("translation");
      const estimatedTop = Math.max(
        0,
        paneInsetTop.current +
          virtualMetrics.offsetOf(idx) -
          (options.center
            ? Math.max(0, (host.clientHeight - virtualMetrics.heightOf(idx)) / 2)
            : host.clientHeight * 0.5 -
              virtualMetrics.heightOf(idx) * anchor.fraction),
      );
      setPinnedJumpBlock(ownerId);
      setVirtualWindow(
        virtualMetrics.visibleRange(
          Math.max(0, estimatedTop - paneInsetTop.current),
          host.clientHeight,
        ),
      );
      host.scrollTop = estimatedTop;
      await layoutSettled();
      if (preLockedOperation !== motion.operation || pane.current !== host)
        return;
      node = targetNode(anchor.blockId, translation);
      if (!node) {
        motion.moving = false;
        return;
      }
    }
    if (!node) return;
    compareBlock(anchor.blockId, node);
    control.current.following("translation");
    if (sentenceIndex === undefined) position ??= joinedPosition(node, anchor);
    // In bilingual reflow the source precedes its translation in DOM order.
    const target =
      sentenceIndex !== undefined
        ? (node.querySelector<HTMLElement>(
            `[data-sentence="${sentenceIndex}"]`,
          ) ??
          node.querySelector<HTMLElement>(
            `[data-source-sentence="${sentenceIndex}"]`,
          ) ??
          node)
        : position
          ? (node.querySelector<HTMLElement>(
              `[data-sentence="${position.index}"], [data-source-sentence="${position.index}"]`,
            ) ?? node)
          : node;
    const fraction =
      target === node ? anchor.fraction : (position?.fraction ?? 0);
    const viewport = target.closest<HTMLElement>(
      '.pdf-footnote-panel > [data-slot="scroll-area-viewport"]',
    );
    // Position the content inside the note, then align only its visible box
    // in the reader. A long note can span several reader heights.
    const r = (viewport ?? target).getBoundingClientRect(),
      v = host.getBoundingClientRect();
    let offset = r.height * fraction;
    if (viewport) {
      const content = target.getBoundingClientRect();
      const point = content.top - r.top + content.height * fraction;
      const before = viewport.scrollTop;
      viewport.scrollTop += point - r.height / 2;
      // At either end the inner scroller clamps. Align the remaining offset
      // in the outer pane, without counting the hidden part twice.
      offset = Math.max(
        0,
        Math.min(r.height, point - (viewport.scrollTop - before)),
      );
    }
    const top =
      host.scrollTop +
      r.top -
      v.top -
      (options.center
        ? Math.max(0, (v.height - r.height) / 2)
        : v.height * 0.5 - offset);
    if (
      preLockedOperation === undefined &&
      translationMotion.current.moving &&
      translationMotion.current.blockId === anchor.blockId &&
      !options.center
    )
      return;
    if (preLockedOperation === undefined) cancelTranslationMotion();
    if (!options.smooth || preLockedOperation !== undefined) {
      host.scrollTop = top;
      if (preLockedOperation === translationMotion.current.operation) {
        translationMotion.current.moving = false;
        control.current.following("translation");
      }
      return;
    }
    const motion = translationMotion.current;
    const operation = motion.operation;
    motion.moving = true;
    motion.blockId = anchor.blockId;
    return animatePDFScroll(
      host,
      options.center
        ? host.scrollLeft + r.left - v.left + r.width / 2 - host.clientWidth / 2
        : host.scrollLeft,
      top,
      () => operation !== motion.operation || pane.current !== host,
      () => {},
    ).finally(() => {
      if (operation === motion.operation) {
        motion.moving = false;
        // Ignore the last programmatic scroll event; fresh input releases this.
        control.current.following("translation");
      }
    });
  };
  const focusBlock = (
    block: PDFBlock,
    origin: "source" | "translation",
    translation?: TranslationLocation,
  ) => {
    settled.cancel();
    input(origin);
    const motion = explicitFocus.current;
    const operation = motion.operation;
    motion.moving = true;
    setFocusedBlock(block.id);
    const anchor = { blockId: block.id, fraction: 0.5 };
    pinPage(block.page);
    recordReading(anchor);
    // Both panels center their own geometry; a tall translation must not shift
    // a short original away from its center (or vice versa).
    const source =
      mode !== "translation" && !reflow
        ? engine?.focusBlock?.(block.id, mode)
        : undefined;
    const translated =
      mode !== "source" || reflow
        ? followTranslation(anchor, translation, { smooth: true, center: true })
        : undefined;
    const completed = Promise.all([source, translated])
      .catch((e) => toast.error(e.message))
      .finally(() => {
        if (operation === motion.operation) {
          motion.moving = false;
          setFocusedBlock(undefined);
          control.current.following(origin);
        }
      });
    events.location(
      blockLocation(block),
      block.page /
        (engine?.getPageCount?.() || Math.max(1, ...blocks.map((b) => b.page))),
    );
    return completed;
  };
  const sentenceBlock = (id: string, index: number) =>
    state.current.translations.find((t) => t.blockId === id)?.sentences[index]
      ?.parts?.[0]?.blockId;
  const focusTranslation = (block: PDFBlock, index?: number) => {
    const id = index === undefined ? undefined : sentenceBlock(block.id, index);
    const member = id && state.current.blocks.find((b) => b.id === id);
    void focusBlock(member || block, "translation");
  };
  const locationBlock = (location: DocumentLocation) => {
    if (location.type !== "pdf") return;
    const readable = state.current.blocks.filter(
      (b) => !isPDFPageDecoration(b),
    );
    const linked =
      (location.reflowPosition?.page === location.page
        ? location.reflowPosition.blockId
        : undefined) ??
      location.level?.ranges?.[0]?.blockId ??
      location.reflowBlockId ??
      (location.translation?.sentenceIndexes.length
        ? sentenceBlock(
            location.translation.blockId,
            location.translation.sentenceIndexes[0],
          )
        : undefined) ??
      location.translation?.blockId ??
      location.sourceAnchors?.[0]?.blockId ??
      location.sentenceLink?.parts[0]?.blockId;
    const page = readable.filter((b) => b.page === location.page);
    // Saved selections carry rects rather than x/y; the first marked line
    // decides the paragraph, never the page origin.
    const rect = location.rects?.[0] ?? location.sourceAnchors?.[0]?.bounds;
    const covering =
      rect &&
      page
        .map((b) => ({ block: b, area: overlap(rect, b.bounds) }))
        .filter((c) => c.area > 0)
        .sort((a, b) => b.area - a.area)[0]?.block;
    const x = location.x ?? (rect ? rect.x + rect.width / 2 : 0),
      y = location.y ?? (rect ? rect.y + rect.height / 2 : 0);
    return (
      readable.find((b) => b.id === linked) ??
      covering ??
      page.sort((a, b) => {
        const distance = (block: PDFBlock) =>
          Math.max(
            block.bounds.y - y,
            y - block.bounds.y - block.bounds.height,
            0,
          ) +
          Math.max(
            block.bounds.x - x,
            x - block.bounds.x - block.bounds.width,
            0,
          ) *
            2;
        return distance(a) - distance(b);
      })[0]
    );
  };
  const startJump = () => {
    setMapOpen(false);
    settled.cancel();
    input(mode === "translation" || reflow ? "translation" : "source");
  };
  // Explicit navigation reveals only the owning block, even under a shared marker.
  const noteAt = (blockId: string, location: DocumentLocation) => {
    const owner = owners.get(blockId) ?? blockId;
    const ranges = notes.ranges.get(owner);
    if (!ranges) return owner;
    const index =
      location.type === "pdf"
        ? location.translation?.sentenceIndexes[0]
        : undefined;
    return index === undefined ? blockId : ranges.get(index)?.id;
  };
  const revealNote = (blockId: string, location: DocumentLocation) => {
    const id = noteAt(blockId, location);
    if (!showNotes || !id || !notes.ids.has(id) || openNotes.has(id)) return;
    setNotesOpen([id], true);
    return layoutSettled();
  };
  const go = async (location: DocumentLocation, jump = false) => {
    const total = engine?.getPageCount?.();
    if (
      location.type !== "pdf" ||
      !Number.isInteger(location.page) ||
      location.page < 1 ||
      (total && location.page > total)
    )
      return;
    startJump();
    const operation = explicitFocus.current.operation;
    pinPage(location.page);
    const block = locationBlock(location);
    if (
      block &&
      jump &&
      doc.library === "papers" &&
      (location.level ||
        (layered &&
          (location.sourceAnchors?.length ||
            location.rects?.length ||
            location.translation)))
    ) {
      const expanded: LevelJump["expanded"] = new Map();
      for (const anchor of location.sourceAnchors ?? [])
        expanded.set(anchor.blockId, "source");
      if (location.translation)
        expanded.set(location.translation.blockId, "target");
      for (const range of location.translation?.ranges ?? [])
        expanded.set(range.blockId, "target");
      const blockIds = new Set([block.id, ...expanded.keys()]);
      for (const range of location.level?.ranges ?? []) {
        blockIds.add(range.blockId);
        // The summary and its original sentences were visible together.
        if (expanded.get(range.blockId) === "source")
          expanded.set(range.blockId, "quotes");
      }
      const reveal = () =>
        setLevelJump({
          expanded:
            location.level ||
            (location.sourceAnchors?.length && location.translation)
              ? expanded
              : undefined,
          detail: location.level?.detail ?? "full",
          side:
            location.level?.side ??
            (location.translation ? "target" : "source"),
          blockIds,
        });
      if (!layered) {
        reveal();
        recordReading({ blockId: block.id, fraction: 0.5 });
        changeMode("levels");
        return;
      }
      // Render the marked side before measuring the destination sentence.
      flushSync(reveal);
    }
    if (block) {
      const mounting = revealNote(block.id, location);
      if (mounting) {
        await mounting;
        if (operation !== explicitFocus.current.operation) return;
      }
      const anchor = {
        blockId: block.id,
        fraction:
          location.y === undefined
            ? 0
            : Math.max(
                0,
                Math.min(
                  1,
                  (location.y - block.bounds.y) / (block.bounds.height || 1),
                ),
              ),
      };
      recordReading(anchor);
      const following = followTranslation(anchor, location.translation);
      publishReading(anchor);
      if (reflow) await following;
    } else {
      reading.current = undefined;
      unparsed.current = comparing ? location : undefined;
      progressSeeded.current = true;
      // Parsed blocks can lag behind valid jumps to unparsed pages.
      state.current.events.location(
        location,
        location.page / (total || Math.max(location.page, pageCount)),
      );
    }
    if (!reflow || (comparing && !block)) {
      explicitFocus.current.moving = true;
      try {
        await (jump && engine?.jumpToAnnotation
          ? engine.jumpToAnnotation(location)
          : engine?.goTo(location));
      } finally {
        if (operation === explicitFocus.current.operation)
          explicitFocus.current.moving = false;
      }
    }
    if (!jump || !block) return;
    // Translations far off screen carry estimated heights (content-visibility);
    // place the paragraph again once the jump has laid them out.
    await layoutSettled();
    if (operation === explicitFocus.current.operation)
      followTranslation(
        reading.current ?? { blockId: block.id, fraction: 0 },
        location.translation,
      );
  };
  // Distant paragraphs are measured from estimated heights (content-visibility)
  // or before a zoom re-lays the pages, so a focus straight there misses on
  // the first try. Jump close first, let the layout settle, then focus.
  const focusRequest = useRef(0);
  const focus = async (location: DocumentLocation) => {
    const request = ++focusRequest.current;
    const layoutStillCurrent = async () => {
      const operation = explicitFocus.current.operation;
      await layoutSettled();
      return (
        request === focusRequest.current &&
        operation === explicitFocus.current.operation
      );
    };
    if (layered) {
      const hit = searchResults.find((r) => r.location === location);
      if (mapOpen || (hit && (levelJump || hit !== focusedHit))) {
        // Reveal the active text and language before measuring even a nearby hit.
        flushSync(() => {
          setMapOpen(false);
          if (hit) setLevelJump(undefined);
          setFocusedHit(hit);
        });
        if (!(await layoutStillCurrent())) return;
      } else if (!hit) setFocusedHit(undefined);
    }
    const block = locationBlock(location);
    const id = block && noteAt(block.id, location);
    if (
      block &&
      ((id && notes.ids.has(id) && !openNotes.has(id)) ||
        !facade.current?.isNear?.(location))
    ) {
      await go(location);
      // Reader input while the layout settles supersedes this jump.
      if (!(await layoutStillCurrent())) return;
    }
    const completed = block
      ? focusBlock(
          block,
          state.current.mode === "translation" || state.current.reflow
            ? "translation"
            : "source",
          location.type === "pdf" &&
            ((layered && location.translation?.blockId !== block.id) ||
              (id && notes.ids.has(id)))
            ? location.translation
            : undefined,
        )
      : go(location);
    const operation = explicitFocus.current.operation;
    await completed;
    if (operation !== explicitFocus.current.operation) return;
    if (
      location.type === "pdf" &&
      !(location.translation && location.quoteContext) &&
      mode !== "translation" &&
      !reflow
    )
      engine?.flashReference?.(location, location.quote ?? "");
  };
  // Keep the public adapter usable by TOC, notes and page navigation in all modes.
  const facade = useRef<ReaderAdapter | undefined>(undefined);
  const outline = useRef<TOCItem[]>([]);
  // The PDF engine is hidden while reflowed; mark the visible source text.
  const flash = (location: DocumentLocation, text: string) => {
    const block = location.type === "pdf" && locationBlock(location);
    if (block && pane.current)
      flashReflowReference(pane.current, block.id, location.quote || text);
  };
  const actions = useRef({ go, focus, flash, startJump, targetNode });
  actions.current = { go, focus, flash, startJump, targetNode };
  useEffect(() => {
    if (!root.current || !engine) return;
    return installCitationHover(
      root.current,
      async (blockId, label) => {
        if (label.startsWith("figure:")) {
          const block = figureTarget(blocks, label.slice(7));
          return block
            ? {
                type: "pdf" as const,
                page: block.page,
                x: block.bounds.x,
                y: block.bounds.y,
              }
            : undefined;
        }
        return (
          (await engine.resolveCitation?.(blockId, label)) ??
          numberedReference(blocks, label)
        );
      },
      async (location, anchor) => {
        await engine.previewCitation?.(location, anchor);
      },
      () => engine.hideCitationPreview?.(),
    );
  }, [engine, blocks, mode]);
  // Reflowed paragraphs share the EPUB paragraph box: hover outline, copy and
  // ask-AI actions, and an optional click-to-focus movement.
  const reflowAction = (block: PDFBlock, action: PDFBlockAction) => {
    if (action === "copy" && !block.image) {
      const translation = state.current.translations.find(
        (t) => t.blockId === block.id,
      );
      void copyText(reflowBlockText(block.text, translation));
      return;
    }
    state.current.events.blockAction?.(block, action);
  };
  const overlay = useRef<EPUBBlockOverlay<PDFBlock> | undefined>(undefined);
  useEffect(() => {
    const host = pane.current;
    if (!reflow || !host) return;
    const value: EPUBBlockOverlay<PDFBlock> = new EPUBBlockOverlay<PDFBlock>(
      host,
      () => {},
      (id) => {
        if (state.current.theme.blockFocus !== false) void value.focus(id);
      },
      () => state.current.blocks,
      reflowAction,
      layered ? undefined : paragraphToolsFor,
      layered ? levelImage : undefined,
    );
    overlay.current = value;
    return () => {
      overlay.current = undefined;
      // Its action buttons are a React root; unmount it outside this commit.
      queueMicrotask(() => value.destroy());
    };
  }, [reflow, layered, doc.id]);
  useEffect(() => {
    const value = new TranslationHover<PDFBlock>(
      reflow
        ? reflowAction
        : (block, action) =>
            translationBlockAction(
              block,
              action,
              state.current.translations.find((t) => t.blockId === block.id),
              (b, a, translation) =>
                state.current.events.blockAction?.(b, a, translation),
            ),
      () => rowEvents.leave(),
      paragraphToolsFor,
    );
    paragraphHover.current = value;
    return () => {
      paragraphHover.current = undefined;
      value.destroy();
    };
  }, [reflow, doc.id]);
  useEffect(() => {
    paragraphHover.current?.refresh();
    overlay.current?.refresh();
  }, [translations, processing?.enabled, processing?.status, sourceOnly]);
  const visitCitation = async (blockId: string, label: string) => {
    try {
      if (label.startsWith("figure:")) {
        const block = figureTarget(blocks, label.slice(7));
        if (!block)
          throw new Error(
            t("未找到图 {{label}} 的位置", { label: label.slice(7) }),
          );
        if (facade.current) events.internalLink?.(facade.current.getLocation());
        focusBlock(block, "translation");
        return;
      }
      const target =
        (await engine?.resolveCitation?.(blockId, label)) ??
        numberedReference(blocks, label);
      if (!target)
        throw new Error(t("未找到参考论文 [{{label}}] 的位置", { label }));
      if (facade.current) events.internalLink?.(facade.current.getLocation());
      await go(target);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const ready = (adapter: ReaderAdapter, toc: TOCItem[]) => {
    outline.current = toc;
    setEngine(adapter);
    facade.current = new Proxy(adapter, {
      get(target, key) {
        if (key === "prepareAnnotation")
          return async (value: ReaderSelection) => {
            if (value.location.type !== "pdf") return value;
            // Keep navigation metadata, but never persist a cross-side mark.
            const { sentenceLink: _, ...location } = value.location;
            return { ...value, location };
          };
        if (key === "goTo")
          return (l: DocumentLocation) => actions.current.go(l);
        if (key === "flashReference" && state.current.reflow)
          return (l: DocumentLocation, text: string) =>
            actions.current.flash(l, text);
        if (key === "search")
          return async (query: string) => {
            const current = state.current;
            if (!current.blocks.length) return target.search(query);
            const found = searchPDFBlocks(
              query,
              current.blocks,
              current.translations,
            );
            const parsedPages = new Set(
              current.blocks.map((block) => block.page),
            );
            if (
              parsedPages.size >= (target.getPageCount?.() ?? parsedPages.size)
            )
              return found;
            const unparsed = (await target.search(query)).filter(
              (result) =>
                result.location.type === "pdf" &&
                !parsedPages.has(result.location.page),
            );
            return [...found, ...unparsed].slice(0, 100);
          };
        if (key === "focusLocation")
          return (l: DocumentLocation) => actions.current.focus(l);
        if (key === "jumpToAnnotation")
          return (l: DocumentLocation) => actions.current.go(l, true);
        if (key === "next" || key === "previous")
          return () => {
            if (!state.current.blocks.length && !unparsed.current) {
              if (state.current.reflow) return Promise.resolve();
              actions.current.startJump();
              return target[key]();
            }
            const block = state.current.blocks.find(
              (b) => b.id === reading.current?.blockId,
            );
            const current =
              block?.page ??
              unparsed.current?.page ??
              (state.current.reflow
                ? 1
                : (target.getLocation() as { page: number }).page);
            return actions.current.go({
              type: "pdf",
              page: Math.max(1, current + (key === "next" ? 1 : -1)),
            });
          };
        if (
          key === "getLocation" &&
          (state.current.mode === "translation" || state.current.reflow)
        )
          return () => {
            const block = state.current.blocks.find(
              (b) => b.id === reading.current?.blockId,
            );
            return block
              ? blockLocation(block, reading.current?.fraction)
              : state.current.reflow
                ? (unparsed.current ?? { type: "pdf", page: 1 })
                : target.getLocation();
          };
        if (
          key === "isNear" &&
          (state.current.mode === "translation" || state.current.reflow)
        )
          return (location: DocumentLocation) => {
            const block = locationBlock(location),
              host = pane.current;
            if (!block || !host || location.type !== "pdf") return false;
            const node = actions.current.targetNode(
              block.id,
              location.translation,
            );
            if (!node) return false;
            const rect = node.getBoundingClientRect(),
              view = host.getBoundingClientRect();
            const fraction = Math.max(
              0,
              Math.min(
                1,
                ((location.y ?? block.bounds.y) - block.bounds.y) /
                  (block.bounds.height || 1),
              ),
            );
            return (
              Math.abs(
                rect.top + rect.height * fraction - view.top - view.height / 2,
              ) <
              view.height / 4
            );
          };
        if (key === "clearSelection")
          return () => {
            window.getSelection()?.removeAllRanges();
            selection.current = null;
            void target.focusSentences?.("", []);
            state.current.events.selection(null);
            target.clearSelection();
          };
        if (key === "getSelection")
          return () => selection.current ?? target.getSelection();
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    onReady(facade.current, toc);
  };
  useLayoutEffect(() => {
    if (progressSeeded.current || reading.current) return;
    if (doc.progress?.type !== "pdf") {
      progressSeeded.current = true;
      return;
    }
    const block = locationBlock(doc.progress);
    if (!block) return;
    const y = doc.progress.y;
    reading.current = {
      blockId: block.id,
      fraction:
        (block.label === "footnote" || block.label === "vision_footnote") &&
        y !== undefined &&
        block.bounds.height > 0
          ? Math.max(0, Math.min(1, (y - block.bounds.y) / block.bounds.height))
          : 0.5,
    };
    progressSeeded.current = true;
  }, [blocks, doc.id]);
  const activeLayout = useRef<{
    readingMode: ReadingMode;
    paneMode: string;
    reflow: boolean;
    docId: string;
    typographyKey: string;
  } | null>(null);
  useLayoutEffect(() => {
    if (!active) {
      if (sourceReturnOperation.current !== undefined) {
        engine?.discardSourceZoom?.();
        sourceView.current = undefined;
        sourceReturnOperation.current = undefined;
      }
      cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = 0;
      cancelTranslationMotion();
      deferredFocus.cancel();
      explicitFocus.current.operation++;
      engine?.cancelBlockFocus?.();
      setPopup(undefined);
      return;
    }
    const previous = activeLayout.current;
    const layoutChanged =
      !previous ||
      previous.readingMode !== readingMode ||
      previous.paneMode !== paneMode ||
      previous.reflow !== reflow ||
      previous.docId !== doc.id ||
      previous.typographyKey !== typographyKey;
    activeLayout.current = {
      readingMode,
      paneMode,
      reflow,
      docId: doc.id,
      typographyKey,
    };
    if (layoutChanged) {
      input(paneMode === "translation" ? "translation" : "source", true);
      cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = 0;
      pendingRestore.current = true;
      reflowRestored.current = false;
      // Typography changes rewrap the same sentence. Keep its anchor identity
      // so followTranslation can verify the row and the rendered translation.
      const keepSentence =
        layered &&
        previous?.readingMode === readingMode &&
        previous.docId === doc.id &&
        previous.typographyKey !== typographyKey &&
        levelSentence.current?.anchor === reading.current;
      if (reading.current && !keepSentence) {
        const label = blocks.find(
          (b) => b.id === reading.current?.blockId,
        )?.label;
        if (label !== "footnote" && label !== "vision_footnote")
          reading.current = { ...reading.current, fraction: 0.5 };
      }
      engine?.cancelBlockFocus?.();
    }
    setPopup(undefined);
    return () => {
      cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = 0;
      cancelTranslationMotion();
      deferredFocus.cancel();
      explicitFocus.current.operation++;
      engine?.cancelBlockFocus?.();
    };
  }, [readingMode, paneMode, reflow, active, doc.id, typographyKey]);
  // A late translation snapshot can move notes after initial restoration.
  // Ignore text-only updates and let active navigation own its scroll.
  const previousParents = useRef(notes.parents);
  useLayoutEffect(() => {
    const before = previousParents.current;
    if (before === notes.parents) return;
    previousParents.current = notes.parents;
    const anchor = reading.current;
    if (
      !active ||
      !anchor ||
      (mode === "source" && !reflow) ||
      pendingRestore.current ||
      selecting.current ||
      explicitFocus.current.moving ||
      translationMotion.current.moving
    )
      return;
    let changed = before.size !== notes.parents.size;
    if (!changed) {
      for (const [id, parent] of before) {
        if (notes.parents.get(id) !== parent) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    const parent =
      !openNotes.has(anchor.blockId) && notes.parents.get(anchor.blockId);
    void followTranslation(
      parent ? { blockId: parent, fraction: 0.5 } : anchor,
    );
  });
  // Wait for the saved paragraph before restoring reflow progress.
  const reflowRestored = useRef(false);
  useLayoutEffect(() => {
    if (!engine || !active) return;
    hoverOwner.current = undefined;
    paragraphHover.current?.clear();
    engine.hoverBlock?.(null);
    const layoutChanged = previousPaneMode.current !== paneMode;
    previousPaneMode.current = paneMode;
    let cancelled = false;
    selection.current = null;
    events.selection(null);
    window.getSelection()?.removeAllRanges();
    void engine.focusSentences?.("", []);
    // Automatic restoration respects a manual collapse. Explicit jumps still reveal the note.
    const saved = reading.current;
    if (saved && !openNotes.has(saved.blockId)) {
      const owner = notes.parents.get(saved.blockId);
      if (owner) reading.current = { ...saved, blockId: owner };
    }
    const anchor = reading.current;
    const operation = explicitFocus.current.operation;
    // Late parsed blocks can restart this effect before the two layout frames
    // finish. Keep the original operation until the return actually runs.
    if (paneMode !== "source") sourceReturnOperation.current = undefined;
    else if (layoutChanged && sourceView.current)
      sourceReturnOperation.current = operation;
    const sourceOperation = sourceReturnOperation.current;
    const restoringSource = sourceOperation !== undefined;
    const restore = async () => {
      if (!pendingRestore.current) return;
      if (reflow) {
        restoreReflow();
        return;
      }
      let restored: boolean | undefined;
      if (layoutChanged || restoringSource) {
        if (restoringSource && sourceView.current) {
          const saved = sourceView.current;
          sourceView.current = undefined;
          restored = engine.restoreSourceZoom?.(
            !saved.changedFrom
              ? "saved"
              : saved.changedFrom === "translation" && anchor
                ? "paragraph"
                : "current",
          );
          if (restored) {
            // The viewport already owns the position. Do not replace it with
            // an anchor produced by automatic following in the other mode.
            const current = saved.changedFrom ? anchor : saved.anchor;
            reading.current = current;
            pendingRestore.current = false;
            const block = blocks.find((block) => block.id === current?.blockId);
            if (block && current) {
              pinPage(block.page);
              publishReading(current);
            }
            return;
          }
        }
        if (restored === undefined) {
          // Keep the usual fit-width path when there was no source snapshot.
          events.zoom?.("width");
          await engine.setTheme({ ...state.current.theme, zoom: "width" });
          if (cancelled || operation !== explicitFocus.current.operation)
            return;
        }
      }
      if (anchor && !blocks.some((block) => block.id === anchor.blockId))
        return;
      if (!anchor && doc.progress?.type === "pdf" && !progressSeeded.current)
        return;
      if (mode !== "translation" && anchor) {
        await engine.followBlock?.(anchor);
      }
      if (
        !cancelled &&
        operation === explicitFocus.current.operation &&
        mode !== "source" &&
        anchor
      )
        followTranslation(anchor);
      if (
        !cancelled &&
        operation === explicitFocus.current.operation &&
        anchor
      ) {
        pendingRestore.current = false;
        const block = blocks.find((block) => block.id === anchor.blockId);
        if (block) pinPage(block.page);
        publishReading(anchor);
      } else if (
        !anchor &&
        !cancelled &&
        operation === explicitFocus.current.operation
      ) {
        pendingRestore.current = false;
      }
    };
    const apply = () =>
      void restore().catch((e) => {
        if (!cancelled) toast.error(e.message);
      });
    let frame = 0;
    if (layoutChanged || restoringSource) {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (cancelled) return;
          if (restoringSource) sourceReturnOperation.current = undefined;
          if (
            (sourceOperation ?? operation) === explicitFocus.current.operation
          )
            apply();
          else if (restoringSource && sourceView.current) {
            engine.discardSourceZoom?.();
            sourceView.current = undefined;
          }
        });
      });
    } else apply();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      engine.hoverBlock?.(null);
    };
  }, [
    readingMode,
    paneMode,
    engine,
    active,
    reflow,
    blocks,
    doc.id,
    typographyKey,
  ]);
  const restoreReflow = () => {
    if (
      !active ||
      !state.current.reflow ||
      reflowRestored.current ||
      !pane.current
    )
      return;
    const anchor = reading.current;
    const anchorOwner = anchor
      ? (owners.get(anchor.blockId) ?? anchor.blockId)
      : undefined;
    if (
      anchor &&
      !targetNode(anchor.blockId) &&
      !(
        virtualizedRef.current &&
        anchorOwner &&
        virtualMetrics.indexOf(anchorOwner) >= 0
      )
    )
      return;
    if (!anchor && doc.progress?.type === "pdf" && !progressSeeded.current)
      return;
    if (!anchor && !visibleBlocks.length) {
      pane.current.scrollTop = 0;
      return;
    }
    reflowRestored.current = true;
    if (anchor) {
      reading.current = anchor;
      followTranslation(anchor);
      const block = blocks.find((block) => block.id === anchor.blockId);
      if (block) pinPage(block.page);
      pendingRestore.current = false;
      publishReading(anchor);
    } else {
      recordReading({ blockId: visibleBlocks[0].id, fraction: 0 });
      pane.current.scrollTop = 0;
      pendingRestore.current = false;
    }
  };
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  useEffect(() => {
    const release = () => {
      selecting.current = false;
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, []);
  const input = (active: typeof side.current, automatic = false) => {
    if (!automatic && sourceView.current) {
      if (readingMode !== "source") sourceView.current.changedFrom = active;
      else if (sourceReturnOperation.current !== undefined) {
        // Drop the snapshot before another mode change can cancel the frame.
        engine?.discardSourceZoom?.();
        sourceView.current = undefined;
      }
    }
    if (active === "translation") settled.cancel();
    pendingRestore.current = false;
    reflowRestored.current = true;
    deferredFocus.cancel();
    cancelTranslationMotion();
    if (explicitFocus.current.moving || active === "translation")
      engine?.cancelBlockFocus?.();
    explicitFocus.current.operation++;
    explicitFocus.current.moving = false;
    setFocusedBlock(undefined);
    side.current = active;
    control.current.input(active);
  };
  // Dragging the overlay thumb drives the translation like a press inside it.
  const translationShown = reflow || mode !== "source";
  const scrollbarDragStart = useEffectEvent(() => input("translation"));
  useEffect(() => {
    if (!translationShown || !pane.current) return;
    return installOverlayScrollbar(pane.current, {
      onDragStart: scrollbarDragStart,
    });
  }, [translationShown]);
  const sourceSelection = (value: ReaderSelection | null) => {
    if (side.current !== "source") return;
    if (value) settled.cancel();
    selection.current = value;
    events.selection(value);
  };
  const translatedSelection = () => {
    selecting.current = false;
    const selected = window.getSelection();
    if (!selected?.rangeCount || !selected.toString().trim() || !pane.current)
      return;
    const range = selected.getRangeAt(0);
    if (reflow) {
      const source = reflowSourceSelection(
        pane.current,
        range,
        blocks,
        layered ? undefined : byId,
      );
      const target = sourceOnly
        ? undefined
        : captureTranslationSelection(pane.current, range, blocks, translations)
            ?.selection;
      const folded = layered
        ? levelSelection(pane.current, range, blocks)
        : undefined;
      const value =
        source && target
          ? {
              ...source,
              // A written note keeps the top-level location. In levels, the
              // two languages occupy different rows, each with its own mark.
              location: layered
                ? {
                    ...source.location,
                    translation: target.location.translation,
                  }
                : source.location,
              parts: [
                {
                  ...source,
                  text: selectedSideText(
                    pane.current,
                    range,
                    "[data-reflow-source]",
                  ),
                },
                {
                  ...target,
                  text: selectedSideText(
                    pane.current,
                    range,
                    "[data-translation-block]",
                  ),
                },
              ],
            }
          : (source ?? target);
      if (folded) {
        if (value) {
          const parts = value.parts ?? [
            {
              location: value.location,
              text: selectedSideText(
                pane.current,
                range,
                source ? "[data-reflow-source]" : "[data-translation-block]",
              ),
            },
          ];
          folded.parts = [
            { text: folded.text, location: folded.location },
            ...parts,
          ];
          folded.text = selectedSideText(
            pane.current,
            range,
            "[data-level-excerpt], [data-reflow-source], [data-translation-block]",
          );
        }
        selection.current = folded;
        events.selection(folded);
      } else if (value) {
        selection.current = value;
        events.selection(value);
      }
      return;
    }
    const value = captureTranslationSelection(
      pane.current,
      selected.getRangeAt(0),
      blocks,
      translations,
    );
    if (!value) return;
    selection.current = value.selection;
    events.selection(value.selection);
  };
  const captureTranslatedReading = (noteViewport?: HTMLElement) => {
    if (
      selecting.current ||
      explicitFocus.current.moving ||
      translationMotion.current.moving ||
      !pane.current ||
      (reflow && !!reading.current && !reflowRestored.current) ||
      !control.current.canFollow("translation")
    )
      return;
    const area = noteViewport ?? pane.current;
    const v = area.getBoundingClientRect(),
      y = v.top + v.height * 0.5;
    for (const node of area.querySelectorAll<HTMLElement>(blockSelector)) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom <= y) continue;
      let { top, bottom } = rect;
      if (node.classList.contains("pdf-footnote-text") && node.parentElement) {
        const viewport = noteViewport
          ? v
          : node.parentElement.getBoundingClientRect();
        top = Math.max(top, viewport.top);
        bottom = Math.min(bottom, viewport.bottom);
        if (bottom <= y || bottom <= top || top >= v.bottom) continue;
      }
      const anchor = {
        blockId: nodeBlockId(node)!,
        fraction: Math.max(0, Math.min(1, (y - rect.top) / (rect.height || 1))),
      };
      const row = byId.get(anchor.blockId);
      if (row?.group) {
        // The section can extend beyond the last inline sentence's box.
        let rect: DOMRect | undefined;
        let index = -1;
        for (const element of node.querySelectorAll<HTMLElement>(
          layered
            ? "[data-sentence]"
            : "[data-sentence], [data-source-sentence]",
        )) {
          const bounds = element.getBoundingClientRect();
          if (!bounds.height) continue;
          rect = bounds;
          index = Number(
            element.dataset.sentence ?? element.dataset.sourceSentence,
          );
          if (bounds.bottom > y) break;
        }
        const parts = row.sentences[index]?.parts;
        if (rect && parts?.length) {
          const fraction = Math.max(
            0,
            Math.min(1, (y - rect.top) / rect.height),
          );
          const total = parts.reduce(
            (sum, part) => sum + part.end - part.start,
            0,
          );
          let offset = fraction * total;
          for (const part of parts) {
            const length = part.end - part.start;
            if (offset <= length) {
              const block = blocksById.get(part.blockId);
              if (
                block?.text.length &&
                (block.id === row.blockId ||
                  translationOwners.get(block.id) === row.blockId)
              ) {
                if (layered)
                  levelSentence.current = { anchor, row, index, fraction };
                anchor.blockId = block.id;
                anchor.fraction = Math.min(
                  1,
                  (part.start + offset) / block.text.length,
                );
              }
              break;
            }
            offset -= length;
          }
        }
      }
      recordReading(anchor);
      return { anchor, node };
    }
  };
  const translatedScroll = (noteViewport?: HTMLElement) => {
    if (mapOpen) return;
    const position = captureTranslatedReading(noteViewport);
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = 0;
    if (!position) return;
    const { anchor, node } = position;
    const operation = explicitFocus.current.operation;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      if (operation !== explicitFocus.current.operation) return;
      publishReading(anchor);
      if (comparing) compareBlock(anchor.blockId, node);
      if (mode === "parallel" && !reflow && syncEnabledRef.current) {
        control.current.following("source");
        void engine?.followBlock?.(anchor);
      }
    });
  };
  useLayoutEffect(() => {
    if (!virtualScrollPending.current || !active || !virtualized) return;
    virtualScrollPending.current = false;
    translatedScroll();
  }, [virtualWindow, active, virtualized]);
  const changeMode = (value: ReadingMode) => {
    if (value === readingMode) return;
    if (
      paneMode === "source" &&
      syncEnabledRef.current &&
      engine &&
      !sourceView.current
    ) {
      sourceView.current = { anchor: reading.current };
      engine.captureSourceZoom?.();
    }
    input(
      value === "translation" ||
        value === "reflow" ||
        value === "levels" ||
        (value === "source" && theme.sourceReflow === true)
        ? "translation"
        : "source",
      true,
    );
    cancelAnimationFrame(scrollFrame.current);
    engine?.cancelBlockFocus?.();
    setPopup(undefined);
    onReadingModeChange(value);
  };
  const activePopup = popup && byId.get(popup.block.id);
  const toggleSync = () => {
    const enabled = !syncEnabledRef.current;
    syncEnabledRef.current = enabled;
    setSyncEnabled(enabled);
    // Stop pending follow animations before changing the synchronization policy.
    input(side.current, true);
    engine?.cancelBlockFocus?.();
    const anchor = reading.current;
    if (!enabled || mode !== "parallel" || !anchor) return;
    if (side.current === "source") {
      void followTranslation(anchor, undefined, { smooth: true });
    } else {
      control.current.following("source");
      void engine?.followBlock?.(anchor).catch((e) => toast.error(e.message));
    }
  };
  const autoCenterButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={syncEnabled ? "default" : "outline"}
            size="icon-sm"
            aria-label={syncEnabled ? t("关闭同步滚动") : t("开启同步滚动")}
            aria-pressed={syncEnabled}
            disabled={reflow}
            onClick={toggleSync}
          />
        }
      >
        <Crosshair />
      </TooltipTrigger>
      <TooltipContent>
        {syncEnabled ? t("关闭同步滚动") : t("开启同步滚动")}
      </TooltipContent>
    </Tooltip>
  );
  const book = doc.library === "books";
  const pageCount =
    engine?.getPageCount?.() || Math.max(1, ...blocks.map((b) => b.page));
  const bookChapter = useMemo(
    () =>
      book
        ? chapterRange(
            outline.current,
            chapterPage,
            pageCount,
            headingPages(blocks),
          )
        : undefined,
    // The outline ref is filled when the engine becomes ready.
    [book, chapterPage, pageCount, blocks, engine],
  );
  const chapterRevision = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of translations)
      counts[t.status] = (counts[t.status] ?? 0) + 1;
    return Object.entries(counts).sort().join();
  }, [translations]);
  const {
    status: chapterStatus,
    stale: chapterStale,
    refresh: refreshChapter,
  } = useChapterTranslation(
    doc.id,
    bookChapter,
    `${processing?.updatedAt ?? ""}|${blocks.length}|${chapterRevision}`,
    active && book && !sourceOnly,
  );
  const toolbar = (
    <div className="translation-toolbar">
      {autoCenterHost === undefined && autoCenterButton}
      {book && !sourceOnly && !nativeLanguage && (
        <BookChapterControls
          documentId={doc.id}
          processing={processing}
          status={chapterStatus}
          stale={chapterStale}
          onRequest={async (retranslate = false) => {
            if (!bookChapter) return;
            const result = await api.translateRange(
              doc.id,
              bookChapter.fromPage,
              bookChapter.toPage,
              retranslate,
            );
            if (result.parsing) toast(t("正在识别本章，完成后开始翻译"));
          }}
          onChange={refreshChapter}
        />
      )}
      {!book && (
        <AssistanceControls
          document={doc}
          processing={processing}
          showTranslation={!sourceOnly && !nativeLanguage}
        />
      )}
      {showNotes && notes.ids.size > 0 && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={noteAction}
                onClick={() => setNotesOpen(notes.ids, !allOpen)}
              />
            }
          >
            {allOpen ? <ListCollapse /> : <ListEnd />}
          </TooltipTrigger>
          <TooltipContent>{noteAction}</TooltipContent>
        </Tooltip>
      )}
      <ReadingModeTabs
        value={readingMode}
        modes={availableReadingModes("pdf", nativeLanguage)}
        iconOnly={theme.readingModeIconsOnly !== false}
        onChange={changeMode}
      />
    </div>
  );
  // Rows are memoized; their handlers must keep one identity across renders.
  const rowEvents = useStableHandlers({
    visitBlock: (block: PDFBlock) => {
      void focus(blockLocation(block));
    },
    citation: (blockId: string, label: string) =>
      void visitCitation(blockId, label),
    retry: (blockId: string) => void translate(blockId),
    convertTable: (blockId: string) => void translate(blockId, true),
    figureHover: (target: ReaderAnnotationTarget | null) =>
      events.annotationHover?.(target),
    figureSelect: (target: ReaderAnnotationTarget) =>
      events.annotation?.(target),
    click: (event: ReactMouseEvent<HTMLElement>, block: PDFBlock) => {
      const pressed = pressedBlock.current;
      pressedBlock.current = undefined;
      const control = (event.target as Element).closest(
        "a, button, input, textarea, select, [role=button], [contenteditable=true]",
      );
      // A quick second click on an image opens the original instead.
      const plain =
        !control &&
        pressed?.id === block.id &&
        Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <= 5;
      const opened = control
        ? imageClicks.cancel()
        : imageClicks.click(event, plain && block.image ? block.id : undefined);
      const image = opened && blocks.find((b) => b.id === opened);
      if (image) {
        // The pane's own click would also open an annotation under the pointer.
        event.stopPropagation();
        deferredFocus.cancel();
        clearDoubleClickSelection();
        events.blockAction?.(image, "preview");
        return;
      }
      if (
        control ||
        window.getSelection()?.toString().trim() ||
        (event.detail > 0 &&
          (!pressed ||
            pressed.id !== block.id ||
            Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) >
              5))
      )
        return;
      if (theme.blockFocus !== false) {
        const span = (event.target as Element).closest<HTMLElement>(
          "[data-sentence], [data-source-sentence]",
        );
        const index = span?.dataset.sentence ?? span?.dataset.sourceSentence;
        deferredFocus.schedule(event.detail, () => {
          if (!window.getSelection()?.toString().trim())
            focusTranslation(
              block,
              index === undefined ? undefined : Number(index),
            );
        });
      }
    },
    keyDown: (event: ReactKeyboardEvent<HTMLElement>, block: PDFBlock) => {
      if (
        event.target === event.currentTarget &&
        (event.key === "Enter" || event.key === " ")
      ) {
        event.preventDefault();
        focusTranslation(block);
      }
    },
    pointer: (event: ReactPointerEvent<HTMLElement>, blockId: string) => {
      if (
        !event.buttons &&
        !selecting.current &&
        !paragraphHover.current?.aiming(blockId, event, () =>
          hover("translation", blockId),
        )
      )
        hover("translation", blockId);
    },
    leave: (event?: { relatedTarget: EventTarget | null }) => {
      if (event && movesOntoToolbar(event)) return;
      const clear = () => hover("translation");
      if (paragraphHover.current) paragraphHover.current.deferLeave(clear);
      else clear();
    },
  });
  const paused =
    processing?.enabled === false || processing?.status === "paused";
  const renderBlock = (block: PDFBlock, single?: "source" | "target") => {
    const groups = notes.rows.get(block.id);
    const ranges = showNotes && notes.ranges.get(block.id);
    return (
      <PDFTranslationRow
        footnotes={
          groups || ranges
            ? {
                groups: groups ?? [],
                ranges: ranges || undefined,
                control: (note, i, side) =>
                  (reflow ? side === "source" : side === "target")
                    ? noteButton(
                        note,
                        reflow
                          ? undefined
                          : byId.get(block.id)?.sentences[i]?.target,
                      )
                    : null,
                open: openNotes,
                toggle: (members, expanded) =>
                  setNotesOpen(
                    members.map((note) => note.id),
                    expanded,
                  ),
              }
            : undefined
        }
        key={block.id}
        block={block}
        translation={byId.get(block.id)}
        preview={byId.has(block.id) ? previews.get(block.id) : undefined}
        reflow={reflow}
        single={single}
        showTranslation={single ? single === "target" : showTranslated}
        focused={focusedBlock === block.id}
        searchHit={searchHits.has(block.id)}
        figureNotes={figures.get(block.id)?.join(" ")}
        formulaNumber={equationNumbers.byFormula.get(block.id)}
        documentId={doc.id}
        renderImage={blockImages?.url}
        imageTheme={imageKey}
        paused={paused}
        formulaOriginal={assets.formulaOriginal}
        tableOriginal={assets.tableOriginal}
        events={rowEvents}
      />
    );
  };
  const sourceAnnotations = useMemo(
    () =>
      annotations.filter(
        (a) =>
          a.location.type !== "pdf" ||
          (!a.location.translation && !a.location.level),
      ),
    [annotations],
  );
  const renderVisibleBlock = (block: PDFBlock) => {
    let content: ReactNode;
    if (!showNotes || notes.ranges.has(block.id) || !notes.ids.has(block.id)) {
      content = renderBlock(block);
    } else {
      const note = block;
      const expanded = openNotes.has(note.id);
      const translation = byId.get(note.id);
      const preview = byId.has(note.id) ? undefined : previews.get(note.id);
      const translated =
        showTranslated &&
        (preview ||
          translation?.status === "failed" ||
          (translation?.status === "complete" &&
            translation.sentences.length > 0));
      const source = (
        <ReflowSource
          block={note}
          translation={translation}
          onCitation={rowEvents.citation}
        />
      );
      content = (
        <div className="pdf-footnote" key={note.id} data-footnote={note.id}>
          {noteButton(
            note,
            !reflow && showTranslated
              ? translation?.sentences[0]?.target
              : undefined,
          )}
          {expanded && (
            <ScrollArea
              className="pdf-footnote-panel"
              viewportProps={{
                onScroll: (event) => translatedScroll(event.currentTarget),
              }}
              onClick={(event) => event.stopPropagation()}
            >
              <section
                className="pdf-footnote-text"
                onPointerEnter={(event) => rowEvents.pointer(event, note.id)}
                onPointerMove={(event) => rowEvents.pointer(event, note.id)}
                onPointerLeave={rowEvents.leave}
                data-reflow-block={reflow ? note.id : undefined}
                data-translation-block={reflow ? undefined : note.id}
                data-search-hit={searchHits.has(note.id) || undefined}
              >
                {translated || note.image ? (
                  <TranslationText
                    block={note}
                    preview={preview}
                    showTranslation={showTranslated}
                    renderImage={
                      blockImages && ((id, width) => blockImages.url(id, width))
                    }
                    imageTheme={imageKey}
                    onCitation={rowEvents.citation}
                    source={
                      reflow || (!translation?.sentences.length && !preview)
                        ? source
                        : undefined
                    }
                    markTranslation={reflow}
                    translation={translation}
                    documentId={doc.id}
                    retry={() => void translate(note.id)}
                    inlineTools={false}
                  />
                ) : (
                  source
                )}
                <Button
                  className="sr-only absolute top-0 left-0 pdf-footnote-actions-trigger"
                  aria-label={t("脚注操作")}
                  onFocus={() => hover("translation", note.id)}
                  onBlur={rowEvents.leave}
                  onClick={(event) => {
                    event.stopPropagation();
                    focusNoteActions(event.currentTarget);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Tab" &&
                      !event.shiftKey &&
                      focusNoteActions(event.currentTarget)
                    )
                      event.preventDefault();
                  }}
                />
              </section>
            </ScrollArea>
          )}
        </div>
      );
    }
    if (!virtualized) return content;
    return (
      <div
        key={block.id}
        className="pdf-virtual-row"
        data-virtual-id={block.id}
        ref={bindVirtualRow}
      >
        {content}
      </div>
    );
  };
  const renderBlockList = () => {
    if (!virtualized) return visibleBlocks.map(renderVisibleBlock);
    const keepRanges: { start: number; end: number }[] = [];
    const pinId = (id?: string) => {
      if (!id) return;
      const idx = virtualMetrics.indexOf(owners.get(id) ?? id);
      if (idx >= 0) keepRanges.push({ start: idx, end: idx + 1 });
    };
    pinId(pinnedJumpBlock);
    pinId(focusedBlock);
    pinId(reading.current?.blockId);
    if (selectionSpan) {
      const a = virtualMetrics.indexOf(selectionSpan.startId);
      const b = virtualMetrics.indexOf(selectionSpan.endId);
      if (a >= 0 && b >= 0) {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        if (hi - lo < PDF_VIRTUAL_MAX_SELECTION_SPAN) {
          keepRanges.push({ start: lo, end: hi + 1 });
        }
      }
    }
    const segments = virtualMetrics.buildSegments(
      virtualWindow.start,
      virtualWindow.end,
      keepRanges,
    );
    const out: ReactNode[] = [];
    for (const seg of segments) {
      if (seg.type === "spacer") {
        out.push(
          <div
            key={seg.key}
            className="pdf-virtual-spacer"
            aria-hidden="true"
            style={{ height: `${seg.height}px` }}
          />,
        );
      } else {
        for (let i = seg.start; i < seg.end; i++) {
          const item = visibleBlocks[i];
          if (item) out.push(renderVisibleBlock(item));
        }
      }
    }
    return out;
  };
  return (
    <div
      className="pdf-reading"
      style={
        { "--reading-margin": `${theme.readingMargin}px` } as CSSProperties
      }
      data-reading-mode={layered ? "levels" : mode}
      data-reflow={reflow || undefined}
      ref={root}
      data-theme={theme.mode}
      data-dark-contrast={theme.pdfDarkContrast ?? "soft"}
    >
      {scrollOrigin && (
        <Move
          aria-hidden="true"
          className="pdf-scroll-origin"
          style={scrollOrigin}
        />
      )}
      {autoCenterHost && createPortal(autoCenterButton, autoCenterHost)}
      {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbar}
      {guideHost &&
        doc.library === "papers" &&
        createPortal(
          <>
            <Button
              variant="ghost"
              className="paper-guide-action"
              aria-label={t("分层阅读")}
              aria-pressed={layered && !mapOpen}
              onClick={() => {
                setMapOpen(false);
                changeMode("levels");
              }}
            >
              <Layers />
              <span>
                {t("分层阅读")}
                <small>{t("从主题逐层展开到全文")}</small>
              </span>
            </Button>
            <Button
              variant="ghost"
              className="paper-guide-action"
              aria-label={t("思维导图")}
              aria-pressed={layered && mapOpen}
              disabled={!visibleBlocks.length}
              onClick={() => {
                setMapOpen(true);
                changeMode("levels");
              }}
            >
              <Network />
              <span>
                {t("思维导图")}
                <small>
                  {visibleBlocks.length
                    ? t("章节结构、观点与证据链")
                    : t("尚未识别正文")}
                </small>
              </span>
            </Button>
          </>,
          guideHost,
        )}
      {layered && <div className="level-toolbar-slot" ref={setLevelToolbar} />}
      {!mapOpen && (mode === "translation" || reflow) && (
        <div className="pdf-reading-controls">
          <div className="pdf-page-navigation">{pageNavigation}</div>
        </div>
      )}
      <TranslationPanes
        mode={comparing ? "parallel" : paneMode}
        swapped={swapped}
        onSwap={() => updateReaderLayout({ swapped: !swapped })}
        sourceWidth={sourceWidth}
        onSourceWidthChange={(sourceWidth) =>
          updateReaderLayout({ sourceWidth })
        }
        onResizeStart={() => engine?.cancelBlockFocus?.()}
        source={
          <div
            ref={settled.source}
            className="translation-source"
            inert={!comparing && (mode === "translation" || reflow)}
            onWheelCapture={() => input("source")}
            onPointerDownCapture={() => input("source")}
            onKeyDownCapture={() => input("source")}
          >
            <ReaderView
              active={active}
              document={doc}
              theme={pdfTheme}
              annotations={sourceAnnotations}
              blocks={blocks}
              onReady={ready}
              events={{
                ...events,
                selection: sourceSelection,
                zoom: comparing ? (zoom) => setCompareZoom(zoom) : events.zoom,
                blockFocus: (block) => {
                  if (state.current.theme.blockFocus !== false)
                    void focusBlock(block, "source");
                },
                location: (location, percentage) => {
                  if (
                    state.current.mode === "translation" ||
                    state.current.reflow ||
                    side.current !== "source" ||
                    (pendingRestore.current && !!reading.current)
                  )
                    return;
                  if (
                    location.type === "pdf" &&
                    !blockIndexRef.current.readablePages.has(location.page)
                  ) {
                    reading.current = undefined;
                    progressSeeded.current = true;
                    driftPage(location.page);
                    events.location(location, percentage);
                  }
                },
                readingAnchor: (anchor) => {
                  if (
                    state.current.reflow ||
                    state.current.mode === "translation"
                  )
                    return;
                  if (
                    explicitFocus.current.moving ||
                    (pendingRestore.current && !!reading.current) ||
                    !control.current.canFollow("source") ||
                    selecting.current
                  )
                    return;
                  recordReading(anchor);
                  publishReading(anchor);
                  if (
                    state.current.mode === "parallel" &&
                    !state.current.reflow &&
                    syncEnabledRef.current
                  )
                    settled.follow(() => {
                      void followTranslation(anchor, undefined, {
                        smooth: true,
                      });
                    });
                },
                blockHover: (block) => {
                  if (mode === "parallel") hover("source", block?.id);
                },
                blockAction: (block, action) => {
                  // The page shows extracted text; copying gives the source
                  // with the repairs its translation made.
                  if (action === "copy" && !block.image) {
                    const translation = state.current.translations.find(
                      (t) => t.blockId === block.id,
                    );
                    void copyText(restoredSource(block.text, translation));
                    return;
                  }
                  if (action !== "translate") {
                    events.blockAction?.(block, action);
                    return;
                  }
                  if (reflow) return;
                  const button = root.current?.querySelector<HTMLElement>(
                    `[data-block-id="${block.id}"] [data-block-action="translate"]`,
                  );
                  setPopup({
                    block,
                    rect:
                      button?.getBoundingClientRect() ??
                      root.current!.getBoundingClientRect(),
                  });
                },
              }}
            />
            {mode !== "translation" && !reflow && (
              <div className="pdf-reading-controls">
                <div className="pdf-page-navigation">{pageNavigation}</div>
              </div>
            )}
          </div>
        }
        translation={
          (reflow || mode !== "source") && (
            <div
              className="translation-document"
              data-virtualized={virtualized ? "true" : undefined}
              ref={pane}
              inert={mapOpen}
              tabIndex={0}
              aria-label={
                layered
                  ? t("分层阅读")
                  : sourceOnly
                    ? t("PDF 原文")
                    : t("论文译文")
              }
              onScroll={(event) => {
                if (virtualizedRef.current) {
                  virtualScrollPending.current = true;
                  syncVirtualWindow(event.currentTarget);
                }
                hover("translation");
                translatedScroll();
              }}
              onPointerLeave={rowEvents.leave}
              onWheelCapture={() => input("translation")}
              onPointerDownCapture={(event) => {
                // The paragraph toolbar handles its own presses.
                if (
                  (event.target as Element).closest(
                    ".block-actions, .pdf-footnote-ref, .pdf-footnote-toggle",
                  )
                )
                  return;
                const section = (event.target as Element).closest<HTMLElement>(
                  blockSelector,
                );
                pressedBlock.current =
                  section && event.button === 0
                    ? {
                        id: nodeBlockId(section)!,
                        x: event.clientX,
                        y: event.clientY,
                      }
                    : undefined;
                input("translation");
                hover("translation");
                // The viewport itself receives scrollbar presses. Keep following
                // those scrolls while the pointer is down; only text drags select.
                selecting.current = !!section && event.button === 0;
                selection.current = null;
                events.selection(null);
                void engine?.focusSentences?.("", []);
              }}
              onPointerUp={translatedSelection}
              onDoubleClick={(event) => {
                const target = event.target as Element;
                if (
                  imageClicks.opens(event.nativeEvent) ||
                  (layered && target.matches(levelImage))
                )
                  return;
                // Select the translated sentence; untranslated text falls
                // back to the sentence around the word.
                const sentence = target.closest(
                  ".translation-sentence, .reflow-sentence",
                );
                const selected = window.getSelection();
                if (sentence && selected) {
                  const range = document.createRange();
                  range.selectNodeContents(sentence);
                  selected.removeAllRanges();
                  selected.addRange(range);
                } else {
                  const section = target.closest("section");
                  if (section) selectSentence(selected, section);
                }
                translatedSelection();
              }}
              onKeyDownCapture={() => input("translation")}
              onKeyUp={translatedSelection}
              onClick={(event) => overlay.current?.click(event.nativeEvent)}
              style={{
                ...(reflow &&
                  !sourceOnly && {
                    "--reflow-source-font": sourceFont(theme.fontFamily),
                    "--reflow-source-size": `${theme.fontSize / (theme.translationFontSize ?? 1)}em`,
                    "--reflow-source-weight":
                      theme.fontWeight === "bold" ? 600 : 400,
                  }),
                fontSize: `${sourceOnly ? theme.fontSize : (theme.translationFontSize ?? 1)}rem`,
                fontFamily: sourceOnly
                  ? sourceFont(theme.fontFamily)
                  : translationFont(theme.translationFontFamily),
                fontWeight: sourceOnly
                  ? theme.fontWeight === "bold"
                    ? 600
                    : 400
                  : (theme.translationFontWeight ??
                        defaultTheme.translationFontWeight) === "bold"
                    ? 600
                    : undefined,
                lineHeight: theme.lineHeight,
              }}
            >
              {!sourceOnly && error && <p role="alert">{error}</p>}
              {!visibleBlocks.length && (
                <p role="status">
                  {doc.library === "books" && !reflow
                    ? t("还没有译文，点上方按钮开始翻译。")
                    : t("正在识别正文，完成后会显示在这里。")}
                </p>
              )}
              {layered ? (
                <PaperLevelsView
                  documentId={doc.id}
                  revision={layoutRevision}
                  primary={theme.primaryLanguage}
                  nativeLanguage={nativeLanguage}
                  pane={pane}
                  toolbar={levelToolbar}
                  title={doc.title}
                  outline={outline.current}
                  mapOpen={mapOpen}
                  setMapOpen={setMapOpen}
                  currentBlock={() => reading.current?.blockId}
                  guideHost={guideHost}
                  visitBlock={rowEvents.visitBlock}
                  jump={levelJump}
                  revealEvidence={(id) =>
                    setLevelJump({
                      detail: "key",
                      side: "target",
                      blockIds: new Set([id]),
                    })
                  }
                  comparing={comparing}
                  toggleCompare={() => {
                    setCompareZoom("width");
                    setComparePDF(!comparing);
                  }}
                  onCompare={previewBlock}
                  blocks={visibleBlocks}
                  translations={byId}
                  sourceMarks={sourceMarks}
                  targetMarks={targetMarks}
                  levelMarks={levelMarks}
                  focusedHit={focusedHit}
                  clearHit={() => setFocusedHit(undefined)}
                  searchResults={searchResults}
                  onCitation={rowEvents.citation}
                  renderBlock={renderBlock}
                />
              ) : (
                renderBlockList()
              )}
            </div>
          )
        }
      />
      <Popover
        open={!reflow && !!popup}
        onOpenChange={(open) => {
          if (!open) setPopup(undefined);
        }}
      >
        <PopoverContent
          anchor={
            popup ? { getBoundingClientRect: () => popup.rect } : undefined
          }
          className="translation-popover"
          side="bottom"
          align="end"
        >
          {popup && (
            <>
              <TranslationText
                block={popup.block}
                onCitation={(blockId, label) =>
                  void visitCitation(blockId, label)
                }
                formulaNumber={equationNumbers.byFormula.get(popup.block.id)}
                translation={activePopup}
                preview={activePopup && previews.get(popup.block.id)}
                documentId={doc.id}
                renderImage={blockImages?.url}
                imageTheme={imageKey}
                {...assets}
                retry={() => void translate(popup.block.id)}
                convertTable={() => void translate(popup.block.id, true)}
                paused={
                  processing?.enabled === false ||
                  processing?.status === "paused"
                }
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  recordReading({ blockId: popup.block.id, fraction: 0 });
                  changeMode("parallel");
                }}
              >
                {t("进入双栏对照")}
              </Button>
            </>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
});

type PDFRowEvents = {
  citation: (blockId: string, label: string) => void;
  retry: (blockId: string) => void;
  convertTable: (blockId: string) => void;
  figureHover: (target: ReaderAnnotationTarget | null) => void;
  figureSelect: (target: ReaderAnnotationTarget) => void;
  click: (event: ReactMouseEvent<HTMLElement>, block: PDFBlock) => void;
  keyDown: (event: ReactKeyboardEvent<HTMLElement>, block: PDFBlock) => void;
  pointer: (event: ReactPointerEvent<HTMLElement>, blockId: string) => void;
  leave: (event: { relatedTarget: EventTarget | null }) => void;
};

/**
 * One translated paragraph. Memoized so hover, focus and streamed translations
 * re-render only the paragraphs they change, not the whole document.
 */
const PDFTranslationRow = memo(function PDFTranslationRow({
  footnotes,
  block,
  translation,
  preview,
  reflow,
  single,
  showTranslation,
  focused,
  searchHit,
  figureNotes,
  formulaNumber,
  documentId,
  renderImage,
  imageTheme,
  paused,
  formulaOriginal,
  tableOriginal,
  events,
}: {
  block: PDFBlock;
  translation?: TranslationBlock;
  preview?: TranslationBlock["sentences"];
  reflow: boolean;
  single?: "source" | "target";
  showTranslation: boolean;
  focused: boolean;
  searchHit: boolean;
  footnotes?: ComponentProps<typeof TranslationText>["footnotes"];
  /** Space-separated IDs of the notes on this image block. */
  figureNotes?: string;
  formulaNumber?: string;
  documentId: string;
  renderImage: ComponentProps<typeof TranslationText>["renderImage"];
  imageTheme: string;
  paused: boolean;
  formulaOriginal: boolean;
  tableOriginal: boolean;
  events: PDFRowEvents;
}) {
  const retry = useCallback(() => events.retry(block.id), [events, block.id]);
  const convertTable = useCallback(
    () => events.convertTable(block.id),
    [events, block.id],
  );
  const text = (
    <TranslationText
      footnotes={footnotes}
      block={block}
      onCitation={events.citation}
      formulaNumber={formulaNumber}
      translation={translation}
      preview={preview}
      documentId={documentId}
      renderImage={renderImage}
      imageTheme={imageTheme}
      retry={retry}
      convertTable={convertTable}
      paused={paused}
      showTranslation={showTranslation}
      formulaOriginal={formulaOriginal}
      tableOriginal={tableOriginal}
      inlineTools={false}
    />
  );
  const indicator = (
    <>
      {figureNotes && (
        <FigureNoteMarker
          ids={figureNotes}
          events={{ hover: events.figureHover, select: events.figureSelect }}
        />
      )}
    </>
  );
  if (reflow) {
    const content = showsOriginal(block) ? (
      <div data-translation-block={showTranslation ? block.id : undefined}>
        {text}
      </div>
    ) : (
      <TranslationText
        {...text.props}
        source={
          single !== "target" && (
            <ReflowSource
              block={block}
              footnotes={footnotes}
              translation={
                single && translation?.group ? undefined : translation
              }
              onCitation={events.citation}
            />
          )
        }
        markTranslation
      />
    );
    if (single)
      return (
        <>
          {content}
          {indicator}
        </>
      );
    return (
      <section
        data-reflow-block={block.id}
        data-block-kind={block.image ? "image" : "text"}
        data-label={block.label}
        data-search-hit={searchHit || undefined}
      >
        <div className="translation-body">{content}</div>
        {indicator}
      </section>
    );
  }
  return (
    <section
      data-translation-block={block.id}
      data-block-kind={block.image ? "image" : "text"}
      data-label={block.label}
      data-focused={focused || undefined}
      data-search-hit={searchHit || undefined}
      aria-current={focused || undefined}
      tabIndex={0}
      onClick={(event) => events.click(event, block)}
      onKeyDown={(event) => events.keyDown(event, block)}
      onPointerEnter={(event) => events.pointer(event, block.id)}
      onPointerMove={(event) => events.pointer(event, block.id)}
      onPointerLeave={events.leave}
    >
      <div className="translation-body">{text}</div>
      {indicator}
    </section>
  );
});
