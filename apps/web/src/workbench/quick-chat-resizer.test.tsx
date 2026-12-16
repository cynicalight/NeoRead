// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useReaderStore } from "../store";
import { QuickChatResizer } from "./QuickChatResizer";
import { quickChatWidth } from "./quick-chat";

let root: Root;
let host: HTMLDivElement;
const previous = useReaderStore.getState();

function Panel() {
  const panel = useRef<HTMLDivElement>(null);
  const width = useReaderStore((state) =>
    quickChatWidth(state.theme.quickChatWidth),
  );
  return (
    <div ref={panel} data-testid="panel" style={{ width }}>
      <QuickChatResizer panel={panel} />
    </div>
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useReaderStore.setState(previous);
  vi.unstubAllGlobals();
});

it("remembers the quick chat width, keeps it in range and resets on double-click", async () => {
  useReaderStore.setState({
    theme: { ...previous.theme, quickChatWidth: 500 },
  });
  await act(async () => root.render(<Panel />));
  const panel = host.querySelector<HTMLElement>('[data-testid="panel"]')!;
  const handle = host.querySelector<HTMLButtonElement>(
    '[aria-label="调整浮窗宽度"]',
  )!;
  expect(panel.style.width).toBe("500px");
  Object.defineProperty(panel, "offsetWidth", {
    configurable: true,
    get: () => parseFloat(panel.style.width) || 400,
  });
  // The panel grows leftwards: ArrowLeft widens it.
  await act(async () =>
    handle.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    ),
  );
  expect(useReaderStore.getState().theme.quickChatWidth).toBe(516);
  expect(panel.style.width).toBe("516px");
  await act(async () =>
    handle.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    ),
  );
  expect(useReaderStore.getState().theme.quickChatWidth).toBe(320);
  expect(quickChatWidth(5000)).toBe(800);
  await act(async () =>
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(useReaderStore.getState().theme.quickChatWidth).toBeUndefined();
  expect(panel.style.width).toBe("");
});
