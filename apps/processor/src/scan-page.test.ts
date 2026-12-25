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

it("drops OCR lines the native text layer already holds, despite leaders, spacing or splits", () => {
  const row = { x: 0.1, y: 0.4, width: 0.8, height: 0.03 };
  const title = { text: "3.2 小结", bounds: { ...row, width: 0.1 } };
  const leaders = {
    text: "⋯⋯⋯⋯⋯⋯",
    bounds: { ...row, x: 0.22, width: 0.6 },
  };
  const page = { text: "40", bounds: { ...row, x: 0.85, width: 0.03 } };
  const whole = { text: "第三章 版面分析 ⋯⋯⋯⋯ 25", bounds: { ...row, y: 0.5 } };
  const { spans, ocrSpans } = addScanText(
    [title, leaders, page, whole],
    [
      { text: "3.2小结……40", bounds: row },
      { text: "第三章版面分析", bounds: { ...whole.bounds, width: 0.3 } },
      { text: "……25", bounds: { ...whole.bounds, x: 0.7, width: 0.2 } },
    ],
  );
  expect(ocrSpans).toBeUndefined();
  expect(spans).toEqual([title, leaders, page, whole]);
});

it("keeps the native casing when OCR reads Chapter 3 as CHAPTER 3", () => {
  const chapter = { ...line, text: "Chapter 3" };
  expect(addScanText([chapter], [{ ...line, text: "CHAPTER 3" }])).toEqual({
    spans: [chapter],
    ocrSpans: undefined,
  });
});

it("keeps CJK and symbol-only OCR lines the native text does not hold", () => {
  const scanned = { text: "供给量与价格", bounds: line.bounds };
  const symbols = { text: "→ ∑", bounds: { ...line.bounds, y: 0.6 } };
  const leaders = { text: "……", bounds: { ...line.bounds, y: 0.7 } };
  const native = { text: "第一章 ⋯⋯", bounds: leaders.bounds };
  const { ocrSpans } = addScanText(
    [{ ...line, text: "价格" }, native],
    [scanned, symbols, leaders],
  );
  expect(ocrSpans).toEqual(new Set([scanned, symbols]));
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
  expect(scannedDocument(0, 0)).toBe(false);
  expect(hasBodyText([{ ...number, text: " ·· " }])).toBe(false);
  expect(hasBodyText([number])).toBe(false);
});

it("counts ten native letters or numbers as body text, including selectable stamps", async () => {
  const row = (text: string) => `BT /F1 12 Tf 40 350 Td (${text}) Tj ET`;
  expect(await textless(pdf([row("Chapter .. 12")]))).toEqual({
    pages: [1],
    scan: true,
  });
  expect(await textless(pdf([row("Chapter .. 123")]))).toEqual({
    pages: [],
    scan: false,
  });
  expect(hasBodyText([{ ...line, text: "第一章 文字识别与排版" }])).toBe(true);
  expect(await textless(pdf([stamped]))).toEqual({ pages: [], scan: false });
});
