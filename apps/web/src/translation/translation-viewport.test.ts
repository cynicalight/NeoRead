// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { translationReadingAnchor } from "./translation-viewport";

it.each(["data-translation-block", "data-reflow-block"] as const)(
  "finds %s anchors with a bounded number of geometry reads",
  (attribute) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => new DOMRect(0, 76710, 500, 200);
    const measure = vi.fn(
      (index: number) => new DOMRect(0, index * 100, 500, 80),
    );
    const rows = Array.from({ length: 1024 }, (_, index) => {
      const node = document.createElement("section");
      node.setAttribute(attribute, `row-${index}`);
      node.getBoundingClientRect = () => measure(index);
      return node;
    });
    expect(translationReadingAnchor(host, rows, attribute)).toEqual({
      blockId: "row-768",
      fraction: 0.125,
    });
    expect(measure.mock.calls.length).toBeLessThanOrEqual(11);
    expect(measure.mock.calls.filter(([index]) => index === 768)).toHaveLength(
      1,
    );

    host.getBoundingClientRect = () => new DOMRect(0, 102400, 500, 200);
    expect(translationReadingAnchor(host, rows, attribute)).toBeUndefined();
    expect(translationReadingAnchor(host, rows, attribute, true)).toEqual({
      blockId: "row-1023",
      fraction: 1,
    });
  },
);
