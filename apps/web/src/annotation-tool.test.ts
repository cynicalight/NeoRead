// @vitest-environment jsdom
import { expect, it } from "vitest";
import {
  annotationToolKey,
  annotationToolbarPosition,
  repeatedSelections,
  selectionKey,
  trackSelectionInput,
} from "./annotation-tool";

const key = (
  init: Partial<Parameters<typeof annotationToolKey>[0]> & { key: string },
) =>
  annotationToolKey({
    defaultPrevented: false,
    isComposing: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: document.body,
    ...init,
  });

it("answers Escape and Enter only outside text inputs and dialogs", () => {
  expect(key({ key: "Escape" })).toBe("select");
  expect(key({ key: "Enter" })).toBe("apply");
  expect(key({ key: "a" })).toBeNull();
  expect(key({ key: "Escape", defaultPrevented: true })).toBeNull();
  expect(key({ key: "Enter", isComposing: true })).toBeNull();
  expect(key({ key: "Enter", metaKey: true })).toBeNull();
  for (const html of [
    "<input>",
    "<textarea></textarea>",
    '<div contenteditable="true"><span></span></div>',
    '<div role="dialog"><span></span></div>',
  ]) {
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    const target = host.querySelector("span") ?? host.firstElementChild;
    expect(key({ key: "Escape", target })).toBeNull();
    host.remove();
  }
  const button = document.createElement("button");
  expect(key({ key: "Enter", target: button })).toBeNull();
});

it("falls back to the top edge for unknown positions", () => {
  expect(annotationToolbarPosition("left")).toBe("left");
  expect(annotationToolbarPosition(undefined)).toBe("top");
  expect(annotationToolbarPosition("middle")).toBe("top");
});

it("tells a finished pointer selection from a keyboard one", () => {
  const input = trackSelectionInput(window);
  expect(input.pointer).toBe(false);
  window.dispatchEvent(new MouseEvent("pointerdown"));
  window.dispatchEvent(new MouseEvent("pointerup"));
  expect(input.pointer).toBe(true);
  expect(input.gesture).toBe(1);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  expect(input.pointer).toBe(false);
  input.dispose();
  window.dispatchEvent(new MouseEvent("pointerdown"));
  expect(input.pointer).toBe(false);
});

it("repeats a selection only within one pointer gesture", () => {
  const repeated = repeatedSelections();
  const one = { text: "a", location: { type: "pdf" as const, page: 1 } };
  expect(repeated(one, 1)).toBe(false);
  expect(repeated(one, 1)).toBe(true);
  // A new drag over the same passage, say to underline it too, counts again.
  expect(repeated(one, 2)).toBe(false);
  expect(repeated({ ...one, text: "b" }, 2)).toBe(false);
});

it("keys a selection by its text and locations", () => {
  const one = { text: "a", location: { type: "pdf" as const, page: 1 } };
  expect(selectionKey(one)).toBe(selectionKey({ ...one }));
  expect(selectionKey(one)).not.toBe(
    selectionKey({ ...one, location: { type: "pdf", page: 2 } }),
  );
});
