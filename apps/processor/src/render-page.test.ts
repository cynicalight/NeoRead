import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, it } from "vitest";
import { PDFiumDocument } from "./pdfium";
import { renderPage } from "./render-page";
import { pdfiumLibrary } from "./test-pdfium";

if (pdfiumLibrary) process.env.NEOREAD_PDFIUM = pdfiumLibrary;

// A red rectangle at PDF user-space (120, 620)–(320, 680).
function onePagePDF(pageBoxes: string) {
  const content = "1 0 0 rg 120 620 200 60 re f";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R ${pageBoxes} /Resources << >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets: number[] = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

// Text spans and layout boxes are placed by the PDF.js viewport, so PDFium's
// pixels must land where that viewport says the page content is.
it.skipIf(!pdfiumLibrary).each([
  {
    name: "a rotated page with an offset crop box",
    boxes: "/MediaBox [50 50 662 842] /CropBox [100 100 500 700] /Rotate 90",
    size: [1200, 800],
  },
  {
    name: "a page with a user unit",
    boxes: "/MediaBox [0 0 612 792] /UserUnit 2",
    size: [1759, 2276],
  },
])("draws $name where PDF.js locates it", async ({ boxes, size }) => {
  const data = onePagePDF(boxes);
  const task = getDocument({ data: new Uint8Array(data) });
  const pdfium = new PDFiumDocument(data);
  try {
    const page = await (await task.promise).getPage(1);
    const { canvas, scale } = renderPage(page, pdfium);
    expect([canvas.width, canvas.height]).toEqual(size);
    const viewport = page.getViewport({ scale });
    const context = canvas.getContext("2d");
    const pixel = (x: number, y: number) => {
      const [left, top] = viewport.convertToViewportPoint(x, y);
      return [
        ...context.getImageData(Math.floor(left), Math.floor(top), 1, 1).data,
      ];
    };
    const red = [255, 0, 0, 255],
      white = [255, 255, 255, 255];
    // Three points inside the rectangle's edges, then three outside them.
    for (const [x, y] of [
      [123, 623],
      [317, 677],
      [220, 650],
    ])
      expect(pixel(x, y), `inside ${x},${y}`).toEqual(red);
    for (const [x, y] of [
      [117, 650],
      [323, 650],
      [220, 617],
      [220, 683],
    ])
      expect(pixel(x, y), `outside ${x},${y}`).toEqual(white);
  } finally {
    pdfium.close();
    await task.destroy();
  }
});

it.skipIf(!pdfiumLibrary)(
  "reports unreadable bytes and missing pages instead of drawing",
  () => {
    expect(() => new PDFiumDocument(Buffer.from("not a PDF"))).toThrow(
      "PDFium 无法打开此 PDF",
    );
    const pdfium = new PDFiumDocument(onePagePDF("/MediaBox [0 0 612 792]"));
    try {
      expect(() => pdfium.render(2, 10, 10)).toThrow("PDFium 无法读取第 2 页");
    } finally {
      pdfium.close();
    }
  },
);
