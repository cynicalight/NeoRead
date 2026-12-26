import type {
  Annotation,
  EPUBReadingBlock,
  PDFBlock,
  ReaderAdapter,
  TranslationBlock,
} from "@neoread/core";
import { overlap } from "../readers/pdf-reading";
import { textRange } from "./annotations";
import {
  compact,
  hasReflowSource,
  reflowSourceElement,
  sentenceNodes,
  sentenceText,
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
  translations: TranslationBlock[] = [],
): Range[] {
  const location = annotation.location;
  if (
    location.type !== "pdf" ||
    annotation.kind === "bookmark" ||
    annotation.kind === "ink" ||
    (location.translation && !location.sourceAnchors?.length)
  )
    return [];
  const owner = (id: string) =>
    translations.find(
      (t) => t.group?.members.includes(id) && t.sentences.length,
    );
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
    // Reflow uses the extracted anchor, including discretionary hyphens.
    // Only the PDF text-layer index omits those characters.
    const prefix =
      anchor.text &&
      anchor.start !== undefined &&
      compact(anchor.text) === compact(block.text)
        ? compact(anchor.text.slice(0, anchor.start))
        : undefined;
    return [
      {
        blockId: block.id,
        block,
        sources: [anchor.source],
        anchor,
        sourceOffset: prefix?.replace(/\u00ad/g, "").length,
        reflowOffset: prefix?.length,
      },
    ];
  });
  if (!passages.length) {
    // A text-layer mark: find its quote in the reflowed paragraphs under the
    // saved rectangles. The text layer itself is drawn by the PDF adapter.
    if (!location.quote?.trim()) return [];
    const covered = blocks.flatMap((block) =>
      "page" in block &&
      block.page === location.page &&
      hasReflowSource(host, owner(block.id)?.blockId ?? block.id) &&
      (!location.rects?.length ||
        location.rects.some((r) => overlap(r, block.bounds) > 0))
        ? [block.id]
        : [],
    );
    if (!covered.some(owner))
      return reflowMarkRanges(host, covered, location.quote);
    // A text-layer rectangle covers physical blocks, not the whole reflow
    // paragraph. Search only their slices, including quotes spanning columns.
    const pieces = covered.flatMap((id) => {
      const row = owner(id);
      const root = reflowSourceElement(host, row?.blockId ?? id);
      if (!root) return [];
      const sentences = sentenceNodes(root);
      const texts = sentences.map((s) => compact(sentenceText(s)));
      if (!row) return [{ sentences, texts, base: 0, text: texts.join("") }];
      let base = 0,
        text = "";
      for (const sentence of row.sentences) {
        for (const part of sentence.parts ?? []) {
          if (part.blockId === id) text += compact(part.text);
          else if (!text) base += compact(part.text).length;
        }
      }
      return [{ sentences, texts, base, text }];
    });
    const full = pieces.map((piece) => piece.text).join("");
    const quote = compact(location.quote);
    const start = full.indexOf(quote);
    if (start < 0 || start !== full.lastIndexOf(quote)) return [];
    let offset = 0;
    return pieces.flatMap(({ sentences, texts, base, text }) => {
      const from = Math.max(0, start - offset);
      const to = Math.min(text.length, start + quote.length - offset);
      offset += text.length;
      return from < to
        ? spanRanges(sentences, texts, base + from, base + to)
        : [];
    });
  }
  const reflowed = passages.filter((p) =>
    hasReflowSource(host, owner(p.blockId)?.blockId ?? p.blockId),
  );
  // A reflow mark shown in the PDF view is found in the text layer.
  if (!reflowed.length) return engine.sentenceRanges?.(passages) ?? [];
  return reflowed.flatMap(({ blockId, block, anchor, reflowOffset }) => {
    const row = owner(blockId);
    if (row) {
      const root = reflowSourceElement(host, row.blockId);
      if (!root) return [];
      const sentences = sentenceNodes(root);
      const texts = sentences.map((s) => compact(sentenceText(s)));
      const parts = row.sentences.flatMap((s) => s.parts ?? []);
      const index = parts.findIndex((p) => p.blockId === blockId);
      if (index < 0) return [];
      const base = parts
        .slice(0, index)
        .reduce((n, p) => n + compact(p.text).length, 0);
      const full = parts
        .filter((p) => p.blockId === blockId)
        .map((p) => compact(p.text))
        .join("");
      const quote = compact(anchor.source);
      const start = reflowOffset ?? full.indexOf(quote);
      if (reflowOffset === undefined && start !== full.lastIndexOf(quote))
        return [];
      if (start < 0 || !full.startsWith(quote, start)) return [];
      return spanRanges(
        sentences,
        texts,
        base + start,
        base + start + quote.length,
      );
    }
    const node = reflowSourceElement(host, blockId);
    if (node?.hasAttribute("data-excerpts") && reflowOffset !== undefined) {
      // Intersect each visible sentence in the same space-free coordinates.
      const length = compact(anchor.source).length;
      return sentenceNodes(node).flatMap((part) => {
        const offset = Number(part.dataset.sourceStart);
        const text = sentenceText(part).trimEnd();
        if (
          !Number.isFinite(offset) ||
          !text ||
          !block.text.startsWith(text, offset)
        )
          return [];
        const start =
          reflowOffset - compact(block.text.slice(0, offset)).length;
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
      : reflowQuoteRanges(host, blockId, anchor.source, reflowOffset);
  });
}
