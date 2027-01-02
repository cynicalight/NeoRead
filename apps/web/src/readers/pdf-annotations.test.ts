// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act } from "react";
import { PDFBlockOverlay } from "./pdf-blocks";
import type { Annotation, PDFBlock } from "@neoread/core";
import { PDFAnnotationLayer } from "./pdf-annotations";
import { noteAnchor } from "./note-anchors";
import { readFileSync } from "node:fs";
import { blockActionsHold } from "../BlockActions";

let host: HTMLDivElement;
let text: HTMLSpanElement;
let layer: PDFAnnotationLayer;
const activate = vi.fn();
const annotation = (
  id: string,
  kind: Annotation["kind"] = "highlight",
): Annotation => ({
  id,
  kind,
  documentId: "book",
  quote: "Marked text",
  note: "",
  color: "#e6b94c",
  createdAt: "",
  location: {
    type: "pdf",
    page: 1,
    rects: [
      { x: 0.1, y: 0.1, width: 0.3, height: 0.05 },
      { x: 0.1, y: 0.2, width: 0.2, height: 0.05 },
    ],
  },
});
function pointer(
  type: string,
  extra: MouseEventInit = {},
  target: EventTarget = text,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 100,
    clientY: 130,
    ...extra,
  });
  target.dispatchEvent(event);
  return event;
}
beforeEach(() => {
  activate.mockClear();
  host = document.createElement("div");
  host.innerHTML =
    '<div class="page" data-page-number="1"><span>Marked text</span><a href="#">Link</a></div>';
  document.body.append(host);
  text = host.querySelector("span")!;
  vi.spyOn(host.firstElementChild!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(20, 40, 600, 800),
  );
  layer = new PDFAnnotationLayer(host, activate);
  layer.setAnnotations([
    annotation("highlight"),
    annotation("note", "note"),
    annotation("underline", "underline"),
  ]);
});
afterEach(() => {
  layer.destroy();
  host.remove();
  window.getSelection()?.removeAllRanges();
});
it("highlights all lines of overlapping annotations, but not gaps between lines", () => {
  pointer("pointermove");
  expect(host.querySelectorAll("[data-hovered]")).toHaveLength(6);
  pointer("pointermove", { clientY: 185 });
  expect(host.querySelectorAll("[data-hovered]")).toHaveLength(0);
  pointer("pointermove");
  host.dispatchEvent(new Event("pointerleave"));
  expect(host.querySelectorAll("[data-hovered]")).toHaveLength(0);
});
it("opens all overlapping records at the clicked line and removes only deleted markers", () => {
  pointer("pointerdown");
  expect(pointer("click").defaultPrevented).toBe(true);
  expect(activate).toHaveBeenCalledExactlyOnceWith({
    ids: ["highlight", "note", "underline"],
    anchor: { x: 100, top: 120, bottom: 240 },
  });
  const retained = host.querySelector('[data-annotation-id="note"]');
  const retainedRect = retained!.firstElementChild;
  layer.setAnnotations([annotation("note", "note")]);
  expect(host.querySelector('[data-annotation-id="note"]')).toBe(retained);
  expect(retained!.firstElementChild).toBe(retainedRect);
  expect(host.querySelectorAll(".neoread-highlight")).toHaveLength(2);
  expect(host.querySelector('[data-annotation-id="highlight"]')).toBeNull();
  // A PDF.js page rerender must not resurrect a deleted annotation.
  layer.paint();
  expect(host.querySelectorAll(".neoread-highlight")).toHaveLength(2);
});
const css = readFileSync("apps/web/src/style.css", "utf8");
const annotationStyles = css.slice(
  css.indexOf(".neoread-annotation {"),
  css.indexOf(".neoread-note-marker {"),
);
it("composites overlapping rectangles once per annotation, including on hover and repaint", () => {
  // Use the production rules: per-rectangle opacity would darken the overlap.
  const style = document.createElement("style");
  style.textContent = annotationStyles;
  document.head.append(style);
  const mark = annotation("overlap");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.1, y: 0.1, width: 0.3, height: 0.05 },
    { x: 0.1, y: 0.2, width: 0.3, height: 0.05 },
    { x: 0.1, y: 0.3, width: 0.3, height: 0.05 },
  ];
  try {
    layer.setAnnotations([mark]);
    const assertSingleComposite = (opacity: string) => {
      const rects = [
        ...host.querySelectorAll<HTMLElement>(".neoread-highlight"),
      ];
      expect(rects).toHaveLength(3);
      const group = rects[0].parentElement!;
      expect(group).not.toBe(host.firstElementChild);
      expect(rects.every((rect) => rect.parentElement === group)).toBe(true);
      expect(getComputedStyle(group).opacity).toBe(opacity);
      expect(getComputedStyle(group).mixBlendMode).toBe("multiply");
      for (const rect of rects) {
        expect(["", "1"]).toContain(getComputedStyle(rect).opacity);
        expect(["", "normal"]).toContain(getComputedStyle(rect).mixBlendMode);
      }
    };
    assertSingleComposite("0.32");
    pointer("pointermove");
    assertSingleComposite("0.48");
    layer.paint();
    assertSingleComposite("0.48");
    expect(host.querySelectorAll(".neoread-annotation")).toHaveLength(1);
    layer.setAnnotations([]);
    expect(host.querySelector(".neoread-annotation")).toBeNull();
  } finally {
    style.remove();
  }
});
it("blends by each page's rendered paper in dark mode, not by the theme alone", () => {
  const style = document.createElement("style");
  style.textContent = annotationStyles;
  document.head.append(style);
  const page = host.querySelector<HTMLElement>(".page")!;
  const group = () => page.querySelector<HTMLElement>(".neoread-annotation")!;
  const underline = () =>
    getComputedStyle(
      page.querySelector('.neoread-annotation[data-annotation-id="underline"]')!,
    );
  try {
    expect(getComputedStyle(group()).mixBlendMode).toBe("multiply");
    host.className = "neoread-stage";
    host.dataset.theme = "dark";
    // Brighten highlights, but keep thin strokes at their palette color.
    expect(getComputedStyle(group()).mixBlendMode).toBe("screen");
    expect(underline().mixBlendMode).toBe("normal");
    expect(underline().opacity).toBe("1");
    pointer("pointermove");
    expect(underline().opacity).toBe("1");
    // A scan keeps white paper in dark mode: darken, as in light mode.
    page.setAttribute("data-light-paper", "");
    expect(getComputedStyle(group()).mixBlendMode).toBe("multiply");
    expect(underline().mixBlendMode).toBe("multiply");
    page.removeAttribute("data-light-paper");
    host.dataset.theme = "light";
    expect(getComputedStyle(group()).mixBlendMode).toBe("multiply");
    expect(underline().mixBlendMode).toBe("multiply");
  } finally {
    style.remove();
  }
});
it("leaves dragging, text selection and native links untouched", () => {
  pointer("pointerdown");
  expect(pointer("click", { clientX: 115 }).defaultPrevented).toBe(false);
  pointer("pointerdown");
  const range = document.createRange();
  range.selectNodeContents(text);
  window.getSelection()!.addRange(range);
  pointer("pointermove");
  expect(host.querySelectorAll("[data-hovered]")).toHaveLength(0);
  expect(pointer("click").defaultPrevented).toBe(false);
  window.getSelection()!.removeAllRanges();
  pointer("pointerdown", {}, host.querySelector("a")!);
  expect(pointer("click", {}, host.querySelector("a")!).defaultPrevented).toBe(
    false,
  );
  expect(activate).not.toHaveBeenCalled();
});
it("discards gestures on scroll and detaches listeners on disposal", () => {
  pointer("pointerdown");
  host.dispatchEvent(new Event("scroll"));
  pointer("click");
  layer.destroy();
  pointer("pointerdown");
  pointer("click");
  expect(activate).not.toHaveBeenCalled();
  expect(host.querySelector(".neoread-highlight")).toBeNull();
});

it("keeps block and annotation hover active together, with independent hit regions", async () => {
  const block: PDFBlock = {
    id: "paragraph",
    page: 1,
    label: "paragraph",
    text: "Marked text and surrounding paragraph",
    bounds: { x: 0.05, y: 0.05, width: 0.8, height: 0.4 },
  };
  const hover = vi.fn();
  const action = vi.fn();
  const blocks = new PDFBlockOverlay(host, action, hover);
  blocks.setBlocks([block]);
  try {
    await act(async () => {
      pointer("pointermove");
    });
    expect(
      host.querySelectorAll(".neoread-highlight[data-hovered]"),
    ).toHaveLength(6);
    expect(
      host.querySelector(".neoread-block-hover")?.getAttribute("data-block-id"),
    ).toBe(block.id);
    expect(hover).toHaveBeenLastCalledWith(block);

    // Move into the unmarked space in the same paragraph.
    await act(async () => {
      pointer("pointermove", { clientY: 185 });
    });
    expect(
      host.querySelectorAll(".neoread-highlight[data-hovered]"),
    ).toHaveLength(0);
    expect(host.querySelector(".neoread-block-hover")).not.toBeNull();
    expect(hover).toHaveBeenCalledTimes(1);

    await act(async () => {
      pointer("pointermove");
    });
    pointer("pointerdown");
    pointer("click");
    expect(activate).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();

    vi.useFakeTimers();
    host.dispatchEvent(new Event("pointerleave"));
    vi.advanceTimersByTime(blockActionsHold);
    vi.useRealTimers();
    expect(
      host.querySelectorAll(".neoread-highlight[data-hovered]"),
    ).toHaveLength(0);
    expect(host.querySelector(".neoread-block-hover")).toBeNull();
    expect(hover).toHaveBeenLastCalledWith(null);
  } finally {
    await act(async () => blocks.destroy());
  }
});

// PDFReadingView filters the source annotations on every render. Hover/selection
// updates can therefore repaint the layer between pointerdown and click.
it.each(["highlight", "underline"] as const)(
  "opens a source %s even when React refreshes annotations during the click",
  (kind) => {
    const marks = [annotation("source", kind)];
    layer.setAnnotations(marks);
    pointer("pointerdown");
    layer.setAnnotations([...marks]);
    expect(pointer("click").defaultPrevented).toBe(true);
    expect(activate).toHaveBeenCalledExactlyOnceWith({
      ids: ["source"],
      anchor: { x: 100, top: 120, bottom: 240 },
    });
  },
);

it("does not open an annotation deleted during a click", () => {
  pointer("pointerdown");
  layer.setAnnotations([]);
  expect(pointer("click").defaultPrevented).toBe(false);
  expect(activate).not.toHaveBeenCalled();
});

it("gives annotation clicks priority over block focus, including after repaint", async () => {
  const block: PDFBlock = {
    id: "paragraph",
    page: 1,
    label: "paragraph",
    text: "Marked text and surrounding paragraph",
    bounds: { x: 0.05, y: 0.05, width: 0.8, height: 0.4 },
  };
  const focus = vi.fn(() => true);
  // Match PDFReaderAdapter: both capture listeners share the same host, with
  // the annotation layer registered first. stopPropagation alone is not enough.
  const blocks = new PDFBlockOverlay(host, vi.fn(), vi.fn(), focus);
  blocks.setBlocks([block]);
  try {
    pointer("pointerdown");
    layer.paint();
    pointer("click");
    expect(activate).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenCalled();

    // Unmarked space in the same block must still focus normally.
    pointer("pointerdown", { clientY: 185 });
    pointer("click", { clientY: 185 });
    expect(focus).toHaveBeenCalledExactlyOnceWith(block);
    expect(activate).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => blocks.destroy());
  }
});

it("preserves group, rectangle identities and hover without DOM writes for equivalent data", () => {
  pointer("pointermove");
  const groups = [...host.querySelectorAll(".neoread-annotation")];
  const rects = [...host.querySelectorAll(".neoread-highlight")];
  const observer = new MutationObserver(() => {});
  observer.observe(host, { subtree: true, childList: true, attributes: true });
  try {
    layer.paint();
    layer.setAnnotations([
      annotation("highlight"),
      annotation("note", "note"),
      annotation("underline", "underline"),
    ]);
    expect(observer.takeRecords()).toHaveLength(0);
    groups.forEach((group, i) =>
      expect(host.querySelectorAll(".neoread-annotation")[i]).toBe(group),
    );
    rects.forEach((rect, i) =>
      expect(host.querySelectorAll(".neoread-highlight")[i]).toBe(rect),
    );
    expect(host.querySelectorAll("[data-hovered]")).toHaveLength(6);
  } finally {
    observer.disconnect();
  }
});

it("updates in-place color, kind and geometry while leaving another page untouched", () => {
  const page2 = document.createElement("div");
  page2.className = "page";
  page2.dataset.pageNumber = "2";
  host.append(page2);
  const first = annotation("first");
  const second = annotation("second");
  if (first.location.type !== "pdf" || second.location.type !== "pdf")
    throw new Error("Expected PDF locations");
  second.location.page = 2;
  layer.setAnnotations([first, second]);
  const group = host.querySelector<HTMLElement>(".neoread-annotation")!;
  const rect = group.firstElementChild as HTMLElement;
  const other = page2.firstElementChild!;
  const otherRect = other.firstElementChild!;
  const observer = new MutationObserver(() => {});
  observer.observe(page2, { subtree: true, childList: true, attributes: true });
  try {
    first.color = "#123456";
    first.kind = "underline";
    first.location.rects![0].x = 0.25;
    first.location.rects![0].y = 0.3;
    first.location.rects![0].width = 0.4;
    first.location.rects![0].height = 0.1;
    first.location.rects!.pop();
    layer.setAnnotations([first, second]);
    expect(host.querySelector(".neoread-annotation")).toBe(group);
    expect(group.firstElementChild).toBe(rect);
    expect(group.children).toHaveLength(1);
    expect(group.style.getPropertyValue("--annotation-color")).toBe("#123456");
    expect(rect.dataset).toMatchObject({
      annotationId: "first",
      kind: "underline",
    });
    expect([
      rect.style.left,
      rect.style.top,
      rect.style.width,
      rect.style.height,
    ]).toEqual(["25%", "30%", "40%", "10%"]);
    first.color = "";
    first.location.rects!.push({ x: 0.1, y: 0.6, width: 0.3, height: 0.1 });
    layer.paint();
    expect(group.style.getPropertyValue("--annotation-color")).toBe("#facc15");
    expect(group.children).toHaveLength(2);
    expect(group.firstElementChild).toBe(rect);
    layer.setAnnotations([second]);
    expect(group.isConnected).toBe(false);
    expect(page2.firstElementChild).toBe(other);
    expect(other.firstElementChild).toBe(otherRect);
    expect(observer.takeRecords()).toHaveLength(0);
    layer.paint();
    expect(host.querySelector('[data-annotation-id="first"]')).toBeNull();
  } finally {
    observer.disconnect();
  }
});

it.each(["reset", "replace", "detach"] as const)(
  "restores current annotations after a page %s",
  (operation) => {
    const current = annotation("current");
    layer.setAnnotations([current, annotation("removed")]);
    const oldPage = host.firstElementChild!;
    const oldGroup = oldPage.querySelector(".neoread-annotation")!;
    let page = oldPage;
    if (operation === "reset") {
      oldPage.replaceChildren();
    } else {
      page = document.createElement("div");
      page.className = "page";
      (page as HTMLElement).dataset.pageNumber = "1";
      if (operation === "replace") oldPage.replaceWith(page);
      else {
        oldPage.remove();
        layer.paint();
      }
    }
    current.color = "#112233";
    layer.setAnnotations([current]);
    if (operation === "detach") host.append(page);
    layer.paint();
    const group = page.querySelector<HTMLElement>(".neoread-annotation")!;
    expect(group).not.toBeNull();
    expect(group).not.toBe(oldGroup);
    expect(group.style.getPropertyValue("--annotation-color")).toBe("#112233");
    expect(page.querySelectorAll(".neoread-highlight")).toHaveLength(2);
    expect(page.querySelector('[data-annotation-id="removed"]')).toBeNull();
    layer.paint();
    expect(page.querySelector(".neoread-annotation")).toBe(group);
  },
);

it("removes marks with empty geometry or bookmark kind and restores later geometry", () => {
  const mark = annotation("changing");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  layer.setAnnotations([mark]);
  mark.location.rects = [];
  layer.paint();
  expect(host.querySelector(".neoread-annotation")).toBeNull();
  mark.location.rects = [{ x: 0, y: 0, width: 1, height: 1 }];
  layer.paint();
  expect(host.querySelectorAll(".neoread-highlight")).toHaveLength(1);
  mark.kind = "bookmark";
  layer.paint();
  expect(host.querySelector(".neoread-annotation")).toBeNull();
});

it("reconciles a reattached page against changes made while it was detached", () => {
  const page = host.firstElementChild!;
  const retained = page.querySelector('[data-annotation-id="note"]');
  page.remove();
  layer.setAnnotations([annotation("note", "note")]);
  host.append(page);
  layer.paint();
  expect(page.querySelectorAll(".neoread-annotation")).toHaveLength(1);
  expect(page.querySelector('[data-annotation-id="note"]')).toBe(retained);
  expect(page.querySelector('[data-annotation-id="highlight"]')).toBeNull();
  expect(page.querySelector('[data-annotation-id="underline"]')).toBeNull();
});

it("reorders overlapping colors without replacing groups or moving an unchanged order", () => {
  const first = annotation("first");
  const second = annotation("second");
  second.color = "#123456";
  layer.setAnnotations([first, second]);
  const page = host.firstElementChild!;
  const [firstGroup, secondGroup] = [
    ...page.querySelectorAll(".neoread-annotation"),
  ];
  const firstRect = firstGroup.firstElementChild;
  const secondRect = secondGroup.firstElementChild;
  pointer("pointermove");
  layer.setAnnotations([second, first]);
  const reordered = [...page.querySelectorAll(".neoread-annotation")];
  expect(reordered[0]).toBe(secondGroup);
  expect(reordered[1]).toBe(firstGroup);
  expect(firstGroup.firstElementChild).toBe(firstRect);
  expect(secondGroup.firstElementChild).toBe(secondRect);
  expect(host.querySelectorAll("[data-hovered]")).toHaveLength(4);
  const observer = new MutationObserver(() => {});
  observer.observe(page, { childList: true, subtree: true, attributes: true });
  try {
    layer.paint();
    layer.setAnnotations([second, first]);
    expect(observer.takeRecords()).toHaveLength(0);
  } finally {
    observer.disconnect();
  }
});

it("does not rewrite percentages rounded by CSS serialization on equivalent paints", () => {
  const mark = annotation("fractional");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    {
      x: 0.1 + 0.2,
      y: 1 / 3,
      width: 0.1 + 0.2,
      height: 1 / 7,
    },
  ];
  layer.setAnnotations([mark]);
  const rect = host.querySelector<HTMLElement>(".neoread-highlight")!;
  const originalStyle = rect.style.cssText;
  const observer = new MutationObserver(() => {});
  observer.observe(host, { subtree: true, attributes: true, childList: true });
  try {
    layer.paint();
    layer.setAnnotations([JSON.parse(JSON.stringify(mark))]);
    expect(rect.style.cssText).toBe(originalStyle);
    expect(observer.takeRecords()).toHaveLength(0);
    mark.location.rects[0].x = 0.4;
    layer.setAnnotations([mark]);
    expect(rect.style.left).toBe("40%");
    observer.takeRecords();
    layer.paint();
    expect(observer.takeRecords()).toHaveLength(0);
  } finally {
    observer.disconnect();
  }
});

it("skips setters when the browser serializes a percentage with fewer digits", () => {
  const descriptor = Object.getOwnPropertyDescriptor(
    CSSStyleDeclaration.prototype,
    "left",
  )!;
  const setter = vi
    .spyOn(CSSStyleDeclaration.prototype, "left", "set")
    .mockImplementation(function (this: CSSStyleDeclaration, value: string) {
      descriptor.set!.call(
        this,
        value.endsWith("%")
          ? Number.parseFloat(value).toPrecision(6) + "%"
          : value,
      );
    });
  try {
    const mark = annotation("rounded");
    if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
    mark.location.rects![0].x = 0.1 + 0.2;
    layer.setAnnotations([mark]);
    const rect = host.querySelector<HTMLElement>(".neoread-highlight")!;
    expect(Number.parseFloat(rect.style.left)).toBe(30);
    setter.mockClear();
    layer.paint();
    layer.setAnnotations([JSON.parse(JSON.stringify(mark))]);
    expect(setter).not.toHaveBeenCalled();
    mark.location.rects![0].x = 0.4;
    layer.setAnnotations([mark]);
    expect(setter).toHaveBeenCalledTimes(1);
    expect(Number.parseFloat(rect.style.left)).toBe(40);
    setter.mockClear();
    layer.paint();
    expect(setter).not.toHaveBeenCalled();
  } finally {
    setter.mockRestore();
  }
});

it("marks the end of highlights that carry a note and removes the mark with the note", () => {
  const noted = { ...annotation("noted"), note: "批注" };
  layer.setAnnotations([annotation("plain"), noted]);
  const markers = host.querySelectorAll<HTMLElement>(".neoread-note-marker");
  expect(markers).toHaveLength(1);
  expect(markers[0].dataset.annotationId).toBe("noted");
  expect(markers[0].getAttribute("aria-hidden")).toBe("true");
  // Top-right corner of the last rectangle.
  expect(parseFloat(markers[0].style.left)).toBeCloseTo(30);
  expect(parseFloat(markers[0].style.top)).toBeCloseTo(20);
  layer.setAnnotations([{ ...noted, note: " " }]);
  expect(host.querySelector(".neoread-note-marker")).toBeNull();
});

it("uses live PDF page geometry for the bubble even before its decorative marker is repainted", () => {
  vi.stubGlobal("CSS", { escape: String });
  try {
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 900, 1200),
    );
    layer.setAnnotations([{ ...annotation("noted"), note: "批注" }]);
    const marker = host.querySelector(".neoread-note-marker")!;
    const before = noteAnchor("noted")?.textMarker;
    expect(before?.element).toBe(marker);
    expect(before?.point?.x).toBeCloseTo(200);
    expect(before?.point?.y).toBe(200);
    marker.remove();
    vi.mocked(host.firstElementChild!.getBoundingClientRect).mockReturnValue(
      new DOMRect(20, 40, 1200, 1600),
    );
    expect(noteAnchor("noted")?.textMarker?.element).toBeNull();
    expect(noteAnchor("noted")?.textMarker?.point?.x).toBeCloseTo(380);
    expect(noteAnchor("noted")?.textMarker?.point?.y).toBe(360);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows a figure note as a corner badge, leaving the image untinted", () => {
  const bounds = { x: 0.1, y: 0.1, width: 0.3, height: 0.05 };
  const figure: Annotation = {
    ...annotation("figure", "note"),
    note: "图注",
    location: { type: "pdf", page: 1, rects: [bounds] },
  };
  layer.setAnnotations([figure]);
  layer.setBlocks([
    { id: "p1-b2", page: 1, label: "chart", bounds, text: "", image: "a.png" },
  ]);
  expect(host.querySelector(".neoread-highlight")).toBeNull();
  expect(host.querySelector(".neoread-note-marker")).toBeNull();
  const badge = host.querySelector<HTMLElement>(".figure-note-marker")!;
  expect(badge.dataset.figureNote).toBe("figure");
  // The image keeps its own click; only the badge opens the note.
  pointer("pointerdown");
  pointer("click");
  expect(activate).not.toHaveBeenCalled();
  badge.click();
  expect(activate).toHaveBeenCalledWith(
    expect.objectContaining({ ids: ["figure"] }),
  );
  layer.setBlocks([]);
  expect(host.querySelector(".figure-note-marker")).toBeNull();
  expect(host.querySelectorAll(".neoread-highlight")).toHaveLength(1);
});

const formulaBlock: PDFBlock = {
  id: "p1-f",
  page: 1,
  label: "display_formula",
  text: "x+y",
  bounds: { x: 0.2, y: 0.3, width: 0.25, height: 0.1 },
};

// "sum" then a tall ∑ with its upper limit "n" above and lower limit "i=1"
// below, then "x": one visual line whose rects sit at several heights.
const sumRects = [
  { x: 0.2, y: 0.3, width: 0.1, height: 0.0166 },
  { x: 0.32, y: 0.285, width: 0.02, height: 0.0103 },
  { x: 0.31, y: 0.3, width: 0.05, height: 0.0332 },
  { x: 0.31, y: 0.325, width: 0.05, height: 0.0103 },
  { x: 0.37, y: 0.3, width: 0.05, height: 0.0166 },
];

it("merges inline subscripts into one continuous line box", () => {
  // "x" at the baseline, its subscript "1" riding below it, then "y" back on
  // the baseline: one visual line, one merged rectangle.
  const mark = annotation("inline");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.2, y: 0.3, width: 0.05, height: 0.0166 },
    { x: 0.22, y: 0.312, width: 0.02, height: 0.0103 },
    { x: 0.26, y: 0.3, width: 0.05, height: 0.0166 },
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(1);
  expect(rects[0]!.dataset.kind).toBe("highlight");
  expect(parseFloat(rects[0]!.style.left)).toBeCloseTo(20);
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(30);
  expect(parseFloat(rects[0]!.style.width)).toBeCloseTo(11);
  expect(parseFloat(rects[0]!.style.height)).toBeCloseTo(1.66);
});

it("joins a sequence when the subscript bridges its base and the next comma", () => {
  const mark = annotation("sequence");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.6474, y: 0.6293, width: 0.0124, height: 0.0166 },
    { x: 0.6605, y: 0.6369, width: 0.0077, height: 0.0103 },
    { x: 0.6712, y: 0.6293, width: 0.0062, height: 0.0166 },
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(1);
  expect(parseFloat(rects[0]!.style.width)).toBeCloseTo(3);
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(62.93);
  expect(parseFloat(rects[0]!.style.height)).toBeCloseTo(1.66);
});

it("uses the variable's baseline even when its subscript is longer and wider", () => {
  const mark = annotation("long-subscript");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.2, y: 0.3, width: 0.01, height: 0.0166 },
    ...[0.21, 0.216, 0.222].map((x) => ({ x, y: 0.31, width: 0.006, height: 0.0103 })),
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(1);
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(30);
  expect(parseFloat(rects[0]!.style.height)).toBeCloseTo(1.66);
  expect(parseFloat(rects[0]!.style.width)).toBeCloseTo(2.8);
});

it("merges a summation's upper and lower limits into their line", () => {
  const mark = annotation("sum");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [...sumRects];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(1);
  expect(parseFloat(rects[0]!.style.left)).toBeCloseTo(20);
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(30);
  expect(parseFloat(rects[0]!.style.width)).toBeCloseTo(22);
  expect(parseFloat(rects[0]!.style.height)).toBeCloseTo(1.66);
  expect(parseFloat(rects[0]!.style.top) + parseFloat(rects[0]!.style.height)).toBeCloseTo(31.66);
});

it("draws an underline as one line at the merged line's bottom", () => {
  const mark = annotation("sum", "underline");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [...sumRects];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(1);
  expect(rects[0]!.dataset.kind).toBe("underline");
  expect(parseFloat(rects[0]!.style.height)).toBeCloseTo(1.66);
  expect(parseFloat(rects[0]!.style.top) + parseFloat(rects[0]!.style.height)).toBeCloseTo(31.66);
});

it("keeps separate prose lines apart instead of merging them into one block", () => {
  // Two full lines of body text with normal line spacing must stay two boxes.
  const mark = annotation("prose");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.1, y: 0.3, width: 0.4, height: 0.0166 },
    { x: 0.1, y: 0.321, width: 0.4, height: 0.0166 },
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(2);
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(30);
  expect(parseFloat(rects[1]!.style.top)).toBeCloseTo(32.1);
});

it("keeps same-height text in two columns apart", () => {
  // Two columns at the same height, separated by a wide gutter: a highlight
  // or underline must not span the blank middle, and clicking there must not
  // hit the annotation.
  const mark = annotation("columns");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.1, y: 0.3, width: 0.3, height: 0.0166 },
    { x: 0.6, y: 0.3, width: 0.3, height: 0.0166 },
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(2);
  expect(parseFloat(rects[0]!.style.left)).toBeCloseTo(10);
  expect(parseFloat(rects[1]!.style.left)).toBeCloseTo(60);
});

it("uses the display formula's baseline across its full block width", () => {
  const mark = annotation("formula");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.2, y: 0.3, width: 0.05, height: 0.04 },
    { x: 0.3, y: 0.3, width: 0.05, height: 0.04 },
    { x: 0.26, y: 0.28, width: 0.02, height: 0.04 },
    { x: 0.26, y: 0.33, width: 0.02, height: 0.04 },
  ];
  layer.setBlocks([formulaBlock]);
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(1);
  expect(rects[0]!.dataset.kind).toBe("highlight");
  expect(rects[0]!.style.width).toBe("25%");
  expect(rects[0]!.style.top).toBe("30%");
  expect(rects[0]!.style.height).toBe("4%");
});

it.each(["highlight", "underline"] as const)("keeps both baselines of a multi-row display %s", (kind) => {
  const mark = annotation("system", kind);
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [0.31, 0.35].map((y) => ({
    x: 0.22, y, width: 0.18, height: 0.0166,
  }));
  layer.setBlocks([formulaBlock]);
  layer.setAnnotations([mark]);
  const rects = Array.from(host.querySelectorAll<HTMLElement>(".neoread-highlight"));
  expect(rects.map((r) => r.style.top)).toEqual(["31%", "35%"]);
  expect(rects.map((r) => r.style.height)).toEqual(["1.66%", "1.66%"]);
});

it.each(["highlight", "underline"] as const)("does not let a summation bridge adjacent %s lines", (kind) => {
  const mark = annotation("sum-lines", kind);
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [...sumRects, { x: 0.1, y: 0.321, width: 0.6, height: 0.0166 }];
  layer.setAnnotations([mark]);
  const rects = Array.from(host.querySelectorAll<HTMLElement>(".neoread-highlight"));
  expect(rects.map((r) => r.style.top)).toEqual(["30%", "32.1%"]);
  expect(rects.map((r) => parseFloat(r.style.width))).toEqual([
    expect.closeTo(22), expect.closeTo(60),
  ]);
});

it("does not clip same-line prose when expanding an inline formula block", () => {
  // Prose on both sides of an inline formula, all on one line. Expanding the
  // formula to its block bounds must not clip the prose on either side.
  const inlineBlock: PDFBlock = {
    id: "p1-inline",
    page: 1,
    label: "inline_formula",
    text: "x",
    bounds: { x: 0.3, y: 0.3, width: 0.1, height: 0.0166 },
  };
  const mark = annotation("mixed");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.1, y: 0.3, width: 0.19, height: 0.0166 },
    { x: 0.3, y: 0.3, width: 0.1, height: 0.0166 },
    { x: 0.41, y: 0.3, width: 0.19, height: 0.0166 },
  ];
  layer.setBlocks([inlineBlock]);
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(1);
  expect(parseFloat(rects[0]!.style.left)).toBeCloseTo(10);
  expect(parseFloat(rects[0]!.style.width)).toBeCloseTo(50);
});

it("does not swallow small body text into a large title", () => {
  // A tall title and far-below body text must stay two boxes, not one box
  // covering the blank space between them.
  const mark = annotation("title-body");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.1, y: 0.1, width: 0.5, height: 0.03 },
    { x: 0.1, y: 0.5, width: 0.5, height: 0.0103 },
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(2);
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(10);
  expect(parseFloat(rects[1]!.style.top)).toBeCloseTo(50);
});

it("does not let a farther line steal the first line's subscript", () => {
  // The first line's subscript must attach to its own base, not to a wider
  // second line below it.
  const mark = annotation("two-lines");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.2, y: 0.3, width: 0.05, height: 0.0166 },
    { x: 0.22, y: 0.312, width: 0.02, height: 0.0103 },
    { x: 0.1, y: 0.35, width: 0.6, height: 0.0166 },
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(2);
  // The subscript does not extend its base's painted band downward.
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(30);
  expect(parseFloat(rects[0]!.style.height)).toBeCloseTo(1.66);
  expect(parseFloat(rects[1]!.style.top)).toBeCloseTo(35);
});

it("does not let a display formula swallow an adjacent prose line", () => {
  // A prose line above a standalone display formula must stay its own box,
  // even though the formula block is far taller than the prose.
  const displayBlock: PDFBlock = {
    id: "p1-display",
    page: 1,
    label: "display_formula",
    text: "x",
    bounds: { x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
  };
  const mark = annotation("display-prose");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.2, y: 0.1, width: 0.2, height: 0.0166 },
    { x: 0.2, y: 0.3, width: 0.05, height: 0.04 },
  ];
  layer.setBlocks([displayBlock]);
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(2);
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(10);
  expect(parseFloat(rects[1]!.style.top)).toBeCloseTo(30);
});

it("does not let two small body lines absorb each other", () => {
  // Two fragments of a tall title plus two short body lines: the body lines
  // must stay two boxes, not collapse into one spanning the blank space.
  const mark = annotation("small-body");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.1, y: 0.1, width: 0.5, height: 0.04 },
    { x: 0.1, y: 0.1, width: 0.4, height: 0.04 },
    { x: 0.1, y: 0.5, width: 0.4, height: 0.02 },
    { x: 0.1, y: 0.53, width: 0.4, height: 0.02 },
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(3);
  expect(parseFloat(rects[0]!.style.top)).toBeCloseTo(10);
  expect(parseFloat(rects[1]!.style.top)).toBeCloseTo(50);
  expect(parseFloat(rects[2]!.style.top)).toBeCloseTo(53);
});

it("keeps a same-height small run in the other column apart", () => {
  // A tall left-column run and a short right-column run at the same height:
  // the gutter between columns must keep them apart.
  const mark = annotation("small-column");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [
    { x: 0.1, y: 0.3, width: 0.3, height: 0.04 },
    { x: 0.6, y: 0.3, width: 0.2, height: 0.02 },
  ];
  layer.setAnnotations([mark]);
  const rects = host.querySelectorAll<HTMLElement>(".neoread-highlight");
  expect(rects).toHaveLength(2);
  expect(parseFloat(rects[0]!.style.left)).toBeCloseTo(10);
  expect(parseFloat(rects[1]!.style.left)).toBeCloseTo(60);
});

it("hits the whole merged line box, not just its glyph runs", () => {
  const mark = annotation("sum");
  if (mark.location.type !== "pdf") throw new Error("Expected PDF location");
  mark.location.rects = [...sumRects];
  layer.setAnnotations([mark]);
  // Page bounds (20,40,600,800): the lower limit is outside the painted band.
  pointer("pointerdown", { clientX: 218, clientY: 304 });
  expect(pointer("click", { clientX: 218, clientY: 304 }).defaultPrevented).toBe(false);
  // The horizontal gap between text and operator is inside the painted band.
  pointer("pointerdown", { clientX: 203, clientY: 288 });
  expect(pointer("click", { clientX: 203, clientY: 288 }).defaultPrevented).toBe(
    true,
  );
  expect(activate).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ ids: ["sum"] }),
  );
});

it("places a note marker at the merged line's end, not on a glyph", () => {
  const noted = { ...annotation("sum"), note: "批注" };
  if (noted.location.type !== "pdf") throw new Error("Expected PDF location");
  noted.location.rects = [...sumRects];
  layer.setAnnotations([noted]);
  const marker = host.querySelector<HTMLElement>(".neoread-note-marker");
  expect(marker).not.toBeNull();
  // Top-right corner of the normal text band, not the protruding limit.
  expect(parseFloat(marker!.style.left)).toBeCloseTo(42);
  expect(parseFloat(marker!.style.top)).toBeCloseTo(30);
});
