// Some embedded PDF fonts report zero metrics. Zero is not a usable ascent.
export function pdfFontAscent(style?: { ascent?: number; descent?: number }) {
  const ascent = style?.ascent,
    descent = style?.descent;
  if (typeof ascent === "number" && Number.isFinite(ascent) && ascent > 0)
    return ascent;
  if (
    typeof descent === "number" &&
    Number.isFinite(descent) &&
    descent < 0 &&
    descent > -1
  )
    return 1 + descent;
  return 0.8;
}

interface PrintedText {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One index per page, in PDF points. Only near-coincident copies are overprint. */
export function createOverprintFilter() {
  const rows = new Map<number, PrintedText[]>();
  return (item: PrintedText) => {
    const row = Math.floor(item.y);
    const vertical = Math.min(1, item.height * 0.1);
    const horizontal = Math.min(vertical, item.width * 0.1);
    for (let nearby = row - 1; nearby <= row + 1; nearby++) {
      if (
        rows.get(nearby)?.some(
          (other) =>
            other.text === item.text &&
            Math.abs(other.x - item.x) <= horizontal &&
            Math.abs(other.y - item.y) <= vertical &&
            Math.abs(other.width - item.width) <= horizontal &&
            Math.abs(other.height - item.height) <= vertical,
        )
      )
        return true;
    }
    const existing = rows.get(row);
    if (existing) existing.push(item);
    else rows.set(row, [item]);
    return false;
  };
}
