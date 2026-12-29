import { expect, it } from "vitest";
import type { PDFBlock } from "@neoread/core";
import { pdfFootnotes } from "./pdf-footnotes";

const block = (id: string, text: string, label = "text"): PDFBlock => ({
  id,
  text,
  label,
  page: 1,
  bounds: { x: 0, y: 0, width: 1, height: 0.1 },
});

it.each([
  ["10^{20}.", "20"],
  ["A value d^{2}.", "2"],
  ["Area in cm².", "2"],
  ["Volume 12mm³.", "3"],
  ["Area in km^{2}.", "2"],
  ["Data 5.", "5"],
  ["Data⁵,⁶.", "5"],
  ["One⁵. More⁵.", "5"],
  ["Name∗.", "∗"],
  ["Name†.", "†"],
  ["Name‡.", "‡"],
])(
  "leaves ambiguous, missing, symbolic or mathematical notes in place for %s",
  (text, number) => {
    const result = pdfFootnotes(
      [block("body", text), block("note", `${number} Contents`, "footnote")],
      new Map(),
      new Map(),
      true,
      false,
    );
    expect([...result.parents.keys()]).toEqual([]);
    expect([...result.ids]).toEqual(["note"]);
    expect(result.ordered.map((b) => b.id)).toEqual(["body", "note"]);
  },
);

it("matches complete restored TeX markers before citation rendering", () => {
  const body = { ...block("body", "Data 5,6."), mathText: "Data^{5,6}." };
  const source = String.raw`Data$^{\text{5,6}}$.`;
  const target = String.raw`数据$^{\text{5,6}}$。`;
  const result = pdfFootnotes(
    [
      body,
      block("a", "5 First", "footnote"),
      block("b", "6 Second", "footnote"),
    ],
    new Map([
      [
        "body",
        {
          blockId: "body",
          sourceHash: "hash",
          status: "complete",
          sentences: [{ source, target, anchor: body.text }],
        },
      ],
    ]),
    new Map(),
    true,
    true,
  );
  const group = result.rows.get("body")?.[0];
  expect(group?.notes.map((note) => note.id)).toEqual(["a", "b"]);
  for (const [mark, sentence] of [
    [group?.source, source],
    [group?.target, target],
  ] as const) {
    expect(mark?.label).toBe("5,6");
    expect(sentence.slice(mark?.start, mark?.end)).toBe(
      String.raw`$^{\text{5,6}}$`,
    );
  }
});

it("keeps prose visible and folds only notes-only units without sentence boundaries", () => {
  const blocks = [
    block("body", "First."),
    block("a", "† Note", "vision_footnote"),
    block("b", "Second", "footnote"),
    block("c", "Continued", "footnote"),
  ];
  const result = pdfFootnotes(
    blocks,
    new Map(
      [
        ["body", "a"],
        ["b", "c"],
      ].map((members) => [
        members[0]!,
        {
          blockId: members[0]!,
          sourceHash: "hash",
          status: "complete" as const,
          group: { generation: "g", members },
          sentences: [{ source: "Combined", target: "合并" }],
        },
      ]),
    ),
    new Map(),
    false,
    true,
    new Map([
      ["a", "body"],
      ["c", "b"],
    ]),
  );
  expect([...result.ids]).toEqual(["b"]);
  expect(result.ordered.map((b) => b.id)).toEqual(["body", "b"]);
  expect(result.rows.size).toBe(0);
});
it("does not offer a toggle for a note inseparable from prose, including a note-first owner", () => {
  for (const blocks of [
    [block("a", "Prose"), block("b", "Note", "footnote")],
    [block("a", "Note", "footnote"), block("b", "Prose")],
  ]) {
    const group = { generation: "g", members: ["a", "b"] };
    const parts = blocks.map((b) => ({
      blockId: b.id,
      page: b.page,
      sourceHash: "hash",
      text: b.text,
      start: 0,
      end: b.text.length,
    }));
    const result = pdfFootnotes(
      blocks,
      new Map([
        [
          "a",
          {
            blockId: "a",
            sourceHash: "hash",
            group,
            status: "complete",
            sentences: [{ source: "Combined", target: "合并", parts }],
          },
        ],
      ]),
      new Map(),
      true,
      true,
      new Map([["b", "a"]]),
    );
    expect(result.ids.size).toBe(0);
    expect(result.ordered).toEqual([blocks[0]]);
  }
});

it("keeps two notes independently addressable when every translated sentence belongs to a single note", () => {
  const blocks = [
    block("a", "First", "footnote"),
    block("b", "Second", "vision_footnote"),
  ];
  const group = { generation: "g", members: ["a", "b"] };
  const sentences = blocks.map((b) => ({
    source: b.text,
    target: b.text,
    parts: [
      {
        blockId: b.id,
        page: 1,
        sourceHash: "hash",
        text: b.text,
        start: 0,
        end: b.text.length,
      },
    ],
  }));
  const result = pdfFootnotes(
    blocks,
    new Map([
      [
        "a",
        {
          blockId: "a",
          sourceHash: "hash",
          group,
          status: "complete",
          sentences,
        },
      ],
    ]),
    new Map(),
    true,
    true,
    new Map([["b", "a"]]),
  );
  expect([...result.ids]).toEqual(["a", "b"]);
  expect(result.ranges.get("a")?.get(1)?.id).toBe("b");
  expect(result.ordered).toEqual([blocks[0]]);
});

it("requires a unique note on the same page and preserves an incomplete group", () => {
  const body = { ...block("body", "Data 5,6."), mathText: "Data^{5},^{6}." };
  const five = block("five", "5 Explanation", "footnote");
  const six = block("six", "6 Explanation", "vision_footnote");
  for (const notes of [
    [five, { ...six, page: 2 }],
    [five, six, { ...six, id: "duplicate" }],
  ]) {
    expect([
      ...pdfFootnotes(
        [body, ...notes],
        new Map(),
        new Map(),
        true,
        false,
      ).parents.keys(),
    ]).toEqual([]);
  }
  expect([
    ...pdfFootnotes(
      [body, five, six],
      new Map(),
      new Map(),
      true,
      false,
    ).parents.keys(),
  ]).toEqual(["five", "six"]);
});
