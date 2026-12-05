import type {
  Annotation,
  EPUBReadingBlock,
  ImageAttachment,
  PDFBlock,
  ReaderAnnotationTarget,
  ReaderSelection,
} from "@neoread/core";
import {
  addNoteAnchorSource,
  visibleIn,
  type NoteAnchorElement,
  type NoteSide,
} from "./note-anchors";
import { overlap } from "./pdf-reading";

/**
 * Notes on image blocks (figures, tables, display formulas) are ordinary
 * annotations: a PDF note stores the block bounds as its only rectangle, an
 * EPUB note the empty range at the start of the image block (the server
 * requires a range with a block ID). Older clients and other devices
 * read them like any other note. The current layout identifies the figure, so
 * a reparsed block ID is never persisted.
 */
type Block = PDFBlock | EPUBReadingBlock;

/** Marks the badge as a block control, so readers' block and mark handlers skip it. */
export const figureNoteAttribute = "data-figure-note";

/** A figure note's selection; `pane` records a note added from translation. */
export function figureSelection(
  block: Block,
  pane?: "translation",
): ReaderSelection {
  const caption = ("caption" in block && block.caption) || block.text;
  return {
    // A figure without a caption has no quote; its image identifies it.
    text: caption?.trim() ?? "",
    location:
      "page" in block
        ? {
            type: "pdf",
            page: block.page,
            rects: [block.bounds],
            ...(pane && { noteSide: pane }),
          }
        : {
            type: "epub",
            href: block.location.href,
            order: block.location.order,
            blockId: block.id,
            start: 0,
            end: 0,
            ...(pane && { noteSide: pane }),
          },
  };
}

/** Intersection over union: the saved bounds still describe this block. */
const sameBox = (a: PDFBlock["bounds"], b: PDFBlock["bounds"]) => {
  const shared = overlap(a, b);
  return (
    shared / (a.width * a.height + b.width * b.height - shared || 1) >= 0.5
  );
};

/** The image block an annotation is attached to in the current layout. */
export function figureBlock<B extends Block>(
  annotation: Annotation,
  blocks: B[],
): B | undefined {
  const location = annotation.location;
  // An unresolved PDF mark has no rects; an EPUB one fails `epubFigureId`.
  if (annotation.kind === "bookmark") return;
  if (location.type === "pdf") {
    const rect = location.rects?.length === 1 ? location.rects[0] : undefined;
    if (!rect || location.translation || location.sourceAnchors) return;
    return blocks.find(
      (block) =>
        block.image &&
        "page" in block &&
        block.page === location.page &&
        sameBox(block.bounds, rect),
    );
  }
  const id = epubFigureId(annotation);
  if (!id) return;
  return blocks.find(
    (block) =>
      block.image &&
      block.id === id &&
      "location" in block &&
      location.type === "epub" &&
      block.location.href === location.href.split("#")[0],
  );
}

/** A whole-block EPUB note: the empty range at the start of its block. */
function epubFigureId({ kind, location }: Annotation) {
  if (
    kind !== "bookmark" &&
    location.type === "epub" &&
    !location.unresolved &&
    location.start === 0 &&
    location.end === 0 &&
    !location.endBlockId &&
    !location.translation
  )
    return location.blockId;
}

/** Image blocks per PDF page, so each annotation compares only its own page. */
function imageCandidates<B extends Block>(blocks: B[]) {
  const images: B[] = [];
  const byPage = new Map<number, B[]>();
  for (const block of blocks) {
    if (!block.image) continue;
    images.push(block);
    if ("page" in block) {
      const page = byPage.get(block.page);
      if (page) page.push(block);
      else byPage.set(block.page, [block]);
    }
  }
  return (annotation: Annotation) =>
    annotation.location.type === "pdf"
      ? (byPage.get(annotation.location.page) ?? [])
      : images;
}

/** Figure annotations by the ID of their block in the current layout. */
export function figureNotes(annotations: Annotation[], blocks: Block[]) {
  const notes = new Map<string, string[]>();
  const candidates = imageCandidates(blocks);
  for (const annotation of annotations) {
    const block = figureBlock(annotation, candidates(annotation));
    if (block)
      notes.set(block.id, [...(notes.get(block.id) ?? []), annotation.id]);
  }
  return notes;
}

/**
 * Images of figure notes by annotation ID, for previews. EPUB images are
 * served by block ID, so their chapter need not be loaded; a missing image
 * falls back to the quote.
 */
export function figureImages(annotations: Annotation[], blocks: PDFBlock[]) {
  const images = new Map<string, ImageAttachment>();
  const candidates = imageCandidates(blocks);
  for (const annotation of annotations) {
    if (annotation.location.type === "pdf") {
      const block = figureBlock(annotation, candidates(annotation));
      if (block)
        images.set(annotation.id, {
          id: block.id,
          page: block.page,
          label: block.label,
          caption: block.caption,
        });
      continue;
    }
    const id = epubFigureId(annotation);
    if (id)
      images.set(annotation.id, {
        id,
        page: 0,
        label: "image",
        caption: annotation.quote || undefined,
      });
  }
  return images;
}

/** The annotations behind a figure badge, anchored at the badge. */
export function figureNoteTarget(marker: Element): ReaderAnnotationTarget {
  const rect = marker.getBoundingClientRect();
  return {
    ids: (marker.getAttribute(figureNoteAttribute) ?? "").split(" "),
    anchor: {
      x: rect.left + rect.width / 2,
      top: rect.top,
      bottom: rect.bottom,
    },
  };
}

export type FigureNoteEvents = {
  hover?: (target: ReaderAnnotationTarget | null) => void;
  select?: (target: ReaderAnnotationTarget) => void;
};

/** The badge in an image block's top-right corner. */
export function createFigureNoteMarker(
  ids: string[],
  events: () => FigureNoteEvents,
) {
  const marker = document.createElement("button");
  marker.type = "button";
  marker.className = "figure-note-marker";
  marker.setAttribute("data-block-action", "annotation");
  marker.setAttribute("aria-label", "查看批注");
  marker.title = "查看批注";
  setFigureNoteIds(marker, ids);
  marker.addEventListener("pointerenter", () =>
    events().hover?.(figureNoteTarget(marker)),
  );
  marker.addEventListener("pointerleave", () => events().hover?.(null));
  marker.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    events().hover?.(null);
    events().select?.(figureNoteTarget(marker));
  });
  return marker;
}

export function setFigureNoteIds(marker: Element, ids: string[]) {
  const value = ids.join(" ");
  if (marker.getAttribute(figureNoteAttribute) !== value)
    marker.setAttribute(figureNoteAttribute, value);
}

/** One live anchor per badge, so positioning keeps its scroll subscriptions. */
const badgeAnchors = new WeakMap<Element, NoteAnchorElement>();

/**
 * Always-shown note cards sit beside the badge of their figure, follow it in
 * the same frame as scrolling and render in `layer`, clipped to the reader.
 */
export function addFigureNoteAnchors(
  host: HTMLElement,
  layer: () => HTMLElement | undefined,
  side: NoteSide,
) {
  return addNoteAnchorSource((id) => {
    const marker = host.querySelector(
      `[${figureNoteAttribute}~="${CSS.escape(id)}"]`,
    );
    const rect = visibleIn(host, marker?.getBoundingClientRect());
    if (!marker || !rect) return;
    let element = badgeAnchors.get(marker);
    if (!element) {
      element = {
        contextElement: marker,
        getBoundingClientRect: () => marker.getBoundingClientRect(),
      };
      badgeAnchors.set(marker, element);
    }
    return { rect, scale: 1, element, container: layer(), side };
  });
}
