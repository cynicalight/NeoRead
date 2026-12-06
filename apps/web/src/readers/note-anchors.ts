/**
 * Where the original PDF page shows the end of each noted annotation, so
 * always-shown cards sit at a remembered offset from it, embedded in the page.
 * Only the PDF page has stable geometry; reflowed, translated and EPUB text
 * show notes on hover. A source returns an anchor only while that end is near
 * the visible part of its scroll pane.
 */
/** A live annotation end that positioning reads on every update. */
export interface NoteAnchorElement {
  getBoundingClientRect(): DOMRect;
  /** Scroll and resize of this element's ancestors reposition the card. */
  contextElement: Element;
}
export interface NoteAnchor {
  rect: DOMRect;
  /** CSS px per card unit: the PDF zoom, so cards scale with the page. */
  scale: number;
  /** The annotation end, read live, that positions the card. */
  element: NoteAnchorElement;
  /** The annotation's first line; a new card opens above it. */
  start?: NoteAnchorElement;
  /**
   * The card layer inside the PDF scroll container: cards there are page
   * content and scroll with it on the compositor, clipped by the container.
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

/** The card layer of the PDF scroll container holding `element`. */
export function pdfCardLayer(element: Element) {
  return (
    element
      .closest(".pdf-container")
      ?.querySelector<HTMLElement>(":scope > .neoread-card-layer") ?? undefined
  );
}
