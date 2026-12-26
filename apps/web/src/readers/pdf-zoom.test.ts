// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultTheme, type Document } from "@neoread/core";

const state = vi.hoisted(() => ({
  scale: 1,
  scaleValue: "page-width",
  update: vi.fn(),
  pageNode: undefined as HTMLDivElement | undefined,
  resize: undefined as (() => void) | undefined,
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  AnnotationMode: { ENABLE: 1 },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 10,
      getPage: async () => ({
        getViewport: () => ({ width: 750, height: 900 }),
        getTextContent: async () => ({ items: [] }),
      }),
    }),
    destroy: vi.fn(),
  }),
}));
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({
  EventBus: class {
    listeners = new Map<string, () => void>();
    on(name: string, callback: () => void) {
      this.listeners.set(name, callback);
    }
    off(name: string) {
      this.listeners.delete(name);
    }
  },
  PDFLinkService: class {
    setViewer() {}
    setDocument() {}
  },
  PDFViewer: class {
    refresh = vi.fn();
    constructor(
      private options: {
        viewer: HTMLDivElement;
        eventBus: { listeners: Map<string, () => void> };
      },
    ) {}
    setDocument(doc: unknown) {
      if (doc) this.options.eventBus.listeners.get("pagesinit")?.();
    }
    get viewer() {
      return this.options.viewer;
    }
    currentPageNumber = 1;
    getPageView() {
      return state.pageNode ? { div: state.pageNode } : undefined;
    }
    get currentScale() {
      return state.scale;
    }
    set currentScaleValue(value: string) {
      state.scaleValue = value;
      state.scale = value === "page-width" ? 1 : Number(value);
    }
    updateScale(options: { scaleFactor: number }) {
      state.update(options);
      state.scale = Math.round(state.scale * options.scaleFactor * 100) / 100;
      state.scaleValue = String(state.scale);
    }
  },
}));
import { PDFReaderAdapter } from "./pdf";

let adapter: PDFReaderAdapter;
let host: HTMLDivElement;
const zoom = vi.fn();
const readingAnchor = vi.fn();
function key(key: string, target: EventTarget = document, extra = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    metaKey: true,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
  target.dispatchEvent(event);
  return event;
}
function wheel(extra: WheelEventInit = {}, target: EventTarget = host) {
  const event = new WheelEvent("wheel", {
    ctrlKey: true,
    deltaY: -20,
    clientX: 240,
    clientY: 320,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
  target.dispatchEvent(event);
  return event;
}
beforeEach(async () => {
  vi.clearAllMocks();
  state.scale = 1;
  state.pageNode = undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        state.resize = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  host = document.createElement("div");
  const group = document.createElement("div");
  group.dataset.slot = "resizable-panel-group";
  group.append(host);
  document.body.append(group);
  adapter = new PDFReaderAdapter(host, {
    location: vi.fn(),
    selection: vi.fn(),
    ...{ zoom, readingAnchor },
  });
  await adapter.open({ id: "zoom-fixture", type: "pdf" } as Document);
  await adapter.setTheme(defaultTheme);
});
afterEach(async () => {
  await adapter.destroy();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
it("captures the visible PDF page when the last navigation page has scrolled away", () => {
  state.pageNode = document.createElement("div");
  state.pageNode.getBoundingClientRect = () => new DOMRect(0, -1250, 800, 1000);
  host.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  const visible = document.createElement("div");
  visible.className = "page";
  visible.dataset.pageNumber = "2";
  visible.getBoundingClientRect = () => new DOMRect(0, -230, 800, 1000);
  host.append(visible);
  const original = document.elementFromPoint;
  document.elementFromPoint = () => visible;
  try {
    expect(adapter.getLocation()).toEqual({ type: "pdf", page: 2, x: 0, y: 0.23 });
  } finally {
    document.elementFromPoint = original;
  }
});
it("finds text on a scanned page and returns the paragraph bounds instead of a nonexistent native text range", async () => {
  const bounds = { x: 0.4, y: 0.5, width: 0.3, height: 0.1 };
  const block = {
    id: "p3-b1",
    page: 3,
    label: "text",
    text: "经济利润与会计利润",
    bounds,
    ocr: true,
  };
  adapter.setBlocks([block]);
  expect(await adapter.search("会计")).toMatchObject([
    {
      blockId: block.id,
      location: { type: "pdf", page: 3, rects: [bounds] },
    },
  ]);
  adapter.setBlocks([]);
  expect(await adapter.search("会计")).toEqual([]);
});
/** Runs with timers under control, so a zoom gesture can be left to rest. */
const timed = async (run: () => unknown) => {
  vi.useFakeTimers();
  try {
    await run();
  } finally {
    vi.useRealTimers();
  }
};
/** A zoom is shown as a transform at once; the pages take it at rest. */
const settle = () => vi.advanceTimersByTimeAsync(200);
const preview = () =>
  host.querySelector<HTMLElement>(".pdfViewer")!.style.transform;
it("distinguishes an offscreen quote from a nearby saved viewport", () => {
  host.getBoundingClientRect = () => new DOMRect(0, 0, 600, 800);
  state.pageNode = document.createElement("div");
  state.pageNode.getBoundingClientRect = () => new DOMRect(0, -400, 600, 1000);
  const location = { type: "pdf" as const, page: 6, y: 0.25 };
  expect(adapter.isNear(location)).toBe(true);
  expect(adapter.isNear(location, "point")).toBe(false);
  expect(adapter.isNear({ ...location, y: 0.9 }, "point")).toBe(true);
});

it("checks both axes for a quote on a horizontally scrolled page", () => {
  host.getBoundingClientRect = () => new DOMRect(50, 20, 600, 800);
  state.pageNode = document.createElement("div");
  state.pageNode.getBoundingClientRect = () =>
    new DOMRect(-250, -400, 1200, 1600);
  const location = { type: "pdf" as const, page: 6, y: 0.5 };
  expect(adapter.isNear({ ...location, x: 0.1 }, "point")).toBe(false);
  expect(adapter.isNear({ ...location, x: 0.5 }, "point")).toBe(true);
  expect(adapter.isNear({ ...location, x: 0.9 }, "point")).toBe(false);
  expect(adapter.isNear(location, "point")).toBe(true);
});

it("defers fitting the original PDF until the comparison pane has a width", () =>
  timed(async () => {
    let width = 0;
    Object.defineProperties(host, {
      clientWidth: { get: () => width },
      clientHeight: { value: 600 },
    });
    await adapter.setTheme({ ...defaultTheme, zoom: 1.25 });
    await adapter.setTheme({ ...defaultTheme, zoom: "width" });
    expect(state.scale).toBe(1.25);
    width = 560;
    // A scroll can record the new size before the resize observer commits.
    host.dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(32);
    state.resize!();
    await settle();
    expect(state.scaleValue).toBe("page-width");
    expect(state.scale).toBe(1);
    expect(zoom).not.toHaveBeenCalled();
  }));
it.each(["+", "="])(
  "previews Cmd %s at once, lays the pages out at rest and consumes the browser shortcut",
  (value) =>
    timed(async () => {
      expect(key(value).defaultPrevented).toBe(true);
      expect(preview()).toContain("scale(1.1)");
      expect(state.update).not.toHaveBeenCalled();
      await settle();
      expect(preview()).toBe("");
      expect(state.scale).toBe(1.1);
      expect(zoom).toHaveBeenLastCalledWith(1.1);
    }),
);
it("lays out and reports a held zoom once, where it settles", () =>
  timed(async () => {
    for (let i = 0; i < 4; i++) {
      key("+");
      await vi.advanceTimersByTimeAsync(60);
    }
    // Every step is on screen, but laying the pages out and reporting the
    // zoom re-render the reader and the app around it.
    expect(preview()).toContain("scale(1.46)");
    expect(state.update).not.toHaveBeenCalled();
    expect(zoom).not.toHaveBeenCalled();
    await settle();
    expect(state.update).toHaveBeenCalledTimes(1);
    expect(state.scale).toBe(1.46);
    expect(zoom).toHaveBeenCalledExactlyOnceWith(1.46);
  }));
it("supports zoom out, Ctrl shortcuts and reset to fit width", () =>
  timed(async () => {
    expect(
      key("-", document, { metaKey: false, ctrlKey: true }).defaultPrevented,
    ).toBe(true);
    expect(preview()).toContain("scale(0.91)");
    expect(key("0").defaultPrevented).toBe(true);
    expect(state.scaleValue).toBe("page-width");
    // Fit width replaces the zoom step still being previewed.
    expect(preview()).toBe("");
    await vi.advanceTimersByTimeAsync(500);
    expect(state.update).not.toHaveBeenCalled();
    expect(zoom).toHaveBeenCalledExactlyOnceWith("width");
  }));
it.each([
  { ctrlKey: true, metaKey: false },
  { ctrlKey: false, metaKey: true },
])("zooms on modified wheel input %j", (modifiers) =>
  timed(async () => {
    expect(wheel(modifiers).defaultPrevented).toBe(true);
    await settle();
    expect(state.scale).toBeGreaterThan(1);
    expect(wheel({ ...modifiers, deltaY: 40 }).defaultPrevented).toBe(true);
    await settle();
    expect(state.scale).toBeLessThan(1);
  }),
);
it("leaves ordinary scrolling and gestures outside the PDF untouched", () =>
  timed(async () => {
    expect(wheel({ ctrlKey: false }).defaultPrevented).toBe(false);
    expect(wheel({}, document.body).defaultPrevented).toBe(false);
    expect(
      wheel({ ctrlKey: false, metaKey: true }, document.body).defaultPrevented,
    ).toBe(false);
    await settle();
    expect(preview()).toBe("");
    expect(state.update).not.toHaveBeenCalled();
  }));
it("shows every pinch delta as it arrives and handles line-based wheel input", () =>
  timed(async () => {
    const shown: string[] = [];
    for (let i = 0; i < 100; i++) {
      wheel({ deltaY: -0.1 });
      const scale = /scale\(([.\d]+)\)/.exec(preview())![1];
      if (shown.at(-1) !== scale) shown.push(scale);
    }
    // No delta waits for a frame or for another one. PDF.js lays pages out at
    // whole percents, so those are the sizes the preview passes through.
    expect(shown).toEqual(["1", "1.01", "1.02"]);
    expect(state.update).not.toHaveBeenCalled();
    await settle();
    expect(state.update).toHaveBeenCalledTimes(1);
    expect(state.scale).toBe(1.02);
    wheel({ deltaY: -1, deltaMode: 1 });
    await settle();
    expect(state.scale).toBe(1.12);
  }));
it.each([100, 120, 100000])(
  "limits a large pinch delta %s to a gentle step and reverses without drift",
  (delta) =>
    timed(async () => {
      for (let i = 0; i < 10; i++) {
        wheel({ deltaY: -delta });
        await settle();
        expect(state.scale).toBeCloseTo(1.2, 2);
        wheel({ deltaY: delta });
        await settle();
        expect(state.scale).toBeCloseTo(1, 2);
      }
      wheel({ deltaY: delta });
      await settle();
      expect(state.scale).toBeCloseTo(1 / 1.2, 2);
    }),
);
it("keeps small deltas proportional instead of applying a full wheel step", () =>
  timed(async () => {
    wheel({ deltaY: -20 });
    await settle();
    expect(state.scale).toBeCloseTo(1.04, 2);
    wheel({ deltaY: 20 });
    await settle();
    expect(state.scale).toBeCloseTo(1, 2);
  }));
it("moves one fixed step per wheel notch, whatever delta the system gives it", () =>
  timed(async () => {
    let at = 1000;
    const turn = (deltaY: number, gap = 60) => {
      const event = new WheelEvent("wheel", {
        metaKey: true,
        deltaY,
        clientX: 240,
        clientY: 320,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "timeStamp", { value: (at += gap) });
      host.dispatchEvent(event);
    };
    // macOS scales a notch by the wheel's speed: a slow one and a fast one.
    turn(-4.000244140625);
    expect(preview()).toContain("scale(1.1)");
    turn(-92.3);
    expect(preview()).toContain("scale(1.21)");
    await settle();
    expect(state.scale).toBe(1.21);
    // Windows reports 100 per notch, and several notches in one event.
    turn(100);
    turn(300);
    await settle();
    expect(state.scale).toBe(0.83);
    // A touch surface scrolled with the key held streams whole pixels.
    for (let i = 0; i < 10; i++) turn(-10, 8);
    await settle();
    expect(state.scale).toBe(0.91);
  }));
it("keeps what is under the pointer in place when the pages take the zoom", () =>
  timed(async () => {
    const viewer = host.querySelector<HTMLElement>(".pdfViewer")!;
    const page = document.createElement("div");
    page.className = "page";
    viewer.append(page);
    state.pageNode = page;
    // The page as laid out, then as the preview transforms it.
    page.getBoundingClientRect = () => {
      const left = 30 - host.scrollLeft,
        top = 50 - host.scrollTop;
      const shown = viewer.style.transform.match(
        /translate\(([-.\d]+)px, ([-.\d]+)px\) scale\(([.\d]+)\)/,
      );
      const [x, y, ratio] = shown ? shown.slice(1).map(Number) : [0, 0, 1];
      return new DOMRect(
        x + ratio * left,
        y + ratio * top,
        1000 * state.scale * ratio,
        1200 * state.scale * ratio,
      );
    };
    const under = () => {
      const rect = page.getBoundingClientRect();
      return [(240 - rect.left) / rect.width, (320 - rect.top) / rect.height];
    };
    const before = under();
    wheel({ metaKey: true, ctrlKey: false, deltaY: -100 });
    expect(preview()).toContain("scale(1.1)");
    expect(under()[0]).toBeCloseTo(before[0]);
    expect(under()[1]).toBeCloseTo(before[1]);
    await settle();
    expect(preview()).toBe("");
    expect(state.scale).toBe(1.1);
    expect(under()[0]).toBeCloseTo(before[0]);
    expect(under()[1]).toBeCloseTo(before[1]);
  }));
it.each([false, true])(
  "zooms from the visible scale after block focus (interrupted: %s)",
  async (interrupt) => {
    vi.useFakeTimers();
    try {
      Object.defineProperties(host, {
        clientWidth: { value: 600 },
        clientHeight: { value: 600 },
      });
      state.pageNode = document.createElement("div");
      state.pageNode.getBoundingClientRect = () =>
        new DOMRect(0, 0, 1000 * state.scale, 1200 * state.scale);
      adapter.setBlocks([
        {
          id: "focus-target",
          page: 1,
          label: "text",
          text: "Target",
          bounds: { x: 0.1, y: 0.2, width: 0.4, height: 0.2 },
        },
      ]);
      wheel({ deltaY: 100 });
      const pending = adapter.focusBlock("focus-target", "source");
      // Focusing first lays out and saves the zoom still being previewed.
      expect(state.scale).toBeCloseTo(0.83, 2);
      expect(zoom).toHaveBeenCalledWith(state.scale);
      await vi.advanceTimersByTimeAsync(interrupt ? 96 : 500);
      if (interrupt) host.dispatchEvent(new WheelEvent("wheel", { deltaY: 0 }));
      const focused = state.scale;
      expect(focused).toBeGreaterThan(1);
      wheel({ deltaY: 100 });
      await vi.advanceTimersByTimeAsync(200);
      expect(state.scale).toBeCloseTo(focused / 1.2, 2);
      await vi.advanceTimersByTimeAsync(500);
      await pending;
      expect(state.scale).toBeCloseTo(focused / 1.2, 2);
    } finally {
      vi.useRealTimers();
    }
  },
);
it("ignores plain keys, composing input and alternate modifier chords", () => {
  expect(key("+", document, { metaKey: false }).defaultPrevented).toBe(false);
  expect(key("+", document, { altKey: true }).defaultPrevented).toBe(false);
  expect(key("+", document, { isComposing: true }).defaultPrevented).toBe(
    false,
  );
  expect(state.update).not.toHaveBeenCalled();
});
it("does not zoom while typing or interacting with a modal", () => {
  const input = document.createElement("textarea");
  document.body.append(input);
  expect(key("+", input).defaultPrevented).toBe(false);
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  document.body.append(dialog);
  expect(key("+", dialog).defaultPrevented).toBe(false);
  expect(state.update).not.toHaveBeenCalled();
});
it("keeps manual zoom across theme changes and resizing, then permits fit width", () =>
  timed(async () => {
    Object.defineProperty(host, "clientWidth", { value: 600 });
    key("+");
    await settle();
    const manualScale = state.scale;
    expect(manualScale).toBeGreaterThan(1);
    await adapter.setTheme({
      ...defaultTheme,
      mode: "dark",
      zoom: manualScale,
    });
    state.resize?.();
    expect(state.scale).toBe(manualScale);
    await adapter.setTheme({ ...defaultTheme, zoom: "width" });
    expect(state.scaleValue).toBe("page-width");
  }));
it("bounds gesture zoom and removes event handlers on disposal", () =>
  timed(async () => {
    for (let i = 0; i < 40; i++) wheel({ deltaY: -100000 });
    await settle();
    expect(state.scale).toBe(5);
    for (let i = 0; i < 40; i++) wheel({ deltaY: 100000 });
    await settle();
    expect(state.scale).toBe(0.25);
    await adapter.destroy();
    state.update.mockClear();
    expect(key("+").defaultPrevented).toBe(false);
    expect(wheel().defaultPrevented).toBe(false);
    await settle();
    expect(state.update).not.toHaveBeenCalled();
  }));
it("holds the reading position while a zoom gesture runs and reports where it settles", async () => {
  vi.useFakeTimers();
  try {
    state.pageNode = document.createElement("div");
    state.pageNode.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 1200);
    adapter.setBlocks([
      {
        id: "target",
        page: 1,
        label: "text",
        text: "Target",
        bounds: { x: 0.1, y: 0.2, width: 0.4, height: 0.2 },
      },
    ]);
    for (let i = 0; i < 3; i++) {
      key("+");
      // Zooming about a point scrolls the pages under the view.
      host.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(60);
    }
    // Every report re-renders the app around the reader.
    expect(readingAnchor).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    expect(readingAnchor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ blockId: "target" }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("resizes a manually zoomed PDF with its pane and preserves horizontal and vertical content position", async () => {
  let width = 800;
  Object.defineProperties(host, {
    clientWidth: { get: () => width, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  host.getBoundingClientRect = () => new DOMRect(30, 50, width, 600);
  const page = document.createElement("div");
  page.className = "page";
  host.append(page);
  page.getBoundingClientRect = () =>
    new DOMRect(
      30 - host.scrollLeft,
      50 - host.scrollTop,
      1000 * state.scale,
      1200 * state.scale,
    );
  state.pageNode = page;
  await adapter.setTheme({ ...defaultTheme, zoom: 1.6 });
  host.scrollLeft = 320;
  host.scrollTop = 1100;
  vi.useFakeTimers();
  try {
    host.dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(32);
    width = 400;
    state.resize?.();
    await vi.advanceTimersByTimeAsync(160);
    expect(state.scale).toBe(0.8);
    expect(host.scrollLeft).toBeCloseTo(160);
    expect(host.scrollTop).toBeCloseTo(400);
    expect(zoom).toHaveBeenLastCalledWith(0.8, "layout", 0.5);
    await adapter.setTheme({ ...defaultTheme, zoom: 0.8 });
    width = 800;
    state.resize?.();
    await vi.advanceTimersByTimeAsync(160);
    expect(state.scale).toBe(1.6);
    expect(host.scrollLeft).toBeCloseTo(320);
    expect(host.scrollTop).toBeCloseTo(1100);
  } finally {
    vi.useRealTimers();
  }
});
it("keeps previewing when the scaled pages bring a scrollbar, and still follows a panel resize", async () => {
  let width = 800,
    height = 600;
  Object.defineProperties(host, {
    clientWidth: { get: () => width },
    clientHeight: { get: () => height },
  });
  await adapter.setTheme({ ...defaultTheme, zoom: 1 });
  await timed(async () => {
    host.dispatchEvent(new Event("scroll"));
    await vi.advanceTimersByTimeAsync(32);
    state.update.mockClear();
    key("+");
    // The horizontal scrollbar takes its height from the view.
    height = 588;
    state.resize?.();
    await vi.advanceTimersByTimeAsync(150);
    expect(preview()).toContain("scale(1.1)");
    expect(state.update).not.toHaveBeenCalled();
    await settle();
    expect(state.scale).toBe(1.1);
    expect(state.update).toHaveBeenCalledTimes(1);

    key("+");
    width = 400;
    state.resize?.();
    await vi.advanceTimersByTimeAsync(150);
    // The gesture settles at its own scale before the panel rescales it.
    expect(preview()).toBe("");
    expect(zoom).toHaveBeenCalledWith(1.21);
    expect(zoom).toHaveBeenLastCalledWith(
      expect.closeTo(0.6, 1),
      "layout",
      0.5,
    );
  });
});

it("keeps the original zoom basis when a sidebar toggle reverses mid-animation", async () => {
  let width = 800;
  Object.defineProperties(host, {
    clientWidth: { get: () => width },
    clientHeight: { value: 600 },
  });
  await adapter.setTheme({ ...defaultTheme, zoom: 1.6 });
  const group = host.parentElement!;
  vi.useFakeTimers();
  try {
    adapter.cancelBlockFocus();
    group.setAttribute("data-toggling", "");
    width = 600;
    state.resize?.();
    await vi.advanceTimersByTimeAsync(160);
    expect(state.scale).toBe(1.6);
    adapter.cancelBlockFocus();
    width = 800;
    state.resize?.();
    group.removeAttribute("data-toggling");
    await vi.advanceTimersByTimeAsync(160);
    expect(state.scale).toBe(1.6);
    expect(state.update).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("keyboard zoom settles the visible focus scale before applying its zoom step", async () => {
  vi.useFakeTimers();
  try {
    Object.defineProperties(host, {
      clientWidth: { value: 600 },
      clientHeight: { value: 600 },
    });
    state.pageNode = document.createElement("div");
    state.pageNode.getBoundingClientRect = () =>
      new DOMRect(0, 0, 1000 * state.scale, 1200 * state.scale);
    adapter.setBlocks([
      {
        id: "target",
        page: 1,
        label: "text",
        text: "Target",
        bounds: { x: 0.1, y: 0.2, width: 0.4, height: 0.2 },
      },
    ]);
    const pending = adapter.focusBlock("target", "source");
    await vi.advanceTimersByTimeAsync(96);
    // The focus zoom is already committed, so a zoom step applies to it
    // directly instead of settling an interpolated intermediate scale first.
    expect(state.scale).toBe(1.42);
    state.update.mockClear();
    key("+");
    // The step is previewed on the committed focus zoom and laid out at rest.
    expect(state.update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(state.update).toHaveBeenCalledTimes(1);
    expect(state.update.mock.calls[0][0].scaleFactor).toBeCloseTo(1.1, 2);
    const zoomed = state.scale;
    expect(zoomed).toBeGreaterThan(1.42);
    await vi.advanceTimersByTimeAsync(500);
    await pending;
    expect(state.scale).toBe(zoomed);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["width", 1.37] as const)(
  "restores source zoom %s after repeated parallel focus and panel resizes",
  async (initial) => {
    let width = 800;
    Object.defineProperties(host, {
      clientWidth: { get: () => width },
      clientHeight: { value: 600 },
    });
    await adapter.setTheme({ ...defaultTheme, zoom: initial });
    for (let i = 0; i < 20; i++) {
      adapter.captureSourceZoom();
      width = 400;
      state.scale = 2; // automatic block focus replaces the resize basis
      adapter.captureSourceZoom(); // a reversed transition must retain the snapshot
      width = 800;
      adapter.restoreSourceZoom();
      expect(state.scaleValue).toBe(
        initial === "width" ? "page-width" : "1.37",
      );
      expect(zoom).toHaveBeenLastCalledWith(initial, "focus");
    }
    zoom.mockClear();
    adapter.restoreSourceZoom();
    expect(zoom).not.toHaveBeenCalled();
  },
);

it("adapts the saved numeric zoom to a changed source panel width", async () => {
  let width = 800;
  Object.defineProperties(host, {
    clientWidth: { get: () => width },
    clientHeight: { value: 600 },
  });
  await adapter.setTheme({ ...defaultTheme, zoom: 1.6 });
  adapter.captureSourceZoom();
  width = 400;
  state.scale = 2;
  width = 1000;
  adapter.restoreSourceZoom();
  expect(state.scale).toBe(2);
  expect(zoom).toHaveBeenLastCalledWith(2, "focus");
});

it.each([false, true])(
  "restores the exact source center after parallel focus (manual navigation: %s)",
  async (manualNavigation) => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    let width = 800;
    Object.defineProperties(host, {
      clientWidth: { get: () => width },
      clientHeight: { value: 600 },
    });
    host.getBoundingClientRect = () => new DOMRect(30, 50, width, 600);
    const page = document.createElement("div");
    page.className = "page";
    host.querySelector(".pdfViewer")!.append(page);
    state.pageNode = page;
    page.getBoundingClientRect = () =>
      new DOMRect(
        30 +
          (host.classList.contains("pdf-block-reading") ? width / 2 : 0) -
          host.scrollLeft,
        50 +
          (host.classList.contains("pdf-block-reading") ? 300 : 0) -
          host.scrollTop,
        1000 * state.scale,
        1200 * state.scale,
      );
    const center = () => {
      const r = page.getBoundingClientRect();
      return {
        x: (30 + width / 2 - r.left) / r.width,
        y: (350 - r.top) / r.height,
      };
    };
    adapter.setBlocks([
      {
        id: "center-block",
        page: 1,
        label: "text",
        text: "A paragraph away from page center.",
        bounds: { x: 0.6, y: 0.2, width: 0.3, height: 0.15 },
      },
    ]);
    await adapter.setTheme({ ...defaultTheme, zoom: 1.6 });
    host.scrollLeft = 170;
    host.scrollTop = 300;
    const before = center();
    try {
      for (let i = 0; i < 20; i++) {
        adapter.captureSourceZoom();
        width = 400;
        const focus = adapter.focusBlock("center-block", "parallel");
        await vi.advanceTimersByTimeAsync(500);
        await focus;
        if (manualNavigation) {
          host.scrollLeft += 37;
          host.scrollTop += 83;
          host.dispatchEvent(new Event("scroll"));
          await vi.advanceTimersByTimeAsync(32);
        }
        const expected = manualNavigation ? center() : before;
        width = 800;
        adapter.restoreSourceZoom(manualNavigation ? "current" : "saved");
        state.resize!(); // A late ResizeObserver callback must keep the restored center.
        await vi.advanceTimersByTimeAsync(200);
        expect(state.scale).toBe(1.6);
        expect(center().x).toBeCloseTo(expected.x, 8);
        expect(center().y).toBeCloseTo(expected.y, 8);
      }
    } finally {
      vi.useRealTimers();
    }
  },
);
