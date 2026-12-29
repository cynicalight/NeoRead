import { expect, it } from "vitest";
import type { ReadingLevel } from "@neoread/api";
import type { PDFBlock } from "@neoread/core";
import example from "../../../server/internal/neoread/example-paper/analysis/manifest.json";
import {
  levelBatches,
  levelParagraphs,
  localExtract,
  paperSentences,
  paperExtras,
  quoteTranslation,
} from "./reading-levels";

it("keeps original sentences including spaces, decimal scores, references and inline math", () => {
  const source =
    "  See Fig. 2 for details. We achieve 28 . 4 BLEU. Observe $x. Y$ here. 这是第一句。第二句！";
  const parts = paperSentences(source);
  expect(parts.join("")).toBe(source);
  expect(parts.map((s) => s.trim())).toEqual([
    "See Fig. 2 for details.",
    "We achieve 28 . 4 BLEU.",
    "Observe $x. Y$ here.",
    "这是第一句。",
    "第二句！",
  ]);
  expect(paperSentences(" \n")).toEqual([]);
});
it("extracts a quantitative finding locally with no rewrites", () => {
  const sentences = paperSentences(
    "We use a baseline. The Transformer achieves 28.4 BLEU. Training takes three days. Earlier methods use recurrence.",
  );
  const result = localExtract(sentences);
  expect(result.takeaway).toBe("The Transformer achieves 28.4 BLEU.");
  expect(result.evidence).toContain(result.takeaway);
  expect(
    result.evidence.every((q) => sentences.some((s) => s.trim() === q)),
  ).toBe(true);
  expect(
    localExtract(paperSentences("实验结果表明，准确率提高了三个百分点。"))
      .topic,
  ).toContain("实验");
});
it("retains the sample paper's BLEU finding and filters function words from topics", () => {
  const paragraphs = levelParagraphs(example.blocks);
  const finding = localExtract(paragraphs.get("p8-b6")!.sentences);
  expect(finding.takeaway).toContain("BLEU score of 28 . 4");
  expect(finding.topic).toContain("BLEU");
  for (const { blockId, sentences } of paragraphs.values()) {
    expect(sentences.join("")).toBe(
      example.blocks.find((b) => b.id === blockId)?.text,
    );
    expect(localExtract(sentences).topic.split(" · ")).not.toContainEqual(
      expect.stringMatching(/^(on|to|of|in|is|we|the|each)$/i),
    );
  }
});
it("only pairs a quote with an exact extracted translation anchor", () => {
  const translation = {
    status: "complete" as const,
    blockId: "one",
    sourceHash: "hash",
    sentences: [
      { source: "28.4 BLEU.", anchor: "28 . 4 BLEU.", target: "28.4 分。" },
      { source: "A second sentence.", target: "第二句。" },
    ],
  };
  expect(quoteTranslation("28 . 4 BLEU.", translation)).toBe("28.4 分。");
  expect(quoteTranslation("28.4 BLEU. A second sentence.", translation)).toBe(
    "28.4 分。第二句。",
  );
  expect(quoteTranslation("4 BLEU.", translation)).toBeUndefined();
  expect(
    quoteTranslation("28.4 BLEU.", { ...translation, status: "failed" }),
  ).toBe("28.4 分。");
  expect(
    quoteTranslation("28.4 BLEU.", { ...translation, status: "running" }),
  ).toBeUndefined();
});
it("batches inside sections, skips assets and resumes only matching sources", () => {
  const block = (
    id: string,
    label = "text",
    text = "Some text.",
  ): PDFBlock => ({
    id,
    label,
    text,
    page: 1,
    bounds: { x: 0.2, y: 0.2, height: 0.25, width: 0.4 },
  });
  const blocks = [
    block("title", "doc_title"),
    block("byline", "text", "Name test@example.org"),
    block("a", "abstract"),
    block("one"),
    block("fig", "image"),
    block("eq", "display_formula"),
    block("h", "paragraph_title"),
    block("b"),
    block("c"),
    block("ref", "reference_content"),
  ];
  const paragraphs = levelParagraphs(blocks);
  const saved = new Map([
    ["one", { source: "Some text." } as ReadingLevel],
    ["b", { source: "stale text" } as ReadingLevel],
  ]);
  expect(
    levelBatches(blocks, paragraphs, saved).map((batch) =>
      batch.map((p) => p.blockId),
    ),
  ).toEqual([["a"], ["b", "c"]]);
  const long = Array.from({ length: 18 }, (_, i) => block(String(i)));
  expect(
    levelBatches(long, levelParagraphs(long), new Map()).map((b) => b.length),
  ).toEqual([8, 8, 2]);
});

it.each([
  ["We propose a new method for video classification.", "method"],
  ["Experiments show that our model achieves 28.4 BLEU.", "result"],
  ["The main limitation is the memory cost.", "limitation"],
  ["How can we reduce memory consumption?", "question"],
  ["Previous work studied attention mechanisms.", "background"],
  ["本研究提出一种新的编码方法。", "method"],
  ["实验表明，准确率提高了三个点。", "result"],
  ["该方法仍然无法处理长序列。", "limitation"],
  ["We use a batch size of 64.", "method"],
])(
  "recognizes the rhetorical role of %s without calling the model",
  (text, role) => {
    expect(localExtract([text]).role).toBe(role);
  },
);

it("keeps a second piece of context for short paragraphs and ranks complete terms", () => {
  const example = localExtract([
    "Previous work used recurrent networks.",
    "We propose multi-head attention.",
  ]);
  expect(example.takeaway).toBe("We propose multi-head attention.");
  expect(example.evidence).toHaveLength(2);
  expect(example.topic).toMatch(/multi-head attention/i);
  expect(
    localExtract(["本文提出多头注意力机制，用于序列建模。"]).topic,
  ).toContain("多头注意力");
});

it("keeps decimal metric thresholds in the paper and groups actual emails", () => {
  const rows = [
    "We report mAP@0.5 and IoU@0.75.",
    "precision@0.50:0.95 improved.",
    "Contact first.last@lab2.example.edu",
  ].map((text, i): PDFBlock => ({
    id: String(i),
    page: 1,
    label: "text",
    text,
    bounds: { x: 0, y: 0, width: 1, height: 0.1 },
  }));
  expect([...paperExtras(rows).keys()]).toEqual(["2"]);
  expect([...levelParagraphs(rows).keys()]).toEqual(["0", "1"]);
});

it("groups contiguous footnotes and author credits separately", () => {
  const extras = paperExtras(example.blocks);
  expect(extras.get("p1-b10")).toEqual({ first: "p1-b4", kind: "authors" });
  expect(extras.get("p1-b15")).toEqual({ first: "p1-b13", kind: "footnotes" });
  expect(extras.has("p1-b12")).toBe(false);
  expect(localExtract(["编码器：编码器由六层堆叠而成。"]).topic).toBe("编码器");
});

it("uses the paragraph's definition instead of isolated words in the selected sentence", () => {
  const topics = [
    ["编码器：编码器由六层堆叠而成。每一层包含两个子层。", "编码器"],
    ["模型采用编码器—解码器结构。第二句解释计算细节。", "编码器—解码器"],
    [
      "注意力函数可以描述为：将一个查询映射为输出。输出通过加权求和计算得到。",
      "注意力函数",
    ],
    ["我们将这种方法称为“自适应采样”。", "自适应采样"],
    [
      "本文认为，Transformer 是首个不使用与序列对齐的 RNN 的模型。",
      "Transformer",
    ],
    ["我们使用一种新的采样策略。这一策略的效果将在下一节讨论。", "采样策略"],
  ];
  for (const [text, topic] of topics)
    expect(localExtract(paperSentences(text)).topic).toBe(topic);
});
