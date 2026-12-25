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
    expect([...result.hidden.keys()]).toEqual([]);
  },
);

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
      ).hidden.keys(),
    ]).toEqual([]);
  }
  expect([
    ...pdfFootnotes(
      [body, five, six],
      new Map(),
      new Map(),
      true,
      false,
    ).hidden.keys(),
  ]).toEqual(["five", "six"]);
});
