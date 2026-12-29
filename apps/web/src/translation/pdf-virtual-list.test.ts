import { describe, expect, it } from "vitest";
import type { PDFBlock } from "@neoread/core";
import { PDFVirtualMetrics } from "./pdf-virtual-list";

function makeBlocks(count: number): PDFBlock[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `b-${i}`,
    page: Math.floor(i / 10) + 1,
    index: i % 10,
    label: "text",
    text: "Paragraph text ".repeat(8),
    bounds: { x: 0.1, y: (i % 10) * 0.09, width: 0.8, height: 0.08 },
  }));
}

describe("PDFVirtualMetrics", () => {
  it("computes O(log N) visible ranges and exact total height", () => {
    const metrics = new PDFVirtualMetrics();
    metrics.sync(makeBlocks(500), false);
    expect(metrics.count).toBe(500);
    expect(metrics.totalHeight).toBeGreaterThan(20000);

    const topRange = metrics.visibleRange(0, 800, 400);
    expect(topRange.start).toBe(0);
    expect(topRange.end).toBeLessThan(40);

    const midOffset = metrics.offsetOf(250);
    const midRange = metrics.visibleRange(midOffset, 800, 400);
    expect(midRange.start).toBeLessThanOrEqual(250);
    expect(midRange.end).toBeGreaterThan(250);
    expect(midRange.end - midRange.start).toBeLessThan(45);
  });

  it("interleaves offscreen keep-mounted runs with exact spacers", () => {
    const metrics = new PDFVirtualMetrics();
    metrics.sync(makeBlocks(200), false);
    const segments = metrics.buildSegments(100, 120, [
      { start: 10, end: 15 },
      { start: 118, end: 125 },
      { start: 180, end: 181 },
    ]);

    // Expected: spacer[0..10], run[10..15], spacer[15..100], run[100..125], spacer[125..180], run[180..181], spacer[181..200]
    expect(segments.map((s) => s.type)).toEqual([
      "spacer",
      "run",
      "spacer",
      "run",
      "spacer",
      "run",
      "spacer",
    ]);
    const totalFromSegments = segments.reduce((sum, seg) => {
      if (seg.type === "spacer") return sum + seg.height;
      return sum + (metrics.offsetOf(seg.end) - metrics.offsetOf(seg.start));
    }, 0);
    expect(totalFromSegments).toBe(metrics.totalHeight);
  });

  it("tracks above-anchor delta when measured heights update", () => {
    const metrics = new PDFVirtualMetrics();
    metrics.sync(makeBlocks(100), false);
    const before10 = metrics.heightOf(10);
    const before30 = metrics.heightOf(30);
    const { changed, aboveDelta } = metrics.applyMeasurements(
      [
        { id: "b-10", height: before10 + 40 },
        { id: "b-30", height: before30 + 60 },
      ],
      20,
    );
    expect(changed).toBe(true);
    expect(aboveDelta).toBe(40);
    expect(metrics.heightOf(10)).toBe(before10 + 40);
    expect(metrics.heightOf(30)).toBe(before30 + 60);

    metrics.invalidateMeasurements();
    expect(metrics.heightOf(10)).toBe(before10);
  });
});
