import {
  installPDFMathFontText,
  pdfItemMathTable,
} from "../../../packages/neoread-core/src/pdf-math-fonts";
import {
  createOverprintFilter,
  pdfFontAscent,
} from "../../../packages/neoread-core/src/pdf-text";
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
  const overprinted = createOverprintFilter();
  for (const item of content.items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const transform = Util.transform(viewport.transform, item.transform);
    const h = Math.hypot(transform[2], transform[3]);
    const ascent = pdfFontAscent(content.styles[item.fontName]);
    const x = transform[4];
    const y = transform[5] - h * ascent;
    const w = Math.abs(item.width * scale);
    if (
      overprinted({
        text: item.str,
        x: x / scale,
        y: y / scale,
        width: w / scale,
        height: h / scale,
      })
    )
      continue;
    const bounds = {
      x: x / width,
      y: y / height,
      width: w / width,
      height: h / height,
    };
    const span: TextSpan = { text: item.str, bounds };
    if (pdfItemMathTable(page.commonObjs, item.fontName)) span.math = true;
    spans.push(span);
  }
  return spans;
}
