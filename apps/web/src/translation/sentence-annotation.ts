import {
  sentenceAnchor,
  type Annotation,
  type DocumentLocation,
  type EPUBReadingBlock,
  type PDFBlock,
  type ReaderAdapter,
  type ReaderSelection,
  type TranslationBlock,
} from "@neoread/core";
import { blockRange } from "../readers/epub-web-location";
import { epubSentenceLocation } from "./epub-links";
import { hasReflowSource } from "./reflow";
import { reflowQuoteRanges } from "./reflow-marks";

const compact = (text: string) => text.replace(/[\s\u00ad]/g, "").toLowerCase();

export function hoveredSentenceSelection(
  block: PDFBlock | EPUBReadingBlock,
  translation: TranslationBlock,
  index: number,
  origin: "source" | "translation",
  ranges: Range[],
  rects: DOMRect[],
): ReaderSelection | null {
  const sentence = translation.sentences[index];
  const sourceText = sentenceAnchor(sentence);
  if (!sourceText.trim() || !sentence.target.trim() || !translation.sourceHash)
    return null;
  const visible = rects.filter((rect) => rect.width > 0 && rect.height > 0);
  if (!visible.length) return null;
  let text = sentence.source;
  if (origin === "translation") {
    const rendered = ranges[0].cloneRange();
    const last = ranges[ranges.length - 1];
    rendered.setEnd(last.endContainer, last.endOffset);
    text = rendered.toString().trim() || sentence.target;
  }

  const location: DocumentLocation =
    "location" in block
      ? epubSentenceLocation(block, translation.sentences, [index])
      : {
          type: "pdf",
          page: block.page,
          quote: sourceText,
          rects: [block.bounds],
        };
  const part = {
    blockId: block.id,
    sourceHash: translation.sourceHash,
    sentenceIndexes: [index],
    start: 0,
    end: 0,
    quote: sentence.target,
    sourceText,
    targetText: translation.sentences
      .map((sentence) => sentence.target)
      .join(""),
    recovered: true,
    wholeSentence: true,
    bilingual: true,
    location: location.type === "epub" ? location : undefined,
  };
  return {
    text,
    location: { ...location, translation: { ...part, ranges: [part] } },
    anchor: {
      x:
        (Math.min(...visible.map((rect) => rect.left)) +
          Math.max(...visible.map((rect) => rect.right))) /
        2,
      top: Math.min(...visible.map((rect) => rect.top)),
      bottom: Math.max(...visible.map((rect) => rect.bottom)),
    },
  };
}

/** A shared mark still has a source position while its translation is rebuilt. */
export function bilingualSourceRanges(
  host: HTMLElement,
  annotation: Annotation,
  blocks: (PDFBlock | EPUBReadingBlock)[],
  translations: TranslationBlock[],
  engine: ReaderAdapter,
  sourceRanges: (translation: TranslationBlock, index: number) => Range[],
): Range[] {
  const { location } = annotation;
  const mark = location.translation;
  if (!mark || annotation.kind === "bookmark") return [];
  return (mark.ranges ?? [{ ...mark, location: undefined }]).flatMap((part) => {
    if (!part.bilingual || !part.wholeSentence || !part.sourceText?.trim())
      return [];
    const source = compact(part.sourceText);
    const translation = translations.find(
      (candidate) =>
        candidate.blockId === part.blockId &&
        candidate.sourceHash === part.sourceHash &&
        candidate.status === "complete" &&
        !candidate.error,
    );
    if (
      translation &&
      part.sentenceIndexes.length &&
      part.sentenceIndexes.every((index) => translation.sentences[index])
    ) {
      const matched = part.sentenceIndexes.map(
        (index) => translation.sentences[index],
      );
      if (
        compact(matched.map(sentenceAnchor).join("")) === source ||
        compact(matched.map((sentence) => sentence.source).join("")) === source
      )
        return part.sentenceIndexes.flatMap((index) =>
          sourceRanges(translation, index),
        );
    }
    if (location.type === "epub") {
      const position =
        part.location?.start !== undefined ? part.location : location;
      const block = blocks.find(
        (block): block is EPUBReadingBlock =>
          "location" in block &&
          block.id === position.blockId &&
          block.location.href === position.href,
      );
      const { start, end } = position;
      if (
        !block ||
        start === undefined ||
        end === undefined ||
        compact(block.text.slice(start, end)) !== source
      )
        return [];
      const range = blockRange(host, { block, start, end });
      return range ? [range] : [];
    }
    const candidates = blocks.filter(
      (block): block is PDFBlock =>
        "page" in block &&
        block.page === location.page &&
        compact(block.text).includes(source),
    );
    if (candidates.length !== 1) return [];
    const block = candidates[0],
      text = compact(block.text);
    const start = text.indexOf(source);
    if (text.indexOf(source, start + 1) >= 0) return [];
    return hasReflowSource(host, block.id)
      ? reflowQuoteRanges(host, block.id, part.sourceText)
      : (engine.sentenceRanges?.([
          {
            blockId: block.id,
            sources: [part.sourceText],
            sourceOffset: start,
          },
        ]) ?? []);
  });
}
