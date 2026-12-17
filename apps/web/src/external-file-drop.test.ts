// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import {
  installInternalDragGuard,
  isExternalFileDrag,
} from "./external-file-drop";

let uninstall: (() => void) | undefined;
afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  document.body.replaceChildren();
});

/** Chromium on Windows reports in-page image drags as "Files" too. */
const fileDrag = () => {
  const types = ["Files"];
  return {
    types,
    setData: (type: string) => void types.push(type),
  } as unknown as DataTransfer;
};
const dragStart = (target: Element, dataTransfer = fileDrag()) => {
  const event = Object.assign(
    new Event("dragstart", { bubbles: true, cancelable: true }),
    { dataTransfer },
  );
  target.dispatchEvent(event);
  return { event, drop: { dataTransfer } };
};

it("does not start a native drag from reading images (#124)", () => {
  uninstall = installInternalDragGuard();
  const image = document.createElement("img");
  document.body.append(image);
  expect(dragStart(image).event.defaultPrevented).toBe(true);
});

it("never imports a drag that started inside the app", () => {
  uninstall = installInternalDragGuard();
  const row = document.createElement("div");
  const image = document.createElement("img");
  image.setAttribute("draggable", "true");
  document.body.append(row, image);
  const fromImage = dragStart(image);
  expect(fromImage.event.defaultPrevented).toBe(false);
  expect(isExternalFileDrag(fromImage.drop)).toBe(false);
  expect(isExternalFileDrag(dragStart(row).drop)).toBe(false);
});

it("accepts system files after internal drags, even without dragend", () => {
  uninstall = installInternalDragGuard();
  const row = document.createElement("div");
  const cancelled = document.createElement("div");
  cancelled.addEventListener("dragstart", (event) => event.preventDefault());
  document.body.append(row, cancelled);
  dragStart(row);
  dragStart(cancelled);
  expect(isExternalFileDrag({ dataTransfer: fileDrag() })).toBe(true);
});

it("ignores drags without files", () => {
  uninstall = installInternalDragGuard();
  expect(
    isExternalFileDrag({
      dataTransfer: { types: ["text/plain"] } as unknown as DataTransfer,
    }),
  ).toBe(false);
  expect(isExternalFileDrag({ dataTransfer: null })).toBe(false);
});
