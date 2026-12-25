import {
  installPDFMathFontText,
  pdfItemMathTable,
} from "../../../packages/neoread-core/src/pdf-math-fonts";
import { pdfFontAscent } from "../../../packages/neoread-core/src/pdf-text";
import type { OPS as PDFOps, PDFPageProxy, Util as PDFUtil } from "pdfjs-dist";
import type { TextSpan } from "./layout";

// PDF.js extracts the whole source page of a cropped figure. Its operator list
// carries the Form XObject clip, while text items only identify the font.
// Keep all possible placements for reused fonts, including unbounded page text.
function formClips(
  { fnArray, argsArray }: { fnArray: number[]; argsArray: unknown[] },
  viewport: number[],
  { OPS, Util }: { OPS: typeof PDFOps; Util: typeof PDFUtil },
) {
  const clips = new Map<string, Set<number[]>>();
  if (!fnArray.includes(OPS.paintFormXObjectBegin)) return clips;
  let state = { matrix: viewport, clip: null as number[] | null, font: "" };
  const stack: typeof state[] = [];
  const unrestricted = new Set<string>();
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
        stack.push(state);
        state = { ...state };
        if (fnArray[i] === OPS.paintFormXObjectBegin) {
          const [matrix, formBox] = args as [number[] | null, number[] | null];
          // In a transparency group PDF.js moves the form's BBox to the
          // preceding beginGroup, but keeps the matrix on the form itself.
          const group = fnArray[i - 1] === OPS.beginGroup
            ? (argsArray[i - 1] as [{ bbox: number[] | null }])[0]
            : undefined;
          const box = formBox ?? group?.bbox;
          if (matrix) state.matrix = Util.transform(state.matrix, matrix);
          if (box) {
            const bounds = [Infinity, Infinity, -Infinity, -Infinity];
            Util.axialAlignedBoundingBox(box, state.matrix, bounds);
            state.clip = state.clip && !state.clip.length
              ? []
              : state.clip
                ? Util.intersect(state.clip, bounds) ?? []
                : bounds;
          }
        }
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        state = stack.pop() ?? state;
        break;
      case OPS.transform:
        state.matrix = Util.transform(state.matrix, args);
        break;
      case OPS.setFont:
        state.font = (args as [string, number])[0];
        break;
      case OPS.showText:
      case OPS.showSpacedText:
        if (!state.clip) {
          unrestricted.add(state.font);
          clips.delete(state.font);
        } else if (!unrestricted.has(state.font)) {
          let placements = clips.get(state.font);
          if (!placements) {
            placements = new Set();
            clips.set(state.font, placements);
          }
          placements.add(state.clip);
        }
        break;
    }
  }
  return clips;
}

export async function extractTextSpans(
  page: PDFPageProxy,
  scale = 1,
): Promise<TextSpan[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { Util } = pdfjs;
  const viewport = page.getViewport({ scale });
  const width = Math.ceil(viewport.width),
    height = Math.ceil(viewport.height);
  installPDFMathFontText(page);
  // Math fonts are identified by name, known once the operator list has
  // loaded them; the cached list also serves later callers.
  const clips = formClips(await page.getOperatorList(), viewport.transform, pdfjs);
  const content = await page.getTextContent();
  const spans: TextSpan[] = [];
  const rows = new Map<number, TextSpan[]>();
  for (const item of content.items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const transform = Util.transform(viewport.transform, item.transform);
    const h = Math.hypot(Number(transform[2]), Number(transform[3]));
    const ascent = pdfFontAscent(content.styles[item.fontName]);
    const w = Math.abs(item.width * scale);
    // The text advance follows the baseline. In particular, a rotated
    // margin notice advances up the page, not across a body paragraph.
    const dx = Number(transform[0]),
      dy = Number(transform[1]);
    const rotated = dy !== 0 || dx < 0;
    const axis = rotated ? Math.hypot(dx, dy) : 1;
    const cos = rotated ? dx / axis : 1,
      sin = rotated ? dy / axis : 0;
    const x =
      transform[4] +
      sin * h * ascent +
      Math.min(0, cos * w) +
      Math.min(0, -sin * h);
    const y =
      transform[5] -
      cos * h * ascent +
      Math.min(0, sin * w) +
      Math.min(0, cos * h);
    const boxWidth = Math.abs(cos * w) + Math.abs(sin * h);
    const boxHeight = Math.abs(sin * w) + Math.abs(cos * h);
    const placements = clips.get(item.fontName);
    if (placements) {
      let visible = false;
      for (const clip of placements) {
        if (clip.length && Util.intersect(clip, [x, y, x + boxWidth, y + boxHeight])) {
          visible = true;
          break;
        }
      }
      if (!visible) continue;
    }
    const bounds = {
      x: x / width,
      y: y / height,
      width: boxWidth / width,
      height: boxHeight / height,
    };
    // Only nearly coincident copies are overprint. A repeat elsewhere is text.
    // Index by PDF-point rows so comparisons stay local, regardless of scale.
    const row = Math.floor(y / scale);
    const tolerance = Math.min(scale, h * 0.1);
    const horizontal = Math.min(tolerance / width, bounds.width * 0.1);
    const vertical = Math.min(tolerance / height, bounds.height * 0.1);
    let overprinted = false;
    for (let nearby = row - 1; nearby <= row + 1 && !overprinted; nearby++) {
      overprinted =
        rows
          .get(nearby)
          ?.some(
            (span) =>
              span.text === item.str &&
              Math.abs(span.bounds.x - bounds.x) <= horizontal &&
              Math.abs(span.bounds.y - bounds.y) <= vertical &&
              Math.abs(span.bounds.width - bounds.width) <= horizontal &&
              Math.abs(span.bounds.height - bounds.height) <= vertical,
          ) ?? false;
    }
    if (overprinted) continue;
    const span: TextSpan = { text: item.str, bounds };
    if (pdfItemMathTable(page.commonObjs, item.fontName)) span.math = true;
    spans.push(span);
    const existing = rows.get(row);
    if (existing) existing.push(span);
    else rows.set(row, [span]);
  }
  return spans;
}
