// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { prepareLevelChange, stopLevelMotion } from "./level-motion";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function paper(count: number) {
  const host = document.createElement("div");
  const article = document.createElement("article");
  article.className = "level-paper";
  host.append(article);
  document.body.append(host);
  host.scrollTop = 300;
  host.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  const measure = vi.fn(
    (i: number) => new DOMRect(0, i * 100 - host.scrollTop, 600, 90),
  );
  const rows = Array.from({ length: count }, (_, i) => {
    const section = document.createElement("section");
    section.innerHTML = "<div data-level-text>Transformer model</div>";
    section.getBoundingClientRect = () => measure(i);
    article.append(section);
    return section;
  });
  return { host, rows, measure };
}

it("pins the clicked row even with motion disabled and bounds measurement to the viewport", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { host, rows, measure } = paper(720);
  const animate = vi.fn();
  host.animate = animate;
  const play = prepareLevelChange(host, rows[5]);
  rows[5].getBoundingClientRect = () => new DOMRect(0, 240, 600, 200);
  play();
  expect(host.scrollTop).toBe(340);
  expect(measure.mock.calls.length).toBeLessThan(22);
  expect(animate).not.toHaveBeenCalled();
  expect(host.querySelector(".level-motion")).toBeNull();
});

it("moves only words shared by the same paragraph and clears interrupted motion", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const { host, rows } = paper(8);
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  const oldAnimate = Element.prototype.animate;
  const oldRange = Range.prototype.getBoundingClientRect;
  try {
    Element.prototype.animate = animate as unknown as Element["animate"];
    Range.prototype.getBoundingClientRect = function () {
      return new DOMRect(this.startOffset * 7, 110, 70, 18);
    };
    vi.spyOn(performance, "now").mockReturnValue(10);
    const play = prepareLevelChange(host, rows[4]);
    rows[4].firstElementChild!.textContent = "The Transformer";
    play();
    expect(host.querySelector(".level-motion")?.textContent).toBe(
      "Transformer",
    );
    expect(rows[4].textContent).toBe("The Transformer");
    prepareLevelChange(host, undefined, false)();
    expect(cancel).not.toHaveBeenCalled();
    stopLevelMotion(host);
    expect(cancel).toHaveBeenCalled();
    expect(host.querySelector(".level-motion")).toBeNull();
  } finally {
    Element.prototype.animate = oldAnimate;
    Range.prototype.getBoundingClientRect = oldRange;
  }
});
