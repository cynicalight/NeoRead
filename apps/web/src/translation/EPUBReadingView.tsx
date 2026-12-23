import { sourceEPUBSelection } from "../readers/epub-web-location";
import { reflowBlockText } from "./reflow";
import { copyText } from "../chat/clipboard";
import { texText } from "../chat/tex-text";
import { useSentenceMarks } from "./useSentenceMarks";
import { useTranslations } from "./useTranslations";
import { readerLayout, updateReaderLayout } from "../neoread-layout";
import {
  memo,
  useCallback,
  useEffect,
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
import { createPortal } from "react-dom";
import type {
  DocumentLocation,
  EPUBLocation,
  EPUBReadingBlock,
  ReaderAdapter,
  ReaderAnnotationTarget,
  ReadingAnchor,
  ReaderSelection,
  Processing,
  TranslationBlock,
} from "@neoread/core";
import { api, publicationURL } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { toast } from "sonner";
import { ReaderView } from "../ReaderView";
import { BookChapterControls } from "./BookChapterControls";
import { useChapterTranslation } from "./chapterTranslation";
import { TranslationPanes } from "./TranslationPanes";
import { TranslationText } from "./TranslationText";
import { translatedSelection } from "./selection";
import { translatedAnnotationRanges } from "./annotations";
import { installTranslationSelectionHighlight } from "./selection-highlight";
import { epubBlocksAt } from "./epub-links";
import { ReadingSync } from "../readers/pdf-reading";
import { animatePDFScroll } from "../readers/pdf-scroll";
import { layoutSettled } from "../motion";
import { isSelectionToolbar } from "../readers/selection-anchor";
import { DeferredBlockFocus } from "../readers/deferred-block-focus";
import {
  clearDoubleClickSelection,
  ImageDoubleClick,
} from "../readers/image-double-click";
import { defaultTheme } from "@neoread/core";
import { translationFont } from "../appearance";
import "./translation.css";
import {
  movesOntoToolbar,
  TranslationHover,
  translationBlockAction,
} from "./translation-block-actions";
import { originalAssets, paragraphTools } from "./paragraph-tools";
import { useStableHandlers } from "./useStableHandlers";
import { figureNotes } from "../readers/figure-notes";
import { FigureNoteMarker } from "./FigureNoteMarker";
import { useSettledSourceFollow } from "./useSettledSourceFollow";
import { epubOrderKey } from "../readers/card-blocks";

import { availableReadingModes, type ReadingMode } from "./reading-mode";
import { ReadingModeTabs } from "./ReadingModeTabs";
import { t } from "../i18n";
import { translationDetail } from "./failure";
/** Scroll settling after a pinned jump or click does not move the anchor. */
const pinHold = 800;
/** Only what locates the chapter; offsets would refetch on every scroll. */
const blockAnchor = (block: EPUBReadingBlock): EPUBLocation => ({
  type: "epub",
  href: block.location.href,
  blockId: block.id,
});
function chapterAnchor(location: EPUBLocation): EPUBLocation {
  return location.blockId
    ? { type: "epub", href: location.href, blockId: location.blockId }
    : { type: "epub", href: location.href, progression: location.progression };
}
export function EPUBReadingView({
  document: doc,
  active = true,
  theme,
  annotations,
  events,
  onReady,
  toolbarHost,
  processing,
  readingMode,
  nativeLanguage = false,
  onReadingModeChange,
}: ComponentProps<typeof ReaderView> & {
  readingMode: ReadingMode;
  /** The book is already in the reader's first language: source only. */
  nativeLanguage?: boolean;
  onReadingModeChange: (mode: ReadingMode) => void;
  toolbarHost?: HTMLElement | null;
  autoCenterHost?: HTMLElement | null;
  processing?: Processing;
  pageNavigation?: ReactNode;
}) {
  const mode = readingMode === "reflow" ? "parallel" : readingMode;
  const reflow = theme.textReflow === true;
  const assets = originalAssets(theme);
  const [companions, setCompanions] = useState<Map<string, HTMLElement>>(
    () => new Map(),
  );
  const companionNodes = useRef(new Map<string, HTMLElement>());
  const { swapped, sourceWidth } = readerLayout(theme.readerLayout);
  const [blocks, setBlocks] = useState<EPUBReadingBlock[]>([]);
  const [chapter, setChapter] = useState(
    doc.progress?.type === "epub" ? doc.progress.href.split("#")[0] : "",
  );
  const layoutRevision = processing?.layoutRevision;
  const {
    translations,
    previews,
    error: streamError,
  } = useTranslations(
    doc.id,
    [...new Set(blocks.map((b) => b.location.href))],
    active,
    layoutRevision,
  );
  const root = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const [sentenceEngine, setSentenceEngine] = useState<ReaderAdapter>();
  const viewportAnchor = useRef<{ id: string; top: number } | undefined>(
    undefined,
  );
  const engine = useRef<ReaderAdapter | undefined>(undefined);
  const selection = useRef<ReaderSelection | null>(null);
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
  const position = useRef<EPUBLocation>(
    doc.progress?.type === "epub" ? doc.progress : { type: "epub", href: "" },
  );
  const [source, setSource] = useState({ layoutRevision, document: doc });
  if (source.document.id !== doc.id)
    setSource({ layoutRevision, document: doc });
  else if (source.layoutRevision !== layoutRevision) {
    setSource({
      layoutRevision,
      document: position.current.href
        ? { ...doc, progress: position.current }
        : doc,
    });
    setBlocks([]);
  }
  const side = useRef<"source" | "translation">("source");
  // The paragraph whose chapter the toolbar describes. A click, selection,
  // jump or paragraph request pins it; afterwards scrolling moves it to the
  // paragraph at the middle of the view.
  const [anchor, setAnchor] = useState<EPUBLocation | undefined>(() =>
    doc.progress?.type === "epub" ? chapterAnchor(doc.progress) : undefined,
  );
  const pinnedAt = useRef(0);
  const driftTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const placeAnchor = (location: EPUBLocation) => {
    const next = chapterAnchor(location);
    setAnchor((current) =>
      current?.href === next.href &&
      current.blockId === next.blockId &&
      current.progression === next.progression
        ? current
        : next,
    );
  };
  const pinAnchor = (location: EPUBLocation) => {
    if (!location.href) return;
    pinnedAt.current = performance.now();
    clearTimeout(driftTimer.current);
    placeAnchor(location);
  };
  const driftAnchor = (location: EPUBLocation) => {
    if (
      !location.href ||
      focusMotion.current.moving ||
      performance.now() - pinnedAt.current < pinHold
    )
      return;
    clearTimeout(driftTimer.current);
    driftTimer.current = setTimeout(() => placeAnchor(location), 200);
  };
  useEffect(() => () => clearTimeout(driftTimer.current), []);
  const navigating = useRef(false);
  const syncTarget = useRef<EPUBLocation | undefined>(undefined);
  const pendingFollow = useRef<ReadingAnchor | undefined>(undefined);
  const sync = useRef(new ReadingSync());
  const [syncEnabled] = useState(theme.syncScrollByDefault !== false);
  const settled = useSettledSourceFollow(
    active && mode === "parallel" && !reflow && syncEnabled
      ? doc.id
      : undefined,
  );
  const translationMotion = useRef(0);
  const scrollFrame = useRef(0);
  const modeFrame = useRef(0);
  const previousMode = useRef(readingMode);
  const modeTarget = useRef<EPUBLocation | undefined>(undefined);
  const modeDocument = useRef(doc.id);
  const dragging = useRef(false);
  const [focusedBlock, setFocusedBlock] = useState<string>();
  const hoverOwner = useRef<"source" | "translation" | undefined>(undefined);
  const paragraphHover = useRef<TranslationHover<EPUBReadingBlock> | undefined>(
    undefined,
  );
  useEffect(() => {
    if (reflow) return;
    const value = new TranslationHover<EPUBReadingBlock>(
      (block, action) =>
        translationBlockAction(
          block,
          action,
          live.current.translations.find((t) => t.blockId === block.id),
          (b, a, translation) =>
            live.current.events.epubBlockAction?.(b, a, translation),
        ),
      () => rowEvents.leave(),
      // Retranslating lives in the paragraph's hover capsule.
      (block) => {
        const { translations, processing, assets } = live.current;
        return paragraphTools(
          block,
          translations.find((t) => t.blockId === block.id),
          {
            paused:
              processing?.enabled === false || processing?.status === "paused",
            ...assets,
          },
        ).map((tool) => ({ ...tool, run: () => rowEvents.retry(block.id) }));
      },
    );
    paragraphHover.current = value;
    return () => {
      paragraphHover.current = undefined;
      value.destroy();
    };
  }, [reflow, doc.id]);
  useEffect(() => {
    paragraphHover.current?.refresh();
    engine.current?.refreshBlockTools?.();
  }, [translations, processing?.enabled, processing?.status]);
  const pressedBlock = useRef<{ id: string; x: number; y: number }>(undefined);
  // An explicit block focus owns both panes until its motion settles.
  const focusMotion = useRef({ operation: 0, moving: false });
  const translationById = useMemo(
    () => new Map(translations.map((t) => [t.blockId, t])),
    [translations],
  );
  const translationRevision = useMemo(() => {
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
    anchor && { location: anchor },
    `${processing?.updatedAt ?? ""}|${translationRevision}`,
    active,
  );
  const live = useRef({
    mode,
    blocks,
    translations,
    events,
    annotations,
    chapter,
    reflow,
    processing,
    assets,
  });
  live.current = {
    mode,
    blocks,
    translations,
    events,
    annotations,
    chapter,
    reflow,
    processing,
    assets,
  };
  useSentenceMarks(
    root,
    sentenceEngine,
    blocks,
    translations,
    annotations,
    theme.linkTranslationAnnotations !== false,
    mode,
    events,
  );
  // Each translated paragraph gets a node inside (or, for runs of a mixed
  // container, right after) its source block. Chapter reloads replace the
  // source DOM, so disconnected nodes are recreated on the next block change.
  useLayoutEffect(() => {
    const container = reflowHost();
    const nodes = companionNodes.current;
    const wanted =
      reflow && mode !== "source" && container
        ? blocks.filter((b) => !b.image && b.text.trim())
        : [];
    const keep = new Set<string>();
    for (const block of wanted) {
      let node = nodes.get(block.id);
      if (!node?.isConnected) {
        const id = JSON.stringify(block.id);
        const anchor = container!.querySelector<HTMLElement>(
          `[data-epub-block=${id}]`,
        );
        if (!anchor) continue;
        node = document.createElement("div");
        node.className = "epub-reflow-translation";
        node.dataset.translationBlock = block.id;
        node.dataset.reflowBlock = block.id;
        // A mixed container's runs are siblings of this node, not its
        // parents, so it carries the paragraph's order itself.
        if (block.location.order)
          node.dataset.epubOrder = epubOrderKey(block.location.order);
        if (anchor.matches("[data-epub-run]"))
          Array.from(container!.querySelectorAll(`[data-epub-run=${id}]`))
            .at(-1)!
            .after(node);
        else anchor.append(node);
        nodes.set(block.id, node);
      }
      keep.add(block.id);
    }
    for (const [id, node] of nodes)
      if (!keep.has(id)) {
        node.remove();
        nodes.delete(id);
      }
    setCompanions((current) =>
      current.size === nodes.size &&
      [...nodes].every(([id, node]) => current.get(id) === node)
        ? current
        : new Map(nodes),
    );
  }, [blocks, mode, reflow]);
  useLayoutEffect(() => {
    side.current = mode === "translation" ? "translation" : "source";
  }, [readingMode]);
  const targetNode = (id: string) =>
    Array.from(
      pane.current?.querySelectorAll<HTMLElement>("[data-translation-block]") ??
        [],
    ).find((n) => n.dataset.translationBlock === id);
  const follow = (id: string, fraction = 0.5, instant = false) => {
    if (live.current.reflow) return;
    const block = live.current.blocks.find((b) => b.id === id);
    if (!block) return;
    pendingFollow.current = { blockId: id, fraction };
    // Source mode renders no translated paragraphs; the pending target places
    // the pane once it is shown.
    if (live.current.mode === "source") return;
    if (block.location.href !== live.current.chapter)
      setChapter(block.location.href);
    else {
      const node = targetNode(id),
        host = pane.current;
      if (node && host) {
        pendingFollow.current = undefined;
        const operation = ++translationMotion.current;
        const rect = node.getBoundingClientRect();
        const top =
          host.scrollTop +
          rect.top -
          host.getBoundingClientRect().top +
          rect.height * fraction -
          host.clientHeight / 2;
        sync.current.following("translation");
        if (instant) {
          host.scrollTop = top;
          return;
        }
        void animatePDFScroll(
          host,
          host.scrollLeft,
          top,
          () =>
            operation !== translationMotion.current || pane.current !== host,
          () => {},
        ).finally(() => {
          if (operation === translationMotion.current)
            sync.current.following("translation");
        });
      }
    }
  };
  const hover = (origin: "source" | "translation", blockId?: string) => {
    if (!blockId && hoverOwner.current !== origin) return;
    hoverOwner.current = blockId ? origin : undefined;
    engine.current?.hoverBlock?.(
      live.current.mode === "parallel" && origin === "translation"
        ? (blockId ?? null)
        : null,
    );
    // Source hovers mark the counterpart; only the translation side gets this
    // pane's toolbar, the source shows its own.
    paragraphHover.current?.set(
      pane.current,
      blockId,
      live.current.blocks,
      origin === "translation",
    );
  };
  const centerTranslation = (id: string, cancelled: () => boolean) => {
    const node = targetNode(id),
      host = pane.current;
    if (!node || !host) return;
    const r = node.getBoundingClientRect(),
      v = host.getBoundingClientRect();
    return animatePDFScroll(
      host,
      host.scrollLeft,
      host.scrollTop + r.top - v.top - Math.max(0, (v.height - r.height) / 2),
      () => cancelled() || pane.current !== host,
      () => {},
    );
  };
  // Clicking a paragraph on either side centers it in every visible pane, as
  // PDF blocks do; the box fades once both panes arrive.
  const focusBlock = (id: string, origin: "source" | "translation") => {
    const block = live.current.blocks.find((b) => b.id === id);
    if (!block) return;
    settled.cancel();
    input(origin);
    const motion = focusMotion.current;
    const operation = ++motion.operation;
    motion.moving = true;
    setFocusedBlock(id);
    updateLocation({ ...block.location, blockId: block.id });
    pinAnchor(blockAnchor(block));
    const current = live.current.mode;
    const cancelled = () => operation !== motion.operation;
    void Promise.all([
      current !== "translation"
        ? engine.current?.focusBlock?.(
            id,
            current === "parallel" ? "parallel" : "source",
          )
        : undefined,
      current !== "source" ? centerTranslation(id, cancelled) : undefined,
    ])
      .catch((e) => toast.error((e as Error).message))
      .finally(() => {
        if (cancelled()) return;
        setFocusedBlock(undefined);
        // Let the last programmatic scroll event pass before syncing resumes.
        requestAnimationFrame(() => {
          if (!cancelled()) {
            motion.moving = false;
            sync.current.following(origin);
          }
        });
      });
  };
  const cancelFocus = () => {
    const motion = focusMotion.current;
    if (!motion.moving) return;
    motion.operation++;
    motion.moving = false;
    setFocusedBlock(undefined);
    engine.current?.cancelBlockFocus?.();
  };
  const input = (origin: "source" | "translation") => {
    if (origin === "translation") settled.cancel();
    cancelAnimationFrame(modeFrame.current);
    modeTarget.current = undefined;
    deferredFocus.cancel();
    translationMotion.current++;
    pendingFollow.current = undefined;
    syncTarget.current = undefined;
    cancelAnimationFrame(scrollFrame.current);
    cancelFocus();
    engine.current?.cancelBlockFocus?.();
    side.current = origin;
    sync.current.input(origin);
  };
  const updateLocation = (location: EPUBLocation) => {
    position.current = location;
    setChapter(location.href.split("#")[0]);
    const chapters = engine.current?.getEPUBChapters?.() ?? [];
    const index = chapters.findIndex(
      (c) => c.href === location.href.split("#")[0],
    );
    const current = live.current.blocks.filter(
      (b) => b.location.href === location.href.split("#")[0],
    );
    const block = epubBlocksAt(location, current)[0];
    const progress =
      location.progression ??
      (block ? current.indexOf(block) / Math.max(1, current.length) : 0);
    const weight = (c: (typeof chapters)[number]) => Math.max(1, c.characters);
    const preceding = chapters
      .slice(0, Math.max(0, index))
      .reduce((n, c) => n + weight(c), 0);
    const total = chapters.reduce((n, c) => n + weight(c), 0);
    live.current.events.location(
      location,
      Math.min(
        1,
        (preceding +
          progress * (chapters[index] ? weight(chapters[index]) : 1)) /
          Math.max(1, total),
      ),
    );
  };
  const go = async (location: DocumentLocation, jump = false) => {
    if (location.type !== "epub") return;
    settled.cancel();
    clear();
    input(
      live.current.mode === "translation" && !live.current.reflow
        ? "translation"
        : "source",
    );
    await engine.current?.goTo(location);
    const resolved = engine.current?.getLocation();
    if (
      resolved?.type === "epub" &&
      resolved.href === location.href.split("#")[0] &&
      resolved.blockId
    )
      location = resolved;
    updateLocation(location);
    pinAnchor(location);
    setChapter(location.href.split("#")[0]);
    const block = epubBlocksAt(location, live.current.blocks)[0];
    if (!block) return;
    follow(block.id, 0.5, jump);
    if (!jump) return;
    // Translations far off screen carry estimated heights (content-visibility);
    // place the paragraph again once the jump has laid them out.
    const operation = translationMotion.current;
    await layoutSettled();
    if (operation === translationMotion.current) follow(block.id, 0.5, true);
  };
  // Like PDF: jump to the chapter first, so a paragraph far away is laid out
  // and measured truly, then focus it.
  const focusLocation = async (location: DocumentLocation) => {
    await go(location);
    if (location.type !== "epub") return;
    const block = epubBlocksAt(location, live.current.blocks)[0];
    if (!block) return;
    const operation = translationMotion.current;
    await layoutSettled();
    if (operation !== translationMotion.current) return;
    focusBlock(
      block.id,
      live.current.mode === "translation" && !live.current.reflow
        ? "translation"
        : "source",
    );
  };
  const step = async (direction: number) => {
    if (live.current.mode !== "translation" || live.current.reflow) {
      input("source");
      clear();
      return direction > 0
        ? engine.current?.next()
        : engine.current?.previous();
    }
    const order = engine.current?.getEPUBChapters?.().map((c) => c.href) ?? [];
    const href = order[order.indexOf(live.current.chapter) + direction];
    if (href) await go({ type: "epub", href });
  };
  const clear = () => {
    syncTarget.current = undefined;
    selection.current = null;
    engine.current?.clearSelection();
    window.getSelection()?.removeAllRanges();
    live.current.events.selection(null);
    void engine.current?.focusEPUBLocations?.([]);
  };
  const syncSource = async (location: EPUBLocation) => {
    if (live.current.mode !== "parallel") return;
    syncTarget.current = location;
    if (navigating.current) return;
    navigating.current = true;
    try {
      while (
        syncTarget.current &&
        live.current.mode === "parallel" &&
        side.current === "translation"
      ) {
        const target = syncTarget.current;
        syncTarget.current = undefined;
        await engine.current?.goTo({ ...target, quote: undefined });
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      navigating.current = false;
    }
  };
  useEffect(() => {
    return () => {
      syncTarget.current = undefined;
      translationMotion.current++;
      focusMotion.current.operation++;
      cancelAnimationFrame(scrollFrame.current);
      cancelAnimationFrame(modeFrame.current);
    };
  }, [doc.id]);
  useLayoutEffect(() => {
    const anchor = viewportAnchor.current;
    viewportAnchor.current = undefined;
    const node = anchor && targetNode(anchor.id);
    if (node && pane.current)
      pane.current.scrollTop += node.getBoundingClientRect().top - anchor.top;
  }, [blocks]);
  useEffect(() => {
    if (pendingFollow.current)
      follow(pendingFollow.current.blockId, pendingFollow.current.fraction);
  }, [chapter, blocks, mode]);
  useEffect(() => {
    const host = pane.current;
    if (!host) return;
    return installTranslationSelectionHighlight(host);
  }, [chapter, mode]);
  const figures = useMemo(
    () => figureNotes(annotations, blocks),
    [annotations, blocks],
  );
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (
        !pane.current?.contains(event.target as Node) &&
        !isSelectionToolbar(event.target) &&
        selection.current?.location.translation
      )
        clear();
    };
    const changed = () => {
      if (
        selection.current?.location.translation &&
        !window.getSelection()?.toString().trim()
      ) {
        selection.current = null;
        void engine.current?.focusEPUBLocations?.([]);
        live.current.events.selection(null);
      }
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") clear();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("selectionchange", changed);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("selectionchange", changed);
      document.removeEventListener("keydown", escape);
    };
  }, [events]);
  const reflowHost = () =>
    root.current?.querySelector<HTMLElement>(".epub-web-reader") ?? null;
  const capture = () => {
    dragging.current = false;
    const selected = window.getSelection();
    const host = live.current.reflow ? reflowHost() : pane.current;
    if (!selected?.rangeCount || selected.isCollapsed || !host) return;
    const range = selected.getRangeAt(0);
    if (
      !host.contains(range.startContainer) ||
      !host.contains(range.endContainer)
    )
      return;
    const source =
      live.current.reflow && live.current.mode !== "translation"
        ? sourceEPUBSelection(host, range, live.current.blocks)
        : undefined;
    const translated =
      live.current.reflow && live.current.mode === "source"
        ? undefined
        : translatedSelection(host, range, blocks, translations)?.selection;
    // The native EPUB adapter already captured source-only selections, including
    // their pointer anchor and context. Only override translated/mixed ranges.
    if (!translated) return;
    const value: ReaderSelection = source
      ? {
          ...source,
          text: texText(range).trim(),
          anchor: translated.anchor,
          context: translated.context,
          parts: [
            source,
            { text: translated.text, location: translated.location },
          ],
        }
      : translated;
    if (!value || value.location.type !== "epub") return;
    side.current = source ? "source" : "translation";
    selection.current = value;
    live.current.events.selection(value);
    updateLocation(value.location);
    pinAnchor(value.location);
    if (!live.current.reflow) void syncSource(value.location);
  };
  const scroll = () => {
    live.current.events.annotationHover?.(null);
    // Like the source toolbar, scrolling removes it until the pointer moves.
    paragraphHover.current?.hideActions();
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(() => {
      if (
        live.current.reflow ||
        live.current.mode === "source" ||
        modeTarget.current ||
        focusMotion.current.moving ||
        !sync.current.canFollow("translation") ||
        dragging.current ||
        selection.current ||
        !pane.current
      )
        return;
      const top =
        pane.current.getBoundingClientRect().top +
        pane.current.clientHeight * 0.5;
      const node = Array.from(
        pane.current.querySelectorAll<HTMLElement>("[data-translation-block]"),
      ).find((n) => n.getBoundingClientRect().bottom > top);
      const block = live.current.blocks.find(
        (b) => b.id === node?.dataset.translationBlock,
      );
      if (block) {
        if (
          live.current.mode === "translation" &&
          block.location.href !== live.current.chapter
        )
          void engine.current
            ?.goTo(block.location)
            .catch((e) => toast.error(e.message));
        updateLocation({ ...block.location, blockId: block.id });
        driftAnchor(blockAnchor(block));
        if (syncEnabled && live.current.mode === "parallel" && node) {
          const rect = node.getBoundingClientRect();
          const anchor = {
            blockId: block.id,
            fraction: Math.max(
              0,
              Math.min(1, (top - rect.top) / (rect.height || 1)),
            ),
          };
          sync.current.following("source");
          void engine.current
            ?.followBlock?.(anchor)
            .catch((e) => toast.error(e.message));
        }
      }
    });
  };
  const changeMode = (value: ReadingMode) => {
    if (value === readingMode) return;
    modeTarget.current ??= { ...position.current };
    cancelAnimationFrame(modeFrame.current);
    translationMotion.current++;
    focusMotion.current.operation++;
    syncTarget.current = undefined;
    pendingFollow.current = undefined;
    onReadingModeChange(value);
  };
  useLayoutEffect(() => {
    if (modeDocument.current !== doc.id) {
      modeDocument.current = doc.id;
      modeTarget.current = undefined;
      previousMode.current = readingMode;
    }
    const changed = previousMode.current !== readingMode;
    previousMode.current = readingMode;
    if (changed) {
      const target = modeTarget.current ?? { ...position.current };
      clear();
      hover("source");
      hover("translation");
      input(mode === "translation" ? "translation" : "source");
      modeTarget.current = target;
    }
    const target = modeTarget.current;
    if (!active || !target) return;
    const adapter = engine.current;
    let cancelled = false;
    const restore = async () => {
      const obsolete = () =>
        cancelled ||
        engine.current !== adapter ||
        modeTarget.current !== target;
      if (obsolete()) return;
      const current = adapter?.getLocation();
      if (
        target.href &&
        (current?.type !== "epub" ||
          current.href.split("#")[0] !== target.href.split("#")[0])
      ) {
        await adapter?.goTo(target);
        if (obsolete()) return;
      }
      const block = epubBlocksAt(target, live.current.blocks)[0];
      if (!block) return;
      if (reflow || mode !== "translation") {
        await adapter?.followBlock?.({ blockId: block.id, fraction: 0.5 });
        if (obsolete()) return;
      }
      if (!reflow && mode !== "source") follow(block.id, 0.5, true);
      modeTarget.current = undefined;
    };
    modeFrame.current = requestAnimationFrame(() => {
      const run = () => {
        void restore().catch((e) => toast.error((e as Error).message));
      };
      if (reflow) modeFrame.current = requestAnimationFrame(run);
      else run();
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(modeFrame.current);
    };
  }, [readingMode, active, doc.id, blocks]);
  const retry = (id: string) => {
    const block = live.current.blocks.find((b) => b.id === id);
    if (block) pinAnchor(blockAnchor(block));
    void api
      .translate(doc.id, id, true)
      .then(refreshChapter)
      .catch((e) => toast.error(e.message));
  };
  // A book in the reader's first language has nothing to translate or compare:
  // its only mode is the original, so the toolbar offers nothing.
  const toolbar = nativeLanguage ? null : (
    <div className="translation-toolbar">
      <BookChapterControls
        documentId={doc.id}
        processing={processing}
        status={chapterStatus}
        stale={chapterStale}
        onRequest={async (retranslate = false) => {
          const location = anchor ?? position.current;
          if (!location.href) throw new Error(t("正文仍在加载，请稍后再试"));
          await api.translateEPUBChapter(doc.id, location, retranslate);
        }}
        onChange={refreshChapter}
      />
      <ReadingModeTabs
        value={readingMode}
        modes={availableReadingModes("epub", false)}
        iconOnly={theme.readingModeIconsOnly !== false}
        onChange={changeMode}
      />
    </div>
  );
  const sourceView = (
    <ReaderView
      key={source.layoutRevision}
      active={active}
      document={source.document}
      theme={theme}
      annotations={annotations}
      onReady={(adapter, toc) => {
        engine.current = adapter;
        setSentenceEngine(adapter);
        const initial = adapter.getLocation();
        if (initial?.type === "epub") {
          position.current = initial;
          if (initial.href) placeAnchor(initial);
          setChapter(initial.href.split("#")[0]);
        }
        const overrides: Partial<ReaderAdapter> = {
          goTo: go,
          focusLocation,
          jumpToAnnotation: (location) => go(location, true),
          next: () => step(1),
          previous: () => step(-1),
          clearSelection: clear,
          getSelection: () => selection.current,
          getLocation: () => position.current,
          getContext: async () => {
            const href = position.current.href.split("#")[0];
            const chapter = live.current.blocks.filter(
              (b) => b.location.href === href && !b.image,
            );
            return live.current.blocks.length
              ? chapter
                  .map((b) => b.text)
                  .join("\n\n")
                  .slice(0, 24000)
              : adapter.getContext();
          },
        };
        onReady(
          new Proxy(adapter, {
            get(target, key: keyof ReaderAdapter) {
              const value = overrides[key] ?? target[key];
              return typeof value === "function" ? value.bind(target) : value;
            },
          }),
          toc,
        );
      }}
      events={{
        ...events,
        epubBlockAction: (block, action) => {
          const { reflow, translations, events } = live.current;
          if (reflow && action === "copy" && !block.image) {
            const translation = translations.find(
              (t) => t.blockId === block.id,
            );
            void copyText(reflowBlockText(block.text, translation));
            return;
          }
          events.epubBlockAction?.(block, action);
        },
        // Reflowed translations sit under their source paragraph; their
        // actions join that paragraph's hover capsule.
        epubBlockTools: (block) => {
          const { reflow, mode, translations, processing, assets } =
            live.current;
          if (!reflow || mode === "source" || block.image) return [];
          return paragraphTools(
            block,
            translations.find((t) => t.blockId === block.id),
            {
              paused:
                processing?.enabled === false ||
                processing?.status === "paused",
              ...assets,
            },
          ).map((tool) => ({ ...tool, run: () => rowEvents.retry(block.id) }));
        },
        epubBlocksChanged: (items) => {
          // Called while the reader inserts a chapter: measuring an empty
          // pane would only force the new chapter's layout early.
          const rows = pane.current?.querySelectorAll<HTMLElement>(
            "[data-translation-block]",
          );
          if (pane.current && rows?.length) {
            const top = pane.current.getBoundingClientRect().top;
            const node = Array.from(rows).find(
              (n) => n.getBoundingClientRect().bottom > top,
            );
            if (node)
              viewportAnchor.current = {
                id: node.dataset.translationBlock!,
                top: node.getBoundingClientRect().top,
              };
          }
          live.current.blocks = items;
          setBlocks(items);
        },
        epubInteraction: () => {
          if (live.current.mode === "translation" && !live.current.reflow)
            return;
          input("source");
          void engine.current?.focusEPUBLocations?.([]);
          if (selection.current?.location.translation) {
            selection.current = null;
            window.getSelection()?.removeAllRanges();
            live.current.events.selection(null);
          }
        },
        location: (location, percent) => {
          if (
            location.type !== "epub" ||
            side.current === "translation" ||
            modeTarget.current ||
            (live.current.mode === "translation" && !live.current.reflow)
          )
            return;
          if (
            position.current.blockId &&
            position.current.href.split("#")[0] === location.href.split("#")[0]
          )
            return;
          position.current = location;
          setChapter(location.href.split("#")[0]);
          driftAnchor(location);
          live.current.events.location(location, percent);
        },
        epubBlockHover: (id) => {
          if (live.current.mode === "parallel" && !live.current.reflow)
            hover("source", id ?? undefined);
        },
        epubBlockFocus: (id) => {
          if (live.current.mode === "translation" && !live.current.reflow)
            return;
          // Clicking a paragraph focuses it unless the setting is off.
          if (theme.blockFocus === false) return;
          if (!live.current.reflow) focusBlock(id, "source");
          else {
            const block = live.current.blocks.find((b) => b.id === id);
            if (block) {
              updateLocation({ ...block.location, blockId: block.id });
              pinAnchor(blockAnchor(block));
            }
            void engine.current
              ?.focusBlock?.(id, "source")
              .catch((e) => toast.error((e as Error).message));
          }
        },
        epubReadingAnchor: (id, fraction = 0.5) => {
          if (
            side.current !== "source" ||
            modeTarget.current ||
            focusMotion.current.moving ||
            !sync.current.canFollow("source") ||
            selection.current ||
            (live.current.mode === "translation" && !live.current.reflow)
          )
            return;
          const block = live.current.blocks.find((b) => b.id === id);
          if (!block) return;
          updateLocation({ ...block.location, blockId: block.id });
          driftAnchor(blockAnchor(block));
          if (
            syncEnabled &&
            live.current.mode === "parallel" &&
            !live.current.reflow
          )
            settled.follow(() => follow(id, fraction));
        },
        selection: (value) => {
          if (live.current.mode === "translation" && !live.current.reflow)
            return;
          if (!value && (side.current === "translation" || navigating.current))
            return;
          side.current = "source";
          selection.current = value;
          live.current.events.selection(value);
          if (value?.location.type === "epub") {
            settled.cancel();
            const [block] = epubBlocksAt(value.location, live.current.blocks);
            if (block) {
              const location = { ...block.location, blockId: block.id };
              updateLocation(location);
              pinAnchor(location);
              if (live.current.mode === "parallel") follow(block.id);
            }
          }
        },
      }}
    />
  );
  // Rows are memoized; their handlers must keep one identity across renders.
  const rowEvents = useStableHandlers({
    retry: (blockId: string) => retry(blockId),
    figureHover: (target: ReaderAnnotationTarget | null) =>
      events.annotationHover?.(target),
    figureSelect: (target: ReaderAnnotationTarget) =>
      events.annotation?.(target),
    pointerDown: (event: ReactPointerEvent<HTMLElement>, blockId: string) => {
      cancelFocus();
      pressedBlock.current =
        event.button === 0
          ? { id: blockId, x: event.clientX, y: event.clientY }
          : undefined;
    },
    click: (event: ReactMouseEvent<HTMLElement>, blockId: string) => {
      const pressed = pressedBlock.current;
      pressedBlock.current = undefined;
      const control = (event.target as Element).closest(
        "a, button, input, textarea, select, [role=button], [contenteditable=true]",
      );
      // A quick second click on an image opens the original instead.
      const plain =
        !control &&
        pressed?.id === blockId &&
        Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <= 5;
      const opened = control
        ? imageClicks.cancel()
        : imageClicks.click(
            event,
            plain && live.current.blocks.find((b) => b.id === blockId)?.image
              ? blockId
              : undefined,
          );
      const image = opened && live.current.blocks.find((b) => b.id === opened);
      if (image) {
        // The pane's own click would also open an annotation under the pointer.
        event.stopPropagation();
        deferredFocus.cancel();
        clearDoubleClickSelection();
        events.epubBlockAction?.(image, "preview");
        return;
      }
      if (
        control ||
        window.getSelection()?.toString().trim() ||
        (event.detail > 0 &&
          (!pressed ||
            pressed.id !== blockId ||
            Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) >
              5))
      )
        return;
      if (theme.blockFocus !== false)
        deferredFocus.schedule(event.detail, () => {
          if (!window.getSelection()?.toString().trim())
            focusBlock(blockId, "translation");
        });
    },
    keyDown: (event: ReactKeyboardEvent<HTMLElement>, blockId: string) => {
      if (
        event.target === event.currentTarget &&
        (event.key === "Enter" || event.key === " ")
      ) {
        event.preventDefault();
        focusBlock(blockId, "translation");
      }
    },
    pointer: (event: ReactPointerEvent<HTMLElement>, blockId: string) => {
      if (
        !event.buttons &&
        !dragging.current &&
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
  return (
    <div
      ref={root}
      className="epub-reading"
      data-theme={theme.mode}
      style={
        { "--reading-margin": `${theme.readingMargin}px` } as CSSProperties
      }
    >
      {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbar}
      <TranslationPanes
        mode={reflow ? "source" : mode}
        swapped={swapped}
        onSwap={() => updateReaderLayout({ swapped: !swapped })}
        sourceWidth={sourceWidth}
        onSourceWidthChange={(sourceWidth) =>
          updateReaderLayout({ sourceWidth })
        }
        source={
          <div
            ref={settled.source}
            className={`translation-source${reflow ? " epub-reflow" : ""}`}
            data-reflow-mode={reflow ? "parallel" : undefined}
            style={
              reflow
                ? ({
                    "--reflow-translation-font": translationFont(
                      theme.translationFontFamily,
                    ),
                    "--reflow-translation-scale":
                      (theme.translationFontSize ?? 1) / (theme.fontSize || 1),
                    "--reflow-translation-weight":
                      (theme.translationFontWeight ??
                        defaultTheme.translationFontWeight) === "bold"
                        ? 600
                        : "inherit",
                  } as CSSProperties)
                : undefined
            }
            onPointerUp={reflow ? capture : undefined}
            onKeyUp={reflow ? capture : undefined}
          >
            {sourceView}
            {[...companions].map(([id, node]) => {
              const block = blocks.find((b) => b.id === id);
              return (
                block &&
                createPortal(
                  <TranslationText
                    block={block}
                    documentId={doc.id}
                    translation={translationById.get(id)}
                    preview={previews.get(id)}
                    paused={
                      processing?.enabled === false ||
                      processing?.status === "paused"
                    }
                    {...assets}
                    retry={() => retry(id)}
                    inlineTools={false}
                  />,
                  node,
                  id,
                )
              );
            })}
          </div>
        }
        translation={
          <div
            ref={pane}
            className="translation-document"
            style={{
              fontSize: `${theme.translationFontSize ?? 1}rem`,
              fontFamily: translationFont(theme.translationFontFamily),
              fontWeight:
                (theme.translationFontWeight ??
                  defaultTheme.translationFontWeight) === "bold"
                  ? 600
                  : undefined,
              lineHeight: theme.lineHeight,
            }}
            onPointerDown={(event) => {
              if (!(event.target as Element).closest(".block-actions"))
                paragraphHover.current?.hideActions();
              live.current.events.annotationHover?.(null);
              input("translation");
              dragging.current = true;
            }}
            onPointerUp={capture}
            onKeyUp={capture}
            onWheel={() => input("translation")}
            onTouchStart={() => input("translation")}
            onKeyDown={() => input("translation")}
            onScroll={scroll}
            onClick={(event) => {
              if (window.getSelection()?.toString().trim() || !pane.current)
                return;
              const hits = translatedAnnotationRanges(
                pane.current,
                annotations,
                translations,
              ).filter(({ range }) =>
                Array.from(range.getClientRects()).some(
                  (r) =>
                    event.clientX >= r.left &&
                    event.clientX <= r.right &&
                    event.clientY >= r.top &&
                    event.clientY <= r.bottom,
                ),
              );
              live.current.events.annotation?.(
                hits.length
                  ? {
                      ids: hits.map((h) => h.annotation.id),
                      anchor: {
                        x: event.clientX,
                        top: event.clientY - 8,
                        bottom: event.clientY + 8,
                      },
                    }
                  : null,
              );
            }}
          >
            {(streamError ||
              processing?.status === "waiting" ||
              processing?.status === "failed") && (
              <div className="translation-warning">
                {streamError || translationDetail(processing?.detail)}
                {processing?.status === "failed" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void api
                        .setAssistance(doc.id, "resume")
                        .catch((e) => toast.error(e.message))
                    }
                  >
                    {t("重试翻译")}
                  </Button>
                )}
              </div>
            )}
            {!blocks.length && (
              <p className="translation-warning">
                {processing?.status === "complete"
                  ? t("这本书没有可翻译的正文")
                  : t("正在加载正文…")}
              </p>
            )}
            {/* The pane is collapsed in source mode; skip its paragraphs. */}
            {!reflow &&
              mode !== "source" &&
              blocks.map((block) => (
                <EPUBTranslationRow
                  key={block.id}
                  block={block}
                  translation={translationById.get(block.id)}
                  preview={previews.get(block.id)}
                  figureNotes={figures.get(block.id)?.join(" ")}
                  focused={focusedBlock === block.id}
                  documentId={doc.id}
                  paused={paused}
                  formulaOriginal={assets.formulaOriginal}
                  tableOriginal={assets.tableOriginal}
                  events={rowEvents}
                />
              ))}
          </div>
        }
      />
    </div>
  );
}

type EPUBRowEvents = {
  retry: (blockId: string) => void;
  figureHover: (target: ReaderAnnotationTarget | null) => void;
  figureSelect: (target: ReaderAnnotationTarget) => void;
  pointerDown: (event: ReactPointerEvent<HTMLElement>, blockId: string) => void;
  click: (event: ReactMouseEvent<HTMLElement>, blockId: string) => void;
  keyDown: (event: ReactKeyboardEvent<HTMLElement>, blockId: string) => void;
  pointer: (event: ReactPointerEvent<HTMLElement>, blockId: string) => void;
  leave: (event: { relatedTarget: EventTarget | null }) => void;
};

/**
 * One translated paragraph. Memoized so hover, focus and streamed translations
 * re-render only the paragraphs they change, not every loaded chapter.
 */
const EPUBTranslationRow = memo(function EPUBTranslationRow({
  block,
  translation,
  preview,
  figureNotes,
  focused,
  documentId,
  paused,
  formulaOriginal,
  tableOriginal,
  events,
}: {
  block: EPUBReadingBlock;
  translation?: TranslationBlock;
  preview?: TranslationBlock["sentences"];
  /** Space-separated IDs of the notes on this image block. */
  figureNotes?: string;
  focused: boolean;
  documentId: string;
  paused: boolean;
  formulaOriginal: boolean;
  tableOriginal: boolean;
  events: EPUBRowEvents;
}) {
  const retry = useCallback(() => events.retry(block.id), [events, block.id]);
  return (
    <section
      data-translation-block={block.id}
      data-block-kind={block.image ? "image" : "text"}
      data-label={block.label}
      data-chapter={block.location.href}
      data-epub-order={
        block.location.order ? epubOrderKey(block.location.order) : undefined
      }
      data-focused={focused || undefined}
      aria-current={focused || undefined}
      tabIndex={0}
      onPointerDown={(event) => events.pointerDown(event, block.id)}
      onClick={(event) => events.click(event, block.id)}
      onKeyDown={(event) => events.keyDown(event, block.id)}
      onPointerEnter={(event) => events.pointer(event, block.id)}
      onPointerMove={(event) => events.pointer(event, block.id)}
      onPointerLeave={events.leave}
    >
      <div className="translation-body">
        <TranslationText
          block={block}
          imageURL={
            block.image ? publicationURL(documentId, block.image) : undefined
          }
          documentId={documentId}
          translation={translation}
          preview={preview}
          paused={paused}
          formulaOriginal={formulaOriginal}
          tableOriginal={tableOriginal}
          retry={retry}
          inlineTools={false}
        />
      </div>
      {figureNotes && (
        <FigureNoteMarker
          ids={figureNotes}
          events={{ hover: events.figureHover, select: events.figureSelect }}
        />
      )}
    </section>
  );
});
