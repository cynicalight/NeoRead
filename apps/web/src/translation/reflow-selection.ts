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
import { compact, needsSpace, sentenceNodes } from "./reflow";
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
    if (row?.group) {
      for (const sentence of sentenceNodes(node)) {
        if (!range.intersectsNode(sentence)) continue;
        const parts =
          row.sentences[Number(sentence.dataset.sourceSentence)]?.parts;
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
          const text = member.text.trim();
          const prev = anchors.at(-1);
          if (prev?.blockId === member.id && prev.start !== undefined) {
            prev.end = b;
            prev.source = text.slice(prev.start, b);
          } else
            anchors.push({
              blockId: member.id,
              page: member.page,
              bounds: member.bounds,
              start: a,
              end: b,
              text,
              source: text.slice(a, b),
            });
        }
      }
      continue;
    }
    // An evidence list can skip sentences within the same paragraph. Each
    // excerpt must still be a contiguous quote in the original PDF.
    const parts = node.hasAttribute("data-excerpts")
      ? sentenceNodes(node)
      : [node];
    for (const part of parts) {
      if (!range.intersectsNode(part)) continue;
      const source = selectedSource(part, range).trim();
      if (!source) continue;
      const clipped = clipRange(part, range);
      // Evidence may omit earlier sentences. Use paragraph coordinates only
      // when the visible selection still matches the extracted source there.
      const selected = clipped.toString();
      const at =
        part.dataset.sourceStart !== undefined
          ? Number(part.dataset.sourceStart) +
            textOffset(part, clipped) +
            selected.indexOf(source)
          : -1;
      const original = at >= 0 && block.text.startsWith(source, at);
      const start = original ? at : textOffset(node, clipped);
      anchors.push({
        blockId: block.id,
        source,
        page: block.page,
        bounds: block.bounds,
        start,
        end: start + (original ? source.length : selected.length),
        text: original ? block.text : (node.textContent ?? ""),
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
