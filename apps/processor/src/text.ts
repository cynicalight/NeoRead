import {
  installPDFMathFontText,
  pdfItemMathTable,
} from "../../../packages/neoread-core/src/pdf-math-fonts";
import { pdfFontAscent } from "../../../packages/neoread-core/src/pdf-text";
import type { PDFPageProxy } from "pdfjs-dist";
import type { TextSpan } from "./layout";

export async function extractTextSpans(
  page: PDFPageProxy,
  scale = 1,
): Promise<TextSpan[]> {
  const { Util } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const viewport = page.getViewport({ scale });
  const width = Math.ceil(viewport.width),
    height = Math.ceil(viewport.height);
  installPDFMathFontText(page);
  // Math fonts are identified by name, known once the operator list has
  // loaded them; the cached list also serves later callers.
  await page.getOperatorList();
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
    const bounds = {
      x: x / width,
      y: y / height,
      width: (Math.abs(cos * w) + Math.abs(sin * h)) / width,
      height: (Math.abs(sin * w) + Math.abs(cos * h)) / height,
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
