import { describe, expect, it } from "vitest";
import { assignText, decodeRegions as decodeQuads, isAsset } from "./layout";

// Rectangular fixtures specify opposite corners and the intended rank.
function decodeRegions(
  data: number[],
  width: number,
  height: number,
  panelConfidence?: number,
) {
  const quads: number[] = [];
  for (let i = 0; i < data.length; i += 7) {
    for (const offset of [0, 1, 2, 3, 4, 3, 4, 5, 2, 5])
      quads.push(Number(data[i + offset]));
  }
  return decodeQuads(
    quads,
    width,
    height,
    (rows) => rows.map((i) => Number(data[i * 7 + 6])),
    panelConfidence,
  );
}

it("uses all corners of a skewed box and ranks only retained rows", () => {
  const boxes = decodeQuads(
    [
      22, 0.1, 0, 0, 10, 0, 10, 10, 0, 10, 22, 0.9, 20, 10, 90, 30, 80, 70, 10,
      50,
    ],
    100,
    100,
    (rows) => rows,
  );
  expect(boxes[0]?.order).toBe(1);
  expect(boxes[0]?.bounds).toEqual({ x: 0.1, y: 0.1, width: 0.8, height: 0.6 });
});
describe("layout boundary", () => {
  it("keeps small caps in a heading engulfed by a tall formula, but not an adjacent equation", () => {
    const heading = {
      label: "paragraph_title",
      confidence: 1,
      order: 0,
      bounds: { x: 0.18, y: 0.323, width: 0.21, height: 0.014 },
    };
    const formula = {
      label: "display_formula",
      confidence: 1,
      order: 1,
      bounds: { x: 0.2, y: 0.1, width: 0.39, height: 0.37 },
    };
    const smallCaps = {
      text: "HE",
      bounds: { x: 0.22, y: 0.322, width: 0.02, height: 0.012 },
    };
    const spans = [
      {
        text: "III. T",
        bounds: { x: 0.18, y: 0.322, width: 0.04, height: 0.013 },
      },
      smallCaps,
      { text: "x", bounds: { x: 0.25, y: 0.45, width: 0.01, height: 0.01 } },
    ];
    for (const regions of [
      [heading, formula],
      [formula, heading],
    ]) {
      const { texts } = assignText(regions, spans);
      expect(texts[regions.indexOf(heading)]).toBe("III. T HE");
      expect(texts[regions.indexOf(formula)]).toBe("x");
    }
    const adjacent = {
      ...formula,
      bounds: { x: 0.22, y: 0.321, width: 0.04, height: 0.015 },
    };
    expect(assignText([heading, adjacent], [smallCaps]).texts).toEqual([
      "",
      "HE",
    ]);
  });
  it("rejects invalid boxes, clips coordinates and retains logical reading order", () => {
    const regions = decodeRegions(
      [
        22,
        0.9,
        -2,
        20,
        70,
        40,
        2,
        21,
        0.8,
        10,
        0,
        90,
        18,
        1,
        3,
        0.99,
        NaN,
        0,
        100,
        10,
        0,
        22,
        0.35,
        0,
        0,
        50,
        50,
        0,
      ],
      100,
      100,
    );
    expect(regions.map((r) => r.label)).toEqual(["table", "text"]);
    expect(regions[1].bounds.x).toBe(0);
  });
  it("suppresses duplicate detections without dropping separate nearby blocks", () => {
    expect(
      decodeRegions(
        [
          21, 0.9, 0, 0, 80, 30, 0, 21, 0.8, 1, 1, 80, 30, 1, 21, 0.8, 0, 35,
          80, 70, 2,
        ],
        100,
        100,
      ),
    ).toHaveLength(2);
  });
  it("preserves unmatched text and does not duplicate spans in overlapping blocks", () => {
    const regions = decodeRegions(
      [22, 0.9, 0, 0, 50, 50, 0, 22, 0.8, 20, 20, 70, 70, 1],
      100,
      100,
    );
    const result = assignText(regions, [
      { text: "shared", bounds: { x: 0.3, y: 0.3, width: 0.1, height: 0.1 } },
      { text: "outside", bounds: { x: 0.8, y: 0.8, width: 0.1, height: 0.1 } },
    ]);
    expect(result.texts.join(" ").match(/shared/g)).toHaveLength(1);
    expect(result.unmatched).toBe("outside");
  });
});

import { readingRegions } from "./layout";

it("keeps both columns of the caption below a slightly oversized image", () => {
  const regions = decodeRegions(
    [
      14, 0.31, 5, 5, 95, 83, 0, 22, 0.66, 5, 82, 48, 87, 1, 22, 0.94, 51, 82,
      95, 86, 2,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(regions, [
    {
      text: "Extended Data Fig. 4",
      bounds: { x: 0.06, y: 0.821, width: 0.35, height: 0.008 },
    },
    {
      text: "Green stars",
      bounds: { x: 0.52, y: 0.821, width: 0.32, height: 0.008 },
    },
  ]);
  expect(blocks.map((b) => b.text)).toEqual([
    "",
    "Extended Data Fig. 4",
    "Green stars",
  ]);
  expect(blocks[0]?.bounds.height).toBeCloseTo(0.77);
});

it("keeps unbulleted contents at the cutoff without lowering the prose cutoff", () => {
  const regions = decodeRegions(
    [
      4, 0.3, 10, 10, 90, 30, 0, 4, 0.299, 10, 40, 90, 50, 1, 22, 0.35, 10, 60,
      90, 70, 2,
    ],
    100,
    100,
  );
  expect(regions.map((r) => r.label)).toEqual(["content"]);
  const spans = ["Methods", "Cell lines"].map((text, i) => ({
    text,
    bounds: { x: 0.12, y: 0.15 + i * 0.05, width: 0.2, height: 0.02 },
  }));
  expect(readingRegions(regions, spans).blocks.map((b) => b.text)).toEqual([
    "Methods",
    "Cell lines",
  ]);
});

it("extracts a stacked matrix without losing the surrounding prose", () => {
  const regions = decodeRegions(
    [22, 0.95, 5, 10, 95, 20, 0, 15, 0.88, 30, 10, 70, 20, 1],
    100,
    100,
  );
  const glyph = (text: string, x: number, y: number) => ({
    text,
    bounds: { x, y, width: 0.02, height: 0.015 },
  });
  const { blocks } = readingRegions(regions, [
    glyph("where", 0.1, 0.15),
    glyph("⎡", 0.31, 0.11),
    glyph("⎣", 0.31, 0.18),
    glyph("⎤", 0.66, 0.11),
    glyph("⎦", 0.66, 0.18),
    glyph("and", 0.8, 0.15),
  ]);
  expect(blocks.map((b) => b.label)).toEqual([
    "text",
    "display_formula",
    "text",
  ]);
  expect([blocks[0]?.text, blocks[2]?.text]).toEqual(["where", "and"]);
  expect(blocks[1]?.text).toContain("⎦");
});

it("retains long questionnaire answers and their labels in a weak table", () => {
  const rows = [0.2, 0.3, 0.4];
  const table = {
    label: "table",
    confidence: 0.42,
    order: 0,
    bounds: { x: 0.05, y: 0.18, width: 0.9, height: 0.3 },
  };
  const fields = rows.flatMap((y, i) => [
    {
      label: "paragraph_title",
      confidence: 0.8,
      order: 1 + i * 2,
      bounds: { x: 0.06, y, width: 0.12, height: 0.02 },
    },
    {
      label: "text",
      confidence: 0.7,
      order: 2 + i * 2,
      bounds: { x: 0.2, y, width: 0.73, height: 0.05 },
    },
  ]);
  const spans = fields.map(({ bounds }, i) => ({
    bounds,
    text:
      [
        "Sample size",
        "Nine subjects",
        "Blinding",
        "Single blind",
        "Replication",
        "Three trials",
      ][i] ?? "",
  }));
  expect(
    readingRegions([table, ...fields], spans).blocks.map((b) => b.text),
  ).toEqual([
    "Sample size Nine subjects",
    "Blinding Single blind",
    "Replication Three trials",
  ]);
  expect(
    readingRegions([{ ...table, confidence: 0.9 }, ...fields], spans).blocks[0]
      ?.label,
  ).toBe("table");
});

it("lets a margin notice claim its text without adding it to prose", () => {
  const regions = decodeRegions(
    [2, 0.9, 1, 15, 4, 85, 0, 22, 0.95, 7, 15, 45, 80, 1],
    100,
    100,
  );
  const { blocks, unmatched } = readingRegions(
    regions,
    regions.map(({ bounds }, i) => ({
      bounds,
      text: i === 0 ? "Side note" : "Body",
    })),
  );
  expect(blocks.map((b) => b.text)).toEqual(["Body"]);
  expect(unmatched).toBe("");
});
it("keeps inline symbols in prose and groups panels under their shared numbered caption", () => {
  const r = decodeRegions(
    [
      3, 0.9, 10, 10, 30, 30, 0, 3, 0.9, 60, 10, 80, 30, 1, 7, 0.9, 8, 33, 83,
      40, 2, 22, 0.9, 10, 50, 80, 70, 3, 15, 0.9, 20, 55, 25, 60, 4,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, [
    {
      text: "Figure 1: comparison",
      bounds: { x: 0.1, y: 0.34, width: 0.7, height: 0.05 },
    },
    { text: "prose", bounds: { x: 0.1, y: 0.51, width: 0.1, height: 0.05 } },
    { text: "x", bounds: { x: 0.2, y: 0.55, width: 0.05, height: 0.05 } },
  ]);
  expect(blocks).toHaveLength(3);
  expect(blocks[0].members).toEqual([0, 1]);
  expect(blocks[0].bounds.height).toBeCloseTo(0.2);
  expect(blocks[1].bounds).toEqual(r[2].bounds);
  expect(blocks[1].text).toBe("Figure 1: comparison");
  expect(blocks[2].text).toBe("prose x");
});
it("does not merge neighboring figures with different captions", () => {
  const r = decodeRegions(
    [
      3, 0.9, 5, 5, 40, 20, 0, 3, 0.9, 60, 5, 90, 20, 1, 7, 0.9, 5, 23, 40, 30,
      2, 7, 0.9, 60, 23, 90, 30, 3,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, [
    {
      text: "Figure 1: left",
      bounds: { x: 0.06, y: 0.24, width: 0.3, height: 0.05 },
    },
    {
      text: "Figure 2: right",
      bounds: { x: 0.61, y: 0.24, width: 0.28, height: 0.05 },
    },
  ]);
  expect(blocks).toHaveLength(4);
  expect(blocks.filter((b) => b.members).map((b) => b.members?.length)).toEqual(
    [1, 1],
  );
});

it("merges an uncaptioned chart beside a captioned one into one figure", () => {
  const r = decodeRegions(
    [
      3, 0.9, 52, 10, 71, 20, 0, 3, 0.9, 72, 10, 91, 20, 1, 7, 0.9, 51, 22, 71,
      25, 2,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, [
    {
      text: "Figure 11: first chart",
      bounds: { x: 0.52, y: 0.23, width: 0.18, height: 0.01 },
    },
  ]);
  expect(blocks).toHaveLength(2);
  expect(blocks.find((b) => b.members)?.members).toEqual([0, 1]);
});

it("merges panels across a panel letter but not across a numbered caption", () => {
  const r = decodeRegions(
    [
      14, 0.9, 10, 10, 40, 40, 0, 7, 0.9, 42, 10, 45, 13, 1, 14, 0.9, 46, 10,
      76, 40, 2, 7, 0.9, 10, 42, 76, 46, 3, 14, 0.9, 10, 48, 76, 80, 4,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, [
    { text: "B", bounds: { x: 0.42, y: 0.1, width: 0.03, height: 0.03 } },
    {
      text: "Figure 1. Panels",
      bounds: { x: 0.1, y: 0.42, width: 0.66, height: 0.04 },
    },
  ]);
  const figures = blocks.filter((b) => b.label === "image");
  expect(figures).toHaveLength(2);
  expect(figures[0]?.bounds.width).toBeCloseTo(0.66);
});

it("expands a grouped crop to include full subfigure captions", () => {
  const r = decodeRegions(
    [
      3, 0.9, 15, 5, 40, 20, 0, 7, 0.9, 10, 21, 41, 25, 1, 7, 0.9, 15, 28, 40,
      32, 2,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, [
    {
      text: "(a) wide subcaption",
      bounds: { x: 0.11, y: 0.22, width: 0.29, height: 0.02 },
    },
    {
      text: "Figure 1: main",
      bounds: { x: 0.16, y: 0.29, width: 0.23, height: 0.02 },
    },
  ]);
  expect(blocks).toHaveLength(2);
  expect(blocks[0].bounds.x).toBe(0.1);
  expect(blocks[0].bounds.width).toBeCloseTo(0.31);
});

it("keeps a whole-figure box above a two-column caption and drops the panels inside it", () => {
  const r = decodeRegions(
    [
      // A, B (weak), C stacked; a weak whole-figure box; a stray weak image.
      3, 0.55, 15, 6, 85, 14, 0, 3, 0.45, 15, 15, 85, 39, 1, 14, 0.55, 15, 40,
      85, 81, 2, 14, 0.48, 14, 6, 87, 82, 3, 7, 0.9, 6, 82, 49, 88, 4, 7, 0.9,
      50, 82, 93, 88, 5, 14, 0.4, 60, 90, 90, 98, 6,
    ],
    100,
    100,
  );
  expect(r).toHaveLength(7);
  const { blocks } = readingRegions(r, [
    {
      text: "Fig. 2 | Variation in Spike. A Entropy.",
      bounds: { x: 0.07, y: 0.83, width: 0.4, height: 0.04 },
    },
    {
      text: "B Scatter. C Structures.",
      bounds: { x: 0.51, y: 0.83, width: 0.4, height: 0.04 },
    },
  ]);
  const figures = blocks.filter((b) => ["chart", "image"].includes(b.label));
  // The stray image scores above the panel threshold and stays on its own.
  expect(figures).toHaveLength(2);
  const [figure] = figures;
  expect(figure?.members).toEqual([3]);
  expect(figure?.bounds.y).toBeCloseTo(0.06);
  expect(figure?.bounds.height).toBeCloseTo(0.76);
  expect(figures[1]?.bounds.y).toBeCloseTo(0.9);
});

it("keeps a full-page figure", () => {
  const r = decodeRegions([14, 0.9, 0, 0, 100, 98, 0], 100, 100);
  expect(r).toHaveLength(1);
});

it("drops panels inside a confident figure box", () => {
  const r = decodeRegions(
    [
      14, 0.6, 5, 5, 95, 60, 0, 3, 0.9, 10, 10, 50, 50, 1, 3, 0.9, 55, 10, 90,
      50, 2,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, []);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]?.bounds.width).toBeCloseTo(0.9);
});

it("keeps a low-score figure without a caption and drops the panels inside it", () => {
  const r = decodeRegions(
    [
      14, 0.25, 0, 0, 100, 98, 0, 3, 0.9, 10, 10, 50, 50, 1, 3, 0.9, 55, 10, 90,
      50, 2,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, []);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]?.bounds.width).toBeCloseTo(1);
});

it("merges a grid of panels and a tall neighbour into one figure without a caption", () => {
  const r = decodeRegions(
    [
      // 2×2 grid at the left, one tall panel spanning both rows on the right.
      3, 0.9, 10, 10, 30, 30, 0, 3, 0.9, 32, 10, 52, 30, 1, 3, 0.9, 10, 32, 30,
      52, 2, 3, 0.9, 32, 32, 52, 52, 3, 14, 0.9, 55, 10, 90, 52, 4,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, []);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]?.members).toEqual([0, 1, 2, 3, 4]);
  expect(blocks[0]?.bounds.width).toBeCloseTo(0.8);
  expect(blocks[0]?.bounds.height).toBeCloseTo(0.42);
});

it("keeps panels apart when prose lies between them and drops icon-sized boxes", () => {
  const r = decodeRegions(
    [
      14, 0.9, 10, 10, 90, 40, 0, 22, 0.9, 10, 42, 90, 50, 1, 14, 0.9, 10, 52,
      90, 80, 2, 14, 0.9, 92, 2, 95, 5, 3,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, []);
  expect(blocks.map((b) => b.label)).toEqual(["image", "text", "image"]);
});

it("merges irregular figure and table blocks with no text between them", () => {
  const r = decodeRegions(
    [
      // Short chart, tall image beside it, table under the chart, prose below.
      3, 0.9, 10, 10, 30, 20, 0, 14, 0.9, 35, 10, 90, 45, 1, 21, 0.9, 10, 25,
      30, 60, 2, 22, 0.9, 10, 65, 90, 75, 3,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(r, []);
  expect(blocks.map((b) => b.label)).toEqual(["chart", "text"]);
  expect(blocks[0]?.members).toEqual([0, 1, 2]);
  expect(blocks[0]?.bounds.width).toBeCloseTo(0.8);
  expect(blocks[0]?.bounds.height).toBeCloseTo(0.5);
});

it("keeps a faint plot without splitting its caption at a duplicate title box", () => {
  const regions = decodeRegions(
    [
      3, 0.203, 10, 10, 90, 54, 0, 7, 0.203, 10, 56, 89, 59, 1, 7, 0.965, 10,
      56, 90, 70, 2,
    ],
    100,
    100,
  );
  const { blocks } = readingRegions(regions, [
    {
      text: "Fig. 4 | Joint weighted KDE",
      bounds: { x: 0.11, y: 0.565, width: 0.7, height: 0.02 },
    },
    {
      text: "contour plots of the four articulators.",
      bounds: { x: 0.11, y: 0.6, width: 0.7, height: 0.02 },
    },
  ]);
  expect(blocks.map((b) => b.label)).toEqual(["chart", "figure_title"]);
  expect(blocks[1]?.text).toBe(
    "Fig. 4 | Joint weighted KDE contour plots of the four articulators.",
  );
});
it("keeps a weak numbered caption with its legend lines and drops weak panel letters", () => {
  const r = decodeRegions(
    [
      3, 0.9, 10, 10, 90, 85, 0, 7, 0.3, 50, 12, 52, 14, 1, 7, 0.32, 10, 88, 90,
      89.5, 2, 7, 0.23, 10, 89.6, 90, 92, 3, 24, 0.79, 10, 92.2, 90, 93.5, 4,
    ],
    100,
    100,
  );
  const span = (text: string, y: number) => ({
    text,
    bounds: { x: 0.1, y, width: 0.6, height: 0.01 },
  });
  const { blocks } = readingRegions(r, [
    { text: "B", bounds: { x: 0.505, y: 0.125, width: 0.01, height: 0.01 } },
    span("Figure 1. Panels of a figure.", 0.882),
    span("(A) First panel. (B) Second panel.", 0.9),
    span("(C) Third panel.", 0.925),
  ]);
  const titles = blocks.filter((b) => b.label === "figure_title");
  expect(titles).toHaveLength(1);
  expect(titles[0]?.text).toBe(
    "Figure 1. Panels of a figure. (A) First panel. (B) Second panel. (C) Third panel.",
  );
});

it("treats a footnote that starts with Figure N as a caption and keeps its weak legend lines", () => {
  const r = decodeRegions(
    [
      // Caption and (A) as footnotes; weak (B)/(C) footnote; weak stray text.
      14, 0.9, 10, 10, 90, 70, 0, 10, 0.7, 8, 79, 72, 80.5, 1, 10, 0.7, 8, 80.6,
      89, 82.5, 2, 10, 0.48, 8, 83, 83, 85, 3, 22, 0.3, 8, 90, 50, 92, 4,
    ],
    100,
    100,
  );
  const span = (text: string, y: number) => ({
    text,
    bounds: { x: 0.08, y, width: 0.6, height: 0.008 },
  });
  const { blocks } = readingRegions(r, [
    span("Figure 2. Splicing patterns.", 0.792),
    span("(A) Donor sites.", 0.812),
    span("(B) Classes. (C) Motifs.", 0.832),
  ]);
  expect(blocks.map((b) => b.label)).toEqual(["image", "figure_title"]);
  expect(blocks[1]?.text).toBe(
    "Figure 2. Splicing patterns. (A) Donor sites. (B) Classes. (C) Motifs.",
  );
});

it("treats a weak running head in the top margin as a header over a title box", () => {
  const r = decodeRegions(
    [
      // "Article" logo: title 0.44 and header 0.24 on the same spot; prose.
      17, 0.44, 73, 6, 91, 10, 0, 12, 0.24, 73, 6.1, 91, 10.2, 1, 22, 0.9, 10,
      20, 90, 40, 2,
    ],
    100,
    100,
  );
  expect(r.map((b) => b.label)).toEqual(["header", "text"]);
});

it("ignores unclaimed text beside a running head but keeps body lines below it", () => {
  const r = decodeRegions(
    [12, 0.9, 10, 2, 60, 5, 0, 22, 0.9, 10, 20, 90, 40, 1],
    100,
    100,
  );
  const { unmatched } = readingRegions(r, [
    { text: "Article", bounds: { x: 0.73, y: 0.03, width: 0.1, height: 0.02 } },
    { text: "Top line", bounds: { x: 0.1, y: 0.07, width: 0.3, height: 0.02 } },
  ]);
  expect(unmatched).toBe("Top line");
});

it("keeps two neighbouring tables apart", () => {
  const r = decodeRegions(
    [21, 0.9, 10, 10, 45, 40, 0, 21, 0.9, 55, 10, 90, 40, 1],
    100,
    100,
  );
  const { blocks } = readingRegions(r, []);
  expect(blocks.map((b) => b.label)).toEqual(["table", "table"]);
});

it("keeps OCR geometry with final asset, caption, contents row and unmatched line assignment", () => {
  const regions = decodeRegions(
    [
      3, 0.9, 15, 5, 40, 20, 0, 7, 0.9, 10, 21, 41, 25, 1, 7, 0.9, 15, 28, 40,
      32, 2, 4, 0.9, 10, 35, 90, 60, 3,
    ],
    100,
    100,
  );
  const span = (text: string, x: number, y: number, width: number) => ({
    text,
    bounds: { x, y, width, height: 0.02 },
  });
  const subcaption = span("(a) wide subcaption", 0.11, 0.22, 0.29);
  const caption = span("Figure 1: main", 0.16, 0.29, 0.23);
  const firstRow = span("Introduction", 0.1, 0.36, 0.2);
  const firstNumber = span("1", 0.85, 0.36, 0.02);
  const secondRow = span("System calls", 0.15, 0.5, 0.2);
  const upperUnassigned = span("Outside every region", 0.6, 0.1, 0.25);
  const lowerUnassigned = span("Still selectable", 0.15, 0.7, 0.25);
  const nativeUnassigned = span("Native line", 0.16, 0.8, 0.23);
  const ocr = [
    lowerUnassigned,
    secondRow,
    firstNumber,
    subcaption,
    caption,
    upperUnassigned,
    firstRow,
  ];
  const spans = [nativeUnassigned, ...ocr];
  const { blocks, unmatched } = readingRegions(regions, spans, new Set(ocr));
  const withoutOcr = readingRegions(regions, spans);

  expect(blocks.slice(0, 4).map((block) => block.text)).toEqual(
    withoutOcr.blocks.map((block) => block.text),
  );
  expect(blocks.map((block) => block.ocrLines)).toEqual([
    [subcaption],
    [caption],
    [firstRow, firstNumber],
    [secondRow],
    [upperUnassigned],
    [lowerUnassigned],
  ]);
  expect(
    blocks.slice(4).map(({ label, text, bounds }) => ({ label, text, bounds })),
  ).toEqual(
    [upperUnassigned, lowerUnassigned].map((line) => ({
      label: "text",
      text: line.text,
      bounds: line.bounds,
    })),
  );
  expect(unmatched).toBe(nativeUnassigned.text);
  expect(withoutOcr.blocks.every((block) => !("ocrLines" in block))).toBe(true);
});

it("keeps the lines and indentation of algorithm blocks", () => {
  const region = (label: string, y: number) => ({
    label,
    confidence: 1,
    order: 0,
    bounds: { x: 0.05, y, width: 0.6, height: 0.2 },
  });
  // Every glyph is 0.005 wide, so a 0.025 gap is five spaces.
  const span = (text: string, x: number, y: number) => ({
    text,
    bounds: { x, y, width: text.length * 0.005, height: 0.01 },
  });
  const { texts } = assignText(
    [region("algorithm", 0.05), region("text", 0.5)],
    [
      span("2", 0.1, 0.14),
      span("latch(record)", 0.15, 0.14),
      span("Algorithm 1: Read phase", 0.1, 0.1),
      span("1", 0.1, 0.12),
      span("Function read(txn, record)", 0.13, 0.12),
      span("Prose wraps", 0.1, 0.55),
      span("onto one line.", 0.1, 0.57),
    ],
  );
  expect(texts[0]).toBe(
    "Algorithm 1: Read phase\n1     Function read(txn, record)\n2         latch(record)",
  );
  expect(texts[1]).toBe("Prose wraps onto one line.");
});

it("keeps algorithm regions as standalone image assets with searchable text", () => {
  const regions = decodeRegions([1, 0.886, 10, 10, 90, 70, 0], 100, 100);
  const { blocks } = readingRegions(regions, [
    {
      text: "Algorithm 1: Read phase",
      bounds: { x: 0.12, y: 0.12, width: 0.5, height: 0.03 },
    },
    {
      text: "latch(record)",
      bounds: { x: 0.15, y: 0.2, width: 0.3, height: 0.03 },
    },
  ]);
  expect(blocks).toHaveLength(1);
  expect(blocks[0].label).toBe("algorithm");
  expect(blocks[0].text).toContain("latch(record)");
  expect(isAsset(blocks[0].label)).toBe(true);
});

it("keeps a table caption above the table as a separate paragraph at its original bounds", () => {
  const raw = decodeRegions(
    [7, 0.9, 10, 10, 90, 20, 0, 21, 0.9, 10, 22, 90, 65, 1],
    100,
    100,
  );
  const { blocks } = readingRegions(raw, [
    {
      text: "Table 5: Results",
      bounds: { x: 0.1, y: 0.11, width: 0.6, height: 0.08 },
    },
    {
      text: "Model 90.1",
      bounds: { x: 0.1, y: 0.3, width: 0.6, height: 0.08 },
    },
  ]);
  expect(blocks).toHaveLength(2);
  expect(blocks[0]).toMatchObject({
    label: "figure_title",
    text: "Table 5: Results",
    bounds: raw[0].bounds,
  });
  expect(blocks[1]).toMatchObject({
    label: "table",
    text: "Model 90.1",
    bounds: raw[1].bounds,
  });
  expect(blocks[1].caption).toBeUndefined();
});

it("keeps subscripts after their character instead of the line end", () => {
  const regions = decodeRegions([22, 0.9, 0, 0, 100, 100, 0], 100, 100);
  const span = (text: string, x: number, y: number, height = 0.02) => ({
    text,
    bounds: { x, y, width: 0.04, height },
  });
  const result = assignText(regions, [
    span("keys of dimension d", 0.1, 0.1),
    span("k", 0.3, 0.11, 0.014),
    span(", and values of dimension d", 0.32, 0.1),
    span("v", 0.6, 0.11, 0.014),
    span(".", 0.62, 0.1),
    span("We compute the dot products", 0.1, 0.13),
  ]);
  expect(result.texts[0]).toBe(
    "keys of dimension d k , and values of dimension d v . We compute the dot products",
  );
});

it("keeps each detected contents row and its page number in a separate reading block", () => {
  const regions = decodeRegions(
    [4, 0.9, 10, 10, 90, 50, 0, 22, 0.9, 10, 52, 90, 90, 1],
    100,
    100,
  );
  const span = (text: string, x: number, y: number, width: number) => ({
    text,
    bounds: { x, y, width, height: 0.02 },
  });
  const { blocks } = readingRegions(regions, [
    span("12", 0.85, 0.22, 0.02),
    span("System calls", 0.14, 0.22, 0.2),
    span("Introduction", 0.1, 0.14, 0.2),
    span("iv", 0.85, 0.14, 0.02),
    span("Ordinary prose", 0.1, 0.56, 0.3),
    span("still wraps.", 0.1, 0.59, 0.2),
  ]);
  expect(blocks.map((b) => b.text)).toEqual([
    "Introduction iv",
    "System calls 12",
    "Ordinary prose still wraps.",
  ]);
  expect(blocks[0].bounds.y + blocks[0].bounds.height).toBeLessThan(
    blocks[1].bounds.y,
  );
});

describe("equation numbers", () => {
  const region = (
    label: string,
    order: number,
    x: number,
    y: number,
    width: number,
    height: number,
  ) => ({ label, confidence: 0.9, order, bounds: { x, y, width, height } });
  const span = (text: string, x: number, y: number, width: number) => ({
    text,
    bounds: { x, y, width, height: 0.012 },
  });
  const prose = "The equilibrium equations that correspond to the loads are";

  it("joins a distant same-row number, even garbled, to each formula line", () => {
    const { blocks, unmatched } = readingRegions(
      [
        region("text", 0, 0.1, 0.2, 0.8, 0.04),
        region("display_formula", 1, 0.1, 0.3, 0.35, 0.014),
        region("display_formula", 2, 0.1, 0.32, 0.4, 0.014),
        region("text", 3, 0.82, 0.3, 0.06, 0.014),
      ],
      [
        span(prose, 0.1, 0.2, 0.8),
        span("\uE001\uE002\uE003", 0.82, 0.301, 0.06),
        span("(7.2)", 0.82, 0.321, 0.06),
      ],
    );
    expect(blocks.map((b) => b.label)).toEqual([
      "text",
      "display_formula",
      "display_formula",
    ]);
    expect(blocks[1].bounds.x + blocks[1].bounds.width).toBeCloseTo(0.88);
    expect(blocks[1].bounds.height).toBeCloseTo(0.014);
    expect(blocks[2].bounds.x + blocks[2].bounds.width).toBeCloseTo(0.88);
    expect(unmatched).toBe("");
  });

  it("keeps a formula on the page when an invisible copy of its number runs past the edge", () => {
    const { blocks } = readingRegions(
      [
        region("text", 0, 0.1, 0.2, 0.8, 0.04),
        region("display_formula", 1, 0.47, 0.3, 0.43, 0.014),
      ],
      [
        span(prose, 0.1, 0.2, 0.8),
        span("(8)", 0.92, 0.301, 0.02),
        span("(8", 0.991, 0.302, 0.013),
      ],
    );
    expect(blocks.map((b) => b.label)).toEqual(["text", "display_formula"]);
    const { x, width } = blocks[1]!.bounds;
    expect(x + width).toBeCloseTo(0.94);
  });

  it("clips a split paragraph line that runs past the page edge", () => {
    const { blocks } = readingRegions(
      [region("content", 0, 0.1, 0.2, 0.85, 0.04)],
      [
        span("first line of the paragraph", 0.1, 0.2, 0.8),
        span("second line that runs past the edge", 0.1, 0.22, 0.905),
      ],
    );
    expect(blocks).toHaveLength(2);
    const { x, width } = blocks[1]!.bounds;
    expect(x + width).toBeCloseTo(1);
  });

  it("extends a long formula down to its number wrapped onto the next line", () => {
    const { blocks } = readingRegions(
      [
        region("text", 0, 0.1, 0.2, 0.8, 0.04),
        region("display_formula", 1, 0.12, 0.3, 0.78, 0.05),
        region("paragraph_title", 2, 0.1, 0.42, 0.2, 0.015),
      ],
      [
        span(prose, 0.1, 0.2, 0.8),
        span("(B5)", 0.85, 0.355, 0.05),
        span("Appendix C", 0.1, 0.42, 0.2),
      ],
    );
    expect(blocks).toHaveLength(3);
    expect(blocks[1].bounds.y + blocks[1].bounds.height).toBeCloseTo(0.367);
    expect(blocks[2].text).toBe("Appendix C");
  });

  it("keeps a connective below a formula as prose", () => {
    const { blocks } = readingRegions(
      [
        region("text", 0, 0.1, 0.2, 0.8, 0.04),
        region("display_formula", 1, 0.3, 0.3, 0.4, 0.014),
        region("text", 2, 0.1, 0.318, 0.04, 0.012),
        region("display_formula", 3, 0.3, 0.336, 0.4, 0.014),
      ],
      [span(prose, 0.1, 0.2, 0.8), span("and", 0.1, 0.318, 0.04)],
    );
    expect(blocks.map((b) => b.label)).toEqual([
      "text",
      "display_formula",
      "text",
      "display_formula",
    ]);
    expect(blocks[1].bounds.height).toBeCloseTo(0.014);
  });

  it("does not reach into the other column of a two-column page", () => {
    const { blocks } = readingRegions(
      [
        region("text", 0, 0.08, 0.2, 0.4, 0.06),
        region("text", 1, 0.52, 0.2, 0.4, 0.08),
        region("display_formula", 2, 0.12, 0.3, 0.3, 0.014),
        region("text", 3, 0.52, 0.3, 0.05, 0.012),
        region("display_formula", 4, 0.12, 0.34, 0.34, 0.03),
        region("text", 5, 0.52, 0.32, 0.4, 0.1),
      ],
      [
        span(prose, 0.08, 0.2, 0.4),
        span(prose, 0.52, 0.2, 0.4),
        span("where", 0.52, 0.3, 0.05),
        span(prose, 0.52, 0.33, 0.4),
      ],
    );
    expect(blocks.filter((b) => b.label === "text")).toHaveLength(4);
    for (const b of blocks.filter((b) => b.label === "display_formula"))
      expect(b.bounds.x + b.bounds.width).toBeLessThan(0.5);
  });

  // Page 12 of a two-column iFEM paper: (C4) wraps below the right formula,
  // level with a formula in the left column.
  it("gives a wrapped number to the formula above it, not the other column", () => {
    const { blocks } = readingRegions(
      [
        region("display_formula", 0, 0.0701, 0.5086, 0.423, 0.0678),
        region("text", 1, 0.0656, 0.5786, 0.4304, 0.0548),
        region("display_formula", 2, 0.5208, 0.428, 0.3657, 0.1299),
        region("formula_number", 3, 0.9165, 0.5576, 0.0284, 0.0137),
        region("display_formula", 4, 0.517, 0.5845, 0.4281, 0.1277),
      ],
      [
        span(prose, 0.0656, 0.5786, 0.4304),
        span("ðC4Þ", 0.9165, 0.5576, 0.0284),
      ],
    );
    expect(blocks.map((b) => b.label)).not.toContain("formula_number");
    expect(blocks[0].bounds.width).toBeCloseTo(0.423);
    const right = blocks.find((b) => b.bounds.x === 0.5208)!;
    expect(right.bounds.y + right.bounds.height).toBeCloseTo(0.5713);
  });

  it("joins a number the formula box already covers", () => {
    const { blocks } = readingRegions(
      [
        region("display_formula", 0, 0.048, 0.381, 0.426, 0.088),
        region("formula_number", 1, 0.45, 0.415, 0.026, 0.013),
      ],
      [span("Þ", 0.45, 0.415, 0.026)],
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0].bounds.x + blocks[0].bounds.width).toBeCloseTo(0.476);
  });

  // Page 3: a short formula with its number sits under a column-wide formula.
  it("still joins a same-row number under a wider formula of the same column", () => {
    const { blocks } = readingRegions(
      [
        region("display_formula", 0, 0.5018, 0.6807, 0.425, 0.0282),
        region("display_formula", 1, 0.503, 0.7153, 0.1005, 0.0148),
        region("formula_number", 2, 0.9002, 0.7166, 0.0286, 0.013),
      ],
      [span("ð10Þ", 0.9002, 0.7166, 0.0286)],
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[1].bounds.x + blocks[1].bounds.width).toBeCloseTo(0.9288);
  });
});
it("marks inline scripts for the model while block text keeps the layer order", () => {
  const line = (
    text: string,
    x: number,
    width: number,
    y = 0.5,
    height = 0.02,
  ) => ({ text, bounds: { x, y, width, height } });
  const { blocks } = readingRegions(
    [
      {
        label: "text",
        confidence: 1,
        order: 0,
        bounds: { x: 0, y: 0.4, width: 1, height: 0.2 },
      },
    ],
    [
      line("where", 0.1, 0.05),
      line("L", 0.16, 0.01),
      line("(1)", 0.171, 0.012, 0.495, 0.014),
      line("i", 0.171, 0.004, 0.512, 0.014),
      // One math-font item holds both brackets around the next item.
      { ...line("( )", 0.185, 0.03), math: true },
      line("ξ", 0.19, 0.01),
      line("e", 0.22, 0.01),
      // PDF.js merged subscripts with the following prose.
      line("4 both", 0.231, 0.04, 0.512, 0.014),
      line("e", 0.28, 0.01),
      line("5;", 0.291, 0.008, 0.512, 0.014),
      // A leading comma is part of the script (derivative w,x).
      line("w", 0.31, 0.01),
      line(",x", 0.321, 0.008, 0.512, 0.014),
    ],
  );
  expect(blocks[0].text).toBe("where L (1) i ( ξ ) e 4 both e 5; w ,x");
  expect(blocks[0].mathText).toBe(
    "where L^{(1)}_{i} ( ξ ) e_{4} both e_{5} ; w_{,x}",
  );
});
it("marks scripts in content blocks, which are split per line", () => {
  const line = (
    text: string,
    x: number,
    width: number,
    y: number,
    height = 0.02,
  ) => ({ text, bounds: { x, y, width, height } });
  const { blocks } = readingRegions(
    [
      {
        label: "content",
        confidence: 1,
        order: 0,
        bounds: { x: 0, y: 0.3, width: 1, height: 0.3 },
      },
    ],
    [
      line("the time interval is", 0.1, 0.2, 0.5),
      line("t)", 0.31, 0.02, 0.5),
      line("Δ", 0.33, 0.01, 0.5),
      // Marker span of the Δ, offset to prove the estimate does not matter.
      line("Δ", 0.331, 0.01, 0.5),
      line("and", 0.35, 0.03, 0.5),
      line("k", 0.39, 0.01, 0.5),
      line("2", 0.401, 0.005, 0.495, 0.014),
      line("is the order", 0.42, 0.1, 0.5),
      line("next line", 0.1, 0.1, 0.56),
    ],
  );
  expect(blocks.map((b) => b.text)).toEqual([
    "the time interval is t) Δ Δ and k 2 is the order",
    "next line",
  ]);
  expect(blocks[0].mathText).toBe(
    "the time interval is t) Δ Δ and k^{2} is the order",
  );
  expect(blocks[1].mathText).toBeUndefined();
});
describe("contents entries", () => {
  const span = (
    text: string,
    x: number,
    y: number,
    width: number,
    height = 0.012,
  ) => ({
    text,
    bounds: { x, y, width, height },
  });
  const blocks = (
    spans: ReturnType<typeof span>[],
    ocr?: ReadonlySet<ReturnType<typeof span>>,
  ) =>
    readingRegions(
      [
        {
          label: "content",
          confidence: 1,
          order: 0,
          bounds: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
        },
      ],
      spans,
      ocr,
    ).blocks;
  const contents = (
    spans: ReturnType<typeof span>[],
    ocr?: ReadonlySet<ReturnType<typeof span>>,
  ) => blocks(spans, ocr).map((b) => b.text);

  it("merges wrapped entries up to their leader and page number", () => {
    expect(
      contents([
        span("List of Figures", 0.4, 0.1, 0.2),
        span("Figure 1—Short caption ........ 3", 0.1, 0.13, 0.8),
        span("Figure 10—A caption long enough to wrap onto", 0.1, 0.16, 0.7),
        span("a second line ................ 12", 0.12, 0.18, 0.78),
        span("Figure 11—A caption that wraps across three", 0.1, 0.21, 0.7),
        span("visual lines before it finally reaches", 0.12, 0.23, 0.68),
        span("its page ............ 14", 0.12, 0.25, 0.78),
      ]),
    ).toEqual([
      "List of Figures",
      "Figure 1—Short caption ........ 3",
      "Figure 10—A caption long enough to wrap onto a second line ................ 12",
      "Figure 11—A caption that wraps across three visual lines before it finally reaches its page ............ 14",
    ]);
  });

  it("keeps unnumbered group titles and accepts roman or prefixed pages", () => {
    expect(
      contents([
        span("Foreword ............ iv", 0.1, 0.1, 0.8),
        span("Part I", 0.1, 0.13, 0.1),
        span("1 Scope of this standard and the terms that", 0.1, 0.16, 0.7),
        span("follow ............ 1", 0.12, 0.18, 0.78),
        span("Annex A", 0.1, 0.21, 0.12),
        span("A.1 Test vectors .......... A-1", 0.1, 0.24, 0.8),
        span("Supplement ........ S2", 0.1, 0.27, 0.8),
      ]),
    ).toEqual([
      "Foreword ............ iv",
      "Part I",
      "1 Scope of this standard and the terms that follow ............ 1",
      "Annex A",
      "A.1 Test vectors .......... A-1",
      "Supplement ........ S2",
    ]);
  });

  it("ends an entry at a page number set apart without a leader", () => {
    // LaTeX book contents: chapters have no leader, sections do.
    expect(
      contents([
        span("1 Introduction", 0.1, 0.1, 0.2),
        span("1", 0.88, 0.1, 0.01),
        span("1.1 Background of the problem we study in", 0.12, 0.13, 0.68),
        span("depth . . . . . . . . 2", 0.15, 0.15, 0.74),
        span("1.2 Outline . . . . . . . 5", 0.12, 0.18, 0.77),
      ]),
    ).toEqual([
      "1 Introduction 1",
      "1.1 Background of the problem we study in depth . . . . . . . . 2",
      "1.2 Outline . . . . . . . 5",
    ]);
  });

  it("accepts ellipsis leaders, Chinese ones included", () => {
    expect(
      contents([
        span("第一章 绪论 ⋯⋯⋯⋯⋯⋯ 1", 0.1, 0.1, 0.8),
        span("第二章 方法 ……………… 9", 0.1, 0.13, 0.8),
        span("Appendix … 12", 0.1, 0.16, 0.8),
      ]),
    ).toEqual([
      "第一章 绪论 ⋯⋯⋯⋯⋯⋯ 1",
      "第二章 方法 ……………… 9",
      "Appendix … 12",
    ]);
  });

  it("runs Chinese entries on across a line break without a space", () => {
    const result = blocks([
      span("1.1 这是一个很长的中文目录条目标题需要折", 0.1, 0.1, 0.7),
      span("行显示 ⋯⋯⋯⋯⋯⋯ 12", 0.12, 0.12, 0.78),
      span("1.2 Latin entries still wrap onto a", 0.1, 0.15, 0.7),
      span("second line ........ 14", 0.12, 0.17, 0.78),
    ]);
    expect(result.map((b) => b.text)).toEqual([
      "1.1 这是一个很长的中文目录条目标题需要折行显示 ⋯⋯⋯⋯⋯⋯ 12",
      "1.2 Latin entries still wrap onto a second line ........ 14",
    ]);
    expect(result[0]!.mathText).toBeUndefined();
  });

  it("ends an entry at a right-aligned page number inside a single span", () => {
    // OCR reads each row as one span and collapses the gap to one space.
    const rows = [
      span("1 Introduction 1", 0.1, 0.1, 0.8),
      span("1.1 A background section that wraps onto the", 0.12, 0.13, 0.7),
      span("next line 3", 0.15, 0.15, 0.75),
      span("1.2 Results we compare against those of part I", 0.12, 0.18, 0.78),
      span("and more 12", 0.15, 0.2, 0.75),
      span("2 方法 25", 0.1, 0.23, 0.8),
    ];
    expect(contents(rows, new Set(rows))).toEqual([
      "1 Introduction 1",
      "1.1 A background section that wraps onto the next line 3",
      "1.2 Results we compare against those of part I and more 12",
      "2 方法 25",
    ]);
  });

  it("does not take numbers ending justified prose for page numbers", () => {
    expect(
      contents([
        span("Contents ....... 1", 0.1, 0.1, 0.8),
        span("The method was first proposed by Smith in", 0.1, 0.13, 0.8),
        span("the late nineties and refined over time in", 0.1, 0.15, 0.8),
        span("several studies that were published in 2019", 0.1, 0.17, 0.8),
        span("and later extended to the general setting", 0.1, 0.19, 0.8),
      ]),
    ).toEqual([
      "Contents ....... 1",
      "The method was first proposed by Smith in",
      "the late nineties and refined over time in",
      "several studies that were published in 2019",
      "and later extended to the general setting",
    ]);
  });

  it("keeps a full-width group title set larger than or apart from its entry", () => {
    expect(
      contents([
        span("A.1 Scope ........ A-1", 0.1, 0.1, 0.8),
        span(
          "Annex B (informative) Bibliography of related standards",
          0.1,
          0.13,
          0.75,
          0.015,
        ),
        span("B.1 Drafts ........ B-1", 0.1, 0.16, 0.8),
        span("B.2 Notes ........ B-2", 0.1, 0.19, 0.8),
        span(
          "Annex C (normative) Conformance requirements for devices",
          0.1,
          0.22,
          0.75,
        ),
        // Space below the title, not only above it.
        span("C.1 Tests ........ C-1", 0.1, 0.28, 0.8),
      ]),
    ).toEqual([
      "A.1 Scope ........ A-1",
      "Annex B (informative) Bibliography of related standards",
      "B.1 Drafts ........ B-1",
      "B.2 Notes ........ B-2",
      "Annex C (normative) Conformance requirements for devices",
      "C.1 Tests ........ C-1",
    ]);
  });

  it("merges a wrapped chapter entry set larger and apart from sections", () => {
    expect(
      contents([
        span("1.1 Scope ........ 1", 0.1, 0.1, 0.8),
        span("1.2 Terms ........ 2", 0.1, 0.13, 0.8),
        span(
          "2 A chapter title long enough that it wraps",
          0.1,
          0.18,
          0.75,
          0.0144,
        ),
        span("onto a second line ........ 5", 0.1, 0.2, 0.8, 0.0144),
        span("2.1 Method ........ 6", 0.1, 0.23, 0.8),
        span("2.2 Results ........ 9", 0.1, 0.26, 0.8),
        span("Index ........ xl", 0.1, 0.29, 0.8),
      ]),
    ).toEqual([
      "1.1 Scope ........ 1",
      "1.2 Terms ........ 2",
      "2 A chapter title long enough that it wraps onto a second line ........ 5",
      "2.1 Method ........ 6",
      "2.2 Results ........ 9",
      "Index ........ xl",
    ]);
  });

  it("still merges OCR rows whose box heights vary", () => {
    const rows = [
      span("1.1 Scope ........ 1", 0.1, 0.1, 0.8, 0.011),
      span(
        "1.2 An entry long enough that it wraps onto",
        0.1,
        0.13,
        0.7,
        0.0138,
      ),
      span("a second line ........ 2", 0.12, 0.15, 0.78, 0.0105),
      span("1.3 Terms ........ 4", 0.1, 0.18, 0.8, 0.012),
    ];
    expect(contents(rows, new Set(rows))).toEqual([
      "1.1 Scope ........ 1",
      "1.2 An entry long enough that it wraps onto a second line ........ 2",
      "1.3 Terms ........ 4",
    ]);
  });

  it("keeps one block per line without leaders or set-apart pages", () => {
    expect(
      contents([
        span("1 Introduction", 0.1, 0.1, 0.8),
        span("2 Methods and the materials they rely on", 0.1, 0.13, 0.8),
        span("3 Results", 0.1, 0.16, 0.2),
      ]),
    ).toEqual([
      "1 Introduction",
      "2 Methods and the materials they rely on",
      "3 Results",
    ]);
  });
});
describe("reference lists", () => {
  const line = (text: string, x: number, y: number) => ({
    text,
    bounds: { x, y, width: 0.3, height: 0.02 },
  });
  const references = (spans: ReturnType<typeof line>[]) =>
    readingRegions(
      [
        {
          label: "reference_content",
          confidence: 1,
          order: 0,
          bounds: { x: 0, y: 0, width: 1, height: 1 },
        },
      ],
      spans,
    ).blocks;

  it("splits a numbered bibliography into one block per entry", () => {
    const blocks = references([
      line("pp. 11181–11195.", 0.13, 0.05),
      line("[22] Y. Zhang, Making large", 0.1, 0.1),
      line("models, 2024.", 0.13, 0.13),
      line("[23] R. Yang, GS-KGC:", 0.1, 0.16),
      line("117. Information Fusion.", 0.13, 0.19),
      line("[24] W. Guo, ReaLM.", 0.1, 0.22),
    ]);
    expect(blocks.map((b) => b.text)).toEqual([
      "pp. 11181–11195.",
      "[22] Y. Zhang, Making large models, 2024.",
      "[23] R. Yang, GS-KGC: 117. Information Fusion.",
      "[24] W. Guo, ReaLM.",
    ]);
    const { x, y, width, height } = blocks[1].bounds;
    expect([x, y, width, height].map((n) => +n.toFixed(6))).toEqual([
      0.1, 0.1, 0.33, 0.05,
    ]);
  });

  it("splits an author–year list at its hanging indents", () => {
    const blocks = references([
      line("Chen, L. FrugalGPT: How to", 0.1, 0.1),
      line("reduce cost. 2024.", 0.12, 0.13),
      line("Ding, D. Hybrid LLM: routing.", 0.1, 0.16),
      line("ICLR, 2024.", 0.12, 0.19),
    ]);
    expect(blocks.map((b) => b.text)).toEqual([
      "Chen, L. FrugalGPT: How to reduce cost. 2024.",
      "Ding, D. Hybrid LLM: routing. ICLR, 2024.",
    ]);
  });

  it("keeps a region without entry structure whole", () => {
    const blocks = references([
      line("Chen, L. FrugalGPT: How to", 0.1, 0.1),
      line("reduce cost. 2024. Ding, D.", 0.1, 0.13),
      line("Hybrid LLM: routing. ICLR,", 0.1, 0.16),
      line("2024.", 0.12, 0.19),
    ]);
    expect(blocks.map((b) => b.text)).toEqual([
      "Chen, L. FrugalGPT: How to reduce cost. 2024. Ding, D. Hybrid LLM: routing. ICLR, 2024.",
    ]);
  });

  it("keeps right-aligned labels such as [9] above [10] as entries", () => {
    const blocks = references([
      line("[9] A. First, wrapped", 0.105, 0.1),
      line("onto a second line.", 0.14, 0.13),
      line("[10] B. Second, wrapped", 0.1, 0.16),
      line("onto a second line.", 0.14, 0.19),
      line("[11] C. Third.", 0.1, 0.22),
    ]);
    expect(blocks.map((b) => b.text)).toEqual([
      "[9] A. First, wrapped onto a second line.",
      "[10] B. Second, wrapped onto a second line.",
      "[11] C. Third.",
    ]);
  });

  it("reads the model's entry boxes in place, with the lines they missed", () => {
    const box = (
      label: string,
      order: number,
      y: number,
      height: number,
      width = 0.35,
    ) => ({
      label,
      confidence: 1,
      order,
      bounds: { x: 0.1, y, width, height },
    });
    const { blocks } = readingRegions(
      [
        box("reference", 0, 0.1, 0.2, 0.4),
        // Reading order swaps the first two entries; [3] has no box.
        box("reference_content", 2, 0.1, 0.05),
        box("reference_content", 1, 0.15, 0.05),
        box("reference_content", 3, 0.25, 0.05),
      ],
      [
        line("[1] Alpha.", 0.1, 0.11),
        // A period inside the outer box, past its entry box's right edge.
        {
          text: ".",
          bounds: { x: 0.46, y: 0.11, width: 0.01, height: 0.02 },
        },
        line("[2] Beta.", 0.1, 0.16),
        line("[3] Gamma.", 0.1, 0.21),
        line("[4] Delta.", 0.1, 0.26),
      ],
    );
    // The outer box is not a block; its leftover line is an entry.
    expect(blocks.map((b) => [b.label, b.text])).toEqual([
      ["reference_content", "[1] Alpha. ."],
      ["reference_content", "[2] Beta."],
      ["reference_content", "[3] Gamma."],
      ["reference_content", "[4] Delta."],
    ]);
  });
});
it("keeps inline scripts in a line where scripts outnumber prose spans", () => {
  // Span geometry from a TeX-typeset PDF line: every script glyph is its own
  // PDF.js item, so script spans outnumber the prose runs.
  const spans = (
    [
      ["becomes ˆ", 0.14706, 0.06361, 0.08667, 0.01509],
      ["x", 0.22314, 0.06361, 0.0116, 0.01509],
      ["(", 0.23474, 0.05938, 0.00538, 0.01006],
      ["−", 0.24012, 0.05882, 0.01076, 0.01006],
      [")", 0.25089, 0.05938, 0.00538, 0.01006],
      ["k", 0.23474, 0.0709, 0.0072, 0.01006],
      ["and", 0.26346, 0.06361, 0.03083, 0.01509],
      ["C", 0.30065, 0.06361, 0.01588, 0.01509],
      ["(", 0.31652, 0.06361, 0.00744, 0.01509],
      ["x", 0.32396, 0.06361, 0.0116, 0.01509],
      ["(+)", 0.33556, 0.05938, 0.02153, 0.01006],
      ["k", 0.33556, 0.0709, 0.0072, 0.01006],
      ["−", 0.34311, 0.07034, 0.01076, 0.01006],
      ["1", 0.35387, 0.0709, 0.00692, 0.01006],
      [") becomes", 0.3616, 0.06361, 0.08351, 0.01509],
      ["C", 0.4515, 0.06361, 0.01588, 0.01509],
      ["(", 0.46737, 0.06361, 0.00744, 0.01509],
      ["x", 0.47481, 0.06361, 0.0116, 0.01509],
      ["(", 0.48641, 0.05938, 0.00538, 0.01006],
      ["−", 0.49179, 0.05882, 0.01076, 0.01006],
      [")", 0.50256, 0.05938, 0.00538, 0.01006],
      ["k", 0.48641, 0.0709, 0.0072, 0.01006],
      ["), as shown below:", 0.50875, 0.06361, 0.15375, 0.01509],
    ] as const
  ).map(([text, x, y, width, height]) => ({
    text,
    bounds: { x, y, width, height },
  }));
  const { blocks } = readingRegions(
    [
      {
        label: "text",
        confidence: 1,
        order: 0,
        bounds: { x: 0.14, y: 0.055, width: 0.53, height: 0.03 },
      },
    ],
    spans,
  );
  expect(blocks[0]?.mathText).toBe(
    "becomes ˆ x^{(−)}_{k} and C ( x^{(+)}_{k−1} ) becomes C ( x^{(−)}_{k} ), as shown below:",
  );
});

describe("subfigure labels and bare captions", () => {
  it("absorbs panel letters inside or straddling a captionless figure and expands its bounds", () => {
    const regions = decodeRegions(
      [
        // Full-page chart with no same-page caption ("legend on next page").
        3, 0.5, 15, 13.6, 86, 89, 0,
        // Panel A straddling top edge (~50% overlap), B and C inside.
        7, 0.61, 16, 13.0, 17.7, 14.4, 1,
        7, 0.58, 31, 13.7, 32.5, 15.0, 2,
        7, 0.59, 54, 13.7, 55.6, 15.1, 3,
      ],
      100,
      100,
    );
    const { blocks } = readingRegions(regions, [
      { text: "A", bounds: { x: 0.161, y: 0.131, width: 0.014, height: 0.012 } },
      { text: "B", bounds: { x: 0.311, y: 0.138, width: 0.013, height: 0.011 } },
      { text: "C", bounds: { x: 0.541, y: 0.138, width: 0.014, height: 0.012 } },
    ]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.label).toBe("chart");
    expect(blocks[0]?.bounds.y).toBeCloseTo(0.13);
  });

  it("absorbs subfigure captions sitting just above the main caption instead of treating them as continuations", () => {
    const regions = decodeRegions(
      [
        3, 0.94, 10, 10.8, 88.8, 37.3, 0,
        7, 0.82, 14, 38.5, 26.7, 39.7, 1,
        7, 0.84, 34, 38.5, 46.1, 39.7, 2,
        7, 0.92, 8.4, 40.2, 91.6, 43.2, 3,
      ],
      100,
      100,
    );
    const { blocks } = readingRegions(regions, [
      {
        text: "(d) Nat. lang. inference",
        bounds: { x: 0.141, y: 0.386, width: 0.124, height: 0.01 },
      },
      {
        text: "(e) Sentiment analysis",
        bounds: { x: 0.341, y: 0.386, width: 0.118, height: 0.01 },
      },
      {
        text: "Figure 2: ASV of different attacks.",
        bounds: { x: 0.085, y: 0.404, width: 0.8, height: 0.024 },
      },
    ]);
    expect(blocks.map((b) => b.label)).toEqual(["chart", "figure_title"]);
    expect(blocks[1]?.text).toBe("Figure 2: ASV of different attacks.");
  });

  it("absorbs narrow single-line subfigure labels sitting directly above a figure", () => {
    const regions = decodeRegions(
      [
        7, 0.72, 26.6, 65.3, 28.8, 66.8, 0,
        7, 0.69, 54.2, 65.3, 56.5, 66.8, 1,
        14, 0.9, 17, 67.3, 66.2, 84, 2,
        7, 0.88, 11.4, 85.3, 72.1, 87.9, 3,
      ],
      100,
      100,
    );
    const { blocks } = readingRegions(regions, [
      { text: "(a)", bounds: { x: 0.267, y: 0.654, width: 0.02, height: 0.012 } },
      { text: "(b)", bounds: { x: 0.543, y: 0.654, width: 0.02, height: 0.012 } },
      {
        text: "Fig. 1. Setting for the test problem.",
        bounds: { x: 0.116, y: 0.855, width: 0.6, height: 0.02 },
      },
    ]);
    expect(blocks.map((b) => b.label)).toEqual(["image", "figure_title"]);
    expect(blocks[0]?.bounds.y).toBeCloseTo(0.653);
  });

  it("merges a two-line bare table label with its title line and drops a truly bare label", () => {
    const regions = decodeRegions(
      [
        // Two-line IEEE caption: "Table I" directly above its description.
        7, 0.74, 26.4, 10.0, 30.7, 11.1, 0,
        7, 0.81, 11.7, 11.0, 45.2, 12.3, 1,
        21, 0.95, 8.4, 13.0, 47.9, 30.0, 2,
        // Truly bare "Table 2" with no title line below it.
        7, 0.6, 6.0, 50.0, 10.5, 51.2, 3,
        3, 0.9, 6.0, 52.0, 93.0, 80.0, 4,
      ],
      100,
      100,
    );
    const { blocks } = readingRegions(regions, [
      { text: "Table I", bounds: { x: 0.265, y: 0.101, width: 0.04, height: 0.009 } },
      {
        text: "INITIAL AND TARGET CONFIGURATIONS",
        bounds: { x: 0.118, y: 0.111, width: 0.33, height: 0.01 },
      },
      { text: "Table 2", bounds: { x: 0.061, y: 0.501, width: 0.042, height: 0.01 } },
    ]);
    const titles = blocks.filter((b) => b.label === "figure_title");
    expect(titles).toHaveLength(1);
    expect(titles[0]?.text).toBe("Table I INITIAL AND TARGET CONFIGURATIONS");
  });

  it("keeps short Chinese captions and does not swallow a caption continuation inside a table", () => {
    const regions = decodeRegions(
      [
        14, 0.9, 10, 10, 50, 30, 0,
        7, 0.84, 15, 31, 35, 32.5, 1,
        7, 0.91, 8.5, 50, 91.5, 53, 2,
        21, 0.95, 11, 54, 88.8, 88, 3,
        7, 0.91, 8.4, 70, 48.6, 77, 4,
      ],
      100,
      100,
    );
    const { blocks } = readingRegions(regions, [
      { text: "图 1 结构框架图", bounds: { x: 0.16, y: 0.312, width: 0.18, height: 0.012 } },
      {
        text: "Table 5: Results of Combined Attack.",
        bounds: { x: 0.09, y: 0.505, width: 0.8, height: 0.02 },
      },
      {
        text: "averaged over the 7 injected tasks and 10 LLMs.",
        bounds: { x: 0.09, y: 0.71, width: 0.39, height: 0.05 },
      },
    ]);
    const titles = blocks.filter((b) => b.label === "figure_title").map((b) => b.text);
    expect(titles).toEqual([
      "图 1 结构框架图",
      "Table 5: Results of Combined Attack.",
      "averaged over the 7 injected tasks and 10 LLMs.",
    ]);
  });
});
