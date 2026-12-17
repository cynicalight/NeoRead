import { createOverprintFilter, pdfFontAscent, type PDFTextRun } from "@neoread/core";
import type { PDFPageProxy } from "pdfjs-dist";
import type { TextItem } from "pdfjs-dist/types/src/display/api";

interface TextFont {
  name?: string;
  bold?: boolean;
  black?: boolean;
  cssFontInfo?: { fontWeight?: string };
}

// Include the names used by common embedded PDF fonts when their weight
// flags or CSS metadata are missing.
const boldFont = /bold|demi|black|heavy|(?:^|\+)CMBX\d|NimbusRomNo9L[-_]Medi/i;

export async function pdfTextRuns(page: PDFPageProxy): Promise<PDFTextRun[]> {
  const { items, styles } = await page.getTextContent();
  const text = items.filter(
    (item): item is TextItem => "str" in item && !!item.str.trim(),
  );
  if (!text.length) return [];
  const names = new Set(text.map((item) => item.fontName));
  // PDF.js populates commonObjs as it parses the render instructions. Reuse
  // the fonts if the viewer has already rendered this page.
  if ([...names].some((name) => !page.commonObjs.has(name))) {
    await page.getOperatorList();
    // Embedded fonts can finish binding after the operator list. Reject a
    // stalled read so the page cache can retry instead of storing partial runs.
    const pending = [...names].filter((name) => !page.commonObjs.has(name));
    if (pending.length) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("PDF font loading timed out")),
          2000,
        );
        let remaining = pending.length;
        for (const name of pending) {
          page.commonObjs.get(name, () => {
            if (--remaining === 0) {
              clearTimeout(timer);
              resolve();
            }
          });
        }
      });
    }
  }
  const weights = new Map<string, boolean>();
  for (const name of names) {
    const font: TextFont | undefined = page.commonObjs.get(name);
    weights.set(
      name,
      Boolean(
        font?.bold ||
        font?.black ||
        Number.parseInt(font?.cssFontInfo?.fontWeight ?? "", 10) >= 600 ||
        boldFont.test(font?.name ?? styles[name]?.fontFamily ?? ""),
      ),
    );
  }
  if (![...weights.values()].some(Boolean)) return [];

  const viewport = page.getViewport({ scale: 1 });
  const overprinted = createOverprintFilter();
  return text.flatMap((item) => {
    const [, angle, , , left, baseline] = item.transform;
    if (Math.abs(angle) > 0.01) return [];
    const [originX, originY] = viewport.convertToViewportPoint(left, baseline);
    const height = Math.hypot(item.transform[2], item.transform[3]) * page.userUnit;
    if (
      overprinted({
        text: item.str,
        x: originX,
        y: originY - height * pdfFontAscent(styles[item.fontName]),
        width: Math.abs(item.width),
        height,
      })
    )
      return [];
    const [x, y] = viewport.convertToViewportPoint(
      left + item.width / 2,
      baseline + item.height * 0.3,
    );
    return [
      {
        text: item.str,
        x: x / viewport.width,
        y: y / viewport.height,
        bold: weights.get(item.fontName) ?? false,
      },
    ];
  });
}
