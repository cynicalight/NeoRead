// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import {
  addNoteAnchorSource,
  noteAnchorsChanged,
} from "./readers/note-anchors";
import { reportDiagnostic } from "./diagnostics";
vi.mock("./diagnostics", () => ({ reportDiagnostic: vi.fn() }));
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { Annotation, ReaderAnnotationTarget } from "@neoread/core";
import { api } from "@neoread/api";
import { EditorView } from "@codemirror/view";
import {
  AnnotationHoverCard,
  type AnnotationNoteEditor,
} from "./AnnotationHoverCard";
const target: ReaderAnnotationTarget = {
  ids: ["a", "b"],
  anchor: { x: 100, top: 80, bottom: 100 },
};
const annotations = [
  { id: "a", note: "具体批注内容" },
  { id: "b", note: "第二条批注" },
] as Annotation[];
const edit = vi.fn();
const move = vi.fn();
let root: Root, host: HTMLDivElement;
const render = async (
  value: ReaderAnnotationTarget | null,
  notes = annotations,
  editor: AnnotationNoteEditor | null = null,
  options: Partial<ComponentProps<typeof AnnotationHoverCard>> = {},
) => {
  await act(async () =>
    root.render(
      <AnnotationHoverCard
        target={value}
        annotations={notes}
        editor={editor}
        onEdit={edit}
        onCard={move}
        {...options}
      />,
    ),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60);
  });
};
const advance = (ms: number) =>
  act(async () => vi.advanceTimersByTimeAsync(ms));
const bubbleFor = (id = "a") =>
  document.querySelector<HTMLButtonElement>(
    `[data-annotation-bubble="${id}"]`,
  )!;
const pointer = (element: Element, type: string) =>
  act(async () =>
    element.dispatchEvent(new MouseEvent(type, { bubbles: true })),
  );
const hoverBubble = async (id = "a") => {
  const button = bubbleFor(id);
  // jsdom does not lay out the button used as the default card's anchor.
  button.getBoundingClientRect = () =>
    new DOMRect(
      parseFloat(button.style.left),
      parseFloat(button.style.top),
      24,
      24,
    );
  await pointer(button, "pointerover");
  await advance(100);
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.mocked(reportDiagnostic).mockClear();
  edit.mockClear();
  move.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("shows all notes without stealing focus and edits the double-clicked note", async () => {
  const input = document.createElement("input");
  document.body.append(input);
  onTestFinished(() => input.remove());
  input.focus();
  await render(target);
  expect(document.body.textContent).toContain("具体批注内容");
  expect(document.body.textContent).toContain("第二条批注");
  expect(document.activeElement).toBe(input);
  // The action row is gone: deleting lives on the annotation toolbar.
  expect(
    document.querySelectorAll("[data-annotation-preview] button"),
  ).toHaveLength(0);
  const second = [
    ...document.querySelectorAll("[data-annotation-preview] [data-note-id]"),
  ].find((item) => item.textContent?.includes("第二条批注"))!;
  await act(async () =>
    second.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })),
  );
  expect(edit).toHaveBeenCalledOnce();
  expect(edit.mock.calls[0][0]).toBe(annotations[1]);
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});
it("allows crossing into the card and closes after leaving", async () => {
  await render(target);
  await render(null);
  const card = document.querySelector("[data-annotation-preview]")!;
  await act(async () =>
    card.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(document.body.textContent).toContain("具体批注内容");
  await act(async () =>
    card.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});
it("does not show an empty note and removes deleted notes", async () => {
  await render(
    target,
    annotations.map((a) => ({ ...a, note: " " })),
  );
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
  await render(target);
  expect(document.body.textContent).toContain("具体批注内容");
  await render(target, []);
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});

it("closes when reading scrolls so it cannot remain attached to an old position", async () => {
  await render(target);
  expect(document.querySelector("[data-annotation-preview]")).not.toBeNull();
  await act(async () => window.dispatchEvent(new Event("scroll")));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});

/** The live-preview editor inside the card, once its chunk has loaded. */
const richInput = async () => {
  await act(async () => {
    await vi.waitFor(() =>
      expect(
        document.querySelector("[data-annotation-preview] .cm-content"),
      ).not.toBeNull(),
    );
  });
  const content = document.querySelector<HTMLElement>(
    "[data-annotation-preview] .cm-content",
  )!;
  return { content, view: EditorView.findFromDOM(content)! };
};
const editor = (value: string, initial = ""): AnnotationNoteEditor => ({
  anchor: target.anchor,
  documentId: "doc",
  kind: "note",
  editing: !!initial,
  initial,
  value,
  saving: false,
  canAnswer: false,
  onChange: vi.fn(),
  onSave: vi.fn(),
  onSaveAndAnswer: vi.fn(),
  onClose: vi.fn(),
});

it("edits in the same card and keeps a typed draft on Escape only", async () => {
  const draft = editor("新批注");
  const onSave = vi.mocked(draft.onSave);
  const onClose = vi.mocked(draft.onClose);
  await render(null, annotations, draft);
  const { content: input, view } = await richInput();
  expect(view.state.doc.toString()).toBe("新批注");
  expect(document.activeElement).toBe(input);
  expect(
    [...document.querySelectorAll("button")].some(
      (b) => b.textContent === "源码",
    ),
  ).toBe(false);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="保存"]')!.click(),
  );
  expect(onSave).toHaveBeenCalledOnce();
  await act(async () =>
    document.body.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true }),
    ),
  );
  expect(onClose).not.toHaveBeenCalled();
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(onClose).toHaveBeenCalledOnce();
});

it("cannot save an empty new note", async () => {
  await render(null, annotations, editor(" "));
  expect(
    document.querySelector<HTMLButtonElement>('[aria-label="保存"]')!.disabled,
  ).toBe(true);
});

const dragCard = async (card: HTMLElement, from: Element = card) => {
  card.setPointerCapture = () => {};
  await act(async () =>
    from.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    ),
  );
  await act(async () =>
    card.dispatchEvent(
      new MouseEvent("pointermove", { clientX: 50, clientY: 30 }),
    ),
  );
  await act(async () => card.dispatchEvent(new MouseEvent("pointerup")));
};

it("drags without a mode switch, then stays open until dismissed", async () => {
  await render(target);
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  await dragCard(card);
  expect(edit).not.toHaveBeenCalled();
  // Hover cards keep no layout; only cards pinned to the PDF page do.
  expect(move).not.toHaveBeenCalled();
  await render(null);
  await act(async () =>
    card.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(document.body.textContent).toContain("具体批注内容");
  await act(async () =>
    card.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(document.querySelector("[data-annotation-preview]")).toBeNull();
});

/** A note end on the PDF page at (200, 300), with the page's card layer. */
const pinAt = (
  id: string,
  scale: number,
  options: { figure?: boolean; layer?: HTMLElement } = {},
) => {
  const page = document.createElement("div");
  const marker = document.createElement("span");
  marker.className = "neoread-note-marker";
  page.append(marker);
  const layer = options.layer ?? document.createElement("div");
  document.body.append(page);
  if (!options.layer) document.body.append(layer);
  const element = {
    contextElement: page,
    getBoundingClientRect: () => new DOMRect(200, 300, 9, 9),
  };
  const remove = addNoteAnchorSource((note) =>
    note === id
      ? {
          rect: element.getBoundingClientRect(),
          textMarker: options.figure
            ? undefined
            : {
                point: { x: 200, y: 305 },
                element: page.querySelector<HTMLElement>(
                  ".neoread-note-marker",
                ),
              },
          scale,
          element,
          container: layer,
        }
      : undefined,
  );
  onTestFinished(() => {
    remove();
    page.remove();
    if (!options.layer) layer.remove();
  });
  return layer;
};

it("pins always-shown PDF cards to the live note end inside the reader", async () => {
  const layer = pinAt("a", 2);
  await render(null, [annotations[0]], null, {
    alwaysShow: true,
    layouts: { a: { x: 30, y: 5 } },
  });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  // Rendered in the reader's clipping layer, not over the toolbar.
  expect(layer.contains(card)).toBe(true);
  // Starts where the layout puts it (marker end + 30 × 2, top + 5 × 2),
  // then follows the 40 × 20 px drag: 20 × 10 card units at 200%.
  let calls = 0;
  card.getBoundingClientRect = () =>
    calls++ ? new DOMRect(309, 330, 288, 100) : new DOMRect(269, 310, 288, 100);
  await dragCard(card);
  expect(card.className).toContain("data-open:animate-none");
  expect(move).toHaveBeenCalledExactlyOnceWith("a", { page: { x: 50, y: 15 } });
});

it("resizes from an edge and keeps the box in card units", async () => {
  pinAt("a", 2);
  await render(null, [annotations[0]], null, {
    alwaysShow: true,
    layouts: { a: { x: 51, y: -20, w: 144, h: 50 } },
  });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  expect(card.style.width).toBe("144px");
  expect(card.style.height).toBe("50px");
  // A resized card fits its text to the box.
  expect(
    card.querySelector<HTMLElement>("[data-note-id]")!.parentElement!.style
      .fontSize,
  ).not.toBe("");
  card.getBoundingClientRect = () => new DOMRect(260, 280, 288, 100);
  await dragCard(card, card.querySelector('[data-resize="se"]')!);
  // 40 × 20 screen px at 200% is 20 × 10 card units.
  expect(move).toHaveBeenCalledExactlyOnceWith("a", {
    page: { x: 25.5, y: -10 },
    w: 164,
    h: 60,
  });
});

it("keeps the font while a resize is held and fits it once on release", async () => {
  pinAt("a", 2);
  await render(null, annotations.slice(0, 1), null, {
    alwaysShow: true,
    layouts: { a: { x: 51, y: -20, w: 144, h: 50 } },
  });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  const content =
    card.querySelector<HTMLElement>("[data-note-id]")!.parentElement!;
  card.getBoundingClientRect = () => new DOMRect(260, 280, 288, 100);
  const handle = card.querySelector('[data-resize="se"]')!;
  await act(async () =>
    handle.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    ),
  );
  content.style.fontSize = "7px";
  for (const x of [30, 50, 70])
    await act(async () =>
      card.dispatchEvent(
        new MouseEvent("pointermove", { clientX: x, clientY: 30 }),
      ),
    );
  // Each step resizes the box without refitting the text.
  expect(card.style.width).toBe("174px");
  expect(content.style.fontSize).toBe("7px");
  await act(async () => card.dispatchEvent(new MouseEvent("pointerup")));
  expect(content.style.fontSize).not.toBe("7px");
  expect(content.style.fontSize).not.toBe("");
});

/** A pointer event of one finger; jsdom has no PointerEvent. */
const finger = (type: string, pointerId: number, init: MouseEventInit = {}) => {
  const event = new MouseEvent(type, { bubbles: true, button: 0, ...init });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
};

/** A pinned card at 2x with its content and south-east resize handle. */
const resizable = async () => {
  pinAt("a", 2);
  await render(null, annotations.slice(0, 1), null, {
    alwaysShow: true,
    layouts: { a: { x: 51, y: -20, w: 144, h: 50 } },
  });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  card.getBoundingClientRect = () => new DOMRect(260, 280, 288, 100);
  const content =
    card.querySelector<HTMLElement>("[data-note-id]")!.parentElement!;
  const handle = card.querySelector<HTMLElement>('[data-resize="se"]')!;
  return { card, content, handle };
};

it("follows one pointer: another finger neither takes over nor ends a resize", async () => {
  const { card, content, handle } = await resizable();
  const note = card.querySelector<HTMLElement>("[data-note-id]")!;
  await act(async () =>
    handle.dispatchEvent(
      finger("pointerdown", 1, { clientX: 10, clientY: 10 }),
    ),
  );
  await act(async () =>
    window.dispatchEvent(
      finger("pointermove", 1, { clientX: 30, clientY: 30 }),
    ),
  );
  content.style.fontSize = "7px";
  // A second finger presses the note text, moves and lifts first.
  await act(async () =>
    note.dispatchEvent(finger("pointerdown", 2, { clientX: 100, clientY: 40 })),
  );
  await act(async () =>
    window.dispatchEvent(
      finger("pointermove", 2, { clientX: 160, clientY: 90 }),
    ),
  );
  await act(async () => window.dispatchEvent(finger("pointerup", 2)));
  expect(content.style.fontSize).toBe("7px");
  expect(card.parentElement!.style.translate).toBe("");
  expect(move).not.toHaveBeenCalled();
  // The first finger still resizes, and its release fits and saves once.
  await act(async () =>
    window.dispatchEvent(
      finger("pointermove", 1, { clientX: 50, clientY: 30 }),
    ),
  );
  expect(card.style.width).toBe("164px");
  await act(async () => window.dispatchEvent(finger("pointerup", 1)));
  expect(content.style.fontSize).not.toBe("7px");
  expect(move).toHaveBeenCalledOnce();
  expect(move.mock.lastCall?.[1]).toMatchObject({ w: 164 });
});

it.each(["drag", "resize"] as const)(
  "ignores another finger's lost capture during a %s",
  async (gesture) => {
    const { card, content, handle } = await resizable();
    card.setPointerCapture = () => {};
    const note = card.querySelector<HTMLElement>("[data-note-id]")!;
    const pressed = gesture === "drag" ? note : handle;
    await act(async () =>
      pressed.dispatchEvent(
        finger("pointerdown", 1, { clientX: 10, clientY: 10 }),
      ),
    );
    await act(async () =>
      window.dispatchEvent(
        finger("pointermove", 1, { clientX: 30, clientY: 30 }),
      ),
    );
    content.style.fontSize = "7px";
    // A second finger presses the handle and lifts; its implicit capture
    // ends with a lost capture that bubbles from the handle to the card.
    await act(async () =>
      handle.dispatchEvent(
        finger("pointerdown", 2, { clientX: 200, clientY: 90 }),
      ),
    );
    await act(async () => window.dispatchEvent(finger("pointerup", 2)));
    await act(async () =>
      handle.dispatchEvent(finger("lostpointercapture", 2)),
    );
    expect(move).not.toHaveBeenCalled();
    // The first finger still moves the card, and only its release saves.
    await act(async () =>
      window.dispatchEvent(
        finger("pointermove", 1, { clientX: 50, clientY: 30 }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    if (gesture === "resize") expect(card.style.width).toBe("164px");
    else expect(card.parentElement!.style.translate).toBe("40px 20px");
    expect(move).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(finger("pointerup", 1)));
    expect(move).toHaveBeenCalledOnce();
  },
);

it.each([
  ["pointercancel", () => window.dispatchEvent(finger("pointercancel", 1))],
  [
    "lostpointercapture",
    (handle: HTMLElement) =>
      handle.dispatchEvent(finger("lostpointercapture", 1)),
  ],
  ["blur", () => window.dispatchEvent(new Event("blur"))],
] as const)("finishes a resize once on %s", async (_, finish) => {
  const { content, handle } = await resizable();
  await act(async () =>
    handle.dispatchEvent(
      finger("pointerdown", 1, { clientX: 10, clientY: 10 }),
    ),
  );
  await act(async () =>
    window.dispatchEvent(
      finger("pointermove", 1, { clientX: 30, clientY: 30 }),
    ),
  );
  content.style.fontSize = "7px";
  await act(async () => finish(handle));
  expect(content.style.fontSize).not.toBe("7px");
  content.style.fontSize = "7px";
  // Later releases and moves belong to no gesture.
  await act(async () => window.dispatchEvent(finger("pointerup", 1)));
  await act(async () => window.dispatchEvent(new Event("blur")));
  await act(async () =>
    window.dispatchEvent(
      finger("pointermove", 1, { clientX: 90, clientY: 90 }),
    ),
  );
  expect(content.style.fontSize).toBe("7px");
  expect(move).toHaveBeenCalledOnce();
});

/** A reflowed note whose paragraph ends at x = 500 on its first line, y = 300. */
const reflowAt = (id: string) => {
  const pane = document.createElement("div");
  document.body.append(pane);
  const at = (rect: DOMRect) => ({
    contextElement: pane,
    getBoundingClientRect: () => rect,
  });
  const element = at(new DOMRect(200, 320, 9, 9));
  const remove = addNoteAnchorSource((note) =>
    note === id
      ? {
          rect: element.getBoundingClientRect(),
          textMarker: { point: { x: 209, y: 320 } },
          scale: 1,
          element,
          start: at(new DOMRect(100, 300, 50, 16)),
          topRight: at(new DOMRect(500, 300, 0, 0)),
          pane,
          container: pane,
        }
      : undefined,
  );
  onTestFinished(() => {
    remove();
    pane.remove();
  });
  return pane;
};

it("opens reflowed cards at their default place and stores only a resize", async () => {
  const pane = reflowAt("a");
  // A position saved on the PDF page, or by an older version, is not used.
  await render(null, [annotations[0]], null, {
    alwaysShow: true,
    layouts: { a: { x: 30, y: 5, w: 144, h: 50 } },
  });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  expect(pane.contains(card)).toBe(true);
  expect(card.dataset.side).toBe("top");
  expect(card.dataset.align).toBe("end");
  expect(card.style.width).toBe("144px");
  card.getBoundingClientRect = () => new DOMRect(356, 245, 144, 50);
  // No paragraph in view: a drag stores nothing.
  await dragCard(card);
  expect(move).not.toHaveBeenCalled();
  await dragCard(card, card.querySelector('[data-resize="se"]')!);
  // Only the box is stored; the card keeps its default place.
  expect(move).toHaveBeenCalledExactlyOnceWith("a", { w: 184, h: 70 });
});

/**
 * Two reflowed PDF paragraphs in a pane at (0, 0, 800, 600): p1-b1 with
 * source 100–200 and translation 210–260, p1-b2 with source 300–400. Each
 * spans x 100–500.
 */
const paragraphs = (pane: HTMLElement) => {
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  const rects: [string, DOMRect][] = [];
  const section = (id: string, source: number, translation?: number) => {
    const block = document.createElement("section");
    block.dataset.reflowBlock = id;
    const body = document.createElement("div");
    body.className = "translation-body";
    const text = document.createElement("div");
    text.className = "reflow-source";
    body.append(text);
    const sourceRect = new DOMRect(100, source, 400, 100);
    text.getBoundingClientRect = () => sourceRect;
    let bottom = source + 100;
    if (translation !== undefined) {
      const sentences = document.createElement("div");
      sentences.className = "translation-sentences";
      sentences.dataset.translationBlock = id;
      sentences.getBoundingClientRect = () =>
        new DOMRect(100, translation, 400, 50);
      body.append(sentences);
      bottom = translation + 50;
    }
    block.append(body);
    block.getBoundingClientRect = () =>
      new DOMRect(100, source, 400, bottom - source);
    rects.push([id, sourceRect]);
    pane.append(block);
  };
  section("p1-b1", 100, 210);
  section("p1-b2", 300);
  return rects;
};

it("stores a dragged reflowed card relative to the nearest visible paragraph", async () => {
  const pane = reflowAt("a");
  paragraphs(pane);
  await render(null, annotations.slice(0, 1), null, { alwaysShow: true });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  // Dropped right of p1-b1's translation, hanging past its right edge.
  let calls = 0;
  card.getBoundingClientRect = () =>
    calls++ ? new DOMRect(540, 220, 120, 40) : new DOMRect(500, 200, 120, 40);
  await dragCard(card);
  expect(move).toHaveBeenCalledExactlyOnceWith("a", {
    text: {
      blockId: "p1-b1",
      side: "translation",
      u: 1.1,
      v: 0.2,
      order: { page: 1, block: 1 },
    },
  });
});

it("places a stored reflowed card at its paragraph and keeps the other geometry", async () => {
  const pane = reflowAt("a");
  paragraphs(pane);
  const stored = {
    ...annotations[0]!,
    card: {
      page: { x: 4, y: 8 },
      text: { blockId: "p1-b2", side: "source" as const, u: -0.25, v: 1.5 },
    },
  };
  await render(null, [stored], null, { alwaysShow: true });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  // Top-left at (100 - 0.25 × 400, 300 + 1.5 × 100), below that point.
  expect(card.dataset.side).toBe("bottom");
  expect(card.dataset.align).toBe("start");
  const transform = card.parentElement!.style.transform;
  expect(transform).toMatch(/translate\(0px, 450px\)/);
  // A resize from the bottom-right keeps the paragraph position.
  card.getBoundingClientRect = () => new DOMRect(0, 450, 100, 40);
  await dragCard(card, card.querySelector('[data-resize="se"]')!);
  expect(move).toHaveBeenCalledExactlyOnceWith("a", {
    page: { x: 4, y: 8 },
    w: 140,
    h: 60,
    text: { blockId: "p1-b2", side: "source", u: -0.25, v: 1.5 },
  });
});

it("keeps a reflowed card's paragraph on resize and moves it only from a shown anchor", async () => {
  const pane = reflowAt("a");
  paragraphs(pane);
  const text: {
    blockId: string;
    side: "source" | "translation";
    u: number;
    v: number;
  } = { blockId: "p1-b2", side: "source", u: -0.25, v: 1.5 };
  const resize = async (stored: typeof text, left: number) => {
    move.mockClear();
    await render(
      null,
      [{ ...annotations[0]!, card: { w: 100, h: 40, text: stored } }],
      null,
      { alwaysShow: true },
    );
    await hoverBubble();
    const card = document.querySelector<HTMLElement>(
      "[data-annotation-preview]",
    )!;
    let calls = 0;
    card.getBoundingClientRect = () =>
      calls++ ? new DOMRect(left, 450, 140, 40) : new DOMRect(0, 450, 100, 40);
    await dragCard(card, card.querySelector('[data-resize="w"]')!);
    return move.mock.calls[0]?.[1];
  };
  // Shown at its own paragraph and side: a left edge moves it within it.
  expect((await resize(text, 40)).text).toEqual({ ...text, u: -0.15 });
  // Stored on the translation side, which p1-b2 does not show: the card
  // falls back to the source box for now, and that is not written back.
  const translation = { ...text, side: "translation" as const };
  expect((await resize(translation, 40)).text).toEqual(translation);
});

it.each([0.5, 1.5])(
  "moves a page card zoomed to %s by the pointer's distance",
  async (scale) => {
    pinAt("a", scale);
    await render(null, annotations.slice(0, 1), null, { alwaysShow: true });
    await hoverBubble();
    const card = document.querySelector<HTMLElement>(
      "[data-annotation-preview]",
    )!;
    card.setPointerCapture = () => {};
    await act(async () =>
      card.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: 10,
          clientY: 10,
        }),
      ),
    );
    await act(async () =>
      card.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 50, clientY: 10 }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    // The drag translates the positioner, outside the card's `zoom`: 40 px on
    // screen either way.
    expect(card.parentElement!.style.translate).toBe("40px 0px");
    await act(async () => card.dispatchEvent(new MouseEvent("pointerup")));
  },
);

it("prefers the annotation's card to legacy layouts and ignores a malformed one", async () => {
  pinAt("a", 1);
  await render(
    null,
    [{ ...annotations[0]!, card: { page: { x: 12, y: 3 }, w: 90, h: 40 } }],
    null,
    { alwaysShow: true, layouts: { a: { x: 30, y: 5, w: 144, h: 50 } } },
  );
  await hoverBubble();
  let card = document.querySelector<HTMLElement>("[data-annotation-preview]")!;
  expect(card.dataset.side).toBe("right");
  expect(card.style.width).toBe("90px");
  // A malformed stored card falls back to the legacy layout.
  await render(
    null,
    [{ ...annotations[0]!, card: { page: { x: "1" }, w: -1 } as never }],
    null,
    { alwaysShow: true, layouts: { a: { x: 30, y: 5, w: 144, h: 50 } } },
  );
  card = document.querySelector<HTMLElement>("[data-annotation-preview]")!;
  expect(card.dataset.side).toBe("right");
  expect(card.style.width).toBe("144px");
});

it("falls back to the default place and size for malformed stored layouts", async () => {
  pinAt("a", 1);
  for (const layouts of [
    null,
    { a: null },
    { a: "x" },
    { a: { x: "30", y: null, w: -1, h: Number.POSITIVE_INFINITY } },
  ]) {
    await render(null, [annotations[0]], null, {
      alwaysShow: true,
      layouts: layouts as never,
    });
    await hoverBubble();
    const card = document.querySelector<HTMLElement>(
      "[data-annotation-preview]",
    )!;
    expect(card.textContent).toContain("具体批注内容");
    // Above the annotation, not beside a stored offset.
    expect(card.dataset.side).toBe("top");
    expect(card.style.width).toBe("");
  }
});

it("captures the resize handle immediately and stops resizing after an outside release", async () => {
  pinAt("a", 1);
  await render(null, [annotations[0]], null, {
    alwaysShow: true,
    layouts: { a: { x: 12, y: 0, w: 140, h: 60 } },
  });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  const handle = card.querySelector<HTMLElement>('[data-resize="e"]')!;
  card.getBoundingClientRect = () => new DOMRect(212, 300, 140, 60);
  card.setPointerCapture = vi.fn();
  handle.setPointerCapture = vi.fn();

  // Press 1px inside the right edge, drag 2px outward past the card (< 3px),
  // and release outside on document.body.
  await act(async () =>
    handle.dispatchEvent(
      Object.assign(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          buttons: 1,
          clientX: 351,
          clientY: 320,
        }),
        { pointerId: 7 },
      ),
    ),
  );
  expect(handle.setPointerCapture).toHaveBeenCalledExactlyOnceWith(7);
  expect(card.setPointerCapture).not.toHaveBeenCalled();

  await act(async () =>
    document.body.dispatchEvent(
      Object.assign(
        new MouseEvent("pointermove", {
          bubbles: true,
          buttons: 1,
          clientX: 353,
          clientY: 320,
        }),
        { pointerId: 7 },
      ),
    ),
  );
  expect(card.style.width).toBe("142px");

  await act(async () =>
    document.body.dispatchEvent(
      Object.assign(
        new MouseEvent("pointerup", {
          bubbles: true,
          button: 0,
          buttons: 0,
          clientX: 353,
          clientY: 320,
        }),
        { pointerId: 7 },
      ),
    ),
  );
  expect(move).toHaveBeenCalledExactlyOnceWith("a", {
    page: { x: 3, y: 0 },
    w: 142,
    h: 60,
  });

  // Moving the released pointer back into the card must not resize it again.
  await act(async () =>
    card.dispatchEvent(
      Object.assign(
        new MouseEvent("pointermove", {
          bubbles: true,
          buttons: 0,
          clientX: 500,
          clientY: 320,
        }),
        { pointerId: 7 },
      ),
    ),
  );
  expect(card.style.width).toBe("142px");
  expect(move).toHaveBeenCalledTimes(1);
});

it("self-heals resize and interior drag states if the primary button is already up", async () => {
  pinAt("a", 1);
  await render(null, [annotations[0]], null, {
    alwaysShow: true,
    layouts: { a: { x: 12, y: 0, w: 140, h: 60 } },
  });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  const handle = card.querySelector<HTMLElement>('[data-resize="e"]')!;
  card.getBoundingClientRect = () => new DOMRect(212, 300, 140, 60);

  // Start an interior press near the border, exit within 2px, and release outside.
  await act(async () =>
    card.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        buttons: 1,
        clientX: 350,
        clientY: 320,
      }),
    ),
  );
  await act(async () =>
    document.body.dispatchEvent(
      new MouseEvent("pointerup", {
        bubbles: true,
        button: 0,
        buttons: 0,
        clientX: 352,
        clientY: 320,
      }),
    ),
  );
  await act(async () =>
    card.dispatchEvent(
      new MouseEvent("pointermove", {
        bubbles: true,
        buttons: 0,
        clientX: 420,
        clientY: 360,
      }),
    ),
  );
  expect(move).not.toHaveBeenCalled();

  // Start resizing, then simulate an OS-swallowed pointerup followed by hover move.
  await act(async () =>
    handle.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        buttons: 1,
        clientX: 351,
        clientY: 320,
      }),
    ),
  );
  await act(async () =>
    window.dispatchEvent(
      new MouseEvent("pointermove", {
        buttons: 1,
        clientX: 361,
        clientY: 320,
      }),
    ),
  );
  expect(card.style.width).toBe("150px");

  await act(async () =>
    card.dispatchEvent(
      new MouseEvent("pointermove", {
        bubbles: true,
        buttons: 0,
        clientX: 480,
        clientY: 320,
      }),
    ),
  );
  expect(card.style.width).toBe("150px");
  expect(move).toHaveBeenCalledTimes(1);
});

it("shows a bubble for visible text notes and replaces only their decorative marker", async () => {
  const layer = pinAt("b", 1);
  pinAt("a", 1);
  const notes = [{ ...annotations[0], note: " " }, annotations[1]];
  await render(null, notes, null, { alwaysShow: true, opacity: 0.6 });
  const markers = [...document.querySelectorAll(".neoread-note-marker")];
  expect(document.querySelectorAll("[data-annotation-bubble]")).toHaveLength(1);
  expect(layer.contains(bubbleFor("b"))).toBe(true);
  expect(markers[0].hasAttribute("data-replaced-by-bubble")).toBe(true);
  expect(markers[1].hasAttribute("data-replaced-by-bubble")).toBe(false);
  expect(cards()).toHaveLength(0);
  await hoverBubble("b");
  expect(cards()[0].textContent).toContain("第二条批注");
  expect((cards()[0] as HTMLElement).style.opacity).toBe("0.6");
  expect(bubbleFor("b").getAttribute("aria-controls")).toBe(cards()[0].id);
  await render(target, notes);
  expect(bubbleFor("b")).toBeNull();
  expect(markers[0].hasAttribute("data-replaced-by-bubble")).toBe(false);
  expect(cards()[0].textContent).toContain("第二条批注");
});

it("leaves figure notes in their existing card flow", async () => {
  pinAt("a", 1, { figure: true });
  await render(null, [annotations[0]], null, { alwaysShow: true });
  expect(bubbleFor()).toBeNull();
  expect(cards()[0].textContent).toContain("具体批注内容");
});

it("moves a bubble and its open preview when only the EPUB table scrolls", async () => {
  const pane = document.createElement("div");
  const table = document.createElement("table");
  const cell = table.insertRow().insertCell();
  const layer = document.createElement("div");
  pane.append(table, layer);
  document.body.append(pane);
  layer.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  cell.getBoundingClientRect = () =>
    new DOMRect(260 - table.scrollLeft, 100, 40, 20);
  const remove = addNoteAnchorSource((id) => {
    if (id !== "a") return;
    const rect = cell.getBoundingClientRect();
    return {
      rect,
      pane,
      container: layer,
      scale: 1,
      element: {
        contextElement: cell,
        getBoundingClientRect: cell.getBoundingClientRect,
      },
      textMarker: { point: { x: rect.right, y: rect.top } },
    };
  });
  onTestFinished(() => {
    remove();
    pane.remove();
  });
  await render(null, annotations, null, { alwaysShow: true });
  await hoverBubble();
  const card = cards()[0];
  const positioner = card.parentElement!;
  const before = positioner.style.transform;
  expect(bubbleFor().style.left).toBe("300px");
  table.scrollLeft = 80;
  table.dispatchEvent(new Event("scroll"));
  await advance(50);
  expect(bubbleFor().style.left).toBe("220px");
  expect(cards()[0]).toBe(card);
  expect(positioner.style.transform).not.toBe(before);
});

it("replaces a repainted marker even if the same notes are visible after a scroll", async () => {
  pinAt("a", 1);
  await render(null, annotations, null, { alwaysShow: true });
  const old = document.querySelector(".neoread-note-marker")!;
  const fresh = document.createElement("span");
  fresh.className = "neoread-note-marker";
  await act(async () => {
    old.replaceWith(fresh);
    noteAnchorsChanged();
    window.dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(fresh.hasAttribute("data-replaced-by-bubble")).toBe(true);
  expect(document.querySelectorAll("[data-annotation-bubble]")).toHaveLength(1);
});

it("keeps the card open across the gap and closes 300 ms after leaving both surfaces", async () => {
  pinAt("a", 1);
  await render(null, annotations, null, { alwaysShow: true });
  await pointer(bubbleFor(), "pointerover");
  await advance(99);
  expect(cards()).toHaveLength(0);
  await advance(1);
  const card = cards()[0];
  expect(bubbleFor().getAttribute("aria-expanded")).toBe("true");
  await pointer(bubbleFor(), "pointerout");
  await advance(200);
  await pointer(card, "pointerover");
  await advance(400);
  expect(cards()[0]).toBe(card);
  await pointer(card, "pointerout");
  await advance(299);
  expect(cards()[0]).toBe(card);
  await advance(1);
  expect(cards()).toHaveLength(0);
  expect(bubbleFor().getAttribute("aria-expanded")).toBe("false");
});

it("keeps bubble coordinates local during a transformed PDF zoom preview", async () => {
  const layer = pinAt("a", 1);
  Object.defineProperty(layer, "offsetWidth", { value: 150 });
  layer.style.transform = "translate(20px, 5px) scale(2)";
  layer.getBoundingClientRect = () => new DOMRect(20, 5, 300, 600);
  await render(null, annotations, null, { alwaysShow: true });
  expect(bubbleFor().style.left).toBe("90px");
  expect(bubbleFor().style.top).toBe("144px");
  layer.getBoundingClientRect = () => new DOMRect(-90, 5, 300, 600);
  await hoverBubble();
  expect(bubbleFor().style.left).toBe("126px");
});

it("wraps dense bubbles at fractional coordinates after filling the row", async () => {
  const notes = Array.from({ length: 9 }, (_, index) => ({
    ...annotations[0],
    id: String(index),
  }));
  const layer = pinAt("0", 1);
  for (const note of notes.slice(1)) pinAt(note.id, 1, { layer });
  // The shared anchor (200, 305) lands at (190, 236.4) inside the layer.
  layer.getBoundingClientRect = () => new DOMRect(10, 68.6, 206, 650);
  await render(null, notes, null, { alwaysShow: true });
  const positions = notes.map(({ id }) => bubbleFor(id).style);
  expect(positions.map((style) => parseFloat(style.left))).toEqual([
    182, 156, 130, 104, 78, 52, 26, 0, 182,
  ]);
  for (const style of positions.slice(0, 8))
    expect(parseFloat(style.top)).toBeCloseTo(230.4);
  expect(parseFloat(positions[8].top)).toBeCloseTo(256.4);
});

it("packs coincident bubbles and drops stale timers while moving between them", async () => {
  const layer = pinAt("a", 1);
  pinAt("b", 1, { layer });
  layer.getBoundingClientRect = () => new DOMRect(0, 0, 224, 650);
  await render(null, annotations, null, { alwaysShow: true });
  // At the right edge there is room to put the second bubble to the left.
  expect(bubbleFor().style.left).toBe("200px");
  expect(bubbleFor("b").style.left).toBe("174px");
  await pointer(bubbleFor(), "pointerover");
  await advance(50);
  await pointer(bubbleFor(), "pointerout");
  await pointer(bubbleFor("b"), "pointerover");
  await advance(50);
  expect(cards()).toHaveLength(0);
  await advance(50);
  expect(cards()[0].textContent).toContain("第二条批注");
  await pointer(bubbleFor("b"), "pointerout");
  await hoverBubble();
  await advance(300);
  expect(cards()).toHaveLength(1);
  expect(cards()[0].textContent).toContain("具体批注内容");
});

it("keeps a fixed note mounted while another bubble previews and closes", async () => {
  const layer = pinAt("a", 1);
  pinAt("b", 1, { layer });
  await render(null, annotations, null, { alwaysShow: true });
  await hoverBubble();
  await act(async () => bubbleFor().click());
  const fixed = cards()[0];
  await pointer(bubbleFor(), "pointerout");
  await hoverBubble("b");
  expect(cards()).toHaveLength(2);
  const preview = document.getElementById(
    bubbleFor("b").getAttribute("aria-controls")!,
  )!;
  expect(preview.textContent).toContain("第二条批注");
  expect(fixed.id).toBe(bubbleFor().getAttribute("aria-controls"));
  expect(preview.id).not.toBe(fixed.id);
  await pointer(bubbleFor("b"), "pointerout");
  await pointer(preview, "pointerover");
  await advance(400);
  expect(cards()).toHaveLength(2);
  await pointer(preview, "pointerout");
  await advance(300);
  expect(cards()).toHaveLength(1);
  expect(cards()[0]).toBe(fixed);
  await hoverBubble("b");
  await press(bubbleFor("b"));
  await pointer(bubbleFor("b"), "pointerout");
  await advance(400);
  expect(cards()).toHaveLength(2);
  await press(bubbleFor("a"));
  expect(cards()).toHaveLength(1);
  expect(cards()[0].textContent).toContain("第二条批注");
  await press(document.body);
  expect(cards()).toHaveLength(0);
});

it("keeps the top edge fixed when resizing a bubble preview below its marker", async () => {
  pinAt("a", 1);
  Object.defineProperty(document.documentElement, "clientHeight", {
    value: 900,
    configurable: true,
  });
  onTestFinished(() => {
    Reflect.deleteProperty(document.documentElement, "clientHeight");
  });
  await render(null, annotations, null, { alwaysShow: true });
  const button = bubbleFor();
  button.getBoundingClientRect = () => new DOMRect(200, 0, 24, 24);
  await pointer(button, "pointerover");
  await advance(100);
  const card = cards()[0];
  expect(card.dataset.side).toBe("bottom");
  card.getBoundingClientRect = () => new DOMRect(100, 30, 124, 60);
  const positioner = card.parentElement!;
  Object.defineProperty(positioner, "offsetHeight", { value: 60 });
  const before = positioner.style.transform;
  await dragCard(card, card.querySelector('[data-resize="s"]')!);
  await advance(100);
  expect(card.style.height).toBe("80px");
  expect(positioner.style.transform).toBe(before);
});

it.each(["drag", "resize"])(
  "keeps A pinned after a %s on preview B",
  async (gesture) => {
    const layer = pinAt("a", 1);
    pinAt("b", 1, { layer });
    await render(null, annotations, null, { alwaysShow: true });
    await press(bubbleFor("a"));
    const fixed = cards()[0];
    await hoverBubble("b");
    const preview = document.getElementById(
      bubbleFor("b").getAttribute("aria-controls")!,
    )!;
    await pointer(bubbleFor("b"), "pointerout");
    await pointer(preview, "pointerover");
    const handle =
      gesture === "resize"
        ? preview.querySelector('[data-resize="se"]')!
        : preview;
    preview.setPointerCapture = () => {};
    await pointer(handle, "pointerdown");
    await pointer(handle, "mousedown");
    await act(async () =>
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 40, clientY: 20 }),
      ),
    );
    await pointer(preview, "pointerout");
    await advance(400);
    expect(cards()).toHaveLength(2);
    await act(async () => window.dispatchEvent(new MouseEvent("pointerup")));
    await advance(300);
    expect(move).toHaveBeenCalledWith("b", expect.anything());
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toBe(fixed);
  },
);

it("opens on activation without hover and dismisses on Escape or an outside press", async () => {
  pinAt("a", 1);
  await render(null, annotations, null, { alwaysShow: true });
  const bubble = bubbleFor();
  await act(async () => {
    bubble.focus();
    bubble.click();
  });
  await pointer(bubble, "pointerout");
  await advance(400);
  expect(cards()).toHaveLength(1);
  await act(async () =>
    bubble.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(cards()).toHaveLength(0);
  expect(document.activeElement).toBe(bubble);
  await act(async () => bubble.click());
  expect(cards()).toHaveLength(1);
  await press(document.body);
  expect(cards()).toHaveLength(0);
});

it("starts editing on double click, keeps the draft, and returns to the bubble", async () => {
  pinAt("b", 1);
  await render(null, annotations, null, { alwaysShow: true });
  await hoverBubble("b");
  const note = cards()[0].querySelector("[data-note-id]")!;
  await act(async () =>
    note.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
  );
  expect(edit).not.toHaveBeenCalled();
  await act(async () =>
    note.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })),
  );
  expect(edit.mock.calls[0][0]).toBe(annotations[1]);
  expect(cards()).toHaveLength(0);
  await render(
    null,
    annotations,
    { ...editor("编辑后的批注", annotations[1].note), annotationId: "b" },
    { alwaysShow: true },
  );
  const input = await richInput();
  await pointer(cards()[0], "pointerout");
  await advance(400);
  expect(input.view.state.doc.toString()).toBe("编辑后的批注");
  await render(null, annotations, null, { alwaysShow: true });
  expect(cards()).toHaveLength(0);
  expect(bubbleFor("b")).not.toBeNull();
});

it("clears a pending or expanded card when its note is cleared or deleted", async () => {
  pinAt("a", 1);
  await render(null, annotations, null, { alwaysShow: true });
  await pointer(bubbleFor(), "pointerover");
  await render(null, [{ ...annotations[0], note: " " }], null, {
    alwaysShow: true,
  });
  await render(null, annotations, null, { alwaysShow: true });
  await advance(400);
  expect(cards()).toHaveLength(0);
  await hoverBubble();
  expect(cards()).toHaveLength(1);
  await render(null, [], null, { alwaysShow: true });
  expect(bubbleFor()).toBeNull();
  expect(cards()).toHaveLength(0);
  await render(null, annotations, null, { alwaysShow: true });
  expect(cards()).toHaveLength(0);
});

it.each([
  ["drag", "pointerup", false],
  ["resize", "pointerup", true],
  ["resize", "pointercancel", false],
  ["resize", "lostpointercapture", false],
  ["drag", "blur", false],
] as const)(
  "holds a %s until %s then checks the pointer location",
  async (gesture, finish, inside) => {
    const { card, handle } = await resizable();
    const hit = vi.fn(() => (inside ? card : document.body));
    const original = Object.getOwnPropertyDescriptor(
      document,
      "elementFromPoint",
    );
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: hit,
    });
    onTestFinished(() => {
      if (original)
        Object.defineProperty(document, "elementFromPoint", original);
      else Reflect.deleteProperty(document, "elementFromPoint");
    });
    await pointer(bubbleFor(), "pointerout");
    await pointer(card, "pointerover");
    const pressed = gesture === "resize" ? handle : card;
    await act(async () => pressed.dispatchEvent(finger("pointerdown", 1)));
    await act(async () =>
      window.dispatchEvent(
        finger("pointermove", 1, { clientX: 30, clientY: 30 }),
      ),
    );
    await pointer(card, "pointerout");
    await advance(400);
    expect(cards()[0]).toBe(card);
    await act(async () => {
      if (finish === "blur") window.dispatchEvent(new Event("blur"));
      else pressed.dispatchEvent(finger(finish, 1));
    });
    await advance(400);
    expect(cards()).toHaveLength(inside ? 1 : 0);
    expect(move).toHaveBeenCalledOnce();
    if (inside) {
      await pointer(card, "pointerout");
      await advance(300);
      expect(cards()).toHaveLength(0);
    }
  },
);

it("renders saved Markdown in the hover preview", async () => {
  await render(target, [{ ...annotations[0], note: "# 要点\n\n**重点**" }]);
  expect(
    document.querySelector("[data-annotation-preview] h1")?.textContent,
  ).toBe("要点");
  expect(
    document.querySelector("[data-annotation-preview] strong")?.textContent,
  ).toBe("重点");
});

it("focuses the rich editor and saves Markdown with the keyboard shortcut", async () => {
  const draft = editor("# 标题\n\n**内容**", "# 标题\n\n**内容**");
  await render(null, annotations, draft);
  const { content: rich, view } = await richInput();
  expect(rich.getAttribute("aria-label")).toBe("编辑批注");
  expect(document.activeElement).toBe(rich);
  expect(view.state.doc.toString()).toBe("# 标题\n\n**内容**");
  expect(rich.querySelector(".cm-note-h1")?.textContent).toBe("# 标题");
  expect(draft.onChange).not.toHaveBeenCalled();
  await act(async () =>
    rich.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(draft.onSave).toHaveBeenCalledOnce();
  await act(async () =>
    rich.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
      }),
    ),
  );
  expect(draft.onSave).toHaveBeenCalledOnce();
});

it("edits unsupported annotation HTML as literal text without a fallback", async () => {
  const draft = editor("<section>保留原内容</section>");
  await render(null, annotations, draft);
  const { content, view } = await richInput();
  expect(view.state.doc.toString()).toBe(draft.value);
  expect(content.querySelector("section")).toBeNull();
  expect(content.textContent).toContain("<section>保留原内容</section>");
  expect(reportDiagnostic).not.toHaveBeenCalled();
  expect(draft.onChange).not.toHaveBeenCalled();
});

it("blocks further editing and shortcut submission while saving", async () => {
  const draft = { ...editor("**保存中**"), saving: true };
  await render(null, annotations, draft);
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(input.disabled).toBe(true);
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
      }),
    ),
  );
  expect(draft.onSave).not.toHaveBeenCalled();
});

it("keeps source-mode HTML visible as inert text in saved previews", async () => {
  const note = '<section>保留原内容</section>\n<script>alert("x")</script>';
  await render(target, [{ ...annotations[0], note }]);
  const preview = document.querySelector(
    "[data-annotation-preview] .message-markdown",
  )!;
  expect(preview.textContent).toContain(note);
  expect(preview.querySelector("section,script")).toBeNull();
});

it("renders editor-generated line breaks while retaining Markdown links and literal code", async () => {
  await render(target, [
    {
      ...annotations[0],
      note: "第一行<br />第二行\n\n`<section>` [链接](https://example.com)",
    },
  ]);
  const preview = document.querySelector(
    "[data-annotation-preview] .message-markdown",
  )!;
  expect(preview.querySelector("br")).not.toBeNull();
  expect(preview.querySelector("code")?.textContent).toBe("<section>");
  expect(preview.querySelector("a")?.getAttribute("href")).toBe(
    "https://example.com",
  );
});

const asset = (char: string) => `assets/${char.repeat(64)}.png`;

it("keeps saving disabled until a pasted image is in the draft", async () => {
  let finish!: (value: { path: string }) => void;
  const pending = new Promise<{ path: string }>(
    (resolve) => (finish = resolve),
  );
  const upload = vi.spyOn(api, "uploadNoteImage").mockReturnValue(pending);
  vi.setSystemTime(new Date(2026, 10, 18, 9, 5, 7));
  const draft = editor("前后");
  await render(null, annotations, draft);
  const { content: input, view } = await richInput();
  await act(async () => view.dispatch({ selection: { anchor: 1 } }));
  const file = new File(["png"], "image.png", { type: "image/png" });
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: [file], getData: () => "" },
  });
  await act(async () => input.dispatchEvent(event));
  expect(upload).toHaveBeenCalledExactlyOnceWith("doc", file);
  const save = () =>
    document.querySelector<HTMLButtonElement>('[aria-label="保存"]')!;
  expect(save().disabled).toBe(true);
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
      }),
    ),
  );
  expect(draft.onSave).not.toHaveBeenCalled();
  await act(async () => finish({ path: asset("1") }));
  expect(draft.onChange).toHaveBeenLastCalledWith(
    `前![2026-11-18_09-05-07](${asset("1")})后`,
  );
  expect(save().disabled).toBe(false);
  upload.mockRestore();
});

it("shows saved note images from the library only", async () => {
  Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:preview"),
    revokeObjectURL: vi.fn(),
  });
  const load = vi
    .spyOn(api, "noteImage")
    .mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  await render(target, [
    {
      ...annotations[0],
      note: `![截图](${asset("2")}) ![远程](https://example.com/x.png)`,
    },
  ]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const preview = document.querySelector(
    "[data-annotation-preview] .message-markdown",
  )!;
  expect(load).toHaveBeenCalledExactlyOnceWith(
    asset("2"),
    expect.any(AbortSignal),
  );
  expect(
    [...preview.querySelectorAll("img")].map((img) => img.getAttribute("src")),
  ).toEqual(["blob:preview"]);
  expect(preview.textContent).toContain("[图片：远程]");
  load.mockRestore();
});

it("edits or deletes the right-clicked note from the card's menu", async () => {
  const remove = vi.fn();
  pinAt("b", 1);
  await render(null, [annotations[1]], null, {
    alwaysShow: true,
    onDelete: remove,
  });
  const open = async () => {
    await hoverBubble("b");
    const note = document.querySelector<HTMLElement>('[data-note-id="b"]')!;
    await pointer(bubbleFor("b"), "pointerout");
    await pointer(cards()[0], "pointerover");
    await act(async () => {
      note.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 220,
          clientY: 300,
        }),
      );
      await vi.advanceTimersByTimeAsync(60);
    });
    await pointer(cards()[0], "pointerout");
    await advance(400);
    expect(document.querySelector('[data-note-id="b"]')).toBe(note);
  };
  const item = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent?.includes(label),
    )!;
  await open();
  await act(async () => item("删除").click());
  expect(remove).toHaveBeenCalledExactlyOnceWith(annotations[1]);
  await open();
  await act(async () =>
    item("编辑").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  await advance(400);
  expect(cards()).toHaveLength(0);
  await open();
  await act(async () => item("编辑").click());
  expect(edit).toHaveBeenCalledWith(annotations[1], expect.anything());
});

// Whatever the card's size (a one-character note opens about square) and
// wherever an edge is dragged, the box follows the pointer: it never jumps on
// the first move, and it shrinks down to 16 × 16 card units.
it("resizes cards of any size continuously from any edge", async () => {
  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const edges = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
  for (let run = 0; run < 60; run++) {
    const id = `r${run}`;
    const scale = [1, 1.5, 2][run % 3] ?? 1;
    pinAt(id, scale);
    await render(null, [{ id, note: "1" } as Annotation], null, {
      alwaysShow: true,
      layouts: { [id]: { x: 10, y: 10 } },
    });
    await hoverBubble(id);
    const card = document.querySelector<HTMLElement>(
      "[data-annotation-preview]",
    )!;
    // Size in card units, from a one-character note's square up to wide cards.
    const from = { w: 18 + random() * 150, h: 18 + random() * 60 };
    card.getBoundingClientRect = () =>
      new DOMRect(300, 300, from.w * scale, from.h * scale);
    card.setPointerCapture = () => {};
    const edge = edges[Math.floor(random() * edges.length)] ?? "e";
    const dx = Math.round((random() - 0.5) * 80),
      dy = Math.round((random() - 0.5) * 80);
    move.mockClear();
    await act(async () =>
      card.querySelector(`[data-resize="${edge}"]`)!.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: 0,
          clientY: 0,
        }),
      ),
    );
    await act(async () =>
      card.dispatchEvent(
        new MouseEvent("pointermove", { clientX: dx, clientY: dy }),
      ),
    );
    await act(async () => card.dispatchEvent(new MouseEvent("pointerup")));
    if (!dx && !dy) continue;
    const [[, layout]] = move.mock.calls as [
      [string, { w: number; h: number }],
    ];
    // The pointer's pull on each axis: outward grows, inward shrinks.
    const pull = {
      w: edge.includes("e") ? dx / scale : edge.includes("w") ? -dx / scale : 0,
      h: edge.includes("s") ? dy / scale : edge.includes("n") ? -dy / scale : 0,
    };
    for (const axis of ["w", "h"] as const) {
      const want = Math.max(16, from[axis] + pull[axis]);
      expect(layout[axis], `${run} ${edge} ${axis}`).toBeCloseTo(want, -0.5);
      // Never larger than the pointer pulled it: no jump.
      expect(layout[axis]).toBeLessThanOrEqual(
        Math.round(from[axis] + Math.max(0, pull[axis])) + 1,
      );
    }
  }
});

// A new card has no stored layout and sits above its line; the first drag
// must move it with the pointer, not only from the second drag on.
it("moves a new card with the pointer on its first drag", async () => {
  pinAt("a", 1);
  // jsdom's viewport is zero-sized, which would clamp any shift.
  for (const [key, value] of [
    ["clientWidth", 1200],
    ["clientHeight", 900],
  ] as const)
    Object.defineProperty(document.documentElement, key, {
      value,
      configurable: true,
    });
  onTestFinished(() => {
    Reflect.deleteProperty(document.documentElement, "clientWidth");
    Reflect.deleteProperty(document.documentElement, "clientHeight");
  });
  await render(null, annotations.slice(0, 1), null, { alwaysShow: true });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  card.setPointerCapture = () => {};
  // The positioner places the card with `transform: translate(x, y)`; a drag
  // adds the CSS `translate` property until release.
  const numbers = (value: string) =>
    (value.match(/-?[\d.]+/g) ?? []).map(Number);
  const place = () => {
    const [x = NaN, y = NaN] = numbers(card.parentElement!.style.transform);
    const [dx = 0, dy = 0] = numbers(card.parentElement!.style.translate);
    return { x: x + dx, y: y + dy };
  };
  const placed = () => card.parentElement!.style.transform;
  const start = place();
  const before = placed();
  await act(async () =>
    card.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    ),
  );
  for (const [dx, dy] of [
    [40, 20],
    [-120, 60],
    [300, -45],
  ] as const) {
    await act(async () =>
      card.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 10 + dx, clientY: 10 + dy }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    const { x, y } = place();
    expect([x - start.x, y - start.y]).toEqual([dx, dy]);
    // Moving re-renders nothing, so the positioner keeps its placement.
    expect(placed()).toBe(before);
  }
  await act(async () => card.dispatchEvent(new MouseEvent("pointerup")));
  expect(move).toHaveBeenCalledOnce();
  // Release commits the delta to the placement and drops the translation.
  expect(card.parentElement!.style.translate).toBe("");
  const { x, y } = place();
  expect([x - start.x, y - start.y]).toEqual([300, -45]);
});

it("lands a fast drag released before its next frame without a frame at the start", async () => {
  pinAt("a", 1);
  for (const [key, value] of [
    ["clientWidth", 1200],
    ["clientHeight", 900],
  ] as const)
    Object.defineProperty(document.documentElement, key, {
      value,
      configurable: true,
    });
  onTestFinished(() => {
    Reflect.deleteProperty(document.documentElement, "clientWidth");
    Reflect.deleteProperty(document.documentElement, "clientHeight");
  });
  await render(null, annotations.slice(0, 1), null, { alwaysShow: true });
  await hoverBubble();
  const card = document.querySelector<HTMLElement>(
    "[data-annotation-preview]",
  )!;
  card.setPointerCapture = () => {};
  const positioner = card.parentElement!;
  const numbers = (value: string) =>
    (value.match(/-?[\d.]+/g) ?? []).map(Number);
  /** Where the card shows: the placement plus any drag translation. */
  const shown = (transform: string, translate: string): [number, number] => {
    const [x = NaN, y = NaN] = numbers(transform);
    const [dx = 0, dy = 0] = numbers(translate);
    return [x + dx, y + dy];
  };
  const [x0, y0] = shown(positioner.style.transform, "");
  // Every state the positioner settles in after the press, read once the
  // other mutation callbacks have run, as a paint would see it.
  const states: number[][] = [];
  const observer = new MutationObserver(() =>
    queueMicrotask(() =>
      states.push(
        shown(positioner.style.transform, positioner.style.translate),
      ),
    ),
  );
  observer.observe(positioner, { attributeFilter: ["style"] });
  onTestFinished(() => observer.disconnect());
  await act(async () =>
    card.dispatchEvent(finger("pointerdown", 1, { clientX: 10, clientY: 10 })),
  );
  // Two moves and the release land before any animation frame runs.
  await act(async () => {
    window.dispatchEvent(
      finger("pointermove", 1, { clientX: 60, clientY: 40 }),
    );
    window.dispatchEvent(
      finger("pointermove", 1, { clientX: 160, clientY: 70 }),
    );
    window.dispatchEvent(finger("pointerup", 1));
  });
  expect(positioner.style.translate).toBe("");
  expect(shown(positioner.style.transform, "")).toEqual([x0 + 150, y0 + 60]);
  expect(move).toHaveBeenCalledOnce();
  // The card goes from its start to its end without showing either the start
  // again after the press or any other place.
  expect(states.length).toBeGreaterThan(0);
  for (const state of states) expect(state).toEqual([x0 + 150, y0 + 60]);
});

const clicked = (x: number): ReaderAnnotationTarget => ({
  ids: ["b"],
  anchor: { x, top: 80, bottom: 100 },
});
const press = (target: EventTarget) =>
  act(async () => {
    for (const type of [
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ])
      target.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }),
      );
    await vi.advanceTimersByTimeAsync(50);
  });
const cards = () => [
  ...document.querySelectorAll<HTMLElement>("[data-annotation-preview]"),
];

it("opens a clicked annotation's card at once and keeps it over hovering", async () => {
  await act(async () =>
    root.render(
      <AnnotationHoverCard
        target={null}
        opened={clicked(100)}
        annotations={annotations}
        onEdit={edit}
      />,
    ),
  );
  // No hover delay: the card is there right after the click.
  expect(cards()).toHaveLength(1);
  expect(cards()[0]!.textContent).toContain("第二条批注");
  expect(cards()[0]!.textContent).not.toContain("具体批注内容");
  // Leaving the mark and hovering another keeps only the clicked card.
  await render(target, annotations, null, { opened: clicked(100) });
  await act(async () =>
    cards()[0]!.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(cards()).toHaveLength(1);
  expect(cards()[0]!.textContent).toContain("第二条批注");
});

it("closes a clicked card on an outside press but not on the annotation toolbar", async () => {
  const toolbar = document.createElement("div");
  toolbar.className = "selection-bar";
  document.body.append(toolbar);
  onTestFinished(() => toolbar.remove());
  await render(null, annotations, null, { opened: clicked(100) });
  await press(toolbar);
  expect(cards()).toHaveLength(1);
  await press(document.body);
  expect(cards()).toHaveLength(0);
  // The same open target stays closed; the next click reopens it, even on
  // the same spot.
  const open = clicked(100);
  await render(null, annotations, null, { opened: open });
  await press(document.body);
  await render(null, annotations, null, { opened: open });
  expect(cards()).toHaveLength(0);
  await render(null, annotations, null, { opened: clicked(100) });
  expect(cards()).toHaveLength(1);
});

it("closes a clicked card on Escape and on scroll", async () => {
  await render(null, annotations, null, { opened: clicked(100) });
  await act(async () =>
    cards()[0]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(cards()).toHaveLength(0);
  await render(null, annotations, null, { opened: clicked(130) });
  expect(cards()).toHaveLength(1);
  await act(async () => window.dispatchEvent(new Event("scroll")));
  expect(cards()).toHaveLength(0);
});

it("opens no extra card for a clicked mark without a note or with a bubble", async () => {
  await render(null, [{ ...annotations[1]!, note: " " }], null, {
    opened: clicked(100),
  });
  expect(cards()).toHaveLength(0);
  pinAt("b", 1);
  await render(null, annotations, null, {
    opened: clicked(100),
    alwaysShow: true,
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(cards()).toHaveLength(0);
  await hoverBubble("b");
  expect(cards()).toHaveLength(1);
});

it("opens only the newest of overlapping clicked notes", async () => {
  const dated = [
    { ...annotations[0]!, createdAt: "2026-02-01T00:00:00Z" },
    { ...annotations[1]!, createdAt: "2026-01-01T00:00:00Z" },
  ];
  await render(null, dated, null, {
    opened: { ...clicked(100), ids: ["a", "b"] },
  });
  expect(cards()).toHaveLength(1);
  expect(cards()[0]!.textContent).toContain("具体批注内容");
  expect(cards()[0]!.textContent).not.toContain("第二条批注");
});
