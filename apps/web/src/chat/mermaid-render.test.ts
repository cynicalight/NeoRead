// @vitest-environment jsdom
import { expect, it } from "vitest";
import { renderMermaid } from "./mermaid-render";

const style = {
  font: '"Reading Sans", sans-serif',
  bg: "#ffffff",
  fg: "#222222",
  accent: "#008877",
  compact: false,
};

it("fits a horizontal chain to a narrow column without losing labels or fetching fonts", async () => {
  const source = 'flowchart LR\n  A["获取查询向量"] --> B["计算相关性"] --> C["归一化权重"] --> D["加权求和"]';
  const diagrams = await Promise.all([false, true].map(async (compact) => {
    const result = await renderMermaid(source, "light", { ...style, compact });
    if (!result.ok) throw new Error(result.reason);
    expect(result.svg).not.toMatch(/@import|googleapis|foreignObject/);
    const svg = new DOMParser().parseFromString(result.svg, "image/svg+xml");
    expect(Array.from(svg.querySelectorAll("text"), (node) => node.textContent)).toEqual(
      expect.arrayContaining(["获取查询向量", "计算相关性", "归一化权重", "加权求和"]),
    );
    return Number(svg.documentElement.getAttribute("width"));
  }));
  expect(diagrams[1]).toBeGreaterThan(0);
  expect(diagrams[1]).toBeLessThan(diagrams[0]!);
});

it("keeps both relationships in compact arrow chains", async () => {
  const result = await renderMermaid("graph TD;\nA-->B-->C;", "dark", style);
  if (!result.ok) throw new Error(result.reason);
  const svg = new DOMParser().parseFromString(result.svg, "image/svg+xml");
  expect(svg.querySelectorAll(".edge")).toHaveLength(2);
  expect(svg.querySelector('[data-from="B"][data-to="C"]')).not.toBeNull();
});

it.each([
  ["Start --> 阅读 --> End", ["Start", "阅读", "End"]],
  ['A["矩阵 [1,2]"] --> B["权重向量"]', ["矩阵 [1,2]", "权重向量"]],
] as const)("preserves every label in %s", async (statement, expected) => {
  // jsdom has no SVG layout. Supply geometry only; both parsers and
  // renderers still process the actual source.
  Object.defineProperties(SVGElement.prototype, {
    getBBox: { configurable: true, value: () => new DOMRect(0, 0, 100, 24) },
    getComputedTextLength: { configurable: true, value: () => 60 },
  });
  try {
    const result = await renderMermaid(`flowchart TD\n  ${statement}`, "light", style);
    if (!result.ok) throw new Error(result.reason);
    const svg = new DOMParser().parseFromString(result.svg, "image/svg+xml");
    for (const label of expected) expect(svg.documentElement.textContent).toContain(label);
  } finally {
    Reflect.deleteProperty(SVGElement.prototype, "getBBox");
    Reflect.deleteProperty(SVGElement.prototype, "getComputedTextLength");
  }
});

it("does not turn incomplete relationships into a partial illustration", async () => {
  const result = await renderMermaid("flowchart TD\n  A --> B\n  B -->", "dark", style);
  expect(result).toEqual({ ok: false, reason: "invalid" });
});
