import type { PDFBlock, PDFLocation, ReaderSelection } from "@neoread/core";
import {
  selectionContext,
  selectsTranslationPreview,
} from "../readers/selection-context";
import { texText } from "../chat/tex-text";
import { clipRange, textOffset } from "./dom-ranges";
import { needsSpace, sentenceNodes } from "./reflow";
import { restoredSelection } from "./reflow-alignment";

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
