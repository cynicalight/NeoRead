// @vitest-environment jsdom
import { expect, it } from "vitest";
import type { PDFBlock, TranslationBlock } from "@neoread/core";
import { annotationRequests } from "../annotations";
import { readingContext } from "../chat/reading-context";
import { sourceEPUBSelection } from "../readers/epub-web-location";
import { reflowSourceSelection } from "./reflow-selection";
import { translatedSelection } from "./selection";

const blocks: PDFBlock[] = ["a", "b", "c"].map((id) => ({
  id,
  page: 1,
  label: "text",
  text: id,
  bounds: { x: 0, y: 0, width: 1, height: 1 },
}));
const book = blocks.map((b) => ({
  ...b,
  location: {
    type: "epub" as const,
    href: "chapter.xhtml",
    blockId: b.id,
    start: 0,
    end: 1,
  },
}));
const saved: TranslationBlock[] = blocks.map(({ id }) => ({
  blockId: id,
  sourceHash: id,
  status: "complete",
  sentences: [{ source: id, target: "saved-" + id }],
}));

function fixture() {
  const host = document.createElement("div");
  host.innerHTML =
    '<section data-translation-block="a"><span data-sentence="0">saved-a</span></section><section data-translation-block="b"><div class="translation-complete" data-preview="true"><span>temporary</span></div></section><section data-translation-block="c"><span data-sentence="0">saved-c</span></section>';
  const nodes = host.querySelectorAll("span");
  function select(from: number, to: number, end = 5) {
    const range = document.createRange();
    range.setStart(nodes.item(from).firstChild!, 0);
    range.setEnd(nodes.item(to).firstChild!, end);
    return Object.assign(range, {
      getBoundingClientRect: () => new DOMRect(0, 0, 100, 20),
    });
  }
  return { host, select };
}

it.each([
  [0, 1],
  [1, 2],
  [0, 2],
  [1, 1],
])("rejects selections with provisional text from row %i to %i", (from, to) => {
  const { host, select } = fixture();
  const range = select(from, to);
  expect(range.toString()).toContain("tempo");
  // The middle paragraph has an older saved translation during retranslation.
  expect(translatedSelection(host, range, blocks, saved)).toBeUndefined();
  expect(translatedSelection(host, range, book, saved)).toBeUndefined();
});

it("keeps adjacent saved quotes usable without sending preview text as nearby context", async () => {
  const { host, select } = fixture();
  for (const range of [select(0, 1, 0), select(2, 2, 7)]) {
    const result = translatedSelection(host, range, blocks, saved)?.selection;
    if (!result) throw Error("saved quote dropped");
    expect(result.text).toBe(range.toString());
    expect(JSON.stringify(result)).not.toContain("temporary");
    const requests = annotationRequests(
      "highlight",
      result,
      result.location,
      "",
      "yellow",
    );
    expect(requests.map((r) => r.quote)).toEqual([result.text]);
    const chat = await readingContext(undefined, [result], false, false);
    expect(chat.references.map((r) => r.text)).toEqual([result.text]);
    expect(chat.context).toContain(result.text);
    expect(chat.context).not.toContain("temporary");
  }
  const middle = host.querySelector<HTMLElement>("[data-preview]")!;
  middle.removeAttribute("data-preview");
  const sentence = middle.querySelector("span")!;
  sentence.dataset.sentence = "0";
  sentence.textContent = "saved-b";
  const restored = translatedSelection(host, select(0, 2, 7), blocks, saved);
  expect(restored?.selection.text).toBe("saved-asaved-bsaved-c");
  expect(restored?.links.map((l) => l.blockId)).toEqual(["a", "b", "c"]);
});

it("does not fall back to a mixed source quote in PDF or EPUB reflow", () => {
  const { host, select } = fixture();
  const first = host.querySelector("span")!;
  first.dataset.reflowSource = "a";
  first.dataset.epubRun = "a";
  first.textContent = "a";
  const range = select(0, 1);
  expect(reflowSourceSelection(host, range, blocks)).toBeUndefined();
  expect(sourceEPUBSelection(host, range, book)).toBeUndefined();
});
