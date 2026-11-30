import { useLayoutEffect, useRef, type RefObject } from "react";
import type { ReadingAnchor } from "@neoread/core";

type TranslationRowAttribute = "data-translation-block" | "data-reflow-block";

export function useTranslationRows(
  pane: RefObject<HTMLDivElement | null>,
  attribute: TranslationRowAttribute,
  blocks: readonly { id: string }[],
  mode: "source" | "parallel" | "translation" | "reflow",
) {
  const rows = useRef<{
    host: HTMLDivElement | null;
    nodes: HTMLElement[];
    byId: Map<string, HTMLElement>;
  }>({ host: null, nodes: [], byId: new Map() });
  useLayoutEffect(() => {
    const host = pane.current;
    const nodes = Array.from(
      host?.querySelectorAll<HTMLElement>(`section[${attribute}]`) ?? [],
    );
    const byId = new Map(
      nodes.map((node) => [node.getAttribute(attribute)!, node]),
    );
    rows.current = { host, nodes, byId };
  }, [pane, attribute, blocks, mode]);
  return rows;
}

/** Paragraphs are in vertical order; only measure rows needed for the search. */
export function translationBlockAt(nodes: readonly HTMLElement[], y: number) {
  let low = 0;
  let high = nodes.length;
  let match: { node: HTMLElement; rect: DOMRect } | undefined;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const node = nodes[middle];
    const rect = node.getBoundingClientRect();
    if (rect.bottom > y) {
      match = { node, rect };
      high = middle;
    } else low = middle + 1;
  }
  return match;
}

export function translationReadingAnchor(
  host: HTMLElement,
  nodes: readonly HTMLElement[],
  attribute: TranslationRowAttribute,
  keepLast = false,
): ReadingAnchor | undefined {
  const viewport = host.getBoundingClientRect();
  if (!viewport.height) return;
  const y = viewport.top + viewport.height * 0.5;
  const match = translationBlockAt(nodes, y);
  if (!match) {
    const blockId = keepLast && nodes.at(-1)?.getAttribute(attribute);
    return blockId ? { blockId, fraction: 1 } : undefined;
  }
  const blockId = match.node.getAttribute(attribute);
  if (!blockId) return;
  return {
    blockId,
    fraction: Math.max(
      0,
      Math.min(1, (y - match.rect.top) / (match.rect.height || 1)),
    ),
  };
}
