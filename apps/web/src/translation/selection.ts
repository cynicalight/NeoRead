import {
  selectionContext,
  selectsTranslationPreview,
} from "../readers/selection-context";
import { epubSentenceLocation } from "./epub-links";
import type {
  PDFBlock,
  EPUBReadingBlock,
  PDFPassage,
  PDFSentenceLink,
  ReaderSelection,
  TranslationBlock,
  TranslationLocation,
} from "@neoread/core";
import { sentenceAnchor } from "@neoread/core";
import { texText } from "../chat/tex-text";
import { clipRange, textOffset } from "./dom-ranges";
import { sentencePassages } from "./sentence-links";

/** The selected text on one side of an interleaved reflow view. */
export function selectedSideText(
  host: HTMLElement,
  range: Range,
  selector: string,
) {
  return Array.from(host.querySelectorAll<HTMLElement>(selector))
    .flatMap((node) => {
      if (!range.intersectsNode(node)) return [];
      const text = texText(clipRange(node, range)).trim();
      return text ? [text] : [];
    })
    .join("\n\n");
}

// Hidden sentences still occupy their original UTF-16 offsets. Split around
// them so a saved range never spans text that was folded at selection time.
function* selectedRanges(node: HTMLElement, range: Range) {
  const rest = clipRange(node, range);
  for (const note of node.querySelectorAll(
    ".pdf-footnote[hidden], .pdf-footnote > [hidden]",
  )) {
    if (!rest.intersectsNode(note)) continue;
    if (!note.contains(rest.startContainer)) {
      const before = rest.cloneRange();
      before.setEndBefore(note);
      yield before;
    }
    if (note.contains(rest.endContainer)) return;
    rest.setStartAfter(note);
  }
  yield rest;
}

export function translatedSelection(
  host: HTMLElement,
  range: Range,
  blocks: (PDFBlock | EPUBReadingBlock)[],
  translations: TranslationBlock[],
) {
  if (selectsTranslationPreview(range)) return;
  const ranges: NonNullable<TranslationLocation["ranges"]> = [];
  const targetQuotes: string[] = [];
  const passages: PDFPassage[] = [],
    links: PDFSentenceLink[] = [];
  for (const node of host.querySelectorAll<HTMLElement>(
    "[data-translation-block]",
  )) {
    if (!range.intersectsNode(node)) continue;
    const block = blocks.find((b) => b.id === node.dataset.translationBlock),
      translation = translations.find(
        (t) => t.blockId === block?.id && t.status === "complete",
      );
    if (!block || !translation) continue;
    for (const clipped of selectedRanges(node, range)) {
      const quote = clipped.toString().trim();
      if (!quote) continue;
      const sentenceIndexes = Array.from(
        node.querySelectorAll<HTMLElement>("[data-sentence]"),
      )
        .filter(
          (n) =>
            clipped.intersectsNode(n) &&
            !!clipRange(n, clipped).toString().trim(),
        )
        .map((n) => Number(n.dataset.sentence));
      if (!sentenceIndexes.length) continue;
      if ("location" in block) targetQuotes.push(texText(clipped).trim());
      const start = textOffset(node, clipped);
      ranges.push({
        blockId: block.id,
        sourceHash: translation.sourceHash,
        sentenceIndexes,
        wholeSentence:
          quote ===
          sentenceIndexes
            .map(
              (i) =>
                node.querySelector(`[data-sentence="${i}"]`)?.textContent ?? "",
            )
            .join("")
            .trim(),
        sourceText: sentenceIndexes
          .map((i) => sentenceAnchor(translation.sentences[i]))
          .join(""),
        // Offsets are paragraph-relative: an earlier sentence can move this mark.
        targetText: translation.sentences
          .map((sentence) => sentence.target)
          .join(""),
        renderedText: node.textContent ?? "",
        start,
        end: start + clipped.toString().length,
        quote,
        ...("location" in block
          ? {
              location: epubSentenceLocation(
                block,
                translation.sentences,
                sentenceIndexes,
              ),
            }
          : {}),
      });
      if (translation.group)
        passages.push(
          ...sentenceIndexes.flatMap((i) => sentencePassages(translation, i)),
        );
      else
        passages.push({
          blockId: block.id,
          sources: sentenceIndexes.map((i) =>
            sentenceAnchor(translation.sentences[i]),
          ),
          sourceOffset: translation.sentences
            .slice(0, sentenceIndexes[0])
            .map(sentenceAnchor)
            .join("")
            .toLowerCase()
            .replace(/[\s\u00ad]/g, "").length,
        });
      links.push({ blockId: block.id, sentenceIndexes });
    }
  }
  if (!ranges.length) return;
  const first = ranges[0],
    block = blocks.find((b) => b.id === passages[0]?.blockId)!,
    rect = range.getBoundingClientRect();
  const selection: ReaderSelection = {
    context: selectionContext(range, host),
    text:
      "location" in block ? targetQuotes.join("\n\n") : texText(range).trim(),
    anchor: {
      x: (rect.left + rect.right) / 2,
      top: rect.top,
      bottom: rect.bottom,
    },
    location: {
      ...("location" in block
        ? first.location!
        : {
            type: "pdf" as const,
            page: block.page,
            quote: passages.flatMap((p) => p.sources).join(" "),
            rects: [block.bounds],
          }),
      translation: {
        blockId: first.blockId,
        sourceHash: first.sourceHash,
        sentenceIndexes: first.sentenceIndexes,
        start: first.start,
        end: first.end,
        ranges,
      },
    },
  };
  return { selection, passages, links };
}
