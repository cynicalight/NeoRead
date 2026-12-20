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

// A page has body text when PDF.js finds at least a few lines' worth of
// letters and digits on it. Text drawn as vector outlines or as an image has
// none; a selectable page number, running header or download stamp around a
// scanned body is too short to count.
const bodyCharacters = 200;
export function hasBodyText(native: TextSpan[]) {
  let count = 0;
  for (const span of native) {
    count += span.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    if (count >= bodyCharacters) return true;
  }
  return false;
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

// Letters and digits only: OCR reads dot leaders, spacing and punctuation
// differently from the PDF's own text.
const textKey = (text: string) =>
  text.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");

// An OCR line is dropped when the native text it overlaps already contains
// it, so a page's own text layer wins wherever it exists. A selectable page
// number or fragment inside a longer scanned line does not contain that
// line, and the line's remaining prose is kept.
export function addScanText(native: TextSpan[], ocr: TextSpan[]) {
  if (!ocr.length) return { spans: native, ocrSpans: undefined };
  if (!native.length) return { spans: ocr, ocrSpans: new Set(ocr) };

  const nativeLines = native
    .map((span) => ({
      bounds: span.bounds,
      text: textKey(span.text),
      area: span.bounds.width * span.bounds.height,
    }))
    .sort((a, b) => a.bounds.x - b.bounds.x);
  const ocrSpans = new Set<TextSpan>();
  let spans = native;
  for (const line of ocr) {
    if (!line.text.trim()) continue;
    const text = textKey(line.text);
    const area = line.bounds.width * line.bounds.height;
    // PDF.js may split one native line across several text items.
    let joined: string | undefined;
    for (const span of nativeLines) {
      if (span.bounds.x >= line.bounds.x + line.bounds.width) break;
      if (
        intersection(span.bounds, line.bounds) >
        0.5 * Math.min(span.area, area)
      )
        joined = (joined ?? "") + span.text;
    }
    if (joined?.includes(text)) continue;
    if (!ocrSpans.size) spans = native.slice();
    spans.push(line);
    ocrSpans.add(line);
  }
  return { spans, ocrSpans: ocrSpans.size ? ocrSpans : undefined };
}
