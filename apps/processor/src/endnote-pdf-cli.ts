import { DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { readPDF } from "./read-pdf";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { migratePDFMarks } from "./endnote-pdf";
Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
const { values } = parseArgs({
  options: {
    input: { type: "string" },
    output: { type: "string" },
    report: { type: "string" },
  },
});
if (
  !values.input ||
  !values.output ||
  !values.report ||
  values.input === values.output
)
  throw new Error("Invalid migration paths");
const data = await readPDF(values.input);
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
const result = await migratePDFMarks(getDocument, data);
await writeFile(values.output, result.bytes, { flag: "wx" });
await writeFile(
  values.report,
  JSON.stringify({ marks: result.marks, warnings: result.warnings }),
  { flag: "wx" },
);
