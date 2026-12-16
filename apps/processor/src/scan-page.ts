import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import { intersection, type Region, type TextSpan } from "./layout";
import { extractTextSpans } from "./text";

const body = [
  "text",
  "content",
  "aside_text",
  "abstract",
  "vertical_text",
  "reference_content",
];

// Neither an empty text layer (blank page, photograph) nor an image (logo,
// illustration) alone is evidence of scanned prose. Native body text wins.
export function missingScanText(regions: Region[], native: TextSpan[]) {
  const textRegions = regions.filter(
    (r) => body.includes(r.label) && r.bounds.width * r.bounds.height >= 0.008,
  );
  if (!textRegions.length) return false;
  return !native.some(
    (s) =>
      /[\p{L}\p{N}]/u.test(s.text) &&
      textRegions.some(
        (r) =>
          intersection(s.bounds, r.bounds) >
          0.5 * s.bounds.width * s.bounds.height,
      ),
  );
}

// A page has a text layer when PDF.js finds a letter or digit on it. Text
// drawn as vector outlines or as an image has none.
export function hasNativeText(native: TextSpan[]) {
  return native.some((s) => /[\p{L}\p{N}]/u.test(s.text));
}

// A scan is a property of the whole document: most of its pages have no text
// layer. Painted images are no evidence either way, because outlined text is
// drawn with paths, and a text paper may still have a few figure-only pages.
const scanShare = 0.8;
export function scannedDocument(textless: number, total: number) {
  return total > 0 && textless >= scanShare * total;
}

// Lists the pages in [from, to] without a text layer, reading only text. It
// stops once enough pages have text that the range cannot be a scan, so a
// text document costs about a fifth of its pages.
export async function textlessPages(
  pdf: Pick<PDFDocumentProxy, "getPage">,
  from: number,
  to: number,
  onPage?: (page: number) => void,
) {
  const pages: number[] = [];
  const total = to - from + 1;
  for (let number = from; number <= to; number++) {
    onPage?.(number);
    const page = await pdf.getPage(number);
    if (!hasNativeText(await extractTextSpans(page))) pages.push(number);
    page.cleanup();
    // Even if every remaining page were textless, too few would be.
    if (!scannedDocument(pages.length + to - number, total)) break;
  }
  return pages;
}

// Match an entire OCR line, not a substring: a selectable page number or
// fragment can overlap a longer scanned line whose remaining prose is needed.
export function addScanText(native: TextSpan[], ocr: TextSpan[]) {
  if (!ocr.length) return { spans: native, ocrSpans: undefined };
  if (!native.length) return { spans: ocr, ocrSpans: new Set(ocr) };

  const nativeLines = native
    .map((span) => ({
      bounds: span.bounds,
      text: span.text.normalize("NFKC").replace(/\s/g, ""),
      area: span.bounds.width * span.bounds.height,
    }))
    .sort((a, b) => a.bounds.x - b.bounds.x);
  const ocrSpans = new Set<TextSpan>();
  let spans = native;
  for (const line of ocr) {
    const text = line.text.normalize("NFKC").replace(/\s/g, "");
    if (!text) continue;
    const area = line.bounds.width * line.bounds.height;
    let joined = "";
    let duplicate = false;
    for (const span of nativeLines) {
      if (span.bounds.x >= line.bounds.x + line.bounds.width) break;
      if (
        intersection(span.bounds, line.bounds) <=
        0.5 * Math.min(span.area, area)
      )
        continue;
      // PDF.js may split the native header across multiple text items.
      if (span.text === text) {
        duplicate = true;
        break;
      }
      joined += span.text;
    }
    if (duplicate || joined === text) continue;
    if (!ocrSpans.size) spans = native.slice();
    spans.push(line);
    ocrSpans.add(line);
  }
  return { spans, ocrSpans: ocrSpans.size ? ocrSpans : undefined };
}
