import { expect, it } from "vitest";
import type { ReadingLevel } from "@neoread/api";
import type { PDFBlock } from "@neoread/core";
import example from "../../../server/internal/neoread/example-paper/analysis/manifest.json";
import {
  levelBatches,
  levelParagraphs,
  localExtract,
  paperSentences,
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
