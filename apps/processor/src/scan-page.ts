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

// Even a short title can be the entire native text layer. Ignore the outer
// 5% at top and bottom where scans often retain a header, stamp or page number.
const pageMargin = 0.05;
export function hasBodyText(native: TextSpan[]) {
  return native.some(({ bounds: { x, y, width, height }, text }) => {
    const centerY = y + height / 2;
    return (
      width > 0 &&
      height > 0 &&
      x < 1 &&
      x + width > 0 &&
      centerY > pageMargin &&
      centerY < 1 - pageMargin &&
      /[\p{L}\p{N}]/u.test(text)
    );
  });
}

// A scan is a property of the whole document: most of its pages have no body
// text. Painted images are no evidence either way, because outlined text is
// drawn with paths, and a text paper may still have a few figure-only pages.
const scanShare = 0.8;
export function scannedDocument(textless: number, total: number) {
  return total > 0 && textless >= scanShare * total;
}

// Lists the pages in [from, to] without body text, reading only text. It
// stops as soon as the verdict is settled: a text document costs about a
// fifth of its pages, a scan about four fifths. Parsing checks each page
// again, so the list may end early.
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
    if (!hasBodyText(await extractTextSpans(page))) pages.push(number);
    page.cleanup();
    // Already a scan, or one no longer possible even if every remaining
    // page were textless.
    if (
      scannedDocument(pages.length, total) ||
      !scannedDocument(pages.length + to - number, total)
    )
      break;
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
