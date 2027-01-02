import {
  clearFormulaMarks,
  formulaAwareRects,
  formulaHighlightRules,
  markFormulas,
} from "./formula-highlight";
import {
  annotationsAtPoint,
  annotationsInRects,
  inside,
} from "./annotation-hover";
import { SentenceHover } from "./sentence-hover";
import { PDFSentenceHover } from "./pdf-sentence-hover";
import { useEffect, useId, useRef } from "react";
import type { RefObject } from "react";
import type {
  Annotation,
  PDFBlock,
  EPUBReadingBlock,
  ReaderAdapter,
  ReaderEvents,
  ReaderTheme,
  ReaderAnnotationTarget,
  SearchResult,
  TranslationBlock,
} from "@neoread/core";
import { translatedAnnotationRanges } from "./annotations";
import { pairedMarks } from "./paired-marks";
import { sentencePassages, translatedSentenceRanges } from "./sentence-links";
import { blockRange } from "../readers/epub-web-location";
import { epubSentenceSlice } from "./epub-links";
import { searchRanges } from "./search-ranges";
import {
  hasReflowSource,
  reflowSourceRanges,
  segmentSentences,
} from "./reflow";
import { pdfSourceMarkRanges } from "./pdf-source-marks";
import { figureNoteAttribute } from "../readers/figure-notes";
import {
  addNoteAnchorSource,
  noteAnchorsChanged,
  cardLayer,
  visibleIn,
  type NoteAnchorElement,
} from "../readers/note-anchors";
import { resolveCardBlock, storedCard } from "../readers/card-blocks";

// Controls, block actions and annotation cards (rendered inside the reader
// over PDF text) are not marked text.
const skipTargets =
  "a,button,input,textarea,[data-block-action],[data-annotation-preview]";
type Mark = { annotation: Annotation; range: Range };
function visibleRects(range: Range) {
  const rects = formulaAwareRects([range]);
  const start = range.startContainer;
  const viewport = (
    start instanceof Element ? start : start.parentElement
  )?.closest('.pdf-footnote-panel > [data-slot="scroll-area-viewport"]');
  if (!viewport) return rects;
  const clip = viewport.getBoundingClientRect();
  const visible: DOMRect[] = [];
  for (const rect of rects) {
    const left = Math.max(rect.left, clip.left),
      top = Math.max(rect.top, clip.top);
    const width = Math.min(rect.right, clip.right) - left,
      height = Math.min(rect.bottom, clip.bottom) - top;
    if (width > 0 && height > 0)
      visible.push(new DOMRect(left, top, width, height));
  }
  return visible;
}

/** Project saved ranges only while both sides are shown. Hover is independent. */
export function useSentenceMarks(
  root: RefObject<HTMLDivElement | null>,
  engine: ReaderAdapter | undefined,
  blocks: (PDFBlock | EPUBReadingBlock)[],
  translations: TranslationBlock[],
  annotations: Annotation[],
  {
    linked,
    syncAnnotations = true,
    theme,
  }: { linked: boolean; syncAnnotations?: boolean; theme: ReaderTheme },
  mode: string,
  events: ReaderEvents,
  searchQuery = "",
  searchResults: SearchResult[] = [],
) {
  const prefix = `neoread-sentences-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const latest = useRef({
    blocks,
    translations,
    annotations,
    events,
    searchQuery,
    searchResults,
  });
  latest.current = {
    blocks,
    translations,
    annotations,
    events,
    searchQuery,
    searchResults,
  };
  const repaint = useRef<(() => void) | undefined>(undefined);
  const pointer = useRef<{ target: Element; x: number; y: number } | undefined>(
    undefined,
  );
  useEffect(() => {
    const host = root.current;
    if (!host || !engine || typeof Highlight === "undefined" || !CSS.highlights)
      return;
    const registry = CSS.highlights;
    // Rules apply only inside this reader: global ::highlight() rules cost
    // every element in the app a pseudo-style per name on each recalc.
    host.dataset.sentenceMarks = prefix;
    const scope = `[data-sentence-marks="${prefix}"]`;
    const style = document.createElement("style");
    document.head.append(style);
    let marks: Mark[] = [],
      names: string[] = [],
      hasSearchMarks = false,
      frame = 0;
    // The EPUB adapter draws its own source marks; read them when hit-testing,
    // since it repaints on its own schedule.
    const allMarks = () => [...marks, ...(engine.annotationRanges?.() ?? [])];
    const searchName = `${prefix}-search`;
    const cache = new Map<string, Range[]>();
    let geometry = new WeakMap<Range, DOMRect[]>();
    const rectsOf = (range: Range) => {
      let rects = geometry.get(range);
      if (!rects) {
        rects = visibleRects(range);
        geometry.set(range, rects);
      }
      return rects;
    };
    const containsPoint = (range: Range, x: number, y: number) =>
      rectsOf(range).some((r) => inside(r, x, y));
    const sourceRanges = (t: TranslationBlock, i: number) => {
      const key = `${t.blockId}:${i}`;
      if (!cache.has(key)) {
        const block = latest.current.blocks.find((b) => b.id === t.blockId);
        // Reflowed PDF text renders each source sentence as its own element.
        if (hasReflowSource(host, t.blockId)) {
          cache.set(key, reflowSourceRanges(host, t.blockId, i));
        } else if (block && "location" in block) {
          const slice = epubSentenceSlice(block, t.sentences, [i]);
          // A failed alignment must not highlight the entire paragraph.
          const range = slice
            ? blockRange(host, {
                block,
                start: slice.start,
                end: slice.end,
              })
            : undefined;
          cache.set(key, range ? [range] : []);
        } else {
          cache.set(key, engine.sentenceRanges?.(sentencePassages(t, i)) ?? []);
        }
      }
      return cache.get(key)!;
    };
    const hover = host.classList.contains("pdf-reading")
      ? new PDFSentenceHover(host)
      : new SentenceHover(host, `${prefix}-hover`, scope);
    let enterTimer: ReturnType<typeof setTimeout> | undefined;
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    let anchor: { x: number; y: number } | undefined;
    let activeRanges: Range[] = [];
    let activeAnnotationTarget: ReaderAnnotationTarget | null = null;
    // Marks in the active sentence and its hover, so moving within the
    // sentence can open and close the note card over the marked text.
    let activeMarked: Annotation[] = [];
    let activeHover: { key: string; ranges: Range[] } | undefined;
    const cancelEnter = () => {
      clearTimeout(enterTimer);
      enterTimer = undefined;
      anchor = undefined;
    };
    const cancelLeave = () => {
      clearTimeout(leaveTimer);
      leaveTimer = undefined;
    };
    const deferClear = () => {
      if (leaveTimer !== undefined || !activeRanges.length) return;
      leaveTimer = setTimeout(() => {
        leaveTimer = undefined;
        activeRanges = [];
        activeAnnotationTarget = null;
        activeMarked = [];
        activeHover = undefined;
        hover.clear();
      }, 500);
    };
    const clearHover = () => {
      latest.current.events.annotationHover?.(null);
      pointer.current = undefined;
      cancelEnter();
      deferClear();
    };
    const interruptHover = () => {
      latest.current.events.annotationHover?.(null);
      geometry = new WeakMap();
      pointer.current = undefined;
      cancelEnter();
      cancelLeave();
      activeRanges = [];
      activeAnnotationTarget = null;
      activeMarked = [];
      activeHover = undefined;
      if (hover instanceof PDFSentenceHover) hover.clear(true);
      else hover.clear();
    };
    const targetCache = new Map<string, Range[]>();
    const targetRanges = (blockId: string, index: number) => {
      const key = `${blockId}:${index}`;
      if (!targetCache.has(key))
        targetCache.set(key, translatedSentenceRanges(host, blockId, index));
      return targetCache.get(key)!;
    };
    const paint = () => {
      frame = 0;
      cache.clear();
      geometry = new WeakMap();
      targetCache.clear();
      hover.invalidate();
      const { annotations, translations, blocks, searchQuery, searchResults } =
        latest.current;
      const hasSearch = !!searchQuery.trim() && searchResults.length > 0;
      if (!annotations.length && !hasSearch) {
        if (names.length) {
          names.forEach((name) => registry.delete(name));
          names = [];
        }
        registry.delete(searchName);
        if (marks.length || hasSearchMarks) {
          clearFormulaMarks(host, prefix);
          hasSearchMarks = false;
        }
        if (marks.length) {
          marks = [];
          host
            .querySelectorAll(".neoread-note-layer")
            .forEach((layer) => layer.remove());
          noteAnchorsChanged();
        }
        if (pointer.current && activeRanges.length && leaveTimer === undefined)
          resolveHover(pointer.current);
        return;
      }
      names.forEach((name) => registry.delete(name));
      registry.delete(searchName);
      clearFormulaMarks(host, prefix);
      hasSearchMarks = false;
      names = [];
      marks = translatedAnnotationRanges(host, annotations, translations);
      for (const annotation of annotations)
        for (const range of pdfSourceMarkRanges(
          host,
          annotation,
          blocks,
          engine,
          translations,
        ))
          marks.push({ annotation, range });
      const originals = marks.length;
      if (
        syncAnnotations &&
        mode === "parallel" &&
        annotations.length &&
        translations.length
      )
        marks.push(
          ...pairedMarks(
            annotations,
            marks,
            blocks,
            translations,
            engine,
            sourceRanges,
            targetRanges,
          ),
        );
      const groups = new Map<string, Range[]>();
      const rules: string[] = [];
      for (const mark of marks) {
        const color = /^#[\da-f]{6}$/i.test(mark.annotation.color)
          ? mark.annotation.color.toLowerCase()
          : "#e6b94c";
        const kind =
          mark.annotation.kind === "underline" ? "underline" : "highlight";
        const name = `${prefix}-${kind}-${color.slice(1)}`;
        if (!groups.has(name)) {
          groups.set(name, []);
          rules.push(
            `${scope}::highlight(${name}), ${scope} ::highlight(${name}) { ${kind === "underline" ? `text-decoration: underline 2px ${color};` : `background-color: ${color}66;`} }`,
          );
          rules.push(
            `${scope} .textLayer ::highlight(${name}) { color: transparent; }`,
          );
          rules.push(
            ...formulaHighlightRules(
              name,
              kind === "underline"
                ? { underline: color }
                : { background: `${color}66` },
              scope,
            ),
          );
        }
        groups.get(name)!.push(mark.range);
      }
      rules.push(
        `${scope}::highlight(${searchName}), ${scope} ::highlight(${searchName}) { background-color: color-mix(in srgb, var(--primary) 25%, transparent); }`,
        `${scope} .textLayer ::highlight(${searchName}) { color: transparent; }`,
        ...formulaHighlightRules(
          searchName,
          { background: "color-mix(in srgb, var(--primary) 25%, transparent)" },
          scope,
        ),
      );
      const css = rules.join("\n");
      if (style.textContent !== css) style.textContent = css;
      for (const [name, ranges] of groups) {
        const highlight = new Highlight(...ranges);
        highlight.priority = 1;
        registry.set(name, highlight);
        markFormulas(host, name, ranges);
        names.push(name);
      }
      if (searchQuery.trim() && searchResults.length) {
        const ranges: Range[] = [];
        const found = new Set<string>();
        for (const result of searchResults) {
          if (!result.blockId || !result.side) continue;
          const key = `${result.blockId}:${result.side}`;
          if (found.has(key)) continue;
          found.add(key);
          const block = blocks.find((item) => item.id === result.blockId);
          if (!block) continue;
          const translation = translations.find(
            (item) => item.blockId === block.id,
          );
          if (result.side === "translation") {
            translation?.sentences.forEach((sentence, index) => {
              if (
                sentence.target
                  .toLocaleLowerCase()
                  .includes(searchQuery.trim().toLocaleLowerCase())
              )
                ranges.push(
                  ...searchRanges(targetRanges(block.id, index), searchQuery),
                );
            });
          } else if (
            translation?.status === "complete" &&
            translation.sentences.length
          ) {
            translation.sentences.forEach((sentence, index) => {
              if (
                sentence.source
                  .toLocaleLowerCase()
                  .includes(searchQuery.trim().toLocaleLowerCase())
              )
                ranges.push(
                  ...searchRanges(
                    sourceRanges(translation, index),
                    searchQuery,
                  ),
                );
            });
          } else {
            // Untranslated reflowed text is visible itself; the PDF text layer
            // is hidden.
            ranges.push(
              ...searchRanges(
                hasReflowSource(host, block.id)
                  ? reflowSourceRanges(host, block.id)
                  : (engine.sentenceRanges?.([
                      { blockId: block.id, sources: [block.text] },
                    ]) ?? []),
                searchQuery,
              ),
            );
          }
        }
        if (ranges.length) {
          const highlight = new Highlight(...ranges);
          highlight.priority = 2;
          registry.set(searchName, highlight);
          markFormulas(host, searchName, ranges);
          hasSearchMarks = true;
        }
      }
      // Noted highlights get the same small bubble beside their last line as
      // the PDF and EPUB readers draw; those draw their own, so only the
      // reflow and translation panes are marked here.
      const layers = new Map<Element, HTMLElement>();
      const noted = new Map<string, { annotation: Annotation; range: Range }>();
      for (let i = 0; i < originals; i++) {
        const mark = marks[i];
        if (mark.annotation.note?.trim()) noted.set(mark.annotation.id, mark);
      }
      for (const { annotation, range } of noted.values()) {
        const node = range.endContainer;
        const pane = (
          node instanceof Element ? node : node.parentElement
        )?.closest<HTMLElement>(".pdf-footnote-text, .translation-document");
        const rect = Array.from(range.getClientRects())
          .filter((box) => box.width > 0 && box.height > 0)
          .at(-1);
        if (!pane || !rect) continue;
        let layer = layers.get(pane);
        if (!layer) {
          layer =
            pane.querySelector<HTMLElement>(":scope > .neoread-note-layer") ??
            undefined;
          if (!layer) {
            layer = document.createElement("div");
            layer.className = "neoread-note-layer";
            pane.append(layer);
          }
          layer.replaceChildren();
          layers.set(pane, layer);
        }
        const view = pane.getBoundingClientRect();
        const marker = document.createElement("span");
        marker.className = "neoread-note-marker";
        marker.dataset.annotationId = annotation.id;
        marker.style.setProperty("--annotation-color", annotation.color);
        const left = rect.right - view.left + pane.scrollLeft;
        marker.style.left = pane.classList.contains("pdf-footnote-text")
          ? `min(${left}px, 100% - 9px)`
          : `${left}px`;
        marker.style.top = `${rect.top - view.top + pane.scrollTop}px`;
        layer.append(marker);
      }
      host
        .querySelectorAll<HTMLElement>(".neoread-note-layer")
        .forEach((layer) => {
          if (layer.parentElement && !layers.has(layer.parentElement))
            layer.remove();
        });
      noteAnchorsChanged();
      if (pointer.current && activeRanges.length && leaveTimer === undefined)
        resolveHover(pointer.current);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    };
    const report = (matches: Annotation[], rects: DOMRect[], x: number) => {
      activeAnnotationTarget =
        matches.length && rects.length
          ? {
              ids: matches.map((a) => a.id),
              anchor: {
                x,
                top: Math.min(...rects.map((r) => r.top)),
                bottom: Math.max(...rects.map((r) => r.bottom)),
              },
            }
          : null;
      latest.current.events.annotationHover?.(activeAnnotationTarget);
    };
    const resolveHover = (point: { target: Element; x: number; y: number }) => {
      const { blocks, translations } = latest.current;
      const target =
        document.elementFromPoint?.(point.x, point.y) ?? point.target;
      const event = { clientX: point.x, clientY: point.y };
      const marker = target.closest(".pdf-footnote-ref");
      if (
        !host.contains(target) ||
        (!marker && target.closest(skipTargets)) ||
        window.getSelection()?.toString().trim()
      ) {
        deferClear();
        return;
      }
      const direct = annotationsAtPoint(
        host,
        latest.current.annotations,
        allMarks(),
        point.x,
        point.y,
        rectsOf,
      );
      const translated = target.closest<HTMLElement>("[data-sentence]");
      const reflowed = target.closest<HTMLElement>("[data-source-sentence]");
      let t: TranslationBlock | undefined,
        index = -1,
        fromTranslation = false;
      if (reflowed) {
        const blockId = reflowed.closest<HTMLElement>("[data-reflow-source]")
          ?.dataset.reflowSource;
        const block = blocks.find((b) => b.id === blockId);
        t = translations.find(
          (t) => t.blockId === blockId && t.status === "complete",
        );
        if (!t && block?.text)
          t = {
            blockId: block.id,
            sourceHash: "",
            status: "complete",
            sentences: segmentSentences(
              block.image
                ? (block as { caption?: string }).caption || block.text
                : block.text,
            ),
          };
        index = Number(reflowed.dataset.sourceSentence);
        if (
          t &&
          !marker &&
          !sourceRanges(t, index).some((r) =>
            containsPoint(r, event.clientX, event.clientY),
          )
        ) {
          deferClear();
          return;
        }
      } else if (translated) {
        const blockId = translated.closest<HTMLElement>(
          "[data-translation-block]",
        )?.dataset.translationBlock;
        t = translations.find(
          (t) => t.blockId === blockId && t.status === "complete",
        );
        index = Number(translated.dataset.sentence);
        fromTranslation = true;
        // The full-width sentence container includes whitespace outside the text.
        if (
          !marker &&
          !targetRanges(blockId ?? "", index).some((r) =>
            containsPoint(r, event.clientX, event.clientY),
          )
        ) {
          deferClear();
          return;
        }
      } else {
        const epubId =
          target.closest<HTMLElement>("[data-epub-run]")?.dataset.epubRun ??
          target.closest<HTMLElement>("[data-epub-block]")?.dataset.epubBlock;
        const page = target.closest<HTMLElement>(".page[data-page-number]");
        const rect = page?.getBoundingClientRect();
        const x = rect ? (event.clientX - rect.left) / rect.width : 0,
          y = rect ? (event.clientY - rect.top) / rect.height : 0;
        const block = blocks.find((b) =>
          "location" in b
            ? b.id === epubId
            : !!page &&
              b.page === Number(page.dataset.pageNumber) &&
              x >= b.bounds.x &&
              x <= b.bounds.x + b.bounds.width &&
              y >= b.bounds.y &&
              y <= b.bounds.y + b.bounds.height,
        );
        t = translations.find(
          (t) =>
            t.status === "complete" &&
            t.sentences.length &&
            (t.blockId === block?.id ||
              (!!block && t.group?.members.includes(block.id))),
        );
        if (!t && block?.text && !block.image) {
          t = {
            blockId: block.id,
            sourceHash: "",
            status: "complete",
            sentences: segmentSentences(block.text),
          };
        }
        if (t)
          index = t.sentences.findIndex((_, i) =>
            sourceRanges(t!, i).some((r) =>
              containsPoint(r, event.clientX, event.clientY),
            ),
          );
      }
      if (!t || index < 0 || !t.sentences[index]) {
        report(direct.annotations, direct.rects, point.x);
        deferClear();
        return;
      }
      const ranges = [
        ...(!fromTranslation || linked ? sourceRanges(t, index) : []),
        ...(fromTranslation || linked ? targetRanges(t.blockId, index) : []),
      ];
      cancelLeave();
      activeRanges = fromTranslation
        ? targetRanges(t.blockId, index)
        : sourceRanges(t, index);
      const rects = activeRanges.flatMap((range) =>
        Array.from(range.getClientRects()),
      );
      activeMarked = [
        ...new Set([
          ...annotationsInRects(
            host,
            latest.current.annotations,
            allMarks(),
            rects,
          ),
          ...direct.annotations,
        ]),
      ];
      activeHover = { key: `${t.blockId}:${index}:${fromTranslation}`, ranges };
      applyPoint(point.x, point.y);
    };
    // Only the marked text opens the note. The sentence hover stays on, painted
    // beneath the marks.
    const applyPoint = (x: number, y: number) => {
      const hit = activeMarked.length
        ? annotationsAtPoint(host, activeMarked, allMarks(), x, y, rectsOf)
        : { annotations: [], rects: [] };
      report(hit.annotations, hit.rects, x);
      if (activeHover) hover.show(activeHover.key, activeHover.ranges);
    };
    const move = (event: PointerEvent) => {
      if (event.buttons || window.getSelection()?.toString().trim()) {
        interruptHover();
        return;
      }
      if (!(event.target instanceof Element)) {
        clearHover();
        return;
      }
      // The badge reports its own annotation hover; a pending dwell from the
      // text around it must not resolve to "no annotation" and close its card.
      if (event.target.closest(`[${figureNoteAttribute}]`)) {
        cancelEnter();
        pointer.current = undefined;
        return;
      }
      pointer.current = {
        target: event.target,
        x: event.clientX,
        y: event.clientY,
      };
      // Reuse cached rectangles while inside the active sentence. No text
      // matching or layout reads are needed for normal pointer movement.
      if (
        activeRanges.some((range) =>
          containsPoint(range, event.clientX, event.clientY),
        )
      ) {
        cancelEnter();
        cancelLeave();
        applyPoint(event.clientX, event.clientY);
        return;
      }
      latest.current.events.annotationHover?.(null);
      deferClear();
      // Tolerate hand jitter without postponing the dwell indefinitely.
      if (
        anchor &&
        Math.hypot(anchor.x - event.clientX, anchor.y - event.clientY) <= 4
      )
        return;
      cancelEnter();
      anchor = { x: event.clientX, y: event.clientY };
      enterTimer = setTimeout(() => {
        enterTimer = undefined;
        anchor = undefined;
        if (pointer.current) resolveHover(pointer.current);
      }, 100);
    };
    let pressed: { x: number; y: number } | undefined;
    const down = (event: PointerEvent) => {
      interruptHover();
      pressed =
        event.button === 0 ? { x: event.clientX, y: event.clientY } : undefined;
    };
    const click = (event: MouseEvent) => {
      const start = pressed;
      pressed = undefined;
      if (
        !start ||
        Math.hypot(start.x - event.clientX, start.y - event.clientY) > 5 ||
        window.getSelection()?.toString().trim()
      )
        return;
      const target = event.target instanceof Element ? event.target : undefined;
      if (target?.closest(skipTargets)) return;
      const matches = allMarks().filter((m) =>
        containsPoint(m.range, event.clientX, event.clientY),
      );
      if (!matches.length) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = matches[0].range.getBoundingClientRect();
      latest.current.events.annotation?.({
        ids: [...new Set(matches.map((m) => m.annotation.id))],
        anchor: { x: event.clientX, top: rect.top, bottom: rect.bottom },
      });
    };
    const textSelector =
      ".textLayer, [data-epub-block], [data-translation-block], [data-reflow-block]";
    const containsText = (node: Node) =>
      node instanceof Element &&
      (node.matches(textSelector) || !!node.querySelector(textSelector));
    const observer = new MutationObserver((records) => {
      const { annotations, searchQuery, searchResults } = latest.current;
      const hasMutation = records.some((record) => {
        const element =
          record.target instanceof Element
            ? record.target
            : record.target.parentElement;
        // A footnote owns its bubble layer inside the observed text block.
        // Painting that layer must not schedule another paint.
        if (element?.closest(".neoread-note-layer")) return false;
        if (element?.closest(textSelector)) return true;
        return [...record.addedNodes, ...record.removedNodes].some(
          containsText,
        );
      });
      if (!hasMutation) return;
      if (
        !annotations.length &&
        !(searchQuery.trim() && searchResults.length) &&
        !marks.length &&
        !names.length &&
        !hasSearchMarks &&
        !pointer.current
      ) {
        if (cache.size || targetCache.size) {
          cache.clear();
          targetCache.clear();
          hover.invalidate();
        }
        return;
      }
      schedule();
    });
    observer.observe(host, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["data-preview", "data-sentence"],
    });
    // Lazy crops can move text without resizing the pane. Image load does not bubble.
    const imageLoaded = (event: Event) => {
      if (
        event.target instanceof HTMLImageElement &&
        event.target.classList.contains("translation-image")
      )
        schedule();
    };
    host.addEventListener("load", imageLoaded, true);
    const resize = new ResizeObserver(schedule);
    resize.observe(host);
    repaint.current = paint;
    // Noted text shows its card in the scroll pane it sits in: on the PDF
    // page at the end of its text-layer range (marks made in reflowed text
    // keep paragraph anchors, not page rectangles); in reflowed, translated
    // and EPUB text above the first line, at the paragraph's right edge.
    const elementOf = (node: Node) =>
      node instanceof Element ? node : node.parentElement;
    const paintedRects = (range: Range | undefined) =>
      range
        ? visibleRects(range).filter((r) => r.width > 0 && r.height > 0)
        : [];
    const lastRect = (range: Range | undefined) => paintedRects(range).at(-1);
    const firstRect = (range: Range | undefined) => paintedRects(range)[0];
    const live = (
      node: Element,
      rect: () => DOMRect | undefined,
    ): NoteAnchorElement => ({
      contextElement: node,
      getBoundingClientRect: () => rect() ?? new DOMRect(),
    });
    // One set of live ends per annotation while its end node is unchanged, so
    // card positioning keeps its anchor and scroll subscriptions between
    // renders; the ranges are looked up on every read, since repaints rebuild
    // them.
    const ends = new Map<
      string,
      {
        node: Element;
        element: NoteAnchorElement;
        start: NoteAnchorElement;
        topRight?: NoteAnchorElement;
      }
    >();
    // A note stays on the side it was made on: source notes in source text
    // (the PDF page, reflowed source, EPUB chapters), translation notes in
    // translated text. Linked marks and figure badges on the other side of a
    // parallel view never host its card. Translated text is a translation
    // pane's row or a reflowed paragraph's sentences; a reflowed table or
    // formula shown as the original is source text.
    const onSide = (annotation: Annotation, range: Range) =>
      !!elementOf(range.endContainer)?.closest(
        ".translation-sentences, section[data-translation-block]",
      ) === !!annotation.location.translation;
    const removeNoteAnchors = addNoteAnchorSource((id) => {
      for (const { annotation, range } of allMarks()) {
        if (annotation.id !== id || !annotation.note?.trim()) continue;
        if (!onSide(annotation, range)) continue;
        const pane = elementOf(range.endContainer)?.closest<HTMLElement>(
          ".pdf-container, .translation-document, .epub-web-reader",
        );
        if (!pane) continue;
        // The noted ranges in this pane, read live: repaints rebuild them.
        const ranges = () =>
          allMarks().flatMap((mark) =>
            mark.annotation.id === id &&
            onSide(mark.annotation, mark.range) &&
            pane.contains(mark.range.endContainer)
              ? [mark.range]
              : [],
          );
        const last = ranges().at(-1)!;
        const node = elementOf(last.endContainer)!;
        const page = !!node.closest(".textLayer");
        // A card placed beside another paragraph stays mounted while either
        // its annotation or that paragraph is near the view.
        const placed = page ? undefined : storedCard(annotation.card).text;
        const line = lastRect(last);
        // A saved card position cannot make clipped footnote text visible.
        const footnote = node.closest(".pdf-footnote-text");
        if (!line && footnote) continue;
        const visible =
          visibleIn(pane, line) ??
          (placed && visibleIn(pane, resolveCardBlock(pane, placed)?.rect()));
        if (!visible) continue;
        let end = ends.get(id);
        if (end?.node !== node) {
          end = {
            node,
            element: live(node, () => lastRect(ranges().at(-1))),
            start: live(node, () => firstRect(ranges()[0])),
            topRight: page
              ? undefined
              : live(node, () => {
                  const first = ranges()[0];
                  const line = firstRect(first);
                  if (!line) return;
                  const paragraph =
                    elementOf(first.startContainer)?.closest(
                      "[data-reflow-block], [data-translation-block], [data-epub-block], .epub-web-chapter",
                    ) ?? pane;
                  return new DOMRect(
                    paragraph.getBoundingClientRect().right,
                    line.top,
                    0,
                    0,
                  );
                }),
          };
          ends.set(id, end);
        }
        // PDF pages carry PDF.js --scale-factor (zoom × 96/72); reflowed text
        // does not zoom. Read it from the page: a text layer keeps the value
        // it was laid out at and follows a zoom with a transform.
        const factor = page
          ? parseFloat(
              getComputedStyle(node.closest(".page") ?? node).getPropertyValue(
                "--scale-factor",
              ),
            )
          : 0;
        return {
          rect: visible,
          textMarker: {
            point: line && { x: line.right, y: line.top },
            element: (footnote ?? pane).querySelector<HTMLElement>(
              `:scope > :is(.neoread-note-layer, .epub-web-note-layer) > .neoread-note-marker[data-annotation-id="${CSS.escape(id)}"]`,
            ),
          },
          scale: factor > 0 ? factor / (96 / 72) : 1,
          container: cardLayer(pane),
          element: end.element,
          start: end.start,
          topRight: end.topRight,
          pane: page ? undefined : pane,
        };
      }
      // A note on an image block (figure, table, formula) has no text range;
      // its card sits above the block, right-aligned, like reflowed text.
      // Figure notes belong to the source: the PDF page places its own, and
      // badges count only in reflowed PDF source and EPUB chapters, never in
      // a parallel translation pane.
      const noted = latest.current.annotations.find(
        (a) => a.id === id && a.note?.trim(),
      );
      if (!noted) return;
      const placed = storedCard(noted.card).text;
      for (const badge of host.querySelectorAll<HTMLElement>(
        `[${figureNoteAttribute}~="${CSS.escape(id)}"]`,
      )) {
        // Source panes, or the only pane shown (reflow, translation-only); a
        // parallel translation pane's badge mirrors the source's.
        const pane = badge.closest<HTMLElement>(
          '.translation-panes[data-mode="translation"] .translation-document, .epub-web-reader',
        );
        const visible =
          pane &&
          (visibleIn(pane, badge.getBoundingClientRect()) ??
            (placed &&
              visibleIn(pane, resolveCardBlock(pane, placed)?.rect())));
        if (!pane || !visible) continue;
        let end = ends.get(id);
        if (end?.node !== badge) {
          // Translation rows hold their badge; the EPUB reader lays badges
          // over its images and tags them with the block.
          const block = () =>
            badge.closest("section") ??
            pane.querySelector(
              `[data-epub-block=${JSON.stringify(badge.dataset.blockId ?? "")}]`,
            ) ??
            badge;
          const element = live(badge, () => badge.getBoundingClientRect());
          end = {
            node: badge,
            element,
            start: element,
            topRight: live(badge, () => {
              const rect = block().getBoundingClientRect();
              return new DOMRect(rect.right, rect.top, 0, 0);
            }),
          };
          ends.set(id, end);
        }
        return {
          rect: visible,
          scale: 1,
          container: cardLayer(pane),
          element: end.element,
          start: end.start,
          topRight: end.topRight,
          pane,
        };
      }
    });
    paint();
    host.addEventListener("pointermove", move);
    host.addEventListener("pointerleave", clearHover);
    host.addEventListener("pointerdown", down, true);
    host.addEventListener("click", click, true);
    // Invalidate pointer geometry and pending dwell on any reader scroll.
    window.addEventListener("scroll", interruptHover, {
      capture: true,
      passive: true,
    });
    // A zoom moves the pages without scrolling; drop the hover the same way.
    host.addEventListener("neoread:zoom", interruptHover);
    return () => {
      host.removeEventListener("load", imageLoaded, true);
      observer.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      cancelEnter();
      cancelLeave();
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", clearHover);
      host.removeEventListener("pointerdown", down, true);
      host.removeEventListener("click", click, true);
      window.removeEventListener("scroll", interruptHover, true);
      host.removeEventListener("neoread:zoom", interruptHover);
      repaint.current = undefined;
      removeNoteAnchors();
      host
        .querySelectorAll(
          ".translation-document > .neoread-card-layer, .epub-web-reader > .neoread-card-layer",
        )
        .forEach((layer) => layer.remove());
      latest.current.events.annotationHover?.(null);
      hover.destroy();
      names.forEach((name) => registry.delete(name));
      registry.delete(searchName);
      clearFormulaMarks(host, prefix);
      style.remove();
      delete host.dataset.sentenceMarks;
    };
  }, [root, engine, linked, syncAnnotations, mode, prefix]);
  useEffect(() => {
    repaint.current?.();
  }, [
    blocks,
    translations,
    annotations,
    searchQuery,
    searchResults,
    // Typography can move text without resizing the observed reader root.
    theme.fontFamily,
    theme.fontSize,
    theme.fontWeight,
    theme.translationFontFamily,
    theme.translationFontSize,
    theme.translationFontWeight,
    theme.lineHeight,
    theme.readingMargin,
  ]);
}
