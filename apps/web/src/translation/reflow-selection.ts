import {
  isPDFPageDecoration,
  type PDFBlock,
  type PDFLocation,
  type ReaderSelection,
} from "@neoread/core";
import {
  selectionContext,
  selectsTranslationPreview,
} from "../readers/selection-context";
import { texText } from "../chat/tex-text";
import { clipRange, textOffset } from "./dom-ranges";
import { compact, needsSpace, sentenceNodes } from "./reflow";
import { restoredSelection } from "./reflow-alignment";

type SourceAnchor = NonNullable<PDFLocation["sourceAnchors"]>[number];

/**
 * A selection of reflowed PDF source text. Each touched paragraph becomes a
 * source anchor, which the PDF view also resolves in its text layer.
 */
export function reflowSourceSelection(
  host: HTMLElement,
  range: Range,
  blocks: PDFBlock[],
): ReaderSelection | undefined {
  if (selectsTranslationPreview(range)) return;
  const anchors: NonNullable<PDFLocation["sourceAnchors"]> = [];
  for (const node of host.querySelectorAll<HTMLElement>(
    "[data-reflow-source]",
  )) {
    if (!range.intersectsNode(node)) continue;
    const block = blocks.find((b) => b.id === node.dataset.reflowSource);
    if (!block) continue;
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
  if (!anchors.length || !text) return;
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
      page: anchors[0].page,
      quote: anchors.map((a) => a.source).join(" "),
      sourceAnchors: anchors.flatMap((anchor) =>
        splitCrossingAnchor(anchor, blocks),
      ),
    },
  };
}

/**
 * A sentence the layout split across blocks is saved whole in the first
 * member's row (#400), so a selection of it here carries the full quote
 * under the first member's bounds alone. The PDF export searches each
 * anchor's quote inside its own bounds, so the crossing quote never
 * matches and the mark is skipped. Split such an anchor at the member
 * boundaries: one anchor per member, each holding the part of the quote
 * that member's text contains. The first member keeps the selection
 * offsets, which index the rendered paragraph showing the whole sentence.
 * Anything unproven keeps the anchor as it was.
 */
function splitCrossingAnchor(
  anchor: SourceAnchor,
  blocks: PDFBlock[],
): SourceAnchor[] {
  const block = blocks.find((b) => b.id === anchor.blockId);
  if (!block) return [anchor];
  const source = compact(anchor.source);
  if (!source || compact(block.text).includes(source)) return [anchor];
  // The chain the sentence can continue through: following text blocks on
  // the same page, decorations skipped, as in the PDF view's matching.
  const chain = [block];
  for (
    let i = blocks.indexOf(block) + 1;
    i < blocks.length && chain.length < 4;
    i++
  ) {
    const next = blocks[i];
    if (next.page !== block.page) break;
    if (isPDFPageDecoration(next)) continue;
    if (next.label !== "text") break;
    chain.push(next);
  }
  if (chain.length < 2) return [anchor];
  const texts = chain.map((b) => compact(b.text));
  const joined = texts.join("");
  // The quote's occurrence must span the first member's end: its part in
  // the first member runs to that member's last character.
  let start = -1;
  for (
    let i = joined.indexOf(source);
    i >= 0;
    i = joined.indexOf(source, i + 1)
  ) {
    if (i < texts[0].length && i + source.length > texts[0].length) {
      start = i;
      break;
    }
  }
  if (start < 0) return [anchor];
  const end = start + source.length;
  const out: SourceAnchor[] = [];
  let offset = 0;
  for (const [index, member] of chain.entries()) {
    const from = offset;
    offset += texts[index].length;
    if (offset <= start || from >= end) continue;
    const part = compactSlice(
      member.text,
      Math.max(start, from) - from,
      Math.min(end, offset) - from,
    );
    if (!part) continue;
    out.push(
      index === 0
        ? { ...anchor, source: part }
        : {
            blockId: member.id,
            source: part,
            page: member.page,
            bounds: member.bounds,
          },
    );
  }
  return out.length > 1 ? out : [anchor];
}

// The text between non-space code units `a` and `b` of `text`, spaces
// inside kept; the same count `compact` uses.
function compactSlice(text: string, a: number, b: number) {
  let n = 0,
    out = "";
  for (const ch of text) {
    if (/\s/.test(ch)) {
      if (n > a && n < b) out += ch;
      continue;
    }
    if (n >= a && n < b) out += ch;
    n += ch.length;
  }
  return out;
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
