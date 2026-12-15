/**
 * Paragraph geometry for note cards in reflowed, translated and EPUB text.
 * A card there remembers its top-left as a fraction (u, v) of one paragraph
 * box, on its source or translation side, so it keeps its place beside that
 * paragraph across widths, font sizes and translation toggles.
 *
 * Paragraph boxes per view:
 * - EPUB chapters: `[data-epub-block]`; a mixed container's runs share
 *   `[data-epub-run]` and their union is the box. A reflowed translation node
 *   appended inside the block is the translation side and is cut from the
 *   source box.
 * - Reflowed PDF: `section[data-reflow-block]`; its `.reflow-source` (or the
 *   original shown for tables and formulas) is the source side and its
 *   `.translation-sentences` the translation side.
 * - Translation panes: `section[data-translation-block] > .translation-body`
 *   is the translation side.
 */
import type { AnnotationCard, AnnotationCardOrder } from "@neoread/core";

export type CardSide = "source" | "translation";
export type CardText = NonNullable<AnnotationCard["text"]>;

/** One side of one paragraph, read live. */
export interface CardBox {
  blockId: string;
  side: CardSide;
  /** Positioning follows this element's resizes and moves. */
  element: Element;
  rect: () => DOMRect;
}

const candidates =
  "[data-epub-block], section[data-reflow-block], section[data-translation-block]";

const attribute = (name: string, value: string) =>
  `[${name}=${JSON.stringify(value)}]`;

const blockIdOf = (element: HTMLElement) =>
  element.dataset.epubBlock ??
  element.dataset.reflowBlock ??
  element.dataset.translationBlock ??
  "";

function union(rects: DOMRect[]) {
  const painted = rects.filter((r) => r.width > 0 || r.height > 0);
  if (!painted.length) return rects[0] ?? new DOMRect();
  const left = Math.min(...painted.map((r) => r.left));
  const top = Math.min(...painted.map((r) => r.top));
  const right = Math.max(...painted.map((r) => r.right));
  const bottom = Math.max(...painted.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}

/** A chapter's translation nodes and paragraph runs by block ID. */
interface EpubIndex {
  companions: Map<string, HTMLElement>;
  runs: Map<string, HTMLElement[]>;
}

function epubIndex(pane: HTMLElement): EpubIndex {
  const companions = new Map<string, HTMLElement>();
  for (const node of pane.querySelectorAll<HTMLElement>(
    ".epub-reflow-translation[data-translation-block]",
  )) {
    const id = node.dataset.translationBlock ?? "";
    if (!companions.has(id)) companions.set(id, node);
  }
  const runs = new Map<string, HTMLElement[]>();
  for (const run of pane.querySelectorAll<HTMLElement>("[data-epub-run]")) {
    const id = run.dataset.epubRun ?? "";
    const list = runs.get(id);
    if (list) list.push(run);
    else runs.set(id, [run]);
  }
  return { companions, runs };
}

/** The source and translation boxes of one candidate paragraph element. */
function sidesOf(
  pane: HTMLElement,
  block: HTMLElement,
  index?: EpubIndex,
): CardBox[] {
  const blockId = blockIdOf(block);
  if (!blockId) return [];
  const sides: CardBox[] = [];
  if (block.matches("[data-epub-block]")) {
    const companion = index
      ? index.companions.get(blockId)
      : pane.querySelector<HTMLElement>(
          `.epub-reflow-translation${attribute("data-translation-block", blockId)}`,
        );
    const runs = !block.matches("[data-epub-run]")
      ? []
      : (index?.runs.get(blockId) ??
        Array.from(
          pane.querySelectorAll<HTMLElement>(
            attribute("data-epub-run", blockId),
          ),
        ));
    sides.push({
      blockId,
      side: "source",
      element: block,
      rect: () => {
        if (runs.length)
          return union(runs.map((run) => run.getBoundingClientRect()));
        const rect = block.getBoundingClientRect();
        if (!companion || !block.contains(companion)) return rect;
        const bottom = Math.max(
          rect.top,
          Math.min(rect.bottom, companion.getBoundingClientRect().top),
        );
        return new DOMRect(rect.left, rect.top, rect.width, bottom - rect.top);
      },
    });
    if (companion)
      sides.push({
        blockId,
        side: "translation",
        element: companion,
        rect: () => companion.getBoundingClientRect(),
      });
    return sides;
  }
  if (block.matches("section[data-reflow-block]")) {
    const body = block.querySelector<HTMLElement>(":scope > .translation-body");
    const translation = block.querySelector<HTMLElement>(
      ".translation-sentences",
    );
    const source =
      block.querySelector<HTMLElement>(".reflow-source") ??
      Array.from(body?.children ?? []).find(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          !child.querySelector(".translation-sentences"),
      ) ??
      body ??
      block;
    sides.push({
      blockId,
      side: "source",
      element: source,
      rect: () => source.getBoundingClientRect(),
    });
    if (translation)
      sides.push({
        blockId,
        side: "translation",
        element: translation,
        rect: () => translation.getBoundingClientRect(),
      });
    return sides;
  }
  const body =
    block.querySelector<HTMLElement>(":scope > .translation-body") ?? block;
  return [
    {
      blockId,
      side: "translation",
      element: body,
      rect: () => body.getBoundingClientRect(),
    },
  ];
}

function blockElement(pane: HTMLElement, blockId: string) {
  return pane.querySelector<HTMLElement>(
    [
      attribute("data-epub-block", blockId),
      `section${attribute("data-reflow-block", blockId)}`,
      `section${attribute("data-translation-block", blockId)}`,
    ].join(", "),
  );
}

/**
 * The given side of a paragraph; the other side of the same paragraph when
 * that one is not shown (translation off or not yet translated).
 */
export function blockBox(
  pane: HTMLElement,
  blockId: string,
  side: CardSide,
): CardBox | undefined {
  const block = blockElement(pane, blockId);
  if (!block) return;
  const sides = sidesOf(pane, block);
  return sides.find((box) => box.side === side) ?? sides[0];
}

const pdfBlock = /^p(\d+)-b(\d+)$/;
const epubOrder = /^(\d+):(\d+)$/;

/**
 * An EPUB paragraph's publication order (zero-based chapter and chapter-local
 * block) as stamped on its elements in `data-epub-order`, in chapters and in
 * translation panes alike.
 */
export const epubOrderKey = (order: { chapter: number; block: number }) =>
  `${order.chapter}:${order.block}`;

/** Where a paragraph sits in reading order, for when its ID changes. */
function blockOrder(
  element: Element,
  blockId: string,
): AnnotationCardOrder | undefined {
  const pdf = pdfBlock.exec(blockId);
  if (pdf) return { page: Number(pdf[1]), block: Number(pdf[2]) };
  const stamped =
    element.closest<HTMLElement>("[data-epub-order]")?.dataset.epubOrder;
  const epub = stamped ? epubOrder.exec(stamped) : null;
  return epub
    ? { chapter: Number(epub[1]), block: Number(epub[2]) }
    : undefined;
}

/**
 * The paragraph a card refers to: by block ID, else by its order (the same
 * EPUB chapter and index, or the nearest index on the same PDF page). Missing
 * paragraphs leave the card at its default place; nothing is written back.
 */
export function resolveCardBlock(
  pane: HTMLElement,
  text: CardText,
): CardBox | undefined {
  const found = blockBox(pane, text.blockId, text.side);
  if (found) return found;
  const order = text.order;
  if (!order) return;
  if ("page" in order) {
    let best: { id: string; distance: number } | undefined;
    for (const element of pane.querySelectorAll<HTMLElement>(candidates)) {
      const id = blockIdOf(element);
      const match = pdfBlock.exec(id);
      if (!match || Number(match[1]) !== order.page) continue;
      const distance = Math.abs(Number(match[2]) - order.block);
      if (!best || distance < best.distance) best = { id, distance };
    }
    return best && blockBox(pane, best.id, text.side);
  }
  const block = pane.querySelector<HTMLElement>(
    `${attribute("data-epub-order", epubOrderKey(order))}:is(${candidates})`,
  );
  const id = block && blockIdOf(block);
  return id ? blockBox(pane, id, text.side) : undefined;
}

const unit = (size: number) => Math.max(1, size);
const round = (value: number) => Math.round(value * 10000) / 10000;

/** A card top-left as fractions of a box; unclamped. */
export function toUV(point: { left: number; top: number }, box: DOMRect) {
  return {
    u: round((point.left - box.left) / unit(box.width)),
    v: round((point.top - box.top) / unit(box.height)),
  };
}

/** The viewport point of a card top-left at (u, v) of a box. */
export function fromUV(uv: { u: number; v: number }, box: DOMRect) {
  return {
    left: box.left + uv.u * unit(box.width),
    top: box.top + uv.v * unit(box.height),
  };
}

/** Gap between two rectangles; 0 when they overlap. */
function gap(a: DOMRect, b: DOMRect) {
  const x = Math.max(b.left - a.right, a.left - b.right, 0);
  const y = Math.max(b.top - a.bottom, a.top - b.bottom, 0);
  return Math.hypot(x, y);
}

/** Whether a box is at least partly inside the pane's visible area. */
const inView = (rect: DOMRect, view: DOMRect) =>
  (rect.width > 0 || rect.height > 0) &&
  rect.bottom >= view.top &&
  rect.top <= view.bottom &&
  rect.right >= view.left &&
  rect.left <= view.right;

/**
 * The paragraph side nearest a dropped card among paragraph boxes in the
 * visible part of the pane, and the card's position relative to it; none when
 * no box is in view.
 *
 * Reflowed PDF and translation panes are laid out by NeoRead in one column,
 * top to bottom in document order, so a binary search finds the first visible
 * paragraph and a walk collects the rest: O(log N + k) rectangle reads. An
 * EPUB chapter keeps its publication's styles, whose floats, positioned and
 * multi-column content can put DOM order and visual order apart, so every
 * paragraph there is checked; this runs once per drop.
 */
export function nearestBlock(
  pane: HTMLElement,
  card: DOMRect,
): CardText | undefined {
  const view = pane.getBoundingClientRect();
  const blocks = Array.from(pane.querySelectorAll<HTMLElement>(candidates));
  if (!blocks.length) return;
  const found: { box: CardBox; rect: DOMRect }[] = [];
  const seen = new Set<string>();
  const collect = (block: HTMLElement, index?: EpubIndex) => {
    for (const box of sidesOf(pane, block, index)) {
      // A mixed container's runs are one paragraph: measure it once.
      const key = `${box.side}\n${box.blockId}`;
      if (block.matches("[data-epub-run]")) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      const rect = box.rect();
      if (inView(rect, view)) found.push({ box, rect });
    }
  };
  if (blocks.some((block) => block.matches("[data-epub-block]"))) {
    const index = epubIndex(pane);
    for (const block of blocks) collect(block, index);
  } else {
    let low = 0,
      high = blocks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const bottom = blocks[middle]?.getBoundingClientRect().bottom ?? Infinity;
      if (bottom < view.top) low = middle + 1;
      else high = middle;
    }
    for (const block of blocks.slice(low)) {
      if (block.getBoundingClientRect().top > view.bottom) break;
      collect(block);
    }
  }
  let best:
    { box: CardBox; rect: DOMRect; gap: number; corner: number } | undefined;
  for (const { box, rect } of found) {
    const distance = gap(card, rect);
    const corner = Math.hypot(card.left - rect.left, card.top - rect.top);
    if (
      !best ||
      distance < best.gap - 1 ||
      (Math.abs(distance - best.gap) <= 1 && corner < best.corner)
    )
      best = { box, rect, gap: distance, corner };
  }
  if (!best) return;
  const order = blockOrder(best.box.element, best.box.blockId);
  return {
    blockId: best.box.blockId,
    side: best.box.side,
    ...toUV(card, best.rect),
    ...(order && { order }),
  };
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** The own fields of a stored object; none for anything else. */
const fields = (value: unknown) =>
  new Map<string, unknown>(
    value && typeof value === "object" ? Object.entries(value) : [],
  );

/**
 * An annotation's stored note card, keeping only well-formed parts: edited
 * records or older versions may carry malformed or unknown values.
 */
export function storedCard(card: unknown) {
  const stored = fields(card);
  const w = stored.get("w"),
    h = stored.get("h");
  const box = finite(w) && finite(h) && w > 0 && h > 0 ? { w, h } : undefined;
  const page = fields(stored.get("page"));
  const x = page.get("x"),
    y = page.get("y");
  const at = finite(x) && finite(y) ? { x, y } : undefined;
  const text = fields(stored.get("text"));
  const blockId = text.get("blockId"),
    side = text.get("side"),
    u = text.get("u"),
    v = text.get("v");
  const order = validOrder(text.get("order"));
  const placed: CardText | undefined =
    typeof blockId === "string" &&
    blockId &&
    (side === "source" || side === "translation") &&
    finite(u) &&
    finite(v)
      ? { blockId, side, u, v, ...(order && { order }) }
      : undefined;
  return { box, page: at, text: placed };
}

function validOrder(value: unknown): AnnotationCardOrder | undefined {
  const order = fields(value);
  const block = order.get("block"),
    page = order.get("page"),
    chapter = order.get("chapter");
  if (!finite(block)) return;
  if (finite(page) && !finite(chapter)) return { page, block };
  if (finite(chapter) && !finite(page)) return { chapter, block };
}
