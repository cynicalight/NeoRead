import { expect, it } from "vitest";

import { availableReadingModes, clampReadingMode } from "./reading-mode";

it("offers every mode to a document in another language", () => {
  const all = ["source", "parallel", "reflow", "translation"];
  expect(availableReadingModes("pdf", false)).toEqual(all);
  expect(availableReadingModes("epub", false)).toEqual(all);
});

it("keeps the original and reflow for a first-language document", () => {
  expect(availableReadingModes("pdf", true)).toEqual(["source", "reflow"]);
  expect(availableReadingModes("epub", true)).toEqual(["source"]);
});

it("returns a stale stored mode to the original", () => {
  expect(clampReadingMode("translation", "pdf", true)).toBe("source");
  expect(clampReadingMode("parallel", "epub", true)).toBe("source");
  expect(clampReadingMode("reflow", "pdf", true)).toBe("reflow");
  expect(clampReadingMode("translation", "epub", false)).toBe("translation");
});

it("offers levels alongside the existing modes only for PDF papers", () => {
  expect(availableReadingModes("pdf", false, true)).toEqual([
    "source",
    "parallel",
    "reflow",
    "translation",
    "levels",
  ]);
  expect(availableReadingModes("pdf", true, true)).toEqual([
    "source",
    "reflow",
    "levels",
  ]);
  expect(clampReadingMode("levels", "pdf", true, true)).toBe("levels");
  expect(clampReadingMode("levels", "epub", false, true)).toBe("source");
  expect(clampReadingMode("levels", "pdf", false)).toBe("source");
});
