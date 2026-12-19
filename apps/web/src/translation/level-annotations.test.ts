// @vitest-environment jsdom
import { expect, it } from "vitest";
import type { Annotation, PDFBlock } from "@neoread/core";
import { levelAnnotationRanges, levelSelection } from "./level-annotations";

it("anchors a multi-paragraph excerpt only to matching wording, language and detail", () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<article class="level-paper" data-side="target" data-detail="key"><div data-level-excerpt="b1">方法是<b>注意力</b></div><button>展开</button><div data-level-excerpt="b2">降低开销。</div></article>';
  const paper = host.firstElementChild as HTMLElement;
  const selection = document.createRange();
  selection.setStart(paper.querySelector("b")!.firstChild!, 0);
  selection.setEnd(paper.lastChild!.firstChild!, 2);
  Object.assign(selection, {
    getBoundingClientRect: () => new DOMRect(20, 10, 10, 10),
  });
  const result = levelSelection(host, selection, [
    { id: "b1", page: 2, bounds: { x: 0, y: 0.5 } } as PDFBlock,
  ])!;
  expect(result.text).toBe("注意力\n\n降低");
  expect(result.location).toMatchObject({
    page: 2,
    reflowBlockId: "b1",
    level: { side: "target", detail: "key" },
  });
  const marks = [
    { kind: "underline", location: result.location },
  ] as Annotation[];
  const ranges = () =>
    levelAnnotationRanges(host, marks).map(({ range }) => range.toString());
  expect(ranges()).toEqual(["注意力", "降低"]);
  paper.dataset.side = "source";
  expect(ranges()).toEqual([]);
  paper.dataset.side = "target";
  paper.dataset.detail = "point";
  expect(ranges()).toEqual([]);
  paper.dataset.detail = "key";
  paper.lastChild!.textContent = "提高效率。";
  expect(ranges()).toEqual(["注意力"]);
});
