// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isClosedFence } from "./mermaid-fence";
import { anchorShift, stepZoom, wheelZoom } from "./mermaid-zoom";
import { AnswerQuoteContext } from "./answer-quote-context";
import type { DiagramStyle, MermaidResult } from "./mermaid-render";

const renderMermaid =
  vi.fn<
    (source: string, theme: string, style: DiagramStyle) => Promise<MermaidResult>
  >();
vi.mock("./mermaid-render", () => ({
  cachedMermaid: () => undefined,
  mermaidKey: (source: string, theme: string, style: DiagramStyle) =>
    `${theme}\0${style.font}\0${source}`,
  renderMermaid: (source: string, theme: string, style: DiagramStyle) =>
    renderMermaid(source, theme, style),
}));
const { MessageMarkdown } = await import("./MessageMarkdown");

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  renderMermaid.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.documentElement.classList.remove("dark");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function show(content: string, generating = false) {
  await act(async () =>
    root.render(
      <MessageMarkdown
        content={content}
        generating={generating}
        animated={false}
      />,
    ),
  );
  // Let lazy chunks and the render promise settle.
  for (let i = 0; i < 5; i++)
    await act(() => new Promise((r) => setTimeout(r)));
}
const settled = (selector: string) =>
  vi.waitFor(
    async () => {
      await act(() => new Promise((r) => setTimeout(r)));
      expect(host.querySelector(selector)).not.toBeNull();
    },
    { timeout: 5000 },
  );

describe("isClosedFence", () => {
  it.each([
    ["```mermaid\ngraph TD\nA-->B\n```", true],
    ["~~~mermaid\nA\n~~~", true],
    ["````mermaid\nA\n```", false],
    ["```mermaid\ngraph TD\nA-->B", false],
    ["```mermaid\nA\n~~~", false],
    ["```mermaid", false],
    ["```mermaid\r\ngraph TD\r\nA-->B\r\n```", true],
    ["```mermaid\r\ngraph TD\r\nA-->B\r\n```\r", true],
    // At most three spaces of indentation; four make the line code.
    ["```mermaid\nA\n   ```", true],
    ["```mermaid\nA\n    ```", false],
    ["```mermaid\nA\n\t```", false],
    ["```mermaid\nA\n``` x", false],
  ])("%j → %s", (raw, closed) => expect(isClosedFence(raw)).toBe(closed));

  it.each([
    // Inside a list item whose content starts at column 3.
    ["```mermaid\n  A\n  ```", { quotes: 0, indent: 2 }, true],
    ["```mermaid\n  A\n     ```", { quotes: 0, indent: 2 }, true],
    ["```mermaid\n  A\n      ```", { quotes: 0, indent: 2 }, false],
    ["```mermaid\n  A\n ```", { quotes: 0, indent: 2 }, false],
    // A tab advances to the next multiple of four columns.
    ["```mermaid\n  A\n\t```", { quotes: 0, indent: 2 }, true],
    ["```mermaid\n  A\n\t   ```", { quotes: 0, indent: 2 }, false],
    ["```mermaid\n    A\n\t```", { quotes: 0, indent: 4 }, true],
    // Inside a block quote, the closing line needs the quote marker.
    ["```mermaid\n> A\n> ```", { quotes: 1, indent: 0 }, true],
    ["```mermaid\n> A\n>     ```", { quotes: 1, indent: 0 }, false],
    ["```mermaid\n> A\n```", { quotes: 1, indent: 0 }, false],
    // The marker's optional space may be the first column of a tab.
    ["```mermaid\n> A\n>\t```", { quotes: 1, indent: 0 }, true],
    ["```mermaid\n> A\n>\t\t```", { quotes: 1, indent: 0 }, false],
  ])("%j in %o → %s", (raw, container, closed) =>
    expect(isClosedFence(raw, container)).toBe(closed),
  );
});

async function activateDiagram() {
  const trigger = host.querySelector<HTMLElement>(".diagram-trigger")!;
  await act(async () => trigger.click());
  await vi.waitFor(() =>
    expect(document.querySelector('button[aria-label="查看代码"]')).not.toBeNull(),
  );
}

describe("SVG fences in chat Markdown", () => {
  const source =
    '<svg viewBox="0 0 400 100"><text fill="currentColor">阅读顺序</text></svg>';
  it("renders only closed diagrams as isolated images and preserves the original source", async () => {
    await show("```svg\n" + source, true);
    expect(host.querySelector("img")).toBeNull();
    await show("```svg\n" + source + "\n```", true);
    await settled(".mermaid-diagram img");
    const url = host.querySelector("img")!.src;
    expect(decodeURIComponent(url)).toContain(
      'xmlns="http://www.w3.org/2000/svg"',
    );
    expect(decodeURIComponent(url)).toContain("阅读顺序");
    expect(renderMermaid).not.toHaveBeenCalled();
    expect(document.querySelector('[aria-label="下载 SVG"]')).toBeNull();
    await activateDiagram();
    expect(document.querySelector('[aria-label="下载 SVG"]')).not.toBeNull();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="查看代码"]')!.click(),
    );
    await settled("pre");
    expect(host.textContent).toContain(source);
  });

  it.each([
    "<script>alert(1)</script>",
    '<rect onclick="run()"/>',
    "<foreignObject/>",
    '<image href="https://example.org"/>',
    '<path fill="url(https://example.org)"/>',
    "<animate/>",
    "<g>",
  ])("keeps invalid or active SVG as text: %s", async (body) => {
    await show(`~~~SVG\n<svg viewBox="0 0 10 10">${body}</svg>\n~~~`);
    await settled("pre");
    expect(host.querySelector(".mermaid-diagram, img, script")).toBeNull();
    expect(host.textContent).toContain("图表无法渲染，已显示源码");
  });
});

describe("Mermaid fences in chat Markdown", () => {
  const diagram = "```mermaid\ngraph TD\n  A[开始] --> B[结束]\n```";

  it("keeps an open fence as source while streaming", async () => {
    await show("图示：\n\n```mermaid\ngraph TD\n  A --> B", true);
    expect(renderMermaid).not.toHaveBeenCalled();
    expect(host.querySelector(".mermaid-diagram")).toBeNull();
    expect(host.textContent).toContain("A --> B");
    expect(host.querySelector(".code-toolbar")).toBeNull();
  });

  it("renders a closed fence once, with code and copy controls", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: "<svg></svg>" });
    await show(`${diagram}\n\n继续输出`, true);
    await show(`${diagram}\n\n继续输出更多文字`, true);
    await settled(".mermaid-diagram img");
    expect(renderMermaid).toHaveBeenCalledTimes(1);
    expect(renderMermaid.mock.calls[0]?.slice(0, 2)).toEqual([
      "graph TD\n  A[开始] --> B[结束]",
      "light",
    ]);
    expect(host.querySelector(".markdown-code")).toBeNull();
    expect(document.querySelector('[aria-label="复制代码"]')).toBeNull();
    await activateDiagram();
    const toggle = document.querySelector<HTMLButtonElement>(
      'button[aria-label="查看代码"]',
    );
    expect(document.querySelector('[aria-label="复制代码"]')).not.toBeNull();
    await act(async () => toggle?.click());
    expect(host.querySelector(".mermaid-diagram")).toBeNull();
    expect(host.textContent).toContain("A[开始] --> B[结束]");
    expect(host.querySelector('button[aria-label="查看图表"]')).not.toBeNull();
  });

  it("renders again for the dark theme", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: "<svg></svg>" });
    await show(diagram);
    await settled(".mermaid-diagram img");
    await act(async () => document.documentElement.classList.add("dark"));
    await show(diagram);
    await vi.waitFor(() => expect(renderMermaid).toHaveBeenCalledTimes(2));
    expect(renderMermaid.mock.calls.map((call) => call[1])).toEqual([
      "light",
      "dark",
    ]);
  });

  it("uses the message font and renders again when it changes", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: "<svg></svg>" });
    // jsdom does not inherit computed styles; resolve font-family by hand.
    const computed = window.getComputedStyle.bind(window);
    const spy = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation((element, pseudo) => {
        const style = computed(element, pseudo);
        const owner = element.closest<HTMLElement>('[style*="font-family"]');
        return new Proxy(style, {
          get: (target, key) =>
            key === "fontFamily"
              ? (owner?.style.fontFamily ?? "")
              : Reflect.get(target, key, target),
        });
      });
    host.style.fontFamily = "Agent Serif";
    await show(diagram);
    await settled(".mermaid-diagram img");
    await act(async () => {
      host.style.fontFamily = "Agent Sans";
    });
    await vi.waitFor(() => expect(renderMermaid).toHaveBeenCalledTimes(2));
    expect(renderMermaid.mock.calls.map((call) => call[2].font)).toEqual([
      "Agent Serif",
      "Agent Sans",
    ]);
    spy.mockRestore();
  });

  it.each([
    ["invalid", "图表无法渲染，已显示源码"],
    ["too-large", "图表过大，已显示源码"],
  ] as const)("falls back to source when %s", async (reason, notice) => {
    renderMermaid.mockResolvedValue({ ok: false, reason });
    await show(`前文\n\n${diagram}\n\n后文`);
    await settled(".code-notice");
    expect(host.querySelector(".mermaid-diagram")).toBeNull();
    expect(host.querySelector(".code-notice")?.textContent).toBe(notice);
    expect(host.textContent).toContain("A[开始] --> B[结束]");
    expect(host.textContent).toContain("后文");
  });

  it.each([false, true])(
    "waits for a real closing fence while streaming (animated: %s)",
    async (animated) => {
      renderMermaid.mockResolvedValue({ ok: true, svg: "<svg></svg>" });
      const render = (content: string, generating: boolean) =>
        act(async () =>
          root.render(
            <MessageMarkdown
              content={content}
              generating={generating}
              animated={animated}
            />,
          ),
        );
      const settle = async () => {
        for (let i = 0; i < 5; i++)
          await act(() => new Promise((r) => setTimeout(r)));
      };
      const open = "```mermaid\ngraph TD\n  A --> B\n";
      // A fence indented four spaces is diagram text, not the end.
      await render(`${open}    \`\`\``, true);
      await settle();
      expect(renderMermaid).not.toHaveBeenCalled();
      await render(`${open}    \`\`\`\n  B --> C\n`, true);
      await settle();
      expect(renderMermaid).not.toHaveBeenCalled();
      await render(`${open}    \`\`\`\n  B --> C\n\`\`\``, false);
      await settled(".mermaid-diagram img");
      expect(renderMermaid).toHaveBeenCalledTimes(1);
      expect(renderMermaid.mock.calls[0]?.[0]).toBe(
        "graph TD\n  A --> B\n    ```\n  B --> C",
      );
    },
  );

  it.each([
    ["- item\n\n  ```mermaid\n  A --> B\n  ```"],
    ["> ```mermaid\n> A --> B\n> ```"],
    ["> - ```mermaid\n>   A --> B\n>   ```"],
    ["- item\n\n  ```mermaid\n  A --> B\n\t```"],
  ])("renders a closed fence inside a container: %j", async (markdown) => {
    renderMermaid.mockResolvedValue({ ok: true, svg: "<svg></svg>" });
    await show(markdown);
    await settled(".mermaid-diagram img");
    expect(renderMermaid).toHaveBeenCalledTimes(1);
  });

  it("keeps a list item's over-indented fence open while streaming", async () => {
    await show("- item\n\n  ```mermaid\n  A --> B\n      ```", true);
    expect(renderMermaid).not.toHaveBeenCalled();
  });

  const wide = '<svg viewBox="0 0 400 100"><g></g></svg>';
  const button = (label: string) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`);
  const width = () =>
    host.querySelector(".mermaid-diagram img")?.getAttribute("width");

  it("zooms with the toolbar and resets to 100%", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: wide });
    await show(diagram);
    await settled(".mermaid-diagram img");
    expect(width()).toBe("400");
    await activateDiagram();
    await act(async () => button("放大")?.click());
    await act(async () => button("放大")?.click());
    expect(width()).toBe("600");
    expect(button("重置缩放")?.textContent).toBe("150%");
    await act(async () => button("重置缩放")?.click());
    expect(width()).toBe("400");
    for (let i = 0; i < 3; i++) await act(async () => button("缩小")?.click());
    expect(width()).toBe("200");
    expect(button("缩小")?.disabled).toBe(true);
  });

  it("zooms on Ctrl/Cmd + wheel only, leaving a plain wheel to scroll", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: wide });
    await show(diagram);
    await settled(".mermaid-diagram img");
    const scroller = host.querySelector(".mermaid-diagram")!;
    const plain = new WheelEvent("wheel", { deltaY: -100, cancelable: true });
    await act(async () => scroller.dispatchEvent(plain));
    expect(plain.defaultPrevented).toBe(false);
    expect(width()).toBe("400");
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      const zoom = new WheelEvent("wheel", {
        deltaY: -100,
        cancelable: true,
        ...modifier,
      });
      await act(async () => scroller.dispatchEvent(zoom));
      expect(zoom.defaultPrevented).toBe(true);
    }
    expect(Number(width())).toBeGreaterThan(400);
  });

  it("opens the diagram full screen with its own zoom, closing on Escape", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: wide });
    await show(diagram);
    await settled(".mermaid-diagram img");
    await activateDiagram();
    await act(async () => button("全屏查看")?.click());
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector(".mermaid-viewer-dialog");
      expect(found).not.toBeNull();
      return found!;
    });
    const canvas = dialog.querySelector(".mermaid-viewer-canvas img");
    expect(canvas?.getAttribute("width")).toBe("400");
    const zoomIn = dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="放大"]',
    );
    await act(async () => zoomIn?.click());
    expect(canvas?.getAttribute("width")).toBe("500");
    expect(width()).toBe("400");
    await act(async () =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')).toBeNull(),
    );
  });

  it("offers a quote button only when AnswerQuoteContext is provided, in diagram, code, and fullscreen views", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: wide });
    // Without context (e.g. inside Notes), no quote button appears even when activated.
    await show(diagram);
    await settled(".mermaid-diagram img");
    await activateDiagram();
    expect(document.querySelector('button[aria-label="引用图表"]')).toBeNull();

    // With AnswerQuoteContext (inside an assistant message), diagram popover, code, and fullscreen can quote.
    const onQuote = vi.fn();
    await act(async () =>
      root.render(
        <AnswerQuoteContext.Provider value={onQuote}>
          <MessageMarkdown content={diagram} animated={false} />
        </AnswerQuoteContext.Provider>,
      ),
    );
    await settled(".mermaid-diagram img");
    await activateDiagram();
    await vi.waitFor(() =>
      expect(
        document.querySelector('button[aria-label="引用图表"]'),
      ).not.toBeNull(),
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="引用图表"]')
        ?.click(),
    );
    expect(onQuote).toHaveBeenCalledWith(
      "```mermaid\ngraph TD\n  A[开始] --> B[结束]\n```",
    );
    // Quoting from the diagram popover dismisses the floating action bar.
    await vi.waitFor(() =>
      expect(document.querySelector('button[aria-label="查看代码"]')).toBeNull(),
    );

    // Code view also keeps the quote button.
    await activateDiagram();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="查看代码"]')
        ?.click(),
    );
    await settled("pre");
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="引用图表"]')
        ?.click(),
    );
    expect(onQuote).toHaveBeenCalledTimes(2);

    // Switch back to diagram and test fullscreen quote (which also closes fullscreen).
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="查看图表"]')
        ?.click(),
    );
    await settled(".mermaid-diagram img");
    await activateDiagram();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="全屏查看"]')
        ?.click(),
    );
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector('[role="dialog"]');
      expect(found).not.toBeNull();
      return found!;
    });
    const fullscreenQuote = dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="引用图表"]',
    );
    expect(fullscreenQuote).not.toBeNull();
    await act(async () => fullscreenQuote!.click());
    expect(onQuote).toHaveBeenCalledTimes(3);
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')).toBeNull(),
    );
  });
});

describe("dragging a zoomed diagram", () => {
  // jsdom has no pointer capture.
  const captured = new Set<number>();
  beforeEach(() => {
    captured.clear();
    Object.assign(HTMLElement.prototype, {
      setPointerCapture: (id: number) => captured.add(id),
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => captured.delete(id),
    });
  });
  afterEach(() => {
    for (const key of [
      "setPointerCapture",
      "hasPointerCapture",
      "releasePointerCapture",
    ])
      Reflect.deleteProperty(HTMLElement.prototype, key);
  });
  function pointer(type: string, init: Record<string, number | string>) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries(init))
      Object.defineProperty(event, key, { value });
    return event;
  }

  it("pans only the diagram and stops after losing capture", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    renderMermaid.mockResolvedValue({
      ok: true,
      svg: '<svg viewBox="0 0 800 100"></svg>',
    });
    const cardDrag = vi.fn();
    const cardMove = vi.fn();
    await act(async () =>
      root.render(
        <div onPointerDown={cardDrag} onPointerMove={cardMove}>
          <MessageMarkdown content={"```mermaid\nA-->B\n```"} />
        </div>,
      ),
    );
    await settled(".mermaid-diagram[data-pannable] img");
    const scroller = host.querySelector<HTMLElement>(".mermaid-diagram")!;
    const base = { pointerId: 7, pointerType: "mouse", button: 0 };
    await act(async () => {
      scroller.dispatchEvent(
        pointer("pointerdown", {
          ...base,
          buttons: 1,
          clientX: 200,
          clientY: 10,
        }),
      );
    });
    await act(async () => {
      scroller.dispatchEvent(
        pointer("pointermove", {
          ...base,
          buttons: 1,
          clientX: 150,
          clientY: 10,
        }),
      );
    });
    expect(scroller.scrollLeft).toBe(50);
    expect(cardDrag).not.toHaveBeenCalled();
    expect(cardMove).not.toHaveBeenCalled();
    expect(scroller.dataset.dragging).toBe("true");
    await act(async () => {
      scroller.dispatchEvent(pointer("lostpointercapture", base));
    });
    expect(scroller.dataset.dragging).toBeUndefined();
    await act(async () => {
      scroller.dispatchEvent(
        pointer("pointermove", {
          ...base,
          buttons: 1,
          clientX: 50,
          clientY: 10,
        }),
      );
    });
    expect(scroller.scrollLeft).toBe(50);
  });

  it("ends a drag whose release happened elsewhere", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    renderMermaid.mockResolvedValue({
      ok: true,
      svg: '<svg viewBox="0 0 800 100"></svg>',
    });
    await show("```mermaid\nA-->B\n```");
    await settled(".mermaid-diagram[data-pannable] img");
    const scroller = host.querySelector<HTMLElement>(".mermaid-diagram")!;
    const base = { pointerId: 3, pointerType: "mouse", button: 0 };
    await act(async () => {
      scroller.dispatchEvent(
        pointer("pointerdown", {
          ...base,
          buttons: 1,
          clientX: 200,
          clientY: 0,
        }),
      );
    });
    await act(async () => {
      scroller.dispatchEvent(
        pointer("pointermove", {
          ...base,
          buttons: 0,
          clientX: 100,
          clientY: 0,
        }),
      );
    });
    expect(scroller.scrollLeft).toBe(0);
    expect(scroller.dataset.dragging).toBeUndefined();
  });

  it("keeps a touch on the diagram from reaching the card", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    renderMermaid.mockResolvedValue({
      ok: true,
      svg: '<svg viewBox="0 0 800 100"></svg>',
    });
    const cardDrag = vi.fn();
    await act(async () =>
      root.render(
        <div onPointerDown={cardDrag}>
          <MessageMarkdown content={"```mermaid\nA-->B\n```"} />
        </div>,
      ),
    );
    await settled(".mermaid-diagram[data-pannable] img");
    const svg = host.querySelector(".mermaid-diagram img")!;
    const touch = pointer("pointerdown", {
      pointerId: 5,
      pointerType: "touch",
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 10,
    });
    await act(async () => {
      svg.dispatchEvent(touch);
    });
    expect(cardDrag).not.toHaveBeenCalled();
    // The browser still scrolls the diagram natively.
    expect(touch.defaultPrevented).toBe(false);
    expect(
      host.querySelector<HTMLElement>(".mermaid-diagram")!.dataset.dragging,
    ).toBeUndefined();
  });
});

describe("zoom steps", () => {
  it("snaps to 25% steps within 50%–300%", () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1.1, 1)).toBe(1.25);
    expect(stepZoom(1.1, -1)).toBe(1);
    expect(stepZoom(0.5, -1)).toBe(0.5);
    expect(stepZoom(3, 1)).toBe(3);
    const wheel = (deltaY: number) => new WheelEvent("wheel", { deltaY });
    expect(wheelZoom(3, wheel(-500))).toBe(3);
    expect(wheelZoom(0.5, wheel(500))).toBe(0.5);
    expect(wheelZoom(1, wheel(-100))).toBeGreaterThan(1);
  });
});

describe("zoom anchor", () => {
  it("keeps the point under the pointer despite padding and centering", () => {
    // A 200px diagram centered in a 600px canvas with 24px padding; the
    // pointer sits a quarter of the way across it.
    const before = { left: 224, top: 24, width: 200, height: 100 };
    const point = {
      x: before.left + 50,
      y: before.top + 50,
      fx: 0.25,
      fy: 0.5,
    };
    // At 400% the diagram overflows: no centering margin, unscrolled.
    const after = { left: 24, top: 24, width: 800, height: 400 };
    const shift = anchorShift(point, after);
    expect(after.left + point.fx * after.width - shift.x).toBe(point.x);
    expect(after.top + point.fy * after.height - shift.y).toBe(point.y);
    expect(shift).toEqual({ x: -50, y: 150 });
  });
});
