// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installOverlayScrollbar } from "./overlay-scrollbar";

let frames: FrameRequestCallback[] = [];
const flush = () => {
  const pending = frames;
  frames = [];
  for (const callback of pending) callback(0);
};

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.setPointerCapture = () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  frames = [];
});

function pane(height: number, initialContent: number) {
  let content = initialContent;
  const host = document.createElement("div");
  const scroller = document.createElement("div");
  host.append(scroller);
  document.body.append(host);
  Object.defineProperties(scroller, {
    clientHeight: { value: height },
    scrollHeight: { get: () => content },
    clientWidth: { value: 600 },
    offsetTop: { value: 10 },
    offsetLeft: { value: 20 },
  });
  scroller.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
    if (typeof options === "object") scroller.scrollTop = options.top ?? 0;
  });
  const grow = (height: number) => {
    content = height;
  };
  return Object.assign(scroller, { grow });
}

it("places the thumb over the pane's right edge and follows the scroll position", () => {
  const scroller = pane(400, 1600);
  const remove = installOverlayScrollbar(scroller);
  flush();
  const track = scroller.nextElementSibling as HTMLElement;
  const thumb = track.firstElementChild as HTMLElement;
  expect(track.className).toBe("neoread-overlay-scrollbar");
  expect(track.style).toMatchObject({
    top: "10px",
    left: "620px",
    height: "400px",
  });
  expect(thumb.style.height).toBe("100px");
  expect(thumb.style.transform).toBe("translateY(0px)");

  scroller.scrollTop = 1200;
  scroller.dispatchEvent(new Event("scroll"));
  flush();
  expect(thumb.style.transform).toBe("translateY(300px)");

  remove();
  expect(scroller.nextElementSibling).toBeNull();
});

it("refreshes the thumb when content arrives without a scroll", async () => {
  const scroller = pane(400, 400);
  installOverlayScrollbar(scroller);
  flush();
  const track = scroller.nextElementSibling as HTMLElement;
  expect(track.style.display).toBe("none");
  scroller.grow(1600);
  scroller.append(document.createElement("section"));
  // MutationObserver callbacks run as microtasks.
  await Promise.resolve();
  flush();
  expect(track.style.display).toBe("");
  expect((track.firstElementChild as HTMLElement).style.height).toBe("100px");
});

it("hides the thumb when the pane does not overflow", () => {
  const scroller = pane(400, 400);
  installOverlayScrollbar(scroller);
  flush();
  expect((scroller.nextElementSibling as HTMLElement).style.display).toBe(
    "none",
  );
});

it("scrolls the pane in proportion to a thumb drag", () => {
  const scroller = pane(400, 1600);
  const onDragStart = vi.fn();
  installOverlayScrollbar(scroller, { onDragStart });
  flush();
  const track = scroller.nextElementSibling as HTMLElement;
  const thumb = track.firstElementChild as HTMLElement;
  const pointer = (type: string, clientY: number) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientY,
    });
    thumb.dispatchEvent(event);
    return event;
  };
  // jsdom lacks PointerEvent; the handlers read only button, pointerId and clientY.
  Object.defineProperty(MouseEvent.prototype, "pointerId", {
    configurable: true,
    get: () => 1,
  });

  // Claimed before ancestors (such as a split divider) can take the press.
  expect(pointer("pointerdown", 50).defaultPrevented).toBe(true);
  expect(onDragStart).toHaveBeenCalledOnce();
  expect(track.hasAttribute("data-dragging")).toBe(true);
  pointer("pointermove", 150);
  // 100px of the 300px thumb travel covers a third of the 1200px range.
  expect(scroller.scrollTo).toHaveBeenLastCalledWith({
    top: 400,
    behavior: "instant",
  });
  pointer("pointerup", 150);
  expect(track.hasAttribute("data-dragging")).toBe(false);
  pointer("pointermove", 250);
  expect(scroller.scrollTo).toHaveBeenCalledTimes(1);
  Reflect.deleteProperty(MouseEvent.prototype, "pointerId");
});
