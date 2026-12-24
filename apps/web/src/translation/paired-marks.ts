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
        if (owner) {
          const { start, end } = a;
          if (start === undefined || end === undefined) {
            // Legacy anchors have no offsets. Count matches only inside the
            // physical member, even when the quote spans several sentences.
            const quote = compact(a.source);
            if (!quote) continue;
            const pieces = owner.sentences.map((s) =>
              compact(
                (s.parts ?? [])
                  .filter((p) => p.blockId === a.blockId)
                  .map((p) => p.text)
                  .join(""),
              ),
            );
            const full = pieces.join("");
            const at = full.indexOf(quote);
            if (at < 0 || at !== full.lastIndexOf(quote)) continue;
            let offset = 0;
            for (const [i, piece] of pieces.entries()) {
              if (!piece) continue;
              if (offset >= at + quote.length) break;
              offset += piece.length;
              if (offset > at) draw(target(owner.blockId, i));
            }
            continue;
          }
          owner.sentences.forEach((s, i) => {
            if (
              s.parts?.some(
                (p) =>
                  p.blockId === a.blockId && p.start < end && p.end > start,
              )
            )
              draw(target(owner.blockId, i));
          });
          continue;
        }
        const t = lookup(a.blockId);
        if (!t) continue;
        const full = compact(t.sentences.map(sentenceAnchor).join(""));
        const quote = compact(a.source);
        if (!quote) continue;
        const exact =
          a.text && a.start !== undefined && compact(a.text) === full;
        const at = exact
          ? compact(a.text!.slice(0, a.start)).length
          : full.indexOf(quote);
        if (
          at >= 0 &&
          full.startsWith(quote, at) &&
          (exact || at === full.lastIndexOf(quote))
        )
          project(a.blockId, at, at + quote.length);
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
