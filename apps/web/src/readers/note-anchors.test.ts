// @vitest-environment jsdom
import { expect, it } from "vitest";
import { visibleIn } from "./note-anchors";

const pane = (rect: DOMRect) => {
  const element = document.createElement("div");
  element.getBoundingClientRect = () => rect;
  return element;
};

it("keeps a horizontally scrolled-aside end but not one in a collapsed pane", () => {
  const end = new DOMRect(900, 100, 9, 9);
  // Text scrolled past the pane's right edge still shows its card.
  expect(visibleIn(pane(new DOMRect(0, 0, 400, 600)), end)).toBe(end);
  // The PDF page behind reflowed text is kept mounted at 0 px wide.
  expect(visibleIn(pane(new DOMRect(0, 0, 0, 600)), end)).toBeUndefined();
});
