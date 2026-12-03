import { expect, it } from "vitest";
import type {
  Annotation,
  EPUBLocation,
  EPUBReadingBlock,
  PDFBlock,
} from "@neoread/core";
import {
  figureBlock,
  figureImages,
  figureNotes,
  figureSelection,
} from "./figure-notes";

const bounds = { x: 0.1, y: 0.2, width: 0.6, height: 0.4 };
const pdfBlock = (id: string, extra: Partial<PDFBlock> = {}): PDFBlock => ({
  id,
  page: 3,
  label: "chart",
  bounds,
  text: "",
  image: `${id}.png`,
  caption: "Figure 2. Results",
  ...extra,
});
const note = (location: Annotation["location"]): Annotation => ({
  id: "n1",
  documentId: "d",
  kind: "note",
  location,
  quote: "Figure 2. Results",
  note: "remember",
  color: "#facc15",
  createdAt: "",
});

it("saves a PDF figure note as an ordinary positioned note", () => {
  expect(figureSelection(pdfBlock("p3-b4"))).toEqual({
    text: "Figure 2. Results",
    location: { type: "pdf", page: 3, rects: [bounds] },
  });
  expect(figureSelection(pdfBlock("p3-b4", { caption: "" })).text).toBe("图");
  expect(
    figureSelection(pdfBlock("p3-b5", { label: "table", caption: "" })).text,
  ).toBe("表格");
});

it("finds a PDF figure by its bounds after the layout renumbers blocks", () => {
  const annotation = note(figureSelection(pdfBlock("p3-b4")).location);
  // A reparse shifted the block number and its box by a few points.
  const moved = pdfBlock("p3-b6", {
    bounds: { x: 0.11, y: 0.21, width: 0.6, height: 0.39 },
  });
  expect(
    figureBlock(annotation, [pdfBlock("p3-b4", { image: undefined }), moved]),
  ).toBe(moved);
  expect(figureNotes([annotation], [moved])).toEqual(
    new Map([["p3-b6", ["n1"]]]),
  );
});

it("does not attach a note to a different or split figure", () => {
  const annotation = note(figureSelection(pdfBlock("p3-b4")).location);
  const half = pdfBlock("p3-b4", { bounds: { ...bounds, width: 0.25 } });
  expect(figureBlock(annotation, [half])).toBeUndefined();
  expect(
    figureBlock(annotation, [pdfBlock("p4-b1", { page: 4 })]),
  ).toBeUndefined();
  // A text note over the same area is not a figure note.
  expect(
    figureBlock(note({ type: "pdf", page: 3, rects: [bounds, bounds] }), [
      pdfBlock("p3-b4"),
    ]),
  ).toBeUndefined();
});

it("identifies EPUB figure notes by the empty range at the start of an image block", () => {
  const block: EPUBReadingBlock = {
    id: "img-7",
    label: "image",
    text: "Map of the city",
    image: "OEBPS/map.png",
    location: {
      type: "epub",
      href: "OEBPS/ch02.html",
      order: { chapter: 2, block: 7 },
    },
  };
  const selection = figureSelection(block);
  expect(selection).toEqual({
    text: "Map of the city",
    location: {
      type: "epub",
      href: "OEBPS/ch02.html",
      order: { chapter: 2, block: 7 },
      blockId: "img-7",
      start: 0,
      end: 0,
    },
  });
  const annotation = note(selection.location);
  expect(figureBlock(annotation, [block])).toBe(block);
  expect(figureImages([annotation], []).get("n1")).toMatchObject({
    id: "img-7",
    page: 0,
  });
  const text = note({
    ...(selection.location as EPUBLocation),
    start: 0,
    end: 3,
  });
  expect(figureBlock(text, [block])).toBeUndefined();
  expect(figureImages([text], []).size).toBe(0);
});
