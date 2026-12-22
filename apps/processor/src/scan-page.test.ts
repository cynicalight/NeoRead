import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, it } from "vitest";
import {
  addScanText,
  hasBodyText,
  missingScanText,
  scannedDocument,
  textlessPages,
} from "./scan-page";
import { readingRegions, type Region } from "./layout";

const paragraph: Region = {
  label: "text",
  order: 0,
  confidence: 0.9,
  bounds: { x: 0.1, y: 0.2, width: 0.8, height: 0.3 },
};
const number = {
  text: "38",
  bounds: { x: 0.5, y: 0.94, width: 0.02, height: 0.02 },
};
const line = {
  text: "供给量与价格",
  bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.03 },
};

it("considers scanned prose even with a selectable footer, but not a photograph or an existing CJK text layer", () => {
  expect(missingScanText([paragraph], [number])).toBe(true);
  expect(missingScanText([{ ...paragraph, label: "image" }], [])).toBe(false);
  expect(missingScanText([], [])).toBe(false);
  expect(missingScanText([paragraph], [{ ...line, text: "供" }])).toBe(false);
});

it("keeps OCR prose even if a native token overlaps, and suppresses whole native lines", () => {
  const nativeToken = {
    text: "供给",
    bounds: { ...line.bounds, width: 0.1 },
  };
  const headerLeft = {
    text: "Book",
    bounds: { x: 0.2, y: 0.6, width: 0.1, height: 0.02 },
  };
  const headerRight = {
    text: "Title",
    bounds: { x: 0.33, y: 0.6, width: 0.1, height: 0.02 },
  };
  const header = {
    text: "Book Title",
    bounds: { ...headerLeft.bounds, width: 0.25 },
  };
  const bodyNumber = { ...number, bounds: { ...number.bounds, y: 0.3 } };
  const footer = { ...paragraph, label: "footer", bounds: number.bounds };
  const { spans, ocrSpans } = addScanText(
    [headerRight, nativeToken, number, headerLeft],
    [bodyNumber, header, line, { ...number }],
  );
  const { blocks, unmatched } = readingRegions(
    [paragraph, footer],
    spans,
    ocrSpans,
  );
  expect(blocks[0].ocrLines).toEqual([line, bodyNumber]);
  expect(blocks[1]).toMatchObject({ text: number.text });
  expect(blocks[1]).not.toHaveProperty("ocrLines");
  expect(unmatched).toBe(header.text);
});

// Minimal PDF whose pages draw the given content streams, with Helvetica
// available as /F1 and a 2x2 grey image as /Im1.
function pdf(streams: string[]) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${streams.map((_, i) => `${5 + 2 * i} 0 R`).join(" ")}] /Count ${streams.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 4 >>\nstream\n\x80\x80\x80\x80\nendstream",
  ];
  for (const [i, stream] of streams.entries()) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >> /Contents ${6 + 2 * i} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  }
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0));
}
// Ten lines of 30 letters: a short page of native body text.
const prose = Array.from(
  { length: 10 },
  (_, i) =>
    `BT /F1 12 Tf 40 ${350 - 14 * i} Td (Native body text on line ${String(i).padStart(2, "0")} of this page.) Tj ET`,
).join("\n");
const photo = "q 400 0 0 400 0 0 cm /Im1 Do Q";
// A scanned page whose producer kept a selectable stamp and page number.
const stamped = `${photo}
BT /F1 6 Tf 20 10 Td (Downloaded from https://journals.example.org on 1 January 2024. Page 7) Tj ET`;
// Glyph-like filled outlines, as a PDF whose fonts were converted to paths.
const outlines = Array.from(
  { length: 40 },
  (_, i) =>
    `${40 + (i % 20) * 16} ${350 - Math.floor(i / 20) * 20} m ${48 + (i % 20) * 16} ${362 - Math.floor(i / 20) * 20} l ${52 + (i % 20) * 16} ${350 - Math.floor(i / 20) * 20} l h f`,
).join("\n");

async function textless(data: Uint8Array) {
  const task = getDocument({ data, useSystemFonts: true });
  try {
    const document = await task.promise;
    const pages = await textlessPages(document, 1, document.numPages);
    return { pages, scan: scannedDocument(pages.length, document.numPages) };
  } finally {
    await task.destroy();
  }
}

it("treats a page of text drawn as vector outlines as having no text layer", async () => {
  // Glyphs converted to outlines: paths only, no font and no image.
  expect(await textless(pdf([outlines]))).toEqual({ pages: [1], scan: true });
  expect(await textless(pdf([outlines, outlines, prose]))).toEqual({
    pages: [1, 2],
    scan: false,
  });
});

it("keeps a short native contents page out of OCR even in a scanned document", async () => {
  const contents = "BT /F1 12 Tf 40 320 Td (Contents 1) Tj ET";
  expect(await textless(pdf([contents]))).toEqual({ pages: [], scan: false });
  expect(await textless(pdf([contents, photo, photo, photo, photo]))).toEqual({
    pages: [2, 3, 4, 5],
    scan: true,
  });
  const title = { ...line, text: "目" };
  expect(hasBodyText([title])).toBe(true);
  expect(missingScanText([paragraph], [title])).toBe(false);
  expect(hasBodyText([{ ...line, text: "文".repeat(200) }])).toBe(true);
});

it("ignores empty, unusable and margin-only text layers", async () => {
  const blank = "BT /F1 12 Tf 40 320 Td (   ) Tj ET";
  expect(await textless(pdf([photo, blank]))).toEqual({
    pages: [1, 2],
    scan: true,
  });
  expect(hasBodyText([{ ...line, text: " ·· \uFFFD" }])).toBe(false);
  expect(hasBodyText([number])).toBe(false);
  for (const bounds of [
    { y: 0.04, height: 0.02 },
    { width: 0 },
    { height: 0 },
    { x: 1 },
    { x: -0.4 },
  ]) {
    const span = { ...line, bounds: { ...line.bounds, ...bounds } };
    expect(hasBodyText([span])).toBe(false);
  }
});

it("calls a document a scan only when at least 80% of its pages lack text", async () => {
  const pages = (textless: number, total: number) =>
    Array.from({ length: total }, (_, i) =>
      i < textless ? (i % 2 ? photo : outlines) : prose,
    );
  // A text paper with a few full-page figures is not a scan.
  expect(await textless(pdf(pages(2, 10)))).toEqual({
    pages: [1, 2],
    scan: false,
  });
  expect((await textless(pdf(pages(7, 10)))).scan).toBe(false);
  expect((await textless(pdf(pages(8, 10)))).scan).toBe(true);
  expect((await textless(pdf(pages(5, 5)))).scan).toBe(true);
  // A text document is decided without reading every page.
  const task = getDocument({ data: pdf(pages(0, 10)), useSystemFonts: true });
  try {
    const read: number[] = [];
    await textlessPages(await task.promise, 1, 10, (n) => read.push(n));
    expect(read).toEqual([1, 2, 3]);
    // A scan is decided once 80% of its pages are known to be textless.
    const scan = getDocument({
      data: pdf(pages(10, 10)),
      useSystemFonts: true,
    });
    try {
      read.length = 0;
      await textlessPages(await scan.promise, 1, 10, (n) => read.push(n));
      expect(read).toHaveLength(8);
    } finally {
      await scan.destroy();
    }
  } finally {
    await task.destroy();
  }
  // Selectable stamps and page numbers on a scan are not body text.
  expect(await textless(pdf([stamped, stamped, stamped, prose]))).toEqual({
    pages: [1, 2, 3],
    scan: false,
  });
  expect((await textless(pdf(Array(5).fill(stamped)))).scan).toBe(true);
  expect(scannedDocument(0, 0)).toBe(false);
});
