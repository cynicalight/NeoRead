// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isClosedFence } from "./mermaid-fence";
import type { MermaidResult } from "./mermaid-render";

const renderMermaid =
  vi.fn<
    (source: string, theme: string, font: string) => Promise<MermaidResult>
  >();
vi.mock("./mermaid-render", () => ({
  cachedMermaid: () => undefined,
  mermaidKey: (source: string, theme: string, font: string) =>
    `${theme}\0${font}\0${source}`,
  renderMermaid: (source: string, theme: string, font: string) =>
    renderMermaid(source, theme, font),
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
    ["> ```mermaid\n> A\n> ```", true],
    ["```mermaid", false],
    ["```mermaid\r\ngraph TD\r\nA-->B\r\n```", true],
    ["```mermaid\r\ngraph TD\r\nA-->B\r\n```\r", true],
  ])("%j → %s", (raw, closed) => expect(isClosedFence(raw)).toBe(closed));
});

describe("Mermaid fences in chat Markdown", () => {
  const diagram = "```mermaid\ngraph TD\n  A[开始] --> B[结束]\n```";

  it("keeps an open fence as source while streaming", async () => {
    await show("图示：\n\n```mermaid\ngraph TD\n  A --> B", true);
    expect(renderMermaid).not.toHaveBeenCalled();
    expect(host.querySelector(".mermaid-diagram")).toBeNull();
    expect(host.textContent).toContain("A --> B");
  });

  it("renders a closed fence once, with code and copy controls", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: "<svg></svg>" });
    await show(`${diagram}\n\n继续输出`, true);
    await show(`${diagram}\n\n继续输出更多文字`, true);
    await settled(".mermaid-diagram svg");
    expect(renderMermaid).toHaveBeenCalledTimes(1);
    expect(renderMermaid.mock.calls[0]?.slice(0, 2)).toEqual([
      "graph TD\n  A[开始] --> B[结束]",
      "light",
    ]);
    expect(host.querySelector(".mermaid-diagram svg")).not.toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>(
      'button[aria-label="查看代码"]',
    );
    expect(host.querySelector('[aria-label="复制代码"]')).not.toBeNull();
    await act(async () => toggle?.click());
    expect(host.querySelector(".mermaid-diagram")).toBeNull();
    expect(host.textContent).toContain("A[开始] --> B[结束]");
    expect(host.querySelector('button[aria-label="查看图表"]')).not.toBeNull();
  });

  it("renders again for the dark theme", async () => {
    renderMermaid.mockResolvedValue({ ok: true, svg: "<svg></svg>" });
    await show(diagram);
    await settled(".mermaid-diagram svg");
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
    await settled(".mermaid-diagram svg");
    await act(async () => {
      host.style.fontFamily = "Agent Sans";
    });
    await vi.waitFor(() => expect(renderMermaid).toHaveBeenCalledTimes(2));
    expect(renderMermaid.mock.calls.map((call) => call[2])).toEqual([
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
});
