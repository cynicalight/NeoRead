import { orderPageBlocks } from "./reading-order";
export const labels = [
  "abstract",
  "algorithm",
  "aside_text",
  "chart",
  "content",
  "display_formula",
  "doc_title",
  "figure_title",
  "footer",
  "footer_image",
  "footnote",
  "formula_number",
  "header",
  "header_image",
  "image",
  "inline_formula",
  "number",
  "paragraph_title",
  "reference",
  "reference_content",
  "seal",
  "table",
  "text",
  "vertical_text",
  "vision_footnote",
] as const;
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Region {
  label: string;
  confidence: number;
  order: number;
  bounds: Box;
}
export interface TextSpan {
  text: string;
  bounds: Box;
  /** From a math font whose codes were restored to Unicode. */
  math?: true;
}
export const isAsset = (label: string) =>
  [
    "algorithm",
    "chart",
    "image",
    "table",
    "display_formula",
    "inline_formula",
  ].includes(label);
export function intersection(a: Box, b: Box) {
  return (
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  );
}
const minimumConfidence = 0.4;
// Dense plots and image panels can score lower than their captions.
export const defaultPanelConfidence = 0.2;
// A weak title-only box can split the first line from a longer caption.
const captionConfidence = 0.22;
const isPanel = (label: string) => label === "chart" || label === "image";
const captionLabels: Record<string, true> = {
  figure_title: true,
  footnote: true,
  vision_footnote: true,
};
// Journal logos and running heads in the page margins often score low or
// come out as titles or images. In these bands, a weak header/footer box is
// enough, wins over content boxes on the same spot, and text no box claims is
// page decoration.
const marginConfidence = 0.2;
const decorationLabels: Record<string, true> = {
  header: true,
  header_image: true,
  footer: true,
  footer_image: true,
  number: true,
};
function inPageMargin(b: Box) {
  return b.y + b.height <= 0.11 || b.y >= 0.93;
}
function overlapRatio(a: Box, b: Box) {
  const shared = intersection(a, b);
  return shared / (a.width * a.height + b.width * b.height - shared);
}
// Match PaddleX postprocessing: confidence filtering and per-class/cross-class NMS.
export function decodeRegions(
  data: ArrayLike<number>,
  width: number,
  height: number,
  rank: (rows: number[]) => number[],
  panelConfidence = defaultPanelConfidence,
): Region[] {
  const boxes: Region[] = [];
  const rows: number[] = [];
  // V4 emits a class, score and four corners per detection. Region bounds
  // enclose all four corners, including on skewed pages.
  for (let i = 0; i + 9 < data.length; i += 10) {
    const label = labels[Number(data[i])],
      confidence = Number(data[i + 1]);
    if (!label || !Number.isFinite(confidence)) continue;
    let x1 = Infinity,
      y1 = Infinity,
      x2 = -Infinity,
      y2 = -Infinity;
    for (let j = i + 2; j < i + 10; j += 2) {
      const x = Number(data[j]),
        y = Number(data[j + 1]);
      x1 = Math.min(x1, x);
      y1 = Math.min(y1, y);
      x2 = Math.max(x2, x);
      y2 = Math.max(y2, y);
    }
    if (!Number.isFinite(x1 + y1 + x2 + y2)) continue;
    const x = Math.max(0, Math.min(1, x1 / width));
    const y = Math.max(0, Math.min(1, y1 / height));
    const bounds = {
      x,
      y,
      width: Math.max(0, Math.min(1, x2 / width) - x),
      height: Math.max(0, Math.min(1, y2 / height) - y),
    };
    if (bounds.width <= 0 || bounds.height <= 0) continue;
    const threshold = isPanel(label)
      ? panelConfidence
      : captionLabels[label]
        ? captionConfidence
        : decorationLabels[label] && inPageMargin(bounds)
          ? marginConfidence
          : label === "content"
            ? 0.3
            : minimumConfidence;
    if (confidence < threshold) continue;
    rows.push(i / 10);
    boxes.push({ label, confidence, order: 0, bounds });
  }
  // Decode after score filtering but before suppression, as in PaddleX.
  const ranks = rank(rows);
  boxes.forEach((box, i) => {
    box.order = Number(ranks[i]);
  });
  const decorations = boxes.filter(
    (b) => decorationLabels[b.label] && inPageMargin(b.bounds),
  );
  const kept: Region[] = [];
  for (const b of boxes.sort((a, b) => b.confidence - a.confidence)) {
    if (
      (!decorationLabels[b.label] &&
        inPageMargin(b.bounds) &&
        decorations.some((d) => overlapRatio(d.bounds, b.bounds) > 0.8)) ||
      kept.some(
        (a) =>
          overlapRatio(a.bounds, b.bounds) > (a.label === b.label ? 0.6 : 0.98),
      )
    )
      continue;
    kept.push(b);
  }
  return kept.sort((a, b) => a.order - b.order);
}
/**
 * The model boxes a bibliography as a whole and each entry inside it. Maps
 * each outer box's index to its entries' indices.
 */
function bibliographies(regions: Region[]) {
  const nests = new Map<number, number[]>();
  regions.forEach((outer, i) => {
    if (outer.label !== "reference") return;
    const inner = regions.flatMap((r, j) =>
      r.label === "reference_content" &&
      intersection(outer.bounds, r.bounds) >
        r.bounds.width * r.bounds.height * 0.5
        ? [j]
        : [],
    );
    if (inner.length) nests.set(i, inner);
  });
  return nests;
}
// Each span belongs to at most one region. Unmatched spans are retained separately.
function partitionText(regions: Region[], spans: TextSpan[]) {
  const groups: TextSpan[][] = regions.map(() => []);
  const unmatched: TextSpan[] = [];
  const nests = bibliographies(regions);
  for (const span of spans) {
    let best = -1,
      score = 0.2,
      title = -1,
      titleScore = 0.5;
    // Entries claim their lines before the box around them.
    for (const outer of [false, true]) {
      regions.forEach((region, i) => {
        if (nests.has(i) !== outer) return;
        const overlap =
          intersection(region.bounds, span.bounds) /
          (span.bounds.width * span.bounds.height || 1);
        if (overlap > score) {
          score = overlap;
          best = i;
        }
        if (
          overlap > titleScore &&
          (region.label === "paragraph_title" || region.label === "doc_title")
        ) {
          title = i;
          titleScore = overlap;
        }
      });
      if (best >= 0) break;
    }
    // A tall equation detection can engulf a heading and outscore its
    // tight line box for individual small-cap runs. Keep the line together.
    const heading = regions[title]?.bounds;
    const winner = regions[best];
    if (heading && winner?.label === "display_formula") {
      const formula = winner.bounds;
      if (
        formula.height >= 3 * heading.height &&
        intersection(formula, heading) >= 0.8 * heading.width * heading.height
      )
        best = title;
    }
    // A span the entry boxes cut off, such as a final period, joins the entry
    // on its row in the same column; the outer box keeps the lines of entries
    // the model missed.
    const centre = span.bounds.y + span.bounds.height / 2;
    const row = nests.get(best)?.find((j) => {
      const { x, y, width, height } = regions[j].bounds;
      return (
        centre >= y &&
        centre <= y + height &&
        span.bounds.x + span.bounds.width > x &&
        span.bounds.x < x + width * 1.1
      );
    });
    if (row !== undefined) best = row;
    if (best < 0) unmatched.push(span);
    else groups[best].push(span);
  }
  return { groups, unmatched, nests };
}

export function assignText(regions: Region[], spans: TextSpan[]) {
  const { groups, unmatched } = partitionText(regions, spans);
  return {
    texts: groups.map((group, i) =>
      regions[i].label === "algorithm" ? joinLines(group) : joinSpans(group),
    ),
    unmatched: joinSpans(unmatched),
  };
}
// The label an entry opens with: "[12]", "[BS+09]", "(12)", "12." or "12)".
const referenceMarker =
  /^(?:\[([^\]\s]{1,24})\]|\((\d{1,4})\)|(\d{1,4})[.)])(?=\s|$)/u;
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
/**
 * A bibliography region's lines grouped per entry. The layout model usually
 * returns a column of references as one region. Entries are told apart by, in
 * order of preference, their labels, a hanging indent, or the extra space
 * between them. Lines before the first entry continue one from the previous
 * region. A region that shows none of these stays whole.
 */
function referenceEntries(lines: TextSpan[][]): TextSpan[][][] {
  if (lines.length < 2) return [lines];
  const height = median(lines.map((l) => l[0].bounds.height));
  const xs = lines.map((l) => l[0].bounds.x);
  const left = Math.min(...xs);
  const starts =
    labelledStarts(lines, xs, left, height) ??
    hangingStarts(xs, left, height) ??
    spacedStarts(lines, height);
  if (!starts) return [lines];
  const entries: TextSpan[][][] = [];
  lines.forEach((line, i) => {
    if (starts[i] || !entries.length) entries.push([line]);
    else entries.at(-1)!.push(line);
  });
  return entries;
}
/**
 * Lines opening with an entry label left of the wrapped lines' indent.
 * Right-aligned labels, "[9]" above "[10]", still sit left of that indent.
 * Numeric labels must count upwards, so a wrapped line that starts with
 * "117." or "2024." is not mistaken for an entry.
 */
function labelledStarts(
  lines: TextSpan[][],
  xs: number[],
  left: number,
  height: number,
) {
  const labels = lines.map((l) => referenceMarker.exec(spanText(l)));
  const wrapped = xs.filter((_, i) => !labels[i]);
  const indent = wrapped.length ? median(wrapped) : left;
  const hanging = indent - left > height * 0.5;
  const starts = lines.map(() => false);
  let previous: number | undefined;
  labels.forEach((label, i) => {
    if (!label) return;
    if (hanging ? xs[i] > indent - height * 0.3 : xs[i] - left > height * 0.5)
      return;
    const number = Number(label[2] ?? label[3] ?? label[1]);
    if (Number.isInteger(number)) {
      if (
        previous !== undefined &&
        (number <= previous || number > previous + 5)
      )
        return;
      previous = number;
    }
    starts[i] = true;
  });
  const count = starts.filter(Boolean).length;
  return count >= (hanging ? 1 : 2) ? starts : undefined;
}
/** Unlabelled author–year entries whose wrapped lines are indented. */
function hangingStarts(xs: number[], left: number, height: number) {
  const flush = xs.map((x) => x - left <= height * 0.5);
  const indented = flush.filter((f) => !f).length;
  // Most entries wrap, so indented lines are common, not strays.
  return indented * 2 >= xs.length - indented && xs.length - indented >= 2
    ? flush
    : undefined;
}
/** Entries set flush but separated by more space than their own lines. */
function spacedStarts(lines: TextSpan[][], height: number) {
  const gaps = lines
    .slice(1)
    .map((l, i) => l[0].bounds.y - lines[i][0].bounds.y);
  const usual = median(gaps);
  const wide = gaps.map((gap) => gap > usual + height * 0.3);
  const count = wide.filter(Boolean).length;
  return count && count * 2 < gaps.length ? [true, ...wide] : undefined;
}
// A contents page number: arabic, roman ("iv") or prefixed ("A-1", "S2").
const contentsPage = String.raw`(?:\d{1,4}|[A-Z]{1,2}[-.]?\d{1,4}|(?=[ivxlc])(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3}))`;
// A dot or dash leader followed by the page number, at the end of the line.
const contentsLeader = new RegExp(
  String.raw`(?:(?:[.·•∙‧．_\-–]\s*){3,}|(?:[…⋯‥]\s*)+)${contentsPage}$`,
  "iu",
);
const contentsPageOnly = new RegExp(`^${contentsPage}$`, "iu");
// An arabic page number closing a line OCR read as one span.
const trailingPage = /(?:^|[\s\p{Script=Han}])\d{1,4}$/u;
const han = /\p{Script=Han}/u;
/** An entry's line texts: Chinese runs on across a line break. */
function joinEntryLines(texts: string[]) {
  return texts.reduce(
    (out, text) =>
      !out || !text
        ? out + text
        : out +
          (han.test(out.slice(-1)) && han.test(text.charAt(0)) ? "" : " ") +
          text,
    "",
  );
}
/**
 * A contents region's lines grouped per entry. An entry ends on a line with a
 * leader and page number, or a page number set apart by a wide gap or, when
 * most lines reaching the right edge end in one, by the right edge. Earlier
 * lines join it only when they run across the column, so an unnumbered group
 * title ("Part I", "List of Figures") stays a block of its own; so does a
 * full-width title set larger or apart from the entries. A region with no
 * such ending keeps one block per line.
 */
function contentsEntries(
  lines: TextSpan[][],
  ocr?: ReadonlySet<TextSpan>,
): TextSpan[][][] {
  const spans = lines.flat();
  const height = median(spans.map((s) => s.bounds.height));
  const right = (s: TextSpan) => s.bounds.x + s.bounds.width;
  const lineRight = (line: TextSpan[]) => Math.max(...line.map(right));
  const edge = Math.max(...spans.map(right));
  const aligned = lines.filter((l) => lineRight(l) >= edge - height);
  const numbered =
    aligned.filter((l) => trailingPage.test(spanText(l))).length * 2 >=
    aligned.length;
  const ends = lines.map((line) => {
    const text = spanText(line);
    if (contentsLeader.test(text)) return true;
    if (line.length === 1)
      return (
        numbered && lineRight(line) >= edge - height && trailingPage.test(text)
      );
    const sorted = [...line].sort((a, b) => a.bounds.x - b.bounds.x);
    const last = sorted.pop();
    return (
      last !== undefined &&
      contentsPageOnly.test(last.text.trim()) &&
      last.bounds.x - Math.max(...sorted.map(right)) > height * 2
    );
  });
  if (!ends.some(Boolean)) return lines.map((line) => [line]);
  const left = Math.min(...spans.map((s) => s.bounds.x));
  const width = edge - left;
  const top = (i: number) => lines[i]?.[0]?.bounds.y;
  const gap = (i: number) => {
    const a = top(i - 1),
      b = top(i);
    return a === undefined || b === undefined ? 0 : b - a;
  };
  // The usual space above an entry, measured where the previous one ended.
  const entryGaps = lines.flatMap((_, i) =>
    i > 0 && ends[i - 1] ? [gap(i)] : [],
  );
  const entryGap = entryGaps.length ? median(entryGaps) : Infinity;
  // A wrapped line starts near the column's left and runs across it; a
  // centred title does not. A full-width title is set larger than the entry
  // below it (font sizes from OCR boxes are too rough to compare) or apart
  // from it; a wrapped line and its continuation share both.
  const size = (line: TextSpan[] | undefined) =>
    line && !line.some((s) => ocr?.has(s))
      ? Math.max(...line.map((s) => s.bounds.height))
      : undefined;
  const wraps = (line: TextSpan[], i: number) => {
    const own = size(line),
      next = size(lines[i + 1]);
    return (
      Math.min(...line.map((s) => s.bounds.x)) - left < width * 0.25 &&
      lineRight(line) - left >= width * 0.6 &&
      !(own !== undefined && next !== undefined && own > next * 1.15) &&
      gap(i + 1) <= entryGap + height * 0.3
    );
  };
  const entries: TextSpan[][][] = [];
  let pending: TextSpan[][] = [];
  lines.forEach((line, i) => {
    if (ends[i]) {
      entries.push([...pending, line]);
      pending = [];
    } else if (wraps(line, i)) pending.push(line);
    else {
      entries.push(...pending.map((l) => [l]), [line]);
      pending = [];
    }
  });
  entries.push(...pending.map((l) => [l]));
  return entries;
}
/**
 * The height of body text: the median over the width spans cover, not over
 * spans. PDF.js returns prose in long runs but an inline formula's scripts
 * glyph by glyph, so in a formula-dense line most spans can be scripts. A
 * median over spans then takes the script height as body and the scripts lose
 * their place. Script glyphs are also narrower than body glyphs.
 */
function bodyHeight(spans: TextSpan[]) {
  const sized = spans
    .map((s) => ({
      height: s.bounds.height,
      width: Math.max(s.bounds.width, 1e-6),
    }))
    .sort((a, b) => a.height - b.height);
  const total = sized.reduce((sum, s) => sum + s.width, 0);
  let seen = 0;
  for (const s of sized) {
    seen += s.width;
    if (seen * 2 > total) return s.height;
  }
  return 0;
}
const sameLine = (a: TextSpan, b: TextSpan) =>
  Math.abs(a.bounds.y - b.bounds.y) <
  Math.min(a.bounds.height, b.bounds.height) * 0.45;
/**
 * Spans grouped into lines in reading order. Body-sized spans form the lines;
 * a smaller span (a subscript or superscript) joins the line its centre falls
 * in, so it stays after the character it belongs to instead of moving to the
 * end of the line.
 */
function readingLines(spans: TextSpan[]): TextSpan[][] {
  const body = bodyHeight(spans);
  const small = (s: TextSpan) => s.bounds.height < body * 0.85;
  // PDF content streams can list columns out of order. Sort only inside one
  // detected region.
  const lines: TextSpan[][] = [];
  // A radical's glyph can sit above the baseline of its operand, overlapping
  // the preceding line. Place it after the ordinary lines have been formed.
  const radical = (s: TextSpan) => s.text.trim() === "√";
  for (const span of [...spans]
    .filter((s) => !small(s) && !radical(s))
    .sort((a, b) => a.bounds.y - b.bounds.y)) {
    const line = lines.find((l) => sameLine(l[0], span));
    if (line) line.push(span);
    else lines.push([span]);
  }
  for (const span of spans.filter(radical)) {
    const right = span.bounds.x + span.bounds.width;
    const candidates = lines
      .flatMap((line) =>
        line.flatMap((other) => {
          const gap = other.bounds.x - right;
          const overlap =
            Math.min(
              span.bounds.y + span.bounds.height,
              other.bounds.y + other.bounds.height,
            ) - Math.max(span.bounds.y, other.bounds.y);
          return gap >= -span.bounds.width * 0.25 &&
            gap <= span.bounds.width &&
            overlap >= Math.min(span.bounds.height, other.bounds.height) * 0.1
            ? [{ line, gap: Math.abs(gap) }]
            : [];
        }),
      )
      .sort((a, b) => a.gap - b.gap);
    const line = candidates[0]?.line ?? lines.find((l) => sameLine(l[0], span));
    if (line) line.push(span);
    else lines.push([span]);
  }
  for (const span of spans.filter((s) => small(s) && !radical(s))) {
    const centre = span.bounds.y + span.bounds.height / 2;
    const line = lines.find(
      (l) =>
        centre >= l[0].bounds.y && centre <= l[0].bounds.y + l[0].bounds.height,
    );
    if (line) line.push(span);
    else lines.push([span]);
  }
  return lines
    .sort((a, b) => a[0].bounds.y - b[0].bounds.y)
    .map((line) =>
      splitEnclosing(line).sort((a, b) => a.bounds.x - b.bounds.x),
    );
}
// A math-font item can hold both brackets of a group, "( )", while other
// items draw the content between them. The opening token keeps its place and
// the remaining tokens follow the enclosed content.
function splitEnclosing(line: TextSpan[]) {
  return line.flatMap((span): TextSpan[] => {
    const tokens = span.math ? span.text.trim().split(/\s+/) : [];
    if (tokens.length < 2) return [span];
    const { x, width } = span.bounds;
    const inside = line.filter(
      (other) =>
        other !== span && other.bounds.x > x && other.bounds.x < x + width,
    );
    if (!inside.length) return [span];
    const end = Math.max(...inside.map((o) => o.bounds.x + o.bounds.width));
    const unit = width / span.text.length;
    return tokens.map((text, i) => ({
      text,
      math: true,
      bounds: {
        ...span.bounds,
        // Later tokens keep their order at the content's end.
        x: i ? end + i * 1e-6 : x,
        width: unit * text.length,
      },
    }));
  });
}
/**
 * Text for the translation model. Smaller spans above or below their line's
 * centre are written as ^{…} and _{…} after the text they follow, so inline
 * formulas reach the model with their scripts. Block text keeps the plain
 * form that the PDF text layer matches.
 */
function scriptText(lines: TextSpan[][]) {
  const body = bodyHeight(lines.flat());
  const small = (s: TextSpan) => s.bounds.height < body * 0.85;
  const centre = (s: TextSpan) => s.bounds.y + s.bounds.height / 2;
  return lines
    .map((line) => {
      const base = line
        .filter((s) => !small(s))
        .map(centre)
        .sort((a, b) => a - b);
      if (!base.length) return spanText(line);
      const middle = base[Math.floor(base.length / 2)];
      let out = "";
      let sup = "",
        sub = "";
      for (const span of line) {
        let text = span.text.replace(/\s+/g, " ").trim();
        if (!text) continue;
        const offset = centre(span) - middle;
        if (small(span) && Math.abs(offset) > body * 0.1) {
          // PDF.js can merge a script with the prose after it: "4 both", "5;".
          const [, script, after] = /^(.+?)([.,;:]?(?: \p{L}.*)?)$/u.exec(
            text,
          )!;
          if (offset < 0) sup += script;
          else sub += script;
          if (!after) continue;
          text = after;
        }
        if (sup) out += `^{${sup}}`;
        if (sub) out += `_{${sub}}`;
        sup = sub = "";
        out += " " + text;
      }
      if (sup) out += `^{${sup}}`;
      if (sub) out += `_{${sub}}`;
      return out;
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
function joinSpans(spans: TextSpan[]) {
  return spanText(readingLines(spans).flat());
}
function spanText(spans: TextSpan[]) {
  return spans
    .map((s) => s.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
function joinLines(spans: TextSpan[], lines?: TextSpan[][]) {
  if (!spans.length) return "";
  lines ??= readingLines(spans);
  // Horizontal gaps become spaces at the region's median character width.
  const widths = spans
    .map((s) => s.bounds.width / Math.max(1, s.text.trim().length))
    .sort((a, b) => a - b);
  const char = widths[Math.floor(widths.length / 2)] || 1;
  const spaces = (gap: number, least: number) =>
    " ".repeat(
      gap <= char * 0.15
        ? 0
        : Math.min(40, Math.max(least, Math.round(gap / char))),
    );
  const left = Math.min(...spans.map((s) => s.bounds.x));
  return lines
    .map((line) => {
      let text = spaces(line[0].bounds.x - left, 0),
        end = line[0].bounds.x;
      line.forEach((span, i) => {
        if (i) text += spaces(span.bounds.x - end, 1);
        text += span.text.replace(/\s+/g, " ").trim();
        end = Math.max(end, span.bounds.x + span.bounds.width);
      });
      return text.trimEnd();
    })
    .join("\n");
}

export interface ReadingRegion extends Region {
  text: string;
  ocrLines?: TextSpan[];
  members?: number[];
  caption?: string;
  /** Block text with scripts marked for the translation model, if different. */
  mathText?: string;
}

function retainOcrLines(
  block: ReadingRegion,
  ordered: TextSpan[],
  ocr: ReadonlySet<TextSpan>,
) {
  for (const span of ordered) {
    if (ocr.has(span)) (block.ocrLines ??= []).push(span);
  }
}
const mainCaption =
  /^(?:(?:[Ff]ig(?:ure|\.)?|[Tt]able|FIG(?:URE|\.)?|TABLE)\s*(?:\d+|[IVXLCDM]+)|[图表]\s*\d+)(?:[\s:.：]|$)/;
const bareCaption =
  /^(?:(?:[Ff]ig(?:ure|\.)?|[Tt]able|FIG(?:URE|\.)?|TABLE)\s*(?:\d+|[IVXLCDM]+)|[图表]\s*\d+)[.:：]?\s*$/;
const tableCaption = /^(?:table|表)/i;
const legendLine = /^\([A-Za-z]\)/;
const horizontalOverlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}
// Separated by at most a small gap, side by side or stacked.
function adjacent(a: Box, b: Box) {
  const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width),
    gapY = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
  return (gapX < 0 && gapY <= 0.04) || (gapY < 0 && gapX <= 0.04);
}
function gapBetween(a: Box, b: Box): Box {
  const span = (a0: number, a1: number, b0: number, b1: number) =>
    Math.max(a0, b0) > Math.min(a1, b1)
      ? [Math.min(a1, b1), Math.max(a0, b0)]
      : [Math.max(a0, b0), Math.min(a1, b1)];
  const [x0, x1] = span(a.x, a.x + a.width, b.x, b.x + b.width),
    [y0, y1] = span(a.y, a.y + a.height, b.y, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// Equation numbers are often missed by the layout model or extracted as garbled
// text. A short block that ends a formula's row, or sits alone on the line
// below at the right, joins the formula so its crop carries the number to the
// converter and the garbled text is not translated. Geometry only: no column
// detection and no reliance on the extracted characters.
const pageDecoration = [
  "header",
  "header_image",
  "footer",
  "footer_image",
  "number",
  "footnote",
  "vision_footnote",
  "aside_text",
  "seal",
];
interface NumberCandidate {
  label: string;
  bounds: Box;
  text: string;
}
const rowOverlap = (a: Box, b: Box) =>
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) >=
  Math.min(a.height, b.height) * 0.5;
function attachFormulaNumbers<T extends ReadingRegion>(
  regions: T[],
  spans: TextSpan[],
): T[] {
  const formulas = regions.filter((r) => r.label === "display_formula");
  if (!formulas.length) return regions;
  // Text past the page edge is often an invisible copy of the page's text;
  // it is no equation number and would stretch the crop off the page.
  const loose: NumberCandidate[] = readingLines(
    partitionText(regions, spans).unmatched.filter(
      ({ bounds: b }) =>
        b.x >= 0 && b.y >= 0 && b.x + b.width <= 1 && b.y + b.height <= 1,
    ),
  ).map((line) => ({
    label: "text",
    bounds: union(line.map((s) => s.bounds)),
    text: spanText(line),
  }));
  const items: NumberCandidate[] = [
    ...regions.filter((r) => !pageDecoration.includes(r.label)),
    ...loose,
  ];
  // Paragraph lines start at the column edge; numbers are right-aligned.
  const paragraphEdges = items
    .filter((r) => r.label === "text" && r.text.length > 10)
    .map((r) => r.bounds.x);
  const numberLike = (c: NumberCandidate) => {
    if (c.label !== "text" && c.label !== "formula_number") return false;
    const compact = c.text.replace(/\s+/g, "");
    if (compact.length > 10 || (!compact && c.label !== "formula_number"))
      return false;
    return (
      c.bounds.width <= c.bounds.height * 5 &&
      !paragraphEdges.some((x) => Math.abs(x - c.bounds.x) < 0.005)
    );
  };
  const claimed = new Map<NumberCandidate, T>();
  // Same row first, so a number beside one line of a split formula is not
  // taken by the line above it: the nearest block to its left must be a formula.
  for (const c of items.filter(numberLike)) {
    const b = c.bounds;
    const inside = formulas.find(
      (f) => intersection(f.bounds, b) >= b.width * b.height * 0.5,
    );
    if (inside) {
      claimed.set(c, inside);
      continue;
    }
    const left = items
      .filter(
        (r) =>
          r !== c &&
          r.bounds.x + r.bounds.width <= b.x + 0.005 &&
          rowOverlap(r.bounds, b),
      )
      .sort(
        (a, z) => z.bounds.x + z.bounds.width - (a.bounds.x + a.bounds.width),
      )[0];
    if (left?.label !== "display_formula") continue;
    // Text split off the same matrix row is part of the sentence.
    if ("order" in c && "order" in left && c.order === left.order) continue;
    // A formula just above the number and wholly right of the left formula
    // puts that formula in the other column: the number wrapped instead.
    const leftEdge = left.bounds.x + left.bounds.width;
    if (
      formulas.some(
        (f) =>
          f.bounds.x >= leftEdge - 0.005 &&
          f.bounds.x < b.x + b.width &&
          f.bounds.y < b.y &&
          b.y - f.bounds.y - f.bounds.height < b.height,
      )
    )
      continue;
    claimed.set(c, left as T);
  }
  const heights = spans.map((s) => s.bounds.height).sort((a, b) => a - b);
  const line = heights[Math.floor(heights.length / 2)] ?? 0;
  // Every formula looks below as well: a short condition such as (i = 1, 2)
  // on its row must not stop it finding a number wrapped onto the next line.
  for (const f of formulas) {
    const fb = f.bounds,
      bottom = fb.y + fb.height,
      centre = fb.x + fb.width / 2;
    const below = items.filter(
      (c) =>
        c !== f &&
        !claimed.has(c) &&
        c.bounds.y >= bottom - line * 0.3 &&
        c.bounds.y <= bottom + line * 1.5,
    );
    // Another formula or prose directly below: the number is not wrapped.
    if (
      below.some(
        (c) =>
          !numberLike(c) &&
          Math.min(c.bounds.x + c.bounds.width, fb.x + fb.width) >
            Math.max(c.bounds.x, fb.x),
      )
    )
      continue;
    const number = below
      .filter(
        (c) =>
          numberLike(c) &&
          c.bounds.x + c.bounds.width / 2 > centre &&
          // Blocks left of a right-column number may be the other column.
          !items.some(
            (r) =>
              r !== c &&
              r !== f &&
              r.bounds.x + r.bounds.width > fb.x &&
              r.bounds.x + r.bounds.width <= c.bounds.x + 0.005 &&
              rowOverlap(r.bounds, c.bounds),
          ),
      )
      .sort((a, b) => a.bounds.y - b.bounds.y)[0];
    if (number) claimed.set(number, f);
  }
  if (!claimed.size) return regions;
  const grown = new Map<T, Box[]>();
  for (const [number, f] of claimed)
    grown.set(f, [...(grown.get(f) ?? [f.bounds]), number.bounds]);
  return regions
    .filter((r) => !claimed.has(r))
    .map((r) => {
      const boxes = grown.get(r);
      return boxes ? { ...r, bounds: union(boxes) } : r;
    });
}
// Block bounds stay on the page: span boxes may run past its edge. A block
// wholly outside it shows nothing on the page and is not kept.
function clampToPage(blocks: ReadingRegion[]) {
  const kept: ReadingRegion[] = [];
  for (const b of blocks) {
    const { x, y, width, height } = b.bounds;
    if (x >= 0 && y >= 0 && x + width <= 1 && y + height <= 1) {
      kept.push(b);
      continue;
    }
    const left = Math.max(0, x),
      top = Math.max(0, y);
    const clipped = {
      x: left,
      y: top,
      width: Math.min(1, x + width) - left,
      height: Math.min(1, y + height) - top,
    };
    if (clipped.width > 0 && clipped.height > 0)
      kept.push({ ...b, bounds: clipped });
  }
  return kept;
}
// Panels smaller than this share of the page are icons or checkboxes.
const minimumPanelArea = 0.005;
// Prose, numbered captions and other content blocks separate figures; panel
// letters (unnumbered figure_title), labels inside a figure (vision_footnote)
// and page furniture do not.
const figureSeparators: Record<string, true> = {
  abstract: true,
  algorithm: true,
  content: true,
  display_formula: true,
  doc_title: true,
  footnote: true,
  paragraph_title: true,
  reference: true,
  reference_content: true,
  text: true,
};
/**
 * Merges the blocks of one figure. A figure boxed as a whole replaces the
 * blocks inside it; then any two chart/image/table blocks on the page join
 * when the box around both holds no separator, repeating until nothing more
 * does. Tables join only a group that holds a chart or image, so two tables
 * stay apart, and side-by-side figures above their own numbered captions
 * stay apart.
 */
function mergeFigurePanels(regions: Region[], captions: Box[]) {
  const area = (b: Box) => b.width * b.height;
  const joinable = regions.filter(
    (r) =>
      (isPanel(r.label) || r.label === "table") &&
      area(r.bounds) >= minimumPanelArea,
  );
  let figures: (Region & { members: number[] })[] = joinable
    .filter(
      (b) =>
        !joinable.some(
          (a) =>
            a !== b &&
            area(a.bounds) > area(b.bounds) &&
            intersection(a.bounds, b.bounds) > 0.8 * area(b.bounds),
        ),
    )
    .map((r) => ({ ...r, members: [r.order] }));
  const separators = regions.filter(
    (r) =>
      figureSeparators[r.label] ||
      (r.label === "figure_title" && captions.includes(r.bounds)),
  );
  const captionBelow = (b: Box) =>
    captions.find((c) => {
      const gap = c.y - b.y - b.height;
      const center = c.x + c.width / 2;
      return (
        gap >= -0.01 && gap <= 0.12 && center >= b.x && center <= b.x + b.width
      );
    });
  const joins = (a: Region, b: Region) => {
    if (a.label === "table" && b.label === "table") return false;
    const below = captionBelow(a.bounds);
    if (below && captionBelow(b.bounds) && captionBelow(b.bounds) !== below)
      return false;
    const box = union([a.bounds, b.bounds]);
    // Edges of neighbouring text boxes may touch the figure's box.
    return !separators.some(
      (r) => intersection(r.bounds, box) > 0.1 * area(r.bounds),
    );
  };
  for (let joined = true; joined;) {
    joined = false;
    search: for (const a of figures)
      for (const b of figures) {
        if (a === b || !joins(a, b)) continue;
        const first = a.order <= b.order ? a : b;
        figures = [
          ...figures.filter((r) => r !== a && r !== b),
          {
            ...first,
            // A group with a chart or image is a figure, not a table.
            label: a.label === "table" ? b.label : a.label,
            bounds: union([a.bounds, b.bounds]),
            confidence: Math.min(a.confidence, b.confidence),
            members: [...a.members, ...b.members].sort((x, y) => x - y),
          },
        ];
        joined = true;
        break search;
      }
  }
  return [
    ...regions.filter((r) => !isPanel(r.label) && !joinable.includes(r)),
    ...figures.map(({ members, ...r }) =>
      members.length > 1 ? { ...r, members } : r,
    ),
  ].sort((a, b) => a.order - b.order);
}
// A whole-figure box can extend a line into the caption below it. Trim
// only a shallow overlap with a separate text block continuing past the edge.
function trimFigureEdge(figure: Region, regions: Region[]) {
  if (!isPanel(figure.label)) return figure;
  const b = figure.bounds,
    bottom = b.y + b.height;
  let edge = bottom;
  for (const r of regions) {
    if (r.label !== "text" && !captionLabels[r.label]) continue;
    const t = r.bounds,
      overlap = bottom - t.y;
    if (
      overlap <= 0 ||
      overlap > Math.min(0.02, b.height * 0.1, t.height * 0.5)
    )
      continue;
    if (
      Math.min(b.x + b.width, t.x + t.width) - Math.max(b.x, t.x) >=
      Math.min(b.width, t.width) * 0.8
    )
      edge = Math.min(edge, t.y);
  }
  return edge === bottom
    ? figure
    : { ...figure, bounds: { ...b, height: edge - b.y } };
}

// V4 sometimes predicts a weak table around a questionnaire, as well as
// the individual field labels and prose answers. Keep the answer rows with
// their labels, including labels that have no box of their own.
function recoverFormRows(regions: Region[]) {
  for (const table of regions) {
    if (table.label !== "table" || table.confidence >= 0.5) continue;
    const b = table.bounds;
    const inside = regions.filter(
      (r) =>
        r !== table &&
        intersection(b, r.bounds) >= 0.9 * r.bounds.width * r.bounds.height,
    );
    if (inside.some((r) => r.label !== "text" && r.label !== "paragraph_title"))
      continue;
    const answers = inside.filter(
      (r) => r.label === "text" && r.bounds.width >= 0.7 * b.width,
    );
    if (answers.length < 3) continue;
    const labels = inside.filter(
      (r) =>
        r.bounds.width < 0.25 * b.width &&
        answers.some(
          (a) =>
            a.bounds.x >= r.bounds.x + r.bounds.width &&
            rowOverlap(a.bounds, r.bounds),
        ),
    );
    if (
      labels.length < 2 ||
      answers.some((a, i) =>
        answers
          .slice(i + 1)
          .some((other) => rowOverlap(a.bounds, other.bounds)),
      )
    )
      continue;
    regions = regions
      .filter((r) => r !== table && !labels.includes(r))
      .map((r) =>
        answers.includes(r)
          ? {
              ...r,
              bounds: union([
                r.bounds,
                { ...b, y: r.bounds.y, height: r.bounds.height },
                ...labels
                  .filter((l) => rowOverlap(l.bounds, r.bounds))
                  .map((l) => l.bounds),
              ]),
            }
          : r,
      );
  }
  return regions;
}

// A matrix assembled from bracket pieces cannot be read as a line of text.
// Only promote an inline detection spanning the height of its text row and
// backed by both tall brackets. Leave prose on either side translatable.
function splitMatrix(
  row: Region,
  inline: Region[],
  spans: TextSpan[],
): Region[] {
  if (row.label !== "text") return [row];
  const b = row.bounds;
  for (const formula of inline) {
    const f = formula.bounds;
    if (
      f.height < 0.7 * b.height ||
      intersection(b, f) < 0.85 * f.width * f.height
    )
      continue;
    const brackets = spans.filter(
      (s) => /[⎡⎣⎤⎦]/u.test(s.text) && intersection(f, s.bounds) > 0,
    );
    if (
      !brackets.length ||
      !["⎡", "⎣", "⎤", "⎦"].every((mark) =>
        brackets.some((s) => s.text.includes(mark)),
      )
    )
      continue;
    const bounds = union([f, ...brackets.map((s) => s.bounds)]);
    const end = bounds.x + bounds.width;
    const result: Region[] = [];
    const prose = (x: number, width: number) => {
      if (width <= 0) return;
      const side = { ...b, x, width };
      if (
        spans.some(
          (s) =>
            intersection(side, s.bounds) >
            0.5 * s.bounds.width * s.bounds.height,
        )
      )
        result.push({ ...row, bounds: side });
    };
    prose(b.x, bounds.x - b.x);
    result.push({ ...row, label: "display_formula", bounds });
    prose(end, b.x + b.width - end);
    return result;
  }
  return [row];
}

// Inline symbols remain in their paragraph. Blocks of one figure merge when
// no text lies between them; a nearby numbered caption then attaches its text.
export function readingRegions(
  raw: Region[],
  spans: TextSpan[],
  ocr?: ReadonlySet<TextSpan>,
) {
  const inline = raw.filter((r) => r.label === "inline_formula");
  const kept = recoverFormRows(
    raw
      .filter((r) => r.label !== "inline_formula")
      .flatMap((r) => splitMatrix(r, inline, spans)),
  );
  const { texts } = assignText(kept, spans);
  // A numbered caption absorbs the legend lines right below it, whether the
  // model calls them titles, footnotes or figure labels. Captions often come
  // out as footnotes; they become figure titles here.
  const absorbed = new Set<Region>();
  const droppedBare = new Set<Region>();
  const captionBoxes = new Map<Region, Box>();
  kept.forEach((caption, i) => {
    const captionText = texts[i] ?? "";
    if (
      (caption.label !== "figure_title" && caption.label !== "footnote") ||
      !mainCaption.test(captionText)
    )
      return;
    let box = caption.bounds;
    // Two-line centered captions (e.g. IEEE "Table I" above its title line)
    // arrive as a bare label followed by an unnumbered figure_title. Merge the
    // title line; drop a truly bare label that has no description below it.
    if (bareCaption.test(captionText)) {
      const titleLine = kept
        .map((r, j) => ({ r, text: texts[j] ?? "" }))
        .filter(({ r, text }) => {
          if (
            r === caption ||
            absorbed.has(r) ||
            r.label !== "figure_title" ||
            !text ||
            mainCaption.test(text)
          )
            return false;
          const gap = r.bounds.y - (box.y + box.height);
          return (
            gap >= -0.005 &&
            gap <= 0.015 &&
            horizontalOverlap(r.bounds, box) >=
              0.5 * Math.min(r.bounds.width, box.width)
          );
        })
        .sort((a, b) => a.r.bounds.y - b.r.bounds.y)[0];
      if (!titleLine) {
        droppedBare.add(caption);
        return;
      }
      box = union([box, titleLine.r.bounds]);
      absorbed.add(titleLine.r);
    }
    for (let grown = true; grown;) {
      grown = false;
      kept.forEach((r, j) => {
        const b = r.bounds;
        if (
          r === caption ||
          absorbed.has(r) ||
          !captionLabels[r.label] ||
          mainCaption.test(texts[j] ?? "") ||
          // Panel letters under a caption belong to the next figure.
          (r.label !== "footnote" && !legendLine.test(texts[j] ?? "")) ||
          b.y < box.y ||
          b.y > box.y + box.height + 0.015 ||
          horizontalOverlap(b, box) < 0.5 * b.width
        )
          return;
        box = union([box, b]);
        absorbed.add(r);
        grown = true;
      });
    }
    captionBoxes.set(caption, box);
  });
  const regions: (Region & { members?: number[] })[] = mergeFigurePanels(
    kept.flatMap((r): Region[] => {
      if (absorbed.has(r) || droppedBare.has(r)) return [];
      const box = captionBoxes.get(r);
      if (box) return [{ ...r, label: "figure_title", bounds: box }];
      // Weak caption boxes outside a numbered caption are panel letters or noise.
      return captionLabels[r.label] && r.confidence < minimumConfidence
        ? []
        : [r];
    }),
    [...captionBoxes.values()],
  );
  regions.forEach((region, i) => {
    regions[i] = trimFigureEdge(region, regions);
  });
  const assigned = assignText(regions, spans);
  const entries: ReadingRegion[] = regions.map((r, i) => ({
    ...r,
    text: assigned.texts[i],
  }));
  const captions = entries.filter(
    (r) => r.label === "figure_title" && mainCaption.test(r.text),
  );
  // Two-column captions continue in an unnumbered title on the same row in
  // another column, never in a subfigure label sitting above the caption.
  const continuations = new Map(
    captions.map((c) => [
      c,
      entries.filter(
        (r) =>
          r.label === "figure_title" &&
          !mainCaption.test(r.text) &&
          r.bounds.y >= c.bounds.y - 0.005 &&
          r.bounds.y <= c.bounds.y + 0.015 &&
          horizontalOverlap(r.bounds, c.bounds) <= 0.01,
      ),
    ]),
  );
  const extent = new Map(
    captions.map((c) => [
      c,
      union([c.bounds, ...continuations.get(c)!.map((r) => r.bounds)]),
    ]),
  );
  const tolerance = (c: ReadingRegion) => Math.min(0.12, c.bounds.width / 4);
  // Prose or another numbered caption separates figures.
  const separators = entries.filter(
    (r) =>
      r.label === "text" ||
      r.label === "paragraph_title" ||
      mainCaption.test(r.text),
  );
  const owner = new Map<ReadingRegion, ReadingRegion>();
  for (const asset of entries.filter((r) =>
    ["chart", "image", "table"].includes(r.label),
  )) {
    const b = asset.bounds;
    const eligible = captions
      .filter((c) => {
        if ((asset.label === "table") !== tableCaption.test(c.text))
          return false;
        const cb = c.bounds;
        const gap =
          asset.label === "table"
            ? Math.min(
                Math.abs(cb.y - b.y - b.height),
                Math.abs(b.y - cb.y - cb.height),
              )
            : cb.y - b.y - b.height;
        const center = b.x + b.width / 2,
          x = asset.label === "table" ? cb : extent.get(c)!;
        if (
          gap < -0.01 ||
          gap > 0.12 ||
          center < x.x - tolerance(c) ||
          center > x.x + x.width + tolerance(c)
        )
          return false;
        // Do not combine across intervening prose or another numbered caption.
        return !separators.some(
          (r) =>
            r !== asset &&
            r !== c &&
            r.bounds.y > b.y + b.height &&
            r.bounds.y + r.bounds.height < cb.y &&
            center >= r.bounds.x &&
            center <= r.bounds.x + r.bounds.width,
        );
      })
      .sort(
        (a, z) =>
          Math.abs(a.bounds.y - b.y - b.height) -
          Math.abs(z.bounds.y - b.y - b.height),
      );
    const caption = eligible[0];
    if (caption) owner.set(asset, caption);
  }
  const panels = entries.filter((r) => isPanel(r.label));
  for (let changed = true; changed;) {
    changed = false;
    for (const asset of panels) {
      if (owner.has(asset)) continue;
      const b = asset.bounds,
        center = b.x + b.width / 2;
      const candidates = new Set(
        [...owner]
          .filter(([member, c]) => {
            const x = extent.get(c)!;
            return (
              isPanel(member.label) &&
              b.y + b.height <= c.bounds.y + 0.01 &&
              center >= x.x - tolerance(c) &&
              center <= x.x + x.width + tolerance(c) &&
              adjacent(b, member.bounds) &&
              !separators.some(
                (r) => intersection(r.bounds, gapBetween(b, member.bounds)) > 0,
              )
            );
          })
          .map(([, c]) => c),
      );
      if (candidates.size !== 1) continue;
      owner.set(asset, [...candidates][0]);
      changed = true;
    }
  }
  const groups = new Map<ReadingRegion, ReadingRegion[]>();
  for (const [asset, caption] of [...owner].sort(
    ([a], [b]) => a.order - b.order,
  ))
    groups.set(caption, [...(groups.get(caption) ?? []), asset]);
  const consumed = new Set<ReadingRegion>();
  const merged: (ReadingRegion & { members: number[] })[] = [];
  const allContinuations = new Set([...continuations.values()].flat());
  const isSubfigureLabel = (
    r: ReadingRegion,
    figureBounds: Box,
    captionBounds?: Box,
  ) => {
    if (
      consumed.has(r) ||
      r.label !== "figure_title" ||
      mainCaption.test(r.text) ||
      allContinuations.has(r)
    )
      return false;
    const area = r.bounds.width * r.bounds.height;
    if (area <= 0) return false;
    // Between the figure and its same-page caption.
    if (
      captionBounds &&
      intersection(r.bounds, captionBounds) / area > 0.8
    )
      return true;
    // Inside or straddling an edge of the figure (works without a same-page caption).
    if (intersection(r.bounds, figureBounds) / area >= 0.3) return true;
    // Narrow single-line sub-label sitting directly above the figure (e.g. "(a)", "(b)").
    const gapAbove = figureBounds.y - (r.bounds.y + r.bounds.height);
    return (
      gapAbove >= -0.005 &&
      gapAbove <= 0.015 &&
      r.bounds.x >= figureBounds.x - 0.02 &&
      r.bounds.x + r.bounds.width <=
        figureBounds.x + figureBounds.width + 0.02 &&
      r.bounds.height <= 0.025 &&
      r.bounds.width < figureBounds.width * 0.5
    );
  };
  for (const [caption, assets] of groups) {
    const figureBounds = union(assets.map((a) => a.bounds));
    const captionBounds = union([caption.bounds, figureBounds]);
    // Subfigure labels belong to chart/image figures, not tables (a table box
    // can accidentally enclose a multi-line table caption continuation).
    const parts = assets.some((a) => isPanel(a.label))
      ? entries.filter((r) => isSubfigureLabel(r, figureBounds, captionBounds))
      : [];
    const members = [...assets, ...parts];
    const bounds = union(members.map((r) => r.bounds));
    members.forEach((r) => consumed.add(r));
    merged.push({
      ...assets[0],
      bounds,
      order: Math.min(...members.map((r) => r.order)),
      confidence: Math.min(...members.map((r) => r.confidence)),
      members: members.flatMap((r) => r.members ?? [r.order]),
    });
  }
  // Captionless figures (e.g. full-page figures with "legend on next page")
  // still absorb panel letters and edge subfigure labels.
  for (const asset of panels) {
    if (consumed.has(asset)) continue;
    const parts = entries.filter((r) => isSubfigureLabel(r, asset.bounds));
    if (!parts.length) continue;
    const members = [asset, ...parts];
    members.forEach((r) => consumed.add(r));
    merged.push({
      ...asset,
      bounds: union(members.map((r) => r.bounds)),
      order: Math.min(...members.map((r) => r.order)),
      confidence: Math.min(...members.map((r) => r.confidence)),
      members: members.flatMap((r) => r.members ?? [r.order]),
    });
  }
  const composed = attachFormulaNumbers(
    orderPageBlocks(
      [...entries.filter((r) => !consumed.has(r)), ...merged].sort(
        (a, b) => a.order - b.order,
      ),
    ),
    spans,
  );
  const final = partitionText(composed, spans);
  const pieces = composed.map((region, i): ReadingRegion[] => {
    // Let side notes claim their own spans before excluding them from reflow.
    if (region.label === "aside_text") return [];
    const group = final.groups[i];
    if (!group.length) return [{ ...region, text: "" }];
    const lines = readingLines(group);
    // Assign spans before splitting so competing regions cannot claim a row twice.
    if (region.label === "content") {
      const entries = contentsEntries(lines, ocr);
      const split = entries.length > 1;
      return entries.map((entry) => {
        const ordered = entry.flat();
        const text = joinEntryLines(entry.map((line) => spanText(line)));
        const block: ReadingRegion = {
          ...region,
          bounds: split
            ? union(ordered.map((span) => span.bounds))
            : region.bounds,
          text,
        };
        const mathText = joinEntryLines(
          entry.map((line) => scriptText([line])),
        );
        if (mathText !== text) block.mathText = mathText;
        if (ocr) retainOcrLines(block, ordered, ocr);
        return block;
      });
    }
    if (region.label === "reference" || region.label === "reference_content") {
      const entries = referenceEntries(lines);
      return entries.map((entry) => {
        const ordered = entry.flat();
        // Every piece is one entry; an outer bibliography box may keep only
        // the lines its entries missed.
        const block: ReadingRegion = {
          ...region,
          label: "reference_content",
          bounds:
            entries.length > 1 || region.label === "reference"
              ? union(ordered.map((span) => span.bounds))
              : region.bounds,
          text: spanText(ordered),
        };
        const mathText = scriptText(entry);
        if (mathText !== block.text) block.mathText = mathText;
        if (ocr) retainOcrLines(block, ordered, ocr);
        return block;
      });
    }
    if (region.label === "algorithm") {
      const block: ReadingRegion = { ...region, text: joinLines(group, lines) };
      if (ocr) retainOcrLines(block, lines.flat(), ocr);
      return [block];
    }
    const ordered = lines.flat();
    const block: ReadingRegion = { ...region, text: spanText(ordered) };
    const mathText = scriptText(lines);
    if (mathText !== block.text) block.mathText = mathText;
    if (ocr) retainOcrLines(block, ordered, ocr);
    return [block];
  });
  // The model's reading order can swap neighbouring entries, and lines kept
  // by the outer box belong between them. Read a bibliography's entries by
  // column, then top to bottom, from where its first entry was ordered. The
  // outer box and entry boxes left empty are not blocks of their own.
  for (const [outer, inner] of final.nests) {
    const members = [outer, ...inner];
    const entries = members
      .flatMap((i) => pieces[i].filter((b) => b.text))
      .sort((a, b) =>
        a.bounds.x + a.bounds.width <= b.bounds.x
          ? -1
          : b.bounds.x + b.bounds.width <= a.bounds.x
            ? 1
            : a.bounds.y - b.bounds.y,
      );
    for (const i of members) pieces[i] = [];
    pieces[Math.min(...inner)] = entries;
  }
  const blocks = pieces.flat();
  // Text no block claims beside the running heads or footers (a logo, a
  // journal name) is page decoration. Body lines the model missed near the
  // page edge lie beyond them and stay.
  const marginRows = blocks.filter(
    (r) => decorationLabels[r.label] && inPageMargin(r.bounds),
  );
  const headEnd = Math.max(
    ...marginRows
      .filter((r) => r.bounds.y < 0.5)
      .map((r) => r.bounds.y + r.bounds.height),
  );
  const footStart = Math.min(
    ...marginRows.filter((r) => r.bounds.y >= 0.5).map((r) => r.bounds.y),
  );
  const unclaimed = final.unmatched.filter(
    (s) =>
      s.bounds.y + s.bounds.height > headEnd + 0.005 &&
      s.bounds.y < footStart - 0.005,
  );
  if (!ocr || !unclaimed.length)
    return {
      blocks: clampToPage(blocks),
      unmatched: joinSpans(unclaimed),
    };

  // Give unassigned OCR lines real text blocks without renumbering composed
  // blocks or repeating the same text in the unmatched Markdown section.
  const native: TextSpan[] = [];
  for (const line of readingLines(unclaimed).flat()) {
    if (!ocr.has(line)) {
      native.push(line);
      continue;
    }
    const text = line.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    blocks.push({
      label: "text",
      confidence: 0,
      order: blocks.length,
      bounds: line.bounds,
      text,
      ocrLines: [line],
    });
  }
  return { blocks: clampToPage(blocks), unmatched: spanText(native) };
}
