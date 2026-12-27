// @vitest-environment jsdom
import { useReaderStore } from "../store";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EPUBReadingBlock } from "@neoread/core";
import { blockActionsHold } from "../BlockActions";
import {
  EPUBBlockOverlay,
  epubBlockId,
  epubBlockRect,
} from "./epub-block-focus";

let container: HTMLDivElement;
let overlay: EPUBBlockOverlay;
const onHover = vi.fn(),
  onFocus = vi.fn(),
  onAction = vi.fn();
const block = (id: string, image?: string): EPUBReadingBlock => ({
  id,
  label: image ? "image" : "text",
  text: id,
  image,
  location: { type: "epub", href: "a.xhtml" },
});
const rect = (element: Element, top: number, left = 40, height = 40) =>
  ((element as HTMLElement).getBoundingClientRect = () =>
    new DOMRect(left, top, 200, height));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useReaderStore.getState().setTheme({ reducedMotion: true });
  container = document.createElement("div");
  container.innerHTML = `<section>
    <p data-epub-block="p">Plain <em>paragraph</em>.</p>
    <div><span data-epub-run="m" data-epub-block="m">Mixed one</span><br>
    <span data-epub-run="m">mixed two</span></div>
    <p data-epub-block="tall">Tall</p>
    <img data-epub-block="pic" alt="Chart">
  </section>`;
  document.body.append(container);
  Object.defineProperty(container, "clientHeight", { value: 400 });
  Object.defineProperty(container, "scrollHeight", { value: 5000 });
  container.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  rect(container.querySelector('[data-epub-block="p"]')!, 600);
  const [first, second] = container.querySelectorAll("[data-epub-run]");
  rect(first, 100, 60, 20);
  rect(second, 130, 40, 20);
  rect(container.querySelector('[data-epub-block="tall"]')!, 800, 40, 900);
  rect(container.querySelector('[data-epub-block="pic"]')!, 1800);
  overlay = new EPUBBlockOverlay(
    container,
    onHover,
    onFocus,
    () => [block("p"), block("m"), block("tall"), block("pic", "img/a.png")],
    onAction,
  );
});
afterEach(() => {
  useReaderStore.getState().setTheme({ reducedMotion: false });
  act(() => overlay.destroy());
  container.remove();
  window.getSelection()?.removeAllRanges();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("identifies paragraphs and the shared runs of mixed containers", () => {
  expect(epubBlockId(container.querySelector("em"))).toBe("p");
  expect(epubBlockId(container.querySelectorAll("[data-epub-run]")[1])).toBe(
    "m",
  );
  expect(epubBlockId(container.querySelector("section"))).toBeUndefined();
  // Union of both runs, padded like a parsed block.
  expect(epubBlockRect(container, "m")).toEqual({
    top: 96,
    left: 32,
    width: 236,
    height: 58,
  });
});

it("shows the hover box and reports the hovered block", () => {
  const run = container.querySelectorAll("[data-epub-run]")[1];
  run.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  const box = container.querySelector<HTMLElement>(".neoread-block-hover")!;
  expect(box.dataset.blockId).toBe("m");
  expect(box.style.top).toBe("96px");
  expect(onHover).toHaveBeenLastCalledWith("m");
  vi.useFakeTimers();
  container.dispatchEvent(new MouseEvent("pointerleave"));
  expect(box.isConnected).toBe(true);
  vi.advanceTimersByTime(blockActionsHold);
  vi.useRealTimers();
  expect(container.querySelector(".neoread-block-hover")).toBeNull();
  expect(onHover).toHaveBeenLastCalledWith(null);
});

it("focuses a clicked block but not after a drag or text selection", () => {
  const paragraph = container.querySelector('[data-epub-block="p"]')!;
  const event = (x: number) => {
    paragraph.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, clientX: 0, button: 0 }),
    );
    const e = new MouseEvent("click", { clientX: x, bubbles: true });
    paragraph.addEventListener("click", (c) => overlay.click(c as MouseEvent), {
      once: true,
    });
    paragraph.dispatchEvent(e);
  };
  event(2);
  expect(onFocus).toHaveBeenCalledWith("p");
  onFocus.mockClear();
  event(20);
  expect(onFocus).not.toHaveBeenCalled();
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  window.getSelection()!.addRange(range);
  event(0);
  expect(onFocus).not.toHaveBeenCalled();
});

it("defers mouse focus and cancels it for a double click or a selection", () => {
  vi.useFakeTimers();
  try {
    const paragraph = container.querySelector('[data-epub-block="p"]')!;
    const click = (detail: number) => {
      paragraph.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      const event = new MouseEvent("click", { bubbles: true, detail });
      paragraph.addEventListener("click", (e) => overlay.click(e as MouseEvent), { once: true });
      paragraph.dispatchEvent(event);
    };
    click(1);
    expect(onFocus).not.toHaveBeenCalled();
    click(2);
    vi.advanceTimersByTime(500);
    expect(onFocus).not.toHaveBeenCalled();
    click(1);
    vi.advanceTimersByTime(74);
    expect(onFocus).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFocus).toHaveBeenCalledOnce();
    onFocus.mockClear();
    click(1);
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()!.addRange(range);
    vi.advanceTimersByTime(500);
    expect(onFocus).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("centers a block, top-aligns a tall one, and removes the box", async () => {
  await overlay.focus("p");
  // The padded box (596, 48 high) sits at (400 - 48) / 2.
  expect(container.scrollTop).toBe(420);
  expect(container.querySelector(".neoread-block-focus")).toBeNull();
  container.scrollTop = 0;
  await overlay.focus("tall");
  expect(container.scrollTop).toBe(796 - 16);
  expect(await overlay.focus("missing")).toBe(false);
});

it("offers copy and ask-AI on paragraphs, and note and preview on images", () => {
  const hover = (selector: string) =>
    act(() =>
      container
        .querySelector(selector)!
        .dispatchEvent(new MouseEvent("pointermove", { bubbles: true })),
    );
  const actions = () =>
    Array.from(
      container.querySelectorAll<HTMLElement>(
        ".neoread-block-hover [data-block-action]",
      ),
      (button) => button.dataset.blockAction,
    );
  hover('[data-epub-block="p"]');
  expect(actions()).toEqual(["copy", "explain"]);
  hover('[data-epub-block="pic"]');
  expect(actions()).toEqual(["note", "preview", "copy", "attach", "explain"]);
  const button = container.querySelector<HTMLElement>(
    '[data-block-action="preview"]',
  )!;
  // Reaching the buttons keeps the box and never focuses the block.
  button.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  button.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
  );
  act(() => button.click());
  expect(onAction).toHaveBeenCalledWith(
    expect.objectContaining({ id: "pic" }),
    "preview",
  );
  expect(container.querySelector(".neoread-block-hover")).toBeTruthy();
  overlay.click(new MouseEvent("click"));
  expect(onFocus).not.toHaveBeenCalled();
});

it("keeps the toolbar reachable across the box margin above the block", () => {
  const section = container.querySelector("section")!;
  const at = (target: Element, clientX: number, clientY: number) =>
    act(() =>
      target.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX, clientY }),
      ),
    );
  // The paragraph's text starts at y=600; its box starts 4px higher.
  at(container.querySelector('[data-epub-block="p"]')!, 100, 610);
  at(section, 230, 597);
  const box = () =>
    container.querySelector<HTMLElement>(".neoread-block-hover");
  expect(box()?.dataset.blockId).toBe("p");
  at(container.querySelector('[data-block-action="copy"]')!, 230, 590);
  expect(box()?.dataset.blockId).toBe("p");
  expect(onHover).not.toHaveBeenLastCalledWith(null);
  // Outside the box the hover ends after the hold.
  vi.useFakeTimers();
  at(section, 230, 580);
  expect(box()?.dataset.blockId).toBe("p");
  vi.advanceTimersByTime(blockActionsHold);
  vi.useRealTimers();
  expect(box()).toBeNull();
  expect(onHover).toHaveBeenLastCalledWith(null);
});

// The capsule overlaps the block above; a pointer heading for it crosses that
// block, which must not take the hover (and the capsule) away.
it("keeps the hover while the pointer crosses another block to the toolbar", () => {
  const at = (target: Element, clientX: number, clientY: number) => {
    act(() => {
      target.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX, clientY }),
      );
    });
  };
  const box = () =>
    container.querySelector<HTMLElement>(".neoread-block-hover");
  const above = container.querySelector('[data-epub-run="m"] + br + span')!;
  const hoverP = () => {
    const p = container.querySelector('[data-epub-block="p"]')!;
    at(p, 100, 600);
    rect(container.querySelector(".block-actions")!, 100, 220, 24);
    // The toolbar renders with the hover; the next move aims from here.
    at(p, 100, 600);
  };
  vi.useFakeTimers();
  hoverP();
  // On the way from (100, 600) to the capsule at (220–420, 100–124).
  at(above, 160, 356);
  expect(box()?.dataset.blockId).toBe("p");
  at(container.querySelector('[data-block-action="copy"]')!, 230, 110);
  expect(box()?.dataset.blockId).toBe("p");
  expect(onHover).toHaveBeenLastCalledWith("p");
  // Resting on the crossed block hands the hover over after the hold.
  hoverP();
  at(above, 160, 356);
  act(() => {
    vi.advanceTimersByTime(blockActionsHold);
  });
  expect(box()?.dataset.blockId).toBe("m");
  // Away from the capsule, the other block takes over at once.
  hoverP();
  at(above, 60, 130);
  expect(box()?.dataset.blockId).toBe("m");
  vi.useRealTimers();
});

it("covers a reflowed translation placed after a mixed block's runs", () => {
  const runs = container.querySelectorAll('[data-epub-run="m"]');
  const translation = document.createElement("div");
  translation.dataset.reflowBlock = "m";
  translation.innerHTML = "<span>译文</span>";
  runs[1].after(translation);
  rect(runs[0], 100);
  rect(runs[1], 140);
  rect(translation, 180);
  expect(epubBlockId(translation.firstElementChild)).toBe("m");
  const box = epubBlockRect(container, "m")!;
  expect(box.top + box.height).toBeGreaterThanOrEqual(220);
  expect(box.top).toBeLessThanOrEqual(100);
});

it("opens a quickly double-clicked image instead of focusing it", () => {
  vi.useFakeTimers();
  try {
    const click = (selector: string, detail: number) => {
      const element = container.querySelector(selector)!;
      element.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      element.addEventListener("click", (e) => overlay.click(e as MouseEvent), {
        once: true,
      });
      element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    };
    click('[data-epub-block="pic"]', 1);
    vi.advanceTimersByTime(200);
    expect(onFocus).toHaveBeenCalledWith("pic");
    click('[data-epub-block="p"]', 2);
    expect(onAction).toHaveBeenCalledExactlyOnceWith(
      block("pic", "img/a.png"),
      "preview",
    );
    onAction.mockClear();
    vi.advanceTimersByTime(1000);
    click('[data-epub-block="p"]', 1);
    vi.advanceTimersByTime(50);
    click('[data-epub-block="p"]', 2);
    vi.advanceTimersByTime(500);
    expect(onAction).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("lets a link exposed under the pointer keep a quick second click", () => {
  vi.useFakeTimers();
  try {
    const link = document.createElement("a");
    link.href = "#note";
    container.querySelector('[data-epub-block="p"]')!.append(link);
    const click = (element: Element, detail: number) => {
      element.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      element.addEventListener("click", (e) => overlay.click(e as MouseEvent), {
        once: true,
      });
      element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    };
    click(container.querySelector('[data-epub-block="pic"]')!, 1);
    vi.advanceTimersByTime(100);
    click(link, 2);
    expect(onAction).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("ends a pending image double-click when the reader handles a click itself", () => {
  vi.useFakeTimers();
  try {
    const pic = container.querySelector('[data-epub-block="pic"]')!;
    const click = (detail: number) => {
      pic.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      pic.addEventListener("click", (e) => overlay.click(e as MouseEvent), {
        once: true,
      });
      pic.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    };
    click(1);
    vi.advanceTimersByTime(100);
    // A link or annotation took the second click before the overlay.
    overlay.claim();
    vi.advanceTimersByTime(100);
    click(3);
    expect(onAction).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
