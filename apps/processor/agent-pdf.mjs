// Match the workbench's PDF.js text upload. No PDF bytes or active content
// cross the chat boundary, and warnings must not be included as document text.
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { buffer } from "node:stream/consumers";

const task = getDocument({
  data: new Uint8Array(await buffer(process.stdin)),
  verbosity: 0,
});
try {
  const pdf = await task.promise;
  let bytes = 0;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const { items } = await page.getTextContent();
    const text = items
      .map((item) =>
        "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "",
      )
      .join("");
    page.cleanup();
    bytes += Buffer.byteLength(text) + 1;
    if (bytes > 256000) throw Error("PDF attachment too large");
    pages.push(text);
  }
  process.stdout.write(pages.join("\n"));
} finally {
  await task.destroy();
}
