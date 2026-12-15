// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import {
  blockBox,
  fromUV,
  nearestBlock,
  resolveCardBlock,
  storedCard,
  toUV,
} from "./card-blocks";

const at = (element: Element, x: number, y: number, w: number, h: number) => {
  element.getBoundingClientRect = () => new DOMRect(x, y, w, h);
  return element;
};
let pane: HTMLElement;
const make = (html: string) => {
  pane = document.createElement("div");
  pane.innerHTML = html;
  document.body.append(pane);
  at(pane, 0, 0, 800, 600);
  return pane;
};
const $ = (selector: string) => pane.querySelector<HTMLElement>(selector)!;
afterEach(() => {
  document.body.replaceChildren();
});

it("cuts an appended EPUB translation from its source paragraph", () => {
  make(
    `<section class="epub-web-chapter"><p data-epub-block="b1"><span data-epub-run="b1">Text</span><div class="epub-reflow-translation" data-translation-block="b1" data-reflow-block="b1"></div></p></section>`,
  );
  // The parser would close <p> before <div>; build the nesting by hand.
  const p = $("[data-epub-block]");
  const companion = $(".epub-reflow-translation");
  p.append(companion);
  at(p, 50, 100, 400, 160);
  at(companion, 50, 200, 400, 60);
  expect(blockBox(pane, "b1", "source")!.rect()).toEqual(
    new DOMRect(50, 100, 400, 100),
  );
  const translation = blockBox(pane, "b1", "translation")!;
  expect(translation.element).toBe(companion);
  expect(translation.rect()).toEqual(new DOMRect(50, 200, 400, 60));
});

it("measures a mixed container's runs as one paragraph", () => {
  make(
    `<section class="epub-web-chapter"><div><span data-epub-run="r" data-epub-block="r">a</span><b>x</b><span data-epub-run="r">b</span></div></section>`,
  );
  const [first, second] = pane.querySelectorAll("[data-epub-run]");
  at(first!, 100, 100, 300, 20);
  at(second!, 40, 120, 200, 20);
  expect(blockBox(pane, "r", "source")!.rect()).toEqual(
    new DOMRect(40, 100, 360, 40),
  );
});

it("falls back to the paragraph's other side when one is not shown", () => {
  make(
    `<section data-reflow-block="p1-b1"><div class="translation-body"><div class="reflow-source"></div></div></section>`,
  );
  const box = blockBox(pane, "p1-b1", "translation")!;
  expect(box.side).toBe("source");
  expect(box.element).toBe($(".reflow-source"));
  // A table or formula shown as the original is the source side.
  make(
    `<section data-reflow-block="p1-b2"><div class="translation-body"><div data-translation-block="p1-b2">table</div></div></section>`,
  );
  expect(blockBox(pane, "p1-b2", "source")!.element).toBe(
    $(".translation-body > div"),
  );
  // Translation pane rows hold only the translation side.
  make(
    `<section data-translation-block="b9"><div class="translation-body"></div><span class="translation-note-indicator"></span></section>`,
  );
  expect(blockBox(pane, "b9", "source")!.element).toBe($(".translation-body"));
});

it("maps positions to and from unclamped box fractions", () => {
  const box = new DOMRect(100, 200, 400, 50);
  for (const point of [
    { left: 100, top: 200 },
    { left: 40, top: 120 },
    { left: 900, top: 330 },
  ]) {
    const uv = toUV(point, box);
    expect(fromUV(uv, box).left).toBeCloseTo(point.left);
    expect(fromUV(uv, box).top).toBeCloseTo(point.top);
  }
  expect(toUV({ left: 40, top: 120 }, box)).toEqual({ u: -0.15, v: -1.6 });
  // A collapsed box counts as 1 px, never dividing by zero.
  expect(toUV({ left: 5, top: 5 }, new DOMRect(0, 0, 0, 0))).toEqual({
    u: 5,
    v: 5,
  });
});

it("finds the nearest visible paragraph side by binary search", () => {
  const sections = Array.from(
    { length: 200 },
    (_, i) =>
      `<section data-reflow-block="p1-b${i + 1}"><div class="translation-body"><div class="reflow-source"></div><div class="translation-complete"><div class="translation-sentences" data-translation-block="p1-b${i + 1}"></div></div></div></section>`,
  ).join("");
  make(sections);
  // Each paragraph: source 60 px, translation 40 px, starting at i × 100 - 5000.
  let reads = 0;
  pane.querySelectorAll<HTMLElement>("section").forEach((section, i) => {
    const top = i * 100 - 5000;
    section.getBoundingClientRect = () => {
      reads++;
      return new DOMRect(100, top, 400, 100);
    };
    at(section.querySelector(".reflow-source")!, 100, top, 400, 60);
    at(
      section.querySelector(".translation-sentences")!,
      100,
      top + 60,
      400,
      40,
    );
  });
  // Overlapping the translation of the paragraph at 300.
  expect(nearestBlock(pane, new DOMRect(450, 370, 100, 40))).toEqual({
    blockId: "p1-b54",
    side: "translation",
    u: 0.875,
    v: 0.25,
    order: { page: 1, block: 54 },
  });
  // Far fewer section reads than a linear scan of 200.
  expect(reads).toBeLessThan(40);
  // Hanging left of the view, beside the translation ending at its top edge.
  expect(nearestBlock(pane, new DOMRect(-200, -30, 100, 20))).toMatchObject({
    blockId: "p1-b50",
    side: "translation",
  });
  // Paragraphs wholly above the view are not candidates.
  expect(nearestBlock(pane, new DOMRect(100, -400, 100, 20))).toMatchObject({
    blockId: "p1-b50",
  });
});

it("breaks ties by the closest top-left corner", () => {
  make(
    `<section data-translation-block="a"><div class="translation-body"></div></section><section data-translation-block="b"><div class="translation-body"></div></section>`,
  );
  at($('[data-translation-block="a"]'), 0, 0, 400, 100);
  at($('[data-translation-block="a"] .translation-body'), 0, 0, 400, 100);
  at($('[data-translation-block="b"]'), 0, 100, 400, 100);
  at($('[data-translation-block="b"] .translation-body'), 0, 100, 400, 100);
  // Overlaps both; its top-left is nearer b's.
  expect(nearestBlock(pane, new DOMRect(300, 90, 50, 50))!.blockId).toBe("b");
});

it("resolves a card by block ID, then by order, else not at all", () => {
  make(
    `<section data-reflow-block="p3-b2"><div class="translation-body"><div class="reflow-source"></div></div></section><section data-reflow-block="p3-b7"><div class="translation-body"><div class="reflow-source"></div></div></section>`,
  );
  const text = { blockId: "p3-b2", side: "source" as const, u: 0, v: 0 };
  expect(resolveCardBlock(pane, text)!.blockId).toBe("p3-b2");
  // Reparsed: the nearest index on the same page.
  expect(
    resolveCardBlock(pane, {
      ...text,
      blockId: "p3-b6",
      order: { page: 3, block: 6 },
    })!.blockId,
  ).toBe("p3-b7");
  expect(
    resolveCardBlock(pane, {
      ...text,
      blockId: "gone",
      order: { page: 4, block: 1 },
    }),
  ).toBeUndefined();
  expect(resolveCardBlock(pane, { ...text, blockId: "gone" })).toBeUndefined();
  // EPUB: the publication order stamped on chapter paragraphs, which an
  // unloaded earlier chapter or a mixed container's runs do not shift.
  make(
    `<section class="epub-web-chapter"></section><section class="epub-web-chapter"><p data-epub-block="x" data-epub-order="1:0"></p><p data-epub-block="r" data-epub-run="r" data-epub-order="1:1"></p><p data-epub-block="r" data-epub-run="r" data-epub-order="1:1"></p><p data-epub-block="y" data-epub-order="1:2"></p></section>`,
  );
  const epub = {
    ...text,
    blockId: "old",
    order: { chapter: 1, block: 2 },
  };
  expect(resolveCardBlock(pane, epub)!.blockId).toBe("y");
  // A translation pane has no chapters: its rows carry the same order.
  make(
    `<section data-translation-block="t1" data-epub-order="1:1"><div class="translation-body"></div></section><section data-translation-block="t2" data-epub-order="1:2"><div class="translation-body"></div></section>`,
  );
  const found = resolveCardBlock(pane, { ...epub, side: "translation" })!;
  expect([found.blockId, found.side]).toEqual(["t2", "translation"]);
  expect(
    resolveCardBlock(pane, { ...epub, order: { chapter: 0, block: 2 } }),
  ).toBeUndefined();
});

it("stores the publication order of an EPUB paragraph in either pane", () => {
  make(
    `<section data-translation-block="t1" data-epub-order="3:4"><div class="translation-body"></div></section>`,
  );
  at($(".translation-body"), 0, 100, 400, 50);
  expect(nearestBlock(pane, new DOMRect(410, 90, 80, 20))).toEqual({
    blockId: "t1",
    side: "translation",
    u: 1.025,
    v: -0.2,
    order: { chapter: 3, block: 4 },
  });
});

it("picks only paragraph boxes in view", () => {
  // A mixed container whose first run has scrolled above the view while its
  // last run is still shown, and a paragraph fully below the view.
  make(
    `<p data-epub-block="m" data-epub-run="m"></p><p data-epub-block="m" data-epub-run="m"></p><p data-epub-block="far"></p>`,
  );
  const [first, last, far] = Array.from(pane.querySelectorAll("p"));
  at(first!, 0, -300, 400, 100);
  at(last!, 0, -100, 400, 200);
  at(far!, 0, 700, 400, 100);
  expect(nearestBlock(pane, new DOMRect(0, 650, 80, 20))!.blockId).toBe("m");
  // Nothing in view: no paragraph, rather than one off screen.
  at(last!, 0, -200, 400, 100);
  expect(nearestBlock(pane, new DOMRect(0, 650, 80, 20))).toBeUndefined();
});

it("keeps only well-formed parts of a stored card", () => {
  expect(storedCard(undefined)).toEqual({});
  expect(
    storedCard({
      w: 10,
      h: 0,
      page: { x: 1, y: 2 },
      text: { blockId: "b", side: "source", u: 1, v: "2" },
    }),
  ).toEqual({ box: undefined, page: { x: 1, y: 2 }, text: undefined });
  expect(
    storedCard({
      text: {
        blockId: "b",
        side: "translation",
        u: -3,
        v: 9,
        order: { page: 1, chapter: 2, block: 0 },
      },
    }).text,
  ).toEqual({ blockId: "b", side: "translation", u: -3, v: 9 });
});

it("keeps the order of a split paragraph's sibling translation", () => {
  // Two runs of one paragraph, with its reflowed translation after the last
  // run as their sibling, carrying the paragraph's order itself.
  make(
    `<section class="epub-web-chapter"><span data-epub-block="r" data-epub-run="r" data-epub-order="2:5"></span><span data-epub-block="r" data-epub-run="r" data-epub-order="2:5"></span><div class="epub-reflow-translation" data-translation-block="r" data-reflow-block="r" data-epub-order="2:5"></div></section>`,
  );
  const [first, last] = Array.from(pane.querySelectorAll("[data-epub-run]"));
  at(first!, 0, 100, 400, 20);
  at(last!, 0, 120, 400, 20);
  at($(".epub-reflow-translation"), 0, 150, 400, 40);
  const stored = nearestBlock(pane, new DOMRect(410, 150, 80, 20))!;
  expect(stored).toEqual({
    blockId: "r",
    side: "translation",
    u: 1.025,
    v: 0,
    order: { chapter: 2, block: 5 },
  });
  // Reparsed: the paragraph's ID changed, its order did not.
  for (const element of pane.querySelectorAll<HTMLElement>(
    "[data-epub-order]",
  )) {
    if (element.dataset.epubBlock) element.dataset.epubBlock = "r2";
    if (element.dataset.epubRun) element.dataset.epubRun = "r2";
    if (element.dataset.translationBlock) {
      element.dataset.translationBlock = "r2";
      element.dataset.reflowBlock = "r2";
    }
  }
  const found = resolveCardBlock(pane, stored)!;
  expect([found.blockId, found.side, found.element]).toEqual([
    "r2",
    "translation",
    $(".epub-reflow-translation"),
  ]);
});

it("checks every block when the DOM order is not the visual order", () => {
  // View 0–600: A near the top, B below the view, then C back inside it.
  make(
    `<p data-epub-block="a"></p><p data-epub-block="b"></p><p data-epub-block="c"></p>`,
  );
  const [a, b, c] = Array.from(pane.querySelectorAll("p"));
  at(a!, 0, 20, 400, 100);
  at(b!, 0, 800, 400, 100);
  at(c!, 0, 400, 400, 100);
  expect(nearestBlock(pane, new DOMRect(10, 410, 80, 20))!.blockId).toBe("c");
});

it("finds a block in view after a long run of blocks below it", () => {
  // View 0–600: A, eight blocks below the view, then C floated back into it.
  const below = Array.from(
    { length: 8 },
    (_, i) => `<p data-epub-block="o${i}"></p>`,
  ).join("");
  make(`<p data-epub-block="a"></p>${below}<p data-epub-block="c"></p>`);
  const blocks = Array.from(pane.querySelectorAll("p"));
  at(blocks[0]!, 0, 20, 400, 100);
  blocks
    .slice(1, 9)
    .forEach((block, i) => at(block, 0, 800 + i * 100, 400, 100));
  at(blocks[9]!, 0, 400, 400, 100);
  expect(nearestBlock(pane, new DOMRect(10, 410, 80, 20))!.blockId).toBe("c");
});
