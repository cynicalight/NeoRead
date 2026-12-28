// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultTheme } from "@neoread/core";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { useReaderStore } from "../store";
import { ChatComposer } from "./ChatComposer";
import {
  COMPOSER_RESIZE_STEP,
  MIN_COMPOSER_HEIGHT,
  availableComposerMaxHeight,
  clampComposerHeight,
  maxComposerHeight,
  normalizeSavedComposerHeight,
} from "./composer-height";

vi.mock("./custom-prompts", () => ({
  useCustomPrompts: () => ({ prompts: [], loading: false }),
}));

let root: Root;
let host: HTMLDivElement;
let initialTheme = useReaderStore.getState().theme;

function renderComposer(reader = false, container?: HTMLElement) {
  const target = container ?? host;
  if (container && root) {
    act(() => root.unmount());
    root = createRoot(target);
  }
  return act(async () =>
    root.render(
      <TooltipProvider>
        <ChatComposer
          documents={[]}
          onNew={() => {}}
          onExit={() => {}}
          onRefresh={async () => {}}
          draft={{ prompt: "" }}
          onChange={() => {}}
          canSend={true}
          busy={false}
          onSend={() => {}}
          onSettings={() => {}}
          modelOutside={!reader}
          reader={
            reader
              ? {
                  documentId: "doc-1",
                  inputRef: { current: null },
                  selections: null,
                  figureCount: 0,
                }
              : undefined
          }
        />
      </TooltipProvider>,
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  initialTheme = useReaderStore.getState().theme;
  useReaderStore.setState({ theme: { ...defaultTheme } });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: 900,
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useReaderStore.setState({ theme: initialTheme });
  delete document.body.dataset.resizingVertical;
  vi.unstubAllGlobals();
});

describe("composer-height helpers", () => {
  it("clamps heights between minimum and viewport-bounded maximum", () => {
    expect(maxComposerHeight(900)).toBe(450);
    expect(maxComposerHeight(1600)).toBe(520);
    expect(maxComposerHeight(300)).toBe(220);
    expect(clampComposerHeight(10, 900)).toBe(MIN_COMPOSER_HEIGHT);
    expect(clampComposerHeight(999, 900)).toBe(450);
    expect(clampComposerHeight(180.4, 900)).toBe(180);
    expect(clampComposerHeight(Number.NaN, 900)).toBe(MIN_COMPOSER_HEIGHT);
    expect(normalizeSavedComposerHeight(undefined, 450)).toBeUndefined();
    expect(normalizeSavedComposerHeight(900, 200)).toBe(200);
  });

  it("caps quick-chat composer height to leave space for messages and footer controls", () => {
    const quickChat = document.createElement("div");
    quickChat.className = "workbench-quick-chat";
    const header = document.createElement("header");
    header.className = "workbench-quick-chat-header";
    const compose = document.createElement("div");
    compose.className = "chat-compose workbench-compose";
    const textarea = document.createElement("textarea");
    compose.append(textarea);
    quickChat.append(header, compose);
    host.append(quickChat);

    vi.spyOn(quickChat, "getBoundingClientRect").mockReturnValue({
      height: 450,
      width: 400,
      top: 0,
      left: 0,
      bottom: 450,
      right: 400,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    vi.spyOn(header, "getBoundingClientRect").mockReturnValue({
      height: 34,
      width: 400,
      top: 0,
      left: 0,
      bottom: 34,
      right: 400,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    vi.spyOn(compose, "getBoundingClientRect").mockReturnValue({
      height: 112,
      width: 380,
      top: 330,
      left: 10,
      bottom: 442,
      right: 390,
      x: 10,
      y: 330,
      toJSON: () => {},
    });
    vi.spyOn(textarea, "getBoundingClientRect").mockReturnValue({
      height: 48,
      width: 360,
      top: 340,
      left: 20,
      bottom: 388,
      right: 380,
      x: 20,
      y: 340,
      toJSON: () => {},
    });

    // 450 panel - 34 header - (64 chrome + 16 margin) - 140 messages = 196px (<< 450px 50vh)
    const cap = availableComposerMaxHeight(compose, textarea, 900);
    expect(cap).toBe(196);
    expect(cap).toBeLessThan(240);
  });
});

describe("ChatComposer vertical resizer", () => {
  it("resizes via keyboard, persists in ReaderTheme settings across mounts, and resets on double-click or Escape", async () => {
    await renderComposer(true);
    const compose = host.querySelector<HTMLElement>(".chat-compose")!;
    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    const handle = host.querySelector<HTMLButtonElement>(
      '[role="separator"][aria-label="调整输入框高度"]',
    )!;
    expect(compose.hasAttribute("data-resized")).toBe(false);

    vi.spyOn(textarea, "getBoundingClientRect").mockImplementation(() => {
      const current = parseFloat(
        compose.style.getPropertyValue("--compose-textarea-height"),
      );
      return {
        height: Number.isFinite(current) && current > 0 ? current : 60,
        width: 300,
        top: 0,
        left: 0,
        bottom: 60,
        right: 300,
        x: 0,
        y: 0,
        toJSON: () => {},
      };
    });

    await act(async () =>
      handle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      ),
    );
    expect(compose.hasAttribute("data-resized")).toBe(true);
    expect(compose.style.getPropertyValue("--compose-textarea-height")).toBe(
      `${60 + COMPOSER_RESIZE_STEP}px`,
    );
    expect(useReaderStore.getState().theme.readerComposerHeight).toBe(
      60 + COMPOSER_RESIZE_STEP,
    );

    await act(async () =>
      handle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      ),
    );
    expect(compose.style.getPropertyValue("--compose-textarea-height")).toBe(
      "60px",
    );
    expect(useReaderStore.getState().theme.readerComposerHeight).toBe(60);

    // Remounting preserves the remembered height from ReaderTheme (port-independent settings).
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderComposer(true);
    const remountedCompose = host.querySelector<HTMLElement>(".chat-compose")!;
    const remountedHandle = host.querySelector<HTMLButtonElement>(
      '[role="separator"][aria-label="调整输入框高度"]',
    )!;
    expect(remountedCompose.hasAttribute("data-resized")).toBe(true);
    expect(
      remountedCompose.style.getPropertyValue("--compose-textarea-height"),
    ).toBe("60px");

    // Double-click restores default auto-sizing.
    await act(async () =>
      remountedHandle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    expect(remountedCompose.hasAttribute("data-resized")).toBe(false);
    expect(
      remountedCompose.style.getPropertyValue("--compose-textarea-height"),
    ).toBe("");
    expect(
      useReaderStore.getState().theme.readerComposerHeight,
    ).toBeUndefined();

    // End jumps to max; Escape resets back to default auto-sizing.
    await act(async () =>
      remountedHandle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      ),
    );
    expect(
      remountedCompose.style.getPropertyValue("--compose-textarea-height"),
    ).toBe("450px");
    await act(async () =>
      remountedHandle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(remountedCompose.hasAttribute("data-resized")).toBe(false);
  });

  it("clamps a large workbench preference inside quick chat without mutating the saved preference", async () => {
    useReaderStore.getState().setTheme({ workbenchComposerHeight: 420 });
    const quickChat = document.createElement("div");
    quickChat.className = "workbench-quick-chat";
    host.append(quickChat);

    await renderComposer(false, quickChat);
    const compose = quickChat.querySelector<HTMLElement>(".chat-compose")!;
    const handle = quickChat.querySelector<HTMLButtonElement>(
      '[role="separator"][aria-label="调整输入框高度"]',
    )!;
    // Quick chat fallback cap at 900px viewport: 450 - 250 = 200px.
    expect(compose.style.getPropertyValue("--compose-textarea-height")).toBe(
      "200px",
    );
    expect(handle.getAttribute("aria-valuemax")).toBe("200");
    // Full workbench preference remains preserved in settings.
    expect(useReaderStore.getState().theme.workbenchComposerHeight).toBe(420);
  });

  it("grows when dragging upward and shrinks when dragging downward", async () => {
    await renderComposer(false);
    const compose = host.querySelector<HTMLElement>(".chat-compose")!;
    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    const handle = host.querySelector<HTMLButtonElement>(
      '[role="separator"][aria-label="调整输入框高度"]',
    )!;

    vi.spyOn(textarea, "getBoundingClientRect").mockReturnValue({
      height: 80,
      width: 400,
      top: 0,
      left: 0,
      bottom: 80,
      right: 400,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    await act(async () => {
      handle.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientY: 500,
        }),
      );
    });
    expect(document.body.dataset.resizingVertical).toBe("");

    await act(async () => {
      window.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientY: 400 }),
      );
    });
    expect(compose.hasAttribute("data-resized")).toBe(true);
    expect(compose.style.getPropertyValue("--compose-textarea-height")).toBe(
      "180px",
    );

    await act(async () => {
      window.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientY: 530 }),
      );
    });
    expect(compose.style.getPropertyValue("--compose-textarea-height")).toBe(
      "50px",
    );

    await act(async () => {
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    });
    expect(document.body.dataset.resizingVertical).toBeUndefined();
    expect(useReaderStore.getState().theme.workbenchComposerHeight).toBe(50);
  });
});
