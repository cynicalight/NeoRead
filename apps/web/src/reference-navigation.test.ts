// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  watchReferenceButtons,
  watchReferenceScroll,
} from "./reference-navigation";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  vi.useFakeTimers();
  const pane = document.createElement("div");
  const source = document.createElement("div");
  source.className = "neoread-engine";
  Object.defineProperty(source, "clientHeight", { value: 1000 });
  const synced = source.cloneNode() as HTMLElement;
  Object.defineProperty(synced, "clientHeight", { value: 1000 });
  pane.append(source, synced);
  const hide = vi.fn();
  const stop = watchReferenceScroll(pane, hide);
  function scroll(delta: number, user = true, host: HTMLElement = source) {
    if (user) host.dispatchEvent(new WheelEvent("wheel", { deltaY: delta }));
    host.scrollTop += delta;
    host.dispatchEvent(new Event("scroll"));
    host.dispatchEvent(new Event("scrollend"));
  }
  return { hide, scroll, stop, pane, source, synced };
}

it.each([1, -1])(
  "hides on timeout after an 0.8/0.2 screen round trip in direction %i",
  (sign) => {
    const { hide, scroll, stop } = setup();
    scroll(800 * sign);
    scroll(-200 * sign);
    vi.advanceTimersByTime(14999);
    expect(hide).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(hide).toHaveBeenCalledOnce();
    stop();
  },
);

it("waits for user travel and net displacement after timeout, excluding positioning and sync", () => {
  const { hide, scroll, stop, synced } = setup();
  scroll(6000, false);
  vi.advanceTimersByTime(15000);
  expect(hide).not.toHaveBeenCalled();
  scroll(800);
  scroll(800, false, synced);
  expect(hide).not.toHaveBeenCalled();
  scroll(-500);
  expect(hide).not.toHaveBeenCalled();
  scroll(200);
  expect(hide).toHaveBeenCalledOnce();
  stop();
});

it("counts every instant scroll in a single overlay thumb drag", () => {
  const { hide, scroll, stop, source } = setup();
  const track = document.createElement("div");
  track.className = "neoread-overlay-scrollbar";
  const thumb = document.createElement("div");
  track.append(thumb);
  source.after(track);
  vi.advanceTimersByTime(15000);
  thumb.dispatchEvent(new MouseEvent("pointerdown", { buttons: 1 }));
  track.dataset.dragging = "";
  scroll(400, false);
  expect(hide).not.toHaveBeenCalled();
  thumb.dispatchEvent(new MouseEvent("pointermove", { buttons: 1 }));
  scroll(600, false);
  expect(hide).toHaveBeenCalledOnce();
  stop();
});
it("resets both time and travel on navigation", () => {
  const { hide, scroll, stop, pane } = setup();
  scroll(1100);
  vi.advanceTimersByTime(14000);
  stop();
  const finish = watchReferenceScroll(pane, hide);
  scroll(3000, false);
  scroll(900);
  vi.advanceTimersByTime(15000);
  expect(hide).not.toHaveBeenCalled();
  scroll(100);
  expect(hide).toHaveBeenCalledOnce();
  finish();
});

it("pairs Electron commands with mouse presses in either order without throttling repeats", () => {
  vi.useFakeTimers();
  let command!: (direction: "back" | "forward") => void;
  const unsubscribe = vi.fn();
  vi.stubGlobal("neoreadDesktop", {
    onReferenceNavigation(callback: typeof command) {
      command = callback;
      return unsubscribe;
    },
  });
  const move = vi.fn();
  const stop = watchReferenceButtons(move);
  const press = (button: number) =>
    window.dispatchEvent(new MouseEvent("mousedown", { button }));
  press(3);
  vi.advanceTimersByTime(500);
  command("back");
  window.dispatchEvent(new MouseEvent("mouseup", { button: 3 }));
  command("back");
  press(3);
  command("forward");
  command("forward");
  vi.advanceTimersByTime(500);
  press(4);
  expect(move.mock.calls.flat()).toEqual([
    "back",
    "back",
    "forward",
    "forward",
    "forward",
  ]);
  stop();
  expect(unsubscribe).toHaveBeenCalledOnce();
  press(3);
  expect(move).toHaveBeenCalledTimes(5);
});
