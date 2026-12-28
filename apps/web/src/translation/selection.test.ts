// @vitest-environment jsdom
import { expect, it } from "vitest";
import type { Annotation, PDFBlock, TranslationBlock } from "@neoread/core";
import { translatedSelection } from "./selection";
import { reflowSourceSelection } from "./reflow-selection";
import { translatedAnnotationRanges } from "./annotations";

it("saves only the visible parts of a selection across a folded footnote", () => {
  const host = document.createElement("div");
  const blocks: PDFBlock[] = ["First.", "Note.", "Last."].map((text, i) => ({
    id: String(i),
    page: i + 1,
    text,
    label: i === 1 ? "footnote" : "text",
    bounds: { x: 0, y: 0, width: 1, height: 1 },
  }));
  const row: TranslationBlock = {
    blockId: "0",
    status: "complete",
    sourceHash: "h",
    group: { members: ["0", "1", "2"], generation: "g" },
    sentences: blocks.map((block, i) => ({
      source: block.text,
      target: ["开头。", "脚注。", "结尾。"][i]!,
      parts: [
        {
          blockId: block.id,
          page: block.page,
          text: block.text,
          start: 0,
          end: block.text.length,
          sourceHash: "h",
        },
      ],
    })),
  };
  const select = (side: "source" | "target") => {
    const block = side === "source" ? "reflow-source" : "translation-block";
    const attr = side === "source" ? "source-sentence" : "sentence";
    const nodes = row.sentences.map(
      (s, i) => `<span data-${attr}="${i}">${s[side]}</span>`,
    );
    host.innerHTML = `<section data-${block}="0">${nodes[0]}<span class="pdf-footnote"><button></button><span hidden>${nodes[1]}</span></span>${nodes[2]}</section>`;
    const spans = host.querySelectorAll(`[data-${attr}]`);
    const range = document.createRange();
    range.setStart(spans[0]!.firstChild!, 1);
    range.setEnd(spans[2]!.firstChild!, 2);
    return Object.assign(range, { getBoundingClientRect: () => new DOMRect() });
  };
  const value = translatedSelection(host, select("target"), blocks, [row])!;
  expect(value.selection.text).toBe("头。结尾");
  expect(value.passages.map((p) => p.blockId)).toEqual(["0", "2"]);
  expect(value.selection.location.translation?.ranges).toMatchObject([
    { sentenceIndexes: [0], start: 1, end: 3, quote: "头。" },
    { sentenceIndexes: [2], start: 6, end: 8, quote: "结尾" },
  ]);
  host.querySelector("[hidden]")!.removeAttribute("hidden");
  const mark = {
    location: value.selection.location,
    quote: value.selection.text,
  } as Annotation;
  expect(
    translatedAnnotationRanges(host, [mark], [row]).map((m) =>
      m.range.toString(),
    ),
  ).toEqual(["头。", "结尾"]);
  const source = reflowSourceSelection(
    host,
    select("source"),
    blocks,
    new Map([["0", row]]),
  )!;
  expect(source.text).toBe("irst.La");
  expect(source.location).toMatchObject({
    quote: "irst. La",
    sourceAnchors: [
      { blockId: "0", source: "irst." },
      { blockId: "2", source: "La" },
    ],
  });
});
it("keeps distinct source anchors when a folded sentence interrupts the same block", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<div data-reflow-source="a"><span data-source-sentence="0">Body.Head.</span><span class="pdf-footnote"><span hidden><span data-source-sentence="1">Middle.</span></span></span><span data-source-sentence="2">Tail.End.</span></div>';
  const blocks: PDFBlock[] = ["Body.", "Head.Middle.Tail.", "End."].map(
    (text, i) => ({
      id: ["a", "b", "c"][i]!,
      page: 1,
      label: i === 1 ? "footnote" : "text",
      text,
      bounds: { x: 0, y: 0, width: 1, height: 1 },
    }),
  );
  const part = (i: number, start = 0, end = blocks[i]!.text.length) => ({
    blockId: blocks[i]!.id,
    page: 1,
    start,
    end,
    text: blocks[i]!.text.slice(start, end),
    sourceHash: "h",
  });
  const row: TranslationBlock = {
    blockId: "a",
    sourceHash: "h",
    status: "complete",
    group: { members: ["a", "b", "c"], generation: "g" },
    sentences: [
      [part(0), part(1, 0, 5)],
      [part(1, 5, 12)],
      [part(1, 12), part(2)],
    ].map((parts) => ({
      source: parts.map((p) => p.text).join(""),
      target: "译文",
      parts,
    })),
  };
  const range = document.createRange();
  range.setStart(
    host.querySelector('[data-source-sentence="0"]')!.firstChild!,
    5,
  );
  range.setEnd(
    host.querySelector('[data-source-sentence="2"]')!.firstChild!,
    5,
  );
  Object.assign(range, { getBoundingClientRect: () => new DOMRect() });
  const capture = () =>
    reflowSourceSelection(host, range, blocks, new Map([["a", row]]))!.location;
  expect(capture()).toMatchObject({
    quote: "Head. Tail.",
    sourceAnchors: [
      { blockId: "b", start: 0, end: 5, source: "Head." },
      { blockId: "b", start: 12, end: 17, source: "Tail." },
    ],
  });
  host.querySelector("[hidden]")!.removeAttribute("hidden");
  expect(capture()).toMatchObject({
    quote: "Head.Middle.Tail.",
    sourceAnchors: [
      { blockId: "b", start: 0, end: 17, source: "Head.Middle.Tail." },
    ],
  });
});
it("does not include a sentence merely touched at its start boundary", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<section data-translation-block="a"><span data-sentence="0">第一句。</span><span data-sentence="1">第二句。</span></section>';
  const nodes = host.querySelectorAll("span"),
    range = document.createRange();
  range.setStart(nodes[0].firstChild!, 1);
  range.setEnd(nodes[1].firstChild!, 0);
  Object.assign(range, {
    getBoundingClientRect: () => new DOMRect(0, 0, 100, 20),
  });
  const block: PDFBlock = {
    id: "a",
    page: 1,
    label: "text",
    text: "First. Second.",
    bounds: { x: 0, y: 0, width: 1, height: 1 },
  };
  const translation: TranslationBlock = {
    blockId: "a",
    sourceHash: "hash",
    status: "complete",
    sentences: [
      { source: "First.", target: "第一句。" },
      { source: "Second.", target: "第二句。" },
    ],
  };
  const value = translatedSelection(host, range, [block], [translation])!;
  expect(value.links).toEqual([{ blockId: "a", sentenceIndexes: [0] }]);
  expect(value.passages[0].sources).toEqual(["First."]);
});
it("keeps all sentences and annotation ranges when a selection crosses paragraphs", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<section data-translation-block="a"><span data-sentence="0">第一句。</span><span data-sentence="1">第二句。</span></section><section data-translation-block="b"><span data-sentence="0">第三句。</span></section>';
  const blocks: PDFBlock[] = [
    {
      id: "a",
      page: 1,
      label: "text",
      text: "First. Second.",
      bounds: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 },
    },
    {
      id: "b",
      page: 1,
      label: "text",
      text: "Third.",
      bounds: { x: 0.1, y: 0.3, width: 0.3, height: 0.1 },
    },
  ];
  const translations: TranslationBlock[] = [
    {
      blockId: "a",
      sourceHash: "a-hash",
      status: "complete",
      sentences: [
        { source: "First.", target: "第一句。" },
        { source: "Second.", target: "第二句。" },
      ],
    },
    {
      blockId: "b",
      sourceHash: "b-hash",
      status: "complete",
      sentences: [{ source: "Third.", target: "第三句。" }],
    },
  ];
  const nodes = host.querySelectorAll("span"),
    range = document.createRange();
  range.setStart(nodes[1].firstChild!, 0);
  range.setEnd(nodes[2].firstChild!, 4);
  Object.assign(range, {
    getBoundingClientRect: () => new DOMRect(0, 0, 100, 100),
  });
  const result = translatedSelection(host, range, blocks, translations)!;
  expect(result.links).toEqual([
    { blockId: "a", sentenceIndexes: [1] },
    { blockId: "b", sentenceIndexes: [0] },
  ]);
  expect(result.passages.map((p) => p.sourceOffset)).toEqual([6, 0]);
  expect(result.selection.text).toBe("第二句。第三句。");
  expect(result.selection.location.translation?.ranges?.[0]).toMatchObject({
    sourceText: "Second.",
    targetText: "第一句。第二句。",
    renderedText: "第一句。第二句。",
    wholeSentence: true,
  });
  const annotation = {
    id: "n",
    documentId: "doc",
    kind: "highlight",
    quote: result.selection.text,
    location: result.selection.location,
    note: "",
    color: "yellow",
    createdAt: "",
  } as Annotation;
  expect(
    translatedAnnotationRanges(host, [annotation], translations).map((r) =>
      r.range.toString(),
    ),
  ).toEqual(["第二句。", "第三句。"]);
});

it("extracts only translated text across intervening EPUB source paragraphs", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<section data-translation-block="a"><span data-sentence="0">第一段译文。</span></section><p>Intervening source text.</p><section data-translation-block="b"><span data-sentence="0">第二段译文。</span></section>';
  const nodes = host.querySelectorAll("span"),
    range = document.createRange();
  range.setStart(nodes[0].firstChild!, 2);
  range.setEnd(nodes[1].firstChild!, 3);
  Object.assign(range, {
    getBoundingClientRect: () => new DOMRect(0, 0, 100, 100),
  });
  const blocks = ["a", "b"].map((id) => ({
    id,
    label: "text",
    text: "Source.",
    location: {
      type: "epub" as const,
      href: "chapter",
      blockId: id,
      start: 0,
      end: 7,
    },
  }));
  const translations: TranslationBlock[] = blocks.map((b, i) => ({
    blockId: b.id,
    status: "complete",
    sourceHash: b.id,
    sentences: [{ source: b.text, target: nodes[i].textContent! }],
  }));
  const value = translatedSelection(host, range, blocks, translations)!;
  expect(value.selection.text).toBe("段译文。\n\n第二段");
  expect(
    value.selection.location.translation!.ranges!.map((r) => ({
      blockId: r.blockId,
      start: r.start,
      end: r.end,
    })),
  ).toEqual([
    { blockId: "a", start: 2, end: 6 },
    { blockId: "b", start: 0, end: 3 },
  ]);
});
