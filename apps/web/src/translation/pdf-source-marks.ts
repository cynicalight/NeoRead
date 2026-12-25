import type {
  Annotation,
  EPUBReadingBlock,
  PDFBlock,
  ReaderAdapter,
} from "@neoread/core";
import { overlap } from "../readers/pdf-reading";
import { textRange } from "./annotations";
import {
  compact,
  hasReflowSource,
  reflowSourceElement,
  sentenceNodes,
} from "./reflow";
import { spanRanges } from "./reflow-alignment";
import { reflowMarkRanges, reflowQuoteRanges } from "./reflow-marks";

/**
 * Ranges of a saved PDF source mark in the source text shown now. A mark made
 * in reflowed text carries paragraph anchors, one made in the PDF text layer
 * only page rectangles; either may be shown in the other view.
 */
export function pdfSourceMarkRanges(
  host: HTMLElement,
  annotation: Annotation,
  blocks: (PDFBlock | EPUBReadingBlock)[],
  engine: ReaderAdapter,
): Range[] {
  const location = annotation.location;
  if (
    location.type !== "pdf" ||
    annotation.kind === "bookmark" ||
    (location.translation && !location.sourceAnchors?.length)
  )
    return [];
  const passages = (location.sourceAnchors ?? []).flatMap((anchor) => {
    const candidates = blocks.filter(
      (block) =>
        "page" in block &&
        block.page === anchor.page &&
        compact(block.text).includes(compact(anchor.source)),
    );
    const block =
      candidates.find((block) => block.id === anchor.blockId) ??
      (candidates.length === 1 ? candidates[0] : undefined);
    if (!block) return [];
    const prefix =
      anchor.text &&
      anchor.start !== undefined &&
      compact(anchor.text) === compact(block.text)
        ? compact(anchor.text.slice(0, anchor.start))
        : undefined;
    return [{ block, anchor, prefix }];
  });
  if (!passages.length) {
    // A text-layer mark: find its quote in the reflowed paragraphs under the
    // saved rectangles. The text layer itself is drawn by the PDF adapter.
    if (!location.quote?.trim()) return [];
    const covered = blocks.flatMap((block) =>
      "page" in block &&
      block.page === location.page &&
      hasReflowSource(host, block.id) &&
      (!location.rects?.length ||
        location.rects.some((r) => overlap(r, block.bounds) > 0))
        ? [block.id]
        : [],
    );
    return reflowMarkRanges(host, covered, location.quote);
  }
  const reflowed = passages.filter((p) => hasReflowSource(host, p.block.id));
  // Only the PDF text layer removes soft hyphens from its offsets.
  if (!reflowed.length)
    return (
      engine.sentenceRanges?.(
        passages.map(({ block, anchor, prefix }) => ({
          blockId: block.id,
          sources: [anchor.source],
          sourceOffset: prefix?.replace(/\u00ad/g, "").length,
        })),
      ) ?? []
    );
  return reflowed.flatMap(({ block, anchor, prefix }) => {
    const blockId = block.id;
    const node = reflowSourceElement(host, blockId);
    if (node?.hasAttribute("data-excerpts") && prefix !== undefined) {
      // Intersect each visible sentence in the same space-free coordinates.
      const length = compact(anchor.source).length;
      return sentenceNodes(node).flatMap((part) => {
        const offset = Number(part.dataset.sourceStart);
        const text = part.textContent?.trimEnd();
        if (
          !Number.isFinite(offset) ||
          !text ||
          !block.text.startsWith(text, offset)
        )
          return [];
        const start =
          prefix.length - compact(block.text.slice(0, offset)).length;
        return spanRanges([part], [compact(text)], start, start + length);
      });
    }
    // Saved offsets hold only while the paragraph still renders the same text.
    const exact =
      node &&
      anchor.text === node.textContent &&
      anchor.start !== undefined &&
      anchor.end !== undefined
        ? textRange(node, anchor.start, anchor.end)
        : undefined;
    return exact
      ? [exact]
      : reflowQuoteRanges(host, blockId, anchor.source, prefix?.length);
  });
}
