/**
 * Where readers show the end of each noted annotation, so always-shown cards
 * sit beside it, embedded in its scroll pane. On the original PDF page a card
 * keeps a remembered offset from that end; reflowed, translated and EPUB text
 * has no stable geometry, so its cards remember a position relative to one
 * paragraph box (card-blocks.ts) and open at a default place until dragged.
 * A source returns an anchor only while that end, or the paragraph its card
 * refers to, is near the visible part of its scroll pane.
 */
/** A live annotation end that positioning reads on every update. */
export interface NoteAnchorElement {
  getBoundingClientRect(): DOMRect;
  /** Scroll and resize of this element's ancestors reposition the card. */
  contextElement: Element;
}
export interface NoteAnchor {
  rect: DOMRect;
  /** Text notes get an interactive bubble. Figures keep their own badge. */
  textMarker?: {
    point?: { x: number; y: number };
    /** The decorative marker in the same pane, when one was painted. */
    element?: HTMLElement | null;
  };
  /** CSS px per card unit: the PDF zoom, so cards scale with the page; 1 elsewhere. */
  scale: number;
  /** The annotation end, read live, that positions the card. */
  element: NoteAnchorElement;
  /** The annotation's first line; a new card opens above it. */
  start?: NoteAnchorElement;
  /**
   * Reflowed text only: the right edge of the annotation's paragraph on its
   * first line. Cards without a stored text position open above it,
   * right-aligned.
   */
  topRight?: NoteAnchorElement;
  /** Reflowed text only: the scroll pane whose paragraphs place the card. */
  pane?: HTMLElement;
  /**
   * The card layer inside the scroll pane: cards there are page content and
   * scroll with it on the compositor, clipped by the pane.
   */
  container: HTMLElement;
}
export type NoteAnchorSource = (id: string) => NoteAnchor | undefined;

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

export function noteAnchor(id: string) {
  for (const source of sources) {
    const anchor = source(id);
    if (anchor) return anchor;
  }
}

/**
 * `rect` when it has size and lies within one pane height of the visible part
 * of `pane`, so cards stay mounted while they can still reach into view.
 * Sideways it never unmounts: a card may hang past the pane's edge while its
 * text is scrolled aside, and the card layer clips it. A collapsed pane (the
 * PDF page kept mounted, 0 px wide, behind reflowed text) shows no card, so
 * the visible text's source can place it.
 */
export function visibleIn(pane: Element, rect: DOMRect | undefined) {
  if (!rect || (!rect.width && !rect.height)) return;
  const view = pane.getBoundingClientRect();
  if (!view.width || !view.height) return;
  return rect.bottom > view.top - view.height &&
    rect.top < view.bottom + view.height
    ? rect
    : undefined;
}

/**
 * The card layer of a scroll pane: the PDF reader's own, or one added on first
 * use to a reflowed pane.
 */
export function cardLayer(pane: HTMLElement) {
  let layer = pane.querySelector<HTMLElement>(":scope > .neoread-card-layer");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "neoread-card-layer";
    pane.append(layer);
  }
  return layer;
}
