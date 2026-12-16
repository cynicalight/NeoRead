import { expect, it } from "vitest";
import { ImageDoubleClick, imageDoubleClickWindow } from "./image-double-click";

const at = (timeStamp: number, clientX = 100, detail = 1) => ({
  timeStamp,
  clientX,
  clientY: 200,
  detail,
});

it("opens an image only on a quick second click at the same spot", () => {
  const clicks = new ImageDoubleClick();
  expect(clicks.click(at(0), "fig")).toBeUndefined();
  // The image may have moved away; the second click matches by position.
  expect(clicks.click(at(imageDoubleClickWindow, 100, 2), "text")).toBe("fig");
  expect(clicks.opens({ timeStamp: imageDoubleClickWindow + 1 })).toBe(true);
  // A third click starts over instead of opening again.
  expect(
    clicks.click(at(imageDoubleClickWindow + 50, 100, 3), "fig"),
  ).toBeUndefined();

  const slow = new ImageDoubleClick();
  slow.click(at(0), "fig");
  expect(
    slow.click(at(imageDoubleClickWindow + 1, 100, 2), "fig"),
  ).toBeUndefined();
  expect(slow.opens({ timeStamp: imageDoubleClickWindow + 1 })).toBe(false);

  const moved = new ImageDoubleClick();
  moved.click(at(0), "fig");
  expect(moved.click(at(100, 110, 2), "fig")).toBeUndefined();
});

it("pairs only the browser's first and second clicks", () => {
  // Another handler took the second click (detail 2) before this tracker.
  const clicks = new ImageDoubleClick();
  clicks.click(at(0), "fig");
  expect(clicks.click(at(200, 100, 3), "fig")).toBeUndefined();
  // A pair the browser does not count as a double-click does not open.
  const separate = new ImageDoubleClick();
  separate.click(at(0), "fig");
  expect(separate.click(at(100), "fig")).toBeUndefined();
});

it("ignores text clicks and keyboard activation", () => {
  const clicks = new ImageDoubleClick();
  clicks.click(at(0));
  expect(clicks.click(at(100, 100, 2), "fig")).toBeUndefined();
  const keyboard = new ImageDoubleClick();
  keyboard.click(at(0), "fig");
  expect(keyboard.click(at(100, 100, 0), "fig")).toBeUndefined();
  keyboard.click(at(200, 100, 0), "fig");
  expect(keyboard.click(at(300, 100, 2), "fig")).toBeUndefined();
});

it("ends a pending double-click on a control click", () => {
  const clicks = new ImageDoubleClick();
  clicks.click(at(0), "fig");
  expect(clicks.cancel()).toBeUndefined();
  expect(clicks.click(at(100, 100, 2), "fig")).toBeUndefined();
});
