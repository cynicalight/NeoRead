import { describe, expect, it, vi } from "vitest";
import type {
  PDFBlock,
  PDFTextRun,
  TranslationBlock,
  TranslationSentence,
} from "@neoread/core";
import { pdfBlockEmphasis, PdfEmphasisCache } from "./pdf-translation-emphasis";

const block: PDFBlock = {
  id: "p1-b1",
  page: 1,
  label: "text",
  bounds: { x: 0.1, y: 0.2, width: 0.4, height: 0.3 },
  text: "",
};

function translated(...sentences: TranslationSentence[]): TranslationBlock {
  return {
    blockId: block.id,
    status: "complete",
    sourceHash: "original",
    sentences,
  };
}

function textRuns(...items: [text: string, bold?: boolean][]): PDFTextRun[] {
  return items.map(([text, bold = false], i) => ({
    text,
    bold,
    x: 0.3,
    y: 0.22 + i / 100,
  }));
}

describe("PDF translation emphasis", () => {
  it.each([
    "abstract",
    "aside_text",
    "content",
    "footnote",
    "vertical_text",
    "vision_footnote",
  ])("preserves bold prose in %s blocks", (label) => {
    const entry = translated({ source: "Our method.", target: "我们的方法。" });
    const runs = textRuns(["Our method.", true]);
    expect(pdfBlockEmphasis({ ...block, label }, entry, runs)).toEqual(["all"]);
  });

  it.each(["reference_content", "display_formula", "image", "header"])(
    "does not infer prose emphasis for %s blocks",
    (label) => {
      const entry = translated({ source: "Figure 1.", target: "图 1。" });
      const runs = textRuns(["Figure 1.", true]);
      expect(pdfBlockEmphasis({ ...block, label }, entry, runs)).toBeUndefined();
    },
  );

  it.each([
    ["Patchifying.", "We use patchifying in the model.", "图像分块。"],
    [
      "Differentiable BA.",
      "Differentiable BA performed well.",
      "可微光束法平差（BA）。",
    ],
    [
      "Single-view Reconstruction.",
      "We did not train for single-view reconstruction.",
      "单视图重建。",
    ],
  ])(
    "marks a repeated run-in heading, without marking the repeated body word",
    (heading, body, target) => {
      const entry = translated(
        { source: heading, target },
        { source: body, target: "同一术语在正文中再次出现。" },
      );
      const result = pdfBlockEmphasis(
        block,
        entry,
        textRuns([heading, true], [body]),
      );
      expect(result?.[0]).toBe("all");
      expect(result?.[1]).toBeUndefined();
    },
  );

  it("aligns with the extracted anchor across a PDF line-break hyphen", () => {
    const entry = translated({
      source: "Feature Extraction.",
      anchor: "Feature Extrac- tion.",
      target: "特征提取。",
    });
    expect(
      pdfBlockEmphasis(block, entry, textRuns(["Feature Extrac- tion.", true])),
    ).toEqual(["all"]);
  });

  it("maps only the emphasized occurrence of a term between sentences", () => {
    const entry = translated(
      { source: "A point map starts here.", target: "点图从这里开始。" },
      { source: "The point map continues here.", target: "该点图延续到这里。" },
    );
    const runs = textRuns(
      ["A point map starts here. The"],
      ["point map", true],
      ["continues here."],
    );
    const result = pdfBlockEmphasis(block, entry, runs);
    expect(result?.[0]).toBeUndefined();
    expect(result?.[1]).toEqual([{ start: 1, end: 3 }]);
  });

  it("retains two bold sentences from a single PDF run", () => {
    const entry = translated(
      { source: "Introduction.", target: "引言。" },
      { source: "Background.", target: "背景。" },
    );
    expect(
      pdfBlockEmphasis(
        block,
        entry,
        textRuns(["Introduction. Background.", true]),
      ),
    ).toEqual(["all", "all"]);
  });

  it.each(["GPT-4", "self-attention", "GPT‑4"])(
    "keeps original target offsets for %s",
    (term) => {
      const entry = translated({
        source: `We use ${term} for this task.`,
        target: `使用 ${term} 完成任务。`,
      });
      const runs = textRuns(["We use"], [term, true], ["for this task."]);
      expect(pdfBlockEmphasis(block, entry, runs)?.[0]).toEqual([
        { start: 3, end: 3 + term.length },
      ]);
    },
  );

  it("does not choose between equivalent literal spellings", () => {
    const entry = translated({
      source: "We use GPT-4.",
      target: "使用 GPT-4 或 GPT 4。",
    });
    const runs = textRuns(["We use"], ["GPT-4", true]);
    expect(pdfBlockEmphasis(block, entry, runs)).toBeUndefined();
  });

  it("keeps a fallback term adjacent to a matched bold heading", () => {
    const entry = translated(
      { source: "Introduction.", target: "引言。" },
      {
        source: "Depth map $D_i$ relates to a pixel.",
        anchor: "Depth map D i relates to a pixel.",
        target: "深度图 $D_i$ 对应一个像素。",
      },
    );
    const runs = textRuns(
      ["Introduction.", true],
      ["Depth map", true],
      ["D relates to a pixel."],
    );
    expect(pdfBlockEmphasis(block, entry, runs)).toEqual([
      "all",
      [{ start: 0, end: 3 }],
    ]);
  });

  it("maps a known inline term even when the whole sentence's PDF anchor differs", () => {
    const entry = translated({
      source: "The depth map $D_i$ relates to a pixel.",
      anchor: "The depth map D i relates to a pixel.",
      target: "深度图 $D_i$ 对应一个像素。",
    });
    const runs = textRuns(
      ["The"],
      ["depth map", true],
      ["D relates to a pixel."],
    );
    expect(pdfBlockEmphasis(block, entry, runs)?.[0]).toEqual([
      { start: 0, end: 3 },
    ]);
  });

  it("keeps unrelated and ambiguous Chinese terms plain", () => {
    const unknown = translated({
      source: "The adaptive gate outperforms the baseline.",
      target: "动态门控优于基线。",
    });
    expect(
      pdfBlockEmphasis(
        block,
        unknown,
        textRuns(
          ["The"],
          ["adaptive gate", true],
          ["outperforms the baseline."],
        ),
      ),
    ).toBeUndefined();
    const repeated = translated({
      source: "A depth map is compared with another depth map.",
      target: "将一张深度图与另一张深度图作比较。",
    });
    expect(
      pdfBlockEmphasis(
        block,
        repeated,
        textRuns(
          ["A"],
          ["depth map", true],
          ["is compared with another depth map."],
        ),
      ),
    ).toBeUndefined();
    const unrelated = translated({
      source: "The depth map illustrates the result.",
      target: "由深度图表展示结果。",
    });
    expect(
      pdfBlockEmphasis(
        block,
        unrelated,
        textRuns(["The"], ["depth map", true], ["illustrates the result."]),
      ),
    ).toBeUndefined();
  });

  it("does not take style from another column", () => {
    const entry = translated({ source: "Introduction.", target: "引言。" });
    expect(
      pdfBlockEmphasis(block, entry, [
        ...textRuns(["Introduction."]),
        { text: "Introduction.", x: 0.72, y: 0.22, bold: true },
      ]),
    ).toBeUndefined();
  });
});

describe("PDF emphasis page cache", () => {
  it("deduplicates page reads and results, and discards older page entries", async () => {
    const read = vi.fn(async () => textRuns(["Introduction.", true]));
    const cache = new PdfEmphasisCache(read);
    const first = cache.page(1);
    expect(cache.page(1)).toBe(first);
    const page = await first;
    const entry = translated({ source: "Introduction.", target: "引言。" });
    const emphasis = page.emphasize(block, entry);
    expect(page.emphasize(block, entry)).toBe(emphasis);
    expect(
      page.emphasize(block, {
        ...entry,
        sentences: [{ source: "Methods.", target: "方法。" }],
      }),
    ).toBeUndefined();
    for (let i = 2; i <= 9; i++) await cache.page(i);
    expect(read.mock.calls).toHaveLength(9);
    await cache.page(1);
    expect(read.mock.calls).toHaveLength(10);
  });

  it("retries after an optional font read fails", async () => {
    const read = vi.fn(async () => textRuns(["Introduction.", true]));
    read.mockRejectedValueOnce(new Error("font unavailable"));
    const cache = new PdfEmphasisCache(read);
    await expect(cache.page(1)).rejects.toThrow("font unavailable");
    await expect(cache.page(1)).resolves.toBeDefined();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

it("aligns an opening heading even when the content stream emits the body first", () => {
  const entry = translated(
    { source: "Depth map.", target: "深度图。" },
    { source: "A depth map starts here.", target: "深度图从这里开始。" },
  );
  const runs = [
    { text: "A depth map starts here.", x: 0.25, y: 0.38, bold: false },
    { text: "Depth map.", x: 0.25, y: 0.23, bold: true },
  ];
  const result = pdfBlockEmphasis(
    { ...block, text: "Depth map. A depth map starts here." },
    entry,
    runs,
  );
  expect(result?.[0]).toBe("all");
  expect(result?.[1]).toBeUndefined();
});

it("leaves repeated runs plain when neither full sentence anchor can be located", () => {
  const entry = translated(
    {
      source: "The first depth map is repaired.",
      target: "第一个深度图已修正。",
    },
    {
      source: "The second depth map is repaired.",
      target: "第二个深度图已修正。",
    },
  );
  expect(
    pdfBlockEmphasis(
      block,
      entry,
      textRuns(["depth map", true], ["x depth map y"]),
    ),
  ).toBeUndefined();
});

it.each([
  ["A depth map is compared with another", "depth map", "."],
  ["A", "depth map", "is compared with another depth map."],
])(
  "requires unambiguous occurrences on the source side as well",
  (before, term, after) => {
    const entry = translated({
      source: "A depth map is compared with another depth map.",
      target: "将该图与另一张深度图作比较。",
    });
    expect(
      pdfBlockEmphasis(block, entry, textRuns([before], [term, true], [after])),
    ).toBeUndefined();
  },
);
