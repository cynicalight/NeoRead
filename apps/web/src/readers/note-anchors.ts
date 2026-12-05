import type { Annotation } from "@neoread/core";

/**
 * Where each renderer currently shows the end of a noted annotation, so
 * annotation cards can sit at a remembered offset from it. A source returns an
 * anchor only while that end is visible inside its own scroll pane.
 */
/** The reading pane an anchor sits in. */
export type NoteSide = "source" | "translation";
/** A live annotation end that positioning reads on every update. */
export interface NoteAnchorElement {
  getBoundingClientRect(): DOMRect;
  /** Scroll and resize of this element's ancestors reposition the card. */
  contextElement: Element;
}
export interface NoteAnchor {
  rect: DOMRect;
  /**
   * CSS px per card unit: the PDF zoom, so cards scale with the page as if
   * embedded in it; 1 where the document does not zoom.
   */
  scale: number;
  /** The annotation end, read live, that positions the card. */
  element?: NoteAnchorElement;
  /**
   * The card layer inside the scroll container of this end; cards there
   * scroll with the page. The body otherwise.
   */
  container?: HTMLElement;
  /** The pane this end sits in; the source pane when omitted. */
  side?: NoteSide;
}
/**
 * Finds an annotation end; `side` asks for the end in that pane when a source
 * shows the annotation in both.
 */
export type NoteAnchorSource = (
  id: string,
  side?: NoteSide,
) => NoteAnchor | undefined;

const sources = new Set<NoteAnchorSource>();
const listeners = new Set<() => void>();

export function noteAnchorsChanged() {
  listeners.forEach((listener) => listener());
}

export function addNoteAnchorSource(source: NoteAnchorSource) {
  sources.add(source);
  noteAnchorsChanged();
  return () => {
    sources.delete(source);
    noteAnchorsChanged();
  };
}

export function subscribeNoteAnchors(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The pane an annotation was added in: translation marks keep their
 * translation location, and figure notes record the translation pane.
 */
export function noteSide(annotation: Annotation): NoteSide {
  const { location } = annotation;
  return location.translation || location.noteSide === "translation"
    ? "translation"
    : "source";
}

/**
 * The visible end of an annotation, in the pane it was added in when both
 * panes show it, so parallel reading keeps its card beside that pane.
 */
export function noteAnchor(id: string, side: NoteSide = "source") {
  let fallback: NoteAnchor | undefined;
  for (const source of sources) {
    const anchor = source(id, side);
    if (!anchor) continue;
    if ((anchor.side ?? "source") === side) return anchor;
    fallback ??= anchor;
  }
  return fallback;
}

/**
 * `rect` when it has size and lies within one pane height of the visible part
 * of `pane`, so cards stay mounted while they can still reach into view.
 */
export function visibleIn(pane: Element, rect: DOMRect | undefined) {
  if (!rect || (!rect.width && !rect.height)) return;
  const view = pane.getBoundingClientRect();
  return rect.bottom > view.top - view.height &&
    rect.top < view.bottom + view.height &&
    rect.right > view.left &&
    rect.left < view.right
    ? rect
    : undefined;
}

/** The last painted box of `range`, where its note marker sits. */
export function lastClientRect(range: Range | undefined) {
  return Array.from(range?.getClientRects?.() ?? [])
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .at(-1);
}

/**
 * Live ends of noted ranges. Each stays the same object per annotation and
 * pane while its end element is unchanged, so positioning keeps its scroll
 * subscriptions between reads; the range itself is looked up on every read
 * because readers rebuild it on repaint.
 */
export function rangeNoteEnds(
  find: (id: string, side?: NoteSide) => Range | undefined,
) {
  const ends = new Map<string, NoteAnchorElement>();
  return (id: string, side?: NoteSide) => {
    const node = find(id, side)?.endContainer;
    const element = node instanceof Element ? node : node?.parentElement;
    if (!element) return;
    const key = `${side}:${id}`;
    let end = ends.get(key);
    if (end?.contextElement !== element) {
      end = {
        contextElement: element,
        getBoundingClientRect: () =>
          lastClientRect(find(id, side)) ?? new DOMRect(),
      };
      ends.set(key, end);
    }
    return end;
  };
}

/**
 * A layer for annotation cards, to append inside the scroll container
 * `scroller`. The cards are then page content: they scroll with the text on
 * the compositor, with no script per frame, and the container clips them. The
 * container is marked so anchors find the layer of the pane they sit in.
 */
export function createCardLayer(scroller: HTMLElement) {
  const layer = document.createElement("div");
  layer.className = "neoread-card-layer";
  scroller.dataset.cardHost = "";
  return layer;
}

/** The card layer of the scroll container `element` sits in. */
export function cardLayerFor(element: Element) {
  return (
    element
      .closest("[data-card-host]")
      ?.querySelector<HTMLElement>(":scope > .neoread-card-layer") ?? undefined
  );
}
