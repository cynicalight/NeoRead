// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { ChatComposer } from "./ChatComposer";
import {
  COMPOSER_RESIZE_STEP,
  MIN_COMPOSER_HEIGHT,
  clampComposerHeight,
  maxComposerHeight,
  readComposerHeight,
  writeComposerHeight,
} from "./composer-height";

vi.mock("./custom-prompts", () => ({
  useCustomPrompts: () => ({ prompts: [], loading: false }),
}));

let root: Root;
let host: HTMLDivElement;

function stubStorage() {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
  vi.stubGlobal("localStorage", storage);
  return map;
}

function renderComposer(reader = false) {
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
  stubStorage();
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
  });

  it("persists and clears composer heights safely", () => {
    expect(readComposerHeight("test-key", 900)).toBeUndefined();
    writeComposerHeight("test-key", 210);
    expect(readComposerHeight("test-key", 900)).toBe(210);
    writeComposerHeight("test-key", 900);
    expect(readComposerHeight("test-key", 900)).toBe(450);
    writeComposerHeight("test-key", undefined);
    expect(readComposerHeight("test-key", 900)).toBeUndefined();
  });
});

describe("ChatComposer vertical resizer", () => {
  it("resizes via keyboard, persists across mounts, and resets on double-click or Escape", async () => {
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
    expect(readComposerHeight("neoread:reader-composer-height", 900)).toBe(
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

    // Remounting preserves the remembered height.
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
      readComposerHeight("neoread:reader-composer-height", 900),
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
    expect(readComposerHeight("neoread:workbench-composer-height", 900)).toBe(
      50,
    );
  });
});
