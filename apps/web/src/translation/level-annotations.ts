import type {
  Annotation,
  PDFBlock,
  PDFLocation,
  ReaderSelection,
} from "@neoread/core";
import { texText } from "../chat/tex-text";
import { selectionContext } from "../readers/selection-context";
import { textRange } from "./annotations";
import { clipRange, textOffset } from "./dom-ranges";

export type LevelMark = NonNullable<PDFLocation["level"]>;

// Only folded text gets a separate anchor. Expanded paragraphs and original
// evidence retain the reader's normal source / translation anchors.
export function levelSelection(
  host: HTMLElement,
  range: Range,
  blocks: PDFBlock[],
): ReaderSelection | undefined {
  const paper = host.querySelector<HTMLElement>(".level-paper");
  if (!paper || !range.intersectsNode(paper)) return;
  const { detail, side } = paper.dataset;
  if (
    (detail !== "brief" &&
      detail !== "key" &&
      detail !== "point" &&
      detail !== "topic") ||
    (side !== "source" && side !== "target")
  )
    return;
  const ranges: LevelMark["ranges"] = [];
  const quotes: string[] = [];
  for (const node of paper.querySelectorAll<HTMLElement>(
    "[data-level-excerpt]",
  )) {
    if (!range.intersectsNode(node)) continue;
    const clipped = clipRange(node, range);
    const quote = texText(clipped).trim();
    if (!quote) continue;
    const start = textOffset(node, clipped);
    ranges.push({
      blockId: node.dataset.levelExcerpt!,
      start,
      end: start + clipped.toString().length,
      text: node.textContent ?? "",
    });
    quotes.push(quote);
  }
  const block = ranges.length && blocks.find((b) => b.id === ranges[0].blockId);
  if (!block) return;
  const rect = range.getBoundingClientRect();
  return {
    text: quotes.join("\n\n"),
    context: selectionContext(range, host),
    anchor: {
      x: (rect.left + rect.right) / 2,
      top: rect.top,
      bottom: rect.bottom,
    },
    location: {
      type: "pdf",
      page: block.page,
      x: block.bounds.x,
      y: block.bounds.y,
      reflowBlockId: block.id,
      level: { detail, side, ranges },
    },
  };
}

export function levelAnnotationRanges(
  host: HTMLElement,
  annotations: Annotation[],
) {
  const paper = host.querySelector<HTMLElement>(".level-paper");
  if (!paper) return [];
  const nodes = new Map(
    Array.from(
      paper.querySelectorAll<HTMLElement>("[data-level-excerpt]"),
      (node) => [node.dataset.levelExcerpt, node],
    ),
  );
  return annotations.flatMap((annotation) => {
    const mark =
      annotation.location.type === "pdf" && annotation.location.level;
    if (
      !mark ||
      mark.detail !== paper.dataset.detail ||
      mark.side !== paper.dataset.side ||
      !Array.isArray(mark.ranges)
    )
      return [];
    return mark.ranges.flatMap((part) => {
      const node = nodes.get(part.blockId);
      // Don't apply old offsets to newly generated wording.
      if (!node || node.textContent !== part.text) return [];
      const range = textRange(node, part.start, part.end);
      return range ? [{ annotation, range }] : [];
    });
  });
}
