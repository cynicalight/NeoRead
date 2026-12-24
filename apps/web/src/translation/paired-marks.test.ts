// @vitest-environment jsdom
import { expect, it } from "vitest";
import type {
  Annotation,
  EPUBReadingBlock,
  ReaderAdapter,
  TranslationBlock,
} from "@neoread/core";
import { pairedMarks } from "./paired-marks";
import { translatedSentenceRanges } from "./sentence-links";

const book: EPUBReadingBlock[] = ["Same. Same. End.", "One. Two. Last."].map(
  (text, i) => ({
    id: String(i),
    label: "text",
    text,
    location: { type: "epub", href: `${i}.xhtml` },
  }),
);
const data: TranslationBlock[] = [
  {
    blockId: "0",
    status: "complete",
    sourceHash: "a",
    sentences: [
      { source: "Same.", target: "甲。" },
      { source: "Same.", target: "乙。丙。" },
      { source: "End.", target: "丁。" },
    ],
  },
  {
    blockId: "1",
    status: "complete",
    sourceHash: "b",
    sentences: [
      { source: "One. Two.", target: "合并。" },
      { source: "Last.", target: "尾。" },
    ],
  },
];
const bounds = { x: 0, y: 0, width: 1, height: 1 };
function project(location: Annotation["location"], translations = data) {
  const host = document.createElement("div");
  host.innerHTML = data
    .map(
      (t) =>
        `<section data-translation-block="${t.blockId}">${t.sentences.map((s, i) => `<span data-sentence="${i}">${s.target}</span>`).join("")}</section>`,
    )
    .join("");
  const annotation: Annotation = {
    id: "only",
    documentId: "doc",
    kind: "highlight",
    color: "#e6b94c",
    quote: "Same",
    note: "",
    createdAt: "",
    location,
  };
  const blocks =
    location.type === "epub"
      ? book
      : book.map(({ text, id }, i) => ({
          text,
          id,
          label: "text",
          page: i + 1,
          bounds,
        }));
  return pairedMarks(
    [annotation],
    [],
    blocks,
    translations,
    {} as ReaderAdapter,
    () => [],
    (id, i) => translatedSentenceRanges(host, id, i),
  ).map((m) => m.range.toString());
}
it("maps a half-open slice to the second repeated unit, including every target sentence", () => {
  const loc = { ...book[0].location, blockId: "0", start: 7, end: 12 };
  expect(project(loc)).toEqual(["乙。丙。"]);
  expect(project(loc, [])).toEqual([]);
  expect(project(loc, [{ ...data[0], status: "running" }])).toEqual([]);
  expect(
    project(loc, [{ ...data[0], sentences: data[0].sentences.slice(1) }]),
  ).toEqual([]);
});
it("projects a continuation-page selection to its own sentence in the first row", () => {
  const group = { generation: "g", members: ["0", "1"] };
  const rows = data.map((row, i) => ({
    ...row,
    group,
    sentences: i
      ? []
      : row.sentences.map((s, j) => ({
          ...s,
          parts: [
            {
              blockId: j ? "1" : "0",
              page: j ? 2 : 1,
              sourceHash: j ? "b" : "a",
              start: j === 2 ? 5 : 0,
              end: j === 2 ? 9 : 5,
              text: j === 2 ? "Two." : "One. ",
            },
          ],
        })),
  }));
  expect(
    project(
      {
        type: "pdf",
        page: 2,
        sourceAnchors: [
          { blockId: "1", page: 2, bounds, source: "Two.", start: 5, end: 9 },
        ],
      },
      rows,
    ),
  ).toEqual(["丁。"]);
  const legacy = (source: string) =>
    project(
      {
        type: "pdf",
        page: 2,
        sourceAnchors: [{ blockId: "1", page: 2, bounds, source }],
      },
      rows,
    );
  // "One." is also present on the first page, outside the saved member.
  expect(legacy("One.")).toEqual(["乙。丙。"]);
  expect(legacy("One. Two.")).toEqual(["乙。丙。", "丁。"]);
  expect(legacy(".")).toEqual([]);
  expect(legacy("missing")).toEqual([]);
  const saved = (text: string, source: string, start: number) =>
    project(
      {
        type: "pdf",
        page: 2,
        sourceAnchors: [
          {
            blockId: "1",
            page: 2,
            bounds,
            text,
            source,
            start,
            end: start + source.length,
          },
        ],
      },
      rows,
    );
  expect(saved("Old sentence.", "Old", 0)).toEqual([]);
  expect(saved("Two. One.", "Two.", 0)).toEqual(["丁。"]);
  expect(saved("Two. One.", ".", 3)).toEqual([]);
  expect(saved("One. Two.", ".", 8)).toEqual(["丁。"]);
  expect(saved("One. Two.", ".", 0)).toEqual([]);
});

it("takes the union of matched units across EPUB chapters and PDF reflow pages", () => {
  const expected = ["乙。丙。", "丁。", "合并。"];
  expect(
    project({
      ...book[0].location,
      blockId: "0",
      endBlockId: "1",
      endHref: "1.xhtml",
      start: 7,
      end: 6,
    }),
  ).toEqual(expected);
  expect(
    project({
      type: "pdf",
      page: 1,
      sourceAnchors: [
        {
          blockId: "0",
          page: 1,
          bounds,
          source: "ame. End.",
          text: book[0].text,
          start: 7,
          end: 16,
        },
        {
          blockId: "1",
          page: 2,
          bounds,
          source: "One. T",
          text: book[1].text,
          start: 0,
          end: 6,
        },
      ],
    }),
  ).toEqual(expected);
});
