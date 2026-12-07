// @vitest-environment jsdom
import { expect, it } from "vitest";
import { PDFZoomPreview } from "./pdf-zoom-preview";

const transform = (layer: HTMLElement) =>
  layer.style.transform
    .match(/translate\(([-.\d]+)px, ([-.\d]+)px\) scale\(([.\d]+)\)/)!
    .slice(1)
    .map(Number);
/**
 * Where the preview shows content that was laid out at the client point
 * (`left`, `top`) when it began, with the host scrolled down by `scrolled`.
 */
const shown = (layer: HTMLElement, left: number, top: number, scrolled = 0) => {
  const [x, y, ratio] = transform(layer);
  const origin = layer.getBoundingClientRect();
  return [
    origin.left + x + ratio * (left - origin.left),
    origin.top - scrolled + y + ratio * (top - origin.top),
  ];
};

it("keeps the zoom point in place on every layer through steps, a moved pointer and scrolling", () => {
  const host = document.createElement("div");
  const pages = document.createElement("div");
  const cards = document.createElement("div");
  host.append(pages, cards);
  pages.getBoundingClientRect = () => new DOMRect(30, 50, 800, 4000);
  cards.getBoundingClientRect = () => new DOMRect(10, 50, 820, 600);
  pages.style.transition = "opacity 1s";
  const preview = new PDFZoomPreview(host, pages);
  expect(preview.active).toBe(false);

  preview.show(2, 130, 250, 80);
  expect(preview.active).toBe(true);
  expect(pages.style.transform).toBe("translate(-100px, -200px) scale(2)");
  expect(pages.style.transition).toBe("transform 80ms ease-out");
  for (const layer of [pages, cards])
    expect(shown(layer, 130, 250)).toEqual([130, 250]);

  // What is under the pointer after it moved stays there on the next step.
  preview.show(3, 400, 300);
  expect(pages.style.transition).toBe("none");
  expect(preview.ratio).toBe(3);
  expect(shown(pages, 265, 275)[0]).toBeCloseTo(400);
  expect(shown(pages, 265, 275)[1]).toBeCloseTo(300);

  // Scrolling moves the layers under the same transform.
  host.scrollTop = 40;
  const top = 50 + (300 - 10 - transform(pages)[1]) / 3;
  expect(shown(pages, 0, top, 40)[1]).toBeCloseTo(300);
  preview.show(1.5, 400, 300);
  expect(shown(pages, 0, top, 40)[1]).toBeCloseTo(300);

  preview.clear();
  expect(preview.active).toBe(false);
  expect(pages.style.transform).toBe("");
  expect(pages.style.willChange).toBe("");
  expect(pages.style.transition).toBe("opacity 1s");
  expect(cards.style.transform).toBe("");
});

it("previews only what scrolling can show once the pages are laid out", () => {
  const host = document.createElement("div");
  const pages = document.createElement("div");
  const page = document.createElement("div");
  pages.append(page);
  host.append(pages);
  host.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800);
  Object.defineProperties(host, {
    clientWidth: { value: 1000 },
    clientHeight: { value: 800 },
  });
  pages.getBoundingClientRect = () => new DOMRect(0, -500, 1000, 4000);
  page.getBoundingClientRect = () => new DOMRect(200, -500, 600, 800);
  const preview = new PDFZoomPreview(host, pages);

  // A page narrower than the view stays centered whatever the zoom point.
  preview.show(1.5, 250, 400, 0, page);
  expect(shown(pages, 200, 0)[0]).toBeCloseTo(50);
  expect(shown(pages, 800, 0)[0]).toBeCloseTo(950);
  expect(shown(pages, 0, 400)[1]).toBeCloseTo(400);

  // A wider one follows the zoom point, up to its own edges.
  preview.show(2, 50, 400);
  expect(shown(pages, 200, 0)[0]).toBeCloseTo(0);
  preview.show(2.5, 1000, 400);
  expect(shown(pages, 200, 0)[0]).toBeCloseTo(-250);
  preview.show(1.8, 0, 400);
  expect(shown(pages, 800, 0)[0]).toBeCloseTo(1000);
  expect(shown(pages, 0, 400)[1]).toBeCloseTo(400);
  // Held at one point, the zoom returns what the edge pushed away from it.
  preview.show(2.5, 0, 400);
  expect(shown(pages, 200, 0)[0]).toBeCloseTo(-250);

  // Zooming out near the top cannot pull the first page below the view's top.
  preview.show(0.5, 500, 700);
  expect(shown(pages, 0, -500)[1]).toBeCloseTo(0);
  expect(shown(pages, 200, 0)[0]).toBeCloseTo(350);
  // Nor can a document shorter than the view leave its top.
  preview.show(0.1, 500, 700);
  expect(shown(pages, 0, -500)[1]).toBeCloseTo(0);
});
