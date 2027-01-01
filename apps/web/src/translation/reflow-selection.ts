import type {
  PDFBlock,
  PDFLocation,
  ReaderSelection,
  TranslationBlock,
} from "@neoread/core";
import {
  selectionContext,
  selectsTranslationPreview,
} from "../readers/selection-context";
import { texText } from "../chat/tex-text";
import { clipRange, textOffset } from "./dom-ranges";
import { compact, needsSpace, sentenceNodes, sentenceText } from "./reflow";
import { restoredSelection, restoredSpan } from "./reflow-alignment";

/**
 * A selection of reflowed PDF source text. Each touched paragraph becomes a
 * source anchor, which the PDF view also resolves in its text layer.
 */
export function reflowSourceSelection(
  host: HTMLElement,
  range: Range,
  blocks: PDFBlock[],
  translations?: ReadonlyMap<string, TranslationBlock>,
): ReaderSelection | undefined {
  if (selectsTranslationPreview(range)) return;
  const anchors: NonNullable<PDFLocation["sourceAnchors"]> = [];
  for (const node of host.querySelectorAll<HTMLElement>(
    "[data-reflow-source]",
  )) {
    if (!range.intersectsNode(node)) continue;
    const block = blocks.find((b) => b.id === node.dataset.reflowSource);
    if (!block) continue;
    const row = translations?.get(block.id);
    const excerpts = node.hasAttribute("data-excerpts");
    if (row?.group || excerpts) {
      let previous: (typeof anchors)[number] | undefined;
      for (const sentence of sentenceNodes(node)) {
        if (!range.intersectsNode(sentence)) continue;
        if (sentence.closest("[hidden]")) {
          // The next visible sentence may resume the same physical block.
          previous = undefined;
          continue;
        }
        // An excerpt is one physical slice, even when translation joins
        // several blocks. Align rendered formulas against the raw quote.
        const parts = excerpts
          ? [
              {
                blockId: block.id,
                text: sentenceText(sentence).trimEnd(),
                start: Number(sentence.dataset.sourceStart),
              },
            ]
          : row?.sentences[Number(sentence.dataset.sourceSentence)]?.parts;
        if (!parts) continue;
        const clipped = clipRange(sentence, range);
        const start = compact(
          sentence.textContent.slice(0, textOffset(sentence, clipped)),
        ).length;
        const span = sentence.dataset.anchor
          ? restoredSpan(sentence, range)
          : { start, end: start + compact(clipped.toString()).length };
        if (!span || span.end <= span.start) continue;
        let offset = 0;
        for (const part of parts) {
          const from = offset;
          offset += compact(part.text).length;
          if (offset <= span.start || from >= span.end) continue;
          const member = blocks.find((b) => b.id === part.blockId);
          if (!member) return;
          const positions = Array.from(
            part.text.matchAll(/\S/g),
            (m) => m.index,
          );
          const first = positions[Math.max(0, span.start - from)],
            last = positions[Math.min(offset, span.end) - from - 1];
          if (first === undefined || last === undefined) return;
          const a = part.start + first,
            b = part.start + last + 1;
          const text = excerpts ? member.text : member.text.trim();
          if (
            excerpts &&
            (!Number.isInteger(part.start) ||
              part.start < 0 ||
              !text.startsWith(part.text, part.start))
          )
            return;
          // Never include the omitted text between separate excerpts.
          if (excerpts) previous = undefined;
          if (previous?.blockId === member.id && previous.start !== undefined) {
            previous.end = b;
            previous.source = text.slice(previous.start, b);
          } else {
            previous = {
              blockId: member.id,
              page: member.page,
              bounds: member.bounds,
              start: a,
              end: b,
              text,
              source: text.slice(a, b),
            };
            anchors.push(previous);
          }
        }
      }
      continue;
    }
    const source = selectedSource(node, range).trim();
    if (source) {
      const clipped = clipRange(node, range);
      const start = textOffset(node, clipped);
      anchors.push({
        blockId: block.id,
        source,
        page: block.page,
        bounds: block.bounds,
        start,
        end: start + clipped.toString().length,
        text: node.textContent ?? "",
      });
    }
  }
  // Read text keeps restored formulas as TeX; anchors keep extracted text.
  const text = texText(range).trim();
  const first = anchors[0];
  if (!first || !text) return;
  const rect = range.getBoundingClientRect();
  return {
    context: selectionContext(range, host),
    text,
    anchor: {
      x: (rect.left + rect.right) / 2,
      top: rect.top,
      bottom: rect.bottom,
    },
    location: {
      type: "pdf",
      page: first.page,
      quote: anchors.map((a) => a.source).join(" "),
      sourceAnchors: anchors,
    },
  };
}

const clip = (node: Node, range: Range) => clipRange(node, range).toString();

/**
 * Selected extracted text of one reflowed paragraph; a restored sentence maps
 * its selection back through its alignment.
 */
function selectedSource(node: HTMLElement, range: Range) {
  const sentences = sentenceNodes(node);
  if (!sentences.some((s) => s.dataset.anchor)) return clip(node, range);
  return sentences
    .filter((s) => range.intersectsNode(s))
    .map((s) =>
      s.dataset.anchor ? restoredSelection(s, range) : clip(s, range),
    )
    .reduce(
      (all, next) =>
        all + (all && next && needsSpace(all, next) ? " " : "") + next,
      "",
    );
}
