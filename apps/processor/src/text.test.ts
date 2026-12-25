import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { assert, expect, it } from "vitest";
import { extractTextSpans } from "./text";

function documentWithForm(stream: string, form = "", grouped = false) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 4 0 R >> /XObject << /Form 6 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    `<< /Type /XObject /Subtype /Form ${grouped ? "/Group << /S /Transparency >>" : ""} /BBox [0 0 100 40] /Matrix [1 0 0 1 10 0] /Resources << /Font << /F2 7 0 R >> >> /Length ${form.length} >>\nstream\n${form}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Root 1 0 R /Size ${size} >>\nstartxref\n${xref}\n%%EOF\n`;
  return getDocument({ data: new TextEncoder().encode(pdf), useSystemFonts: true });
}

it("drops slightly offset overprint without dropping the same word elsewhere", async () => {
  const task = documentWithForm([
    "BT /F1 12 Tf",
    "1 0 0 1 40 350 Tm (Foreword) Tj",
    "1 0 0 1 40.4 350.1 Tm (Foreword) Tj",
    "1 0 0 1 210 350 Tm (Foreword) Tj",
    "1 0 0 1 40 330 Tm (Foreword) Tj",
    "0 1 -1 0 16 120 Tm (Rotated notice) Tj ET",
  ].join("\n"));
  try {
    const page = await (await task.promise).getPage(1);
    for (const scale of [1, 2]) {
      const spans = await extractTextSpans(page, scale);
      expect(spans.map(({ text }) => text.trim())).toEqual([
        "Foreword",
        "Foreword",
        "Foreword",
        "Rotated notice",
      ]);
      expect(spans.slice(0, 3).map(({ bounds }) => bounds.x)).toEqual([
        0.1, 0.525, 0.1,
      ]);
      const notice = spans[3]?.bounds;
      assert(notice);
      expect(notice.x + notice.width).toBeLessThan(0.06);
      expect(notice.height).toBeGreaterThan(0.15);
      expect(notice.y + notice.height).toBeCloseTo(0.7);
      expect(spans[2]!.bounds.y).toBeGreaterThan(spans[0]!.bounds.y);
    }
  } finally {
    await task.destroy();
  }
});

it.each([false, true])("keeps only visible text in a cropped form (transparency group %s)", async (grouped) => {
  const task = documentWithForm(
    "BT /F1 12 Tf 40 350 Td (Heading) Tj ET q 1 0 0 1 30 200 cm /Form Do Q",
    "BT /F2 12 Tf 0 145 Td (Heading) Tj 0 -125 Td (Label) Tj 120 0 Td (Hidden) Tj ET",
    grouped,
  );
  try {
    const page = await (await task.promise).getPage(1);
    for (const scale of [1, 2]) {
      const spans = await extractTextSpans(page, scale);
      expect(spans.map(({ text }) => text.trim())).toEqual(["Heading", "Label"]);
      expect(spans[1]!.bounds.x).toBeCloseTo(0.1);
      expect(spans[1]!.bounds.y).toBeCloseTo(0.43, 1);
    }
  } finally {
    await task.destroy();
  }
});
