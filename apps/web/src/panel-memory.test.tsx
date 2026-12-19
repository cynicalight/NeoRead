// @vitest-environment jsdom
import { Activity, act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  clearPanelMemory,
  useScrollMemory,
  useScrollMemoryOn,
} from "./panel-memory";

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clearPanelMemory();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function List({ id }: { id: string }) {
  const ref = useScrollMemory<HTMLDivElement>(id);
  return (
    <div ref={ref} className="scroller">
      <p>{id}</p>
    </div>
  );
}
const render = (id: string, visible = true) =>
  act(async () =>
    root.render(
      <Activity mode={visible ? "visible" : "hidden"}>
        <List id={id} />
      </Activity>,
    ),
  );
const scroller = () => host.querySelector<HTMLElement>(".scroller")!;
const scroll = (top: number, height = 200) => {
  const node = scroller();
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    value: height,
  });
  node.scrollTop = top;
  node.dispatchEvent(new Event("scroll"));
};

it("keeps a position per key and saves later scrolls under the shown key", async () => {
  await render("folder:a");
  scroll(300);
  await render("folder:b");
  expect(scroller().scrollTop).toBe(0);
  // A scroll event from the switch itself belongs to the new key.
  scroll(0);
  await render("folder:a");
  expect(scroller().scrollTop).toBe(300);
  scroll(320);
  await render("folder:b");
  expect(scroller().scrollTop).toBe(0);
  await render("folder:a");
  expect(scroller().scrollTop).toBe(320);
});

it("restores the position when a hidden activity is shown again", async () => {
  await render("library");
  scroll(500);
  await render("library", false);
  // Hidden under display:none, the browser resets the scroller.
  scroll(0, 0);
  await render("library");
  expect(scroller().scrollTop).toBe(500);
});

/** Clamps scrollTop to a growable content height, like a real scroller. */
const clampScroll = (node: HTMLElement, max: { value: number }) => {
  let top = 0;
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    value: 200,
  });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (next: number) => {
      top = Math.max(0, Math.min(next, max.value));
    },
  });
};
const frames = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

it("finishes a clamped restore once the content grows", async () => {
  await render("list");
  scroll(500);
  await act(async () => root.render(null));
  const max = { value: 100 };
  await act(async () =>
    root.render(
      <Activity mode="visible">
        <ClampedList id="list" max={max} />
      </Activity>,
    ),
  );
  expect(scroller().scrollTop).toBe(100);
  max.value = 1000;
  await frames();
  expect(scroller().scrollTop).toBe(500);
});

it("gives up a clamped restore when the reader scrolls away", async () => {
  await render("list");
  scroll(500);
  await act(async () => root.render(null));
  const max = { value: 100 };
  await act(async () =>
    root.render(
      <Activity mode="visible">
        <ClampedList id="list" max={max} />
      </Activity>,
    ),
  );
  // A drag on the sibling scrollbar moves the viewport without touching it.
  scroller().scrollTop = 40;
  scroller().dispatchEvent(new Event("scroll"));
  max.value = 1000;
  await frames();
  expect(scroller().scrollTop).toBe(40);
});

function ClampedList({ id, max }: { id: string; max: { value: number } }) {
  const ref = useScrollMemory<HTMLDivElement>(id);
  return (
    <div
      ref={(node) => {
        if (node && !Object.hasOwn(node, "scrollTop")) clampScroll(node, max);
        ref(node);
      }}
      className="scroller"
    >
      <p>{id}</p>
    </div>
  );
}

function Outside({ shown }: { shown: boolean }) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  useScrollMemoryOn(node, "books", shown);
  return (
    <Activity mode={shown ? "visible" : "hidden"}>
      <div ref={setNode} className="scroller">
        <p>books</p>
      </div>
    </Activity>
  );
}

it("restores when an activity outside the hook's component is shown again", async () => {
  await act(async () => root.render(<Outside shown />));
  scroll(400);
  await act(async () => root.render(<Outside shown={false} />));
  scroll(0, 0);
  await act(async () => root.render(<Outside shown />));
  expect(scroller().scrollTop).toBe(400);
});
