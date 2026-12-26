import {
  sentenceAnchor,
  type Annotation,
  type EPUBReadingBlock,
  type PDFBlock,
  type ReaderAdapter,
  type TranslationBlock,
} from "@neoread/core";
import { resolveEPUBLocation } from "../readers/epub-web-location";
import type { AnnotationRange } from "./annotation-hover";
import { clipRange } from "./dom-ranges";
import { compact } from "./reflow";

// The server verifies that each pair covers a consecutive piece of the source.
// Very large repaired PDFs used proportional boundaries above alignmentCells
// (translation_align.go). Those are presentation hints, not sentence matches.
function aligned(block: EPUBReadingBlock | PDFBlock, t: TranslationBlock) {
  const original = "page" in block && block.image ? block.caption : block.text;
  if (!original || !t.sentences.length) return false;
  if (t.group && t.sentences.every((s) => s.parts?.length)) return true;
  const source = t.sentences.map(sentenceAnchor).join("");
  if (compact(source) !== compact(original)) return false;
  if (!t.sentences.some((s) => s.anchor)) return true;
  const size = (s: string) =>
    Array.from(s.replace(/[\s\u00ad]/g, "")).length + 1;
  return (
    size(source) * size(t.sentences.map((s) => s.source).join("")) <= 4 << 20
  );
}

/** A projection has no separate lifetime or ID. Never feed projections back as origins. */
export function pairedMarks(
  annotations: Annotation[],
  origins: AnnotationRange[],
  blocks: (EPUBReadingBlock | PDFBlock)[],
  translations: TranslationBlock[],
  engine: ReaderAdapter,
  source: (t: TranslationBlock, index: number) => Range[],
  target: (id: string, index: number) => Range[],
) {
  const result: AnnotationRange[] = [];
  const checked = new Map<string, TranslationBlock | undefined>();
  const lookup = (id: string) => {
    if (!checked.has(id)) {
      const t = translations.find(
        (item) => item.blockId === id && item.status === "complete",
      );
      const b = t && blocks.find((item) => item.id === id);
      checked.set(id, t && b && aligned(b, t) ? t : undefined);
    }
    return checked.get(id);
  };
  const book = blocks.filter((b): b is EPUBReadingBlock => "location" in b);
  for (const annotation of annotations) {
    const loc = annotation.location;
    if (
      annotation.kind === "bookmark" ||
      annotation.kind === "ink" ||
      annotation.kind === "underline" ||
      (loc.translation && loc.type === "pdf" && loc.sourceAnchors?.length)
    )
      continue;
    const seen = new Set<Range>();
    const draw = (ranges: Range[]) => {
      for (const range of ranges)
        if (!seen.has(range)) {
          seen.add(range);
          result.push({ annotation, range });
        }
    };
    if (loc.translation) {
      // Resolve the actual, validated quote in the current DOM. A stored
      // sentence number alone cannot identify text after a retranslation.
      for (const mark of origins) {
        if (mark.annotation !== annotation) continue;
        const { range } = mark;
        const row = range.startContainer.parentElement?.closest<HTMLElement>(
          "[data-translation-block]",
        );
        if (!row) continue;
        const t = lookup(row.dataset.translationBlock!);
        if (!t) continue;
        for (const span of row.querySelectorAll<HTMLElement>(
          "[data-sentence]",
        )) {
          const i = Number(span.dataset.sentence);
          if (
            t.sentences[i] &&
            range.intersectsNode(span) &&
            clipRange(span, range).toString().trim()
          )
            draw(source(t, i));
        }
      }
      continue;
    }
    // Match half-open offsets in extracted text, so repeated phrases are
    // distinguished by position even if a sentence spans several text runs.
    const project = (id: string, start: number, end: number) => {
      const t = lookup(id);
      if (!t || start >= end) return;
      let offset = 0;
      for (const [i, sentence] of t.sentences.entries()) {
        const next = offset + compact(sentenceAnchor(sentence)).length;
        if (start < next && offset < end) draw(target(id, i));
        offset = next;
        if (offset >= end) break;
      }
    };
    if (loc.type === "epub") {
      if (loc.start === undefined || loc.end === undefined) continue;
      for (const { block, start, end } of resolveEPUBLocation(loc, book)) {
        project(
          block.id,
          compact(block.text.slice(0, start)).length,
          compact(block.text.slice(0, end)).length,
        );
      }
    } else if (loc.sourceAnchors?.length) {
      for (const a of loc.sourceAnchors) {
        const owner = translations.find(
          (t) =>
            t.status === "complete" &&
            t.sentences.length &&
            t.group?.members.includes(a.blockId),
        );
        const t = owner ?? lookup(a.blockId);
        const quote = compact(a.source);
        if (!t || !quote) continue;
        // Search only this physical member. Re-parsing may preserve block IDs
        // while moving or replacing text, so offsets require a matching snapshot.
        const pieces = t.sentences.map((s) =>
          compact(
            owner
              ? (s.parts ?? [])
                  .filter((p) => p.blockId === a.blockId)
                  .map((p) => p.text)
                  .join("")
              : sentenceAnchor(s),
          ),
        );
        const full = pieces.join("");
        const { text, start, end } = a;
        const exact =
          text &&
          start !== undefined &&
          end !== undefined &&
          start >= 0 &&
          start < end &&
          end <= text.length &&
          compact(text) === full &&
          compact(text.slice(start, end)) === quote;
        const at = exact
          ? compact(text.slice(0, start)).length
          : full.indexOf(quote);
        if (at < 0 || !full.startsWith(quote, at)) continue;
        if (!exact && at !== full.lastIndexOf(quote)) continue;
        let offset = 0;
        for (const [i, piece] of pieces.entries()) {
          if (!piece) continue;
          if (offset >= at + quote.length) break;
          offset += piece.length;
          if (offset > at) draw(target(t.blockId, i));
        }
      }
    } else if (loc.quote?.trim() && loc.rects?.length) {
      for (const link of engine.matchSentences?.(loc, translations) ?? []) {
        if (!lookup(link.blockId)) continue;
        for (const i of link.sentenceIndexes) draw(target(link.blockId, i));
      }
    }
  }
  return result;
}
