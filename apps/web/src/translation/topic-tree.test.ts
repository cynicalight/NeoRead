import { expect, it } from "vitest";
import type { PDFBlock, TOCItem } from "@neoread/core";
import example from "../../../server/internal/neoread/example-paper/analysis/manifest.json";
import { levelParagraphs, withoutPreprintStamp } from "./reading-levels";
import {
  argumentTree,
  topicTree,
  topicLayout,
  topicLabel,
  topicPath,
  type TopicNode,
} from "./topic-tree";

function block(id: string, text: string, label = "text", page = 1): PDFBlock {
  return {
    id,
    text,
    label,
    page,
    bounds: { x: 0.1, y: 0.2, width: 0.7, height: 0.15 },
  };
}
function toc(id: string, label: string): TOCItem {
  return {
    id,
    label,
    location: { type: "pdf", page: 1, reflowBlockId: id },
    children: [],
  };
}
it("links each argument to its original blocks even across pages", () => {
  const blocks = Array.from({ length: 9 }, (_, i) =>
    block("p" + i, "Text", "text", i + 1),
  );
  const branches = [
    {
      title: "效率",
      points: [
        {
          title: "速度",
          summary: "多次实验",
          sources: blocks.map((b) => b.id),
        },
      ],
    },
  ];
  const roots = argumentTree(blocks, branches);
  const path = topicPath(roots, "p8")!;
  expect(path.size).toBe(2);
  expect(topicLayout(roots, path).nodes.at(-1)?.node.block).toBe(blocks[8]);
  expect(argumentTree(blocks.slice(1), branches)).toEqual([]);
});

it("keeps the paper in reading order including nested sections, figures and formulas", () => {
  const paragraphs = levelParagraphs(example.blocks);
  const roots = topicTree(example.blocks, [], paragraphs);
  const model = roots.find((n) => n.label?.startsWith("3 Model"))!;
  const attention = model.children.find((n) => n.label?.startsWith("3.2 "))!;
  expect(attention.children.some((n) => n.label?.startsWith("3.2.1 "))).toBe(
    true,
  );
  function flatten(node: TopicNode): TopicNode[] {
    return [node, ...node.children.flatMap(flatten)];
  }
  const all = roots.flatMap(flatten);
  const ids = all.filter((n) => n.kind === "paragraph").map((n) => n.id);
  expect(ids).toEqual(Array.from(paragraphs.keys()));
  expect(all.some((n) => n.block.label === "display_formula")).toBe(true);
  expect(new Set(all.map((n) => n.id)).size).toBe(all.length);
  const collapsed = topicLayout(roots, new Map());
  expect(collapsed.nodes.length).toBe(roots.length);
  for (const node of all) {
    const path = topicPath(roots, node.id)!;
    const layout = topicLayout(roots, path);
    expect(layout.nodes.some((slot) => slot.node === node)).toBe(true);
    if (path.size)
      expect(layout.height).toBeGreaterThanOrEqual(collapsed.height);
  }
});
it("bounds long branches and reveals the exact group for a distant paragraph", () => {
  const body = Array.from({ length: 51 }, (_, i) =>
    block("b" + i, "Paragraph " + i),
  );
  const blocks = [block("c", "3 Proofs", "paragraph_title"), ...body];
  const tree = topicTree(blocks, [], levelParagraphs(blocks));
  const path = topicPath(tree, "b50")!;
  const last = topicLayout(tree, path);
  expect(last.pagers[0]).toMatchObject({ page: 7, total: 8 });
  expect(last.nodes.at(-1)?.node.id).toBe("b50");
  const ids = [];
  for (let i = 0; i < 8; i++) {
    const group = topicLayout(tree, new Map([["c", i]]));
    const children = group.nodes.slice(1);
    expect(children.length).toBeLessThanOrEqual(7);
    expect(children.length).toBeGreaterThanOrEqual(3);
    ids.push(...children.map((n) => n.node.id));
  }
  expect(ids).toEqual(body.map((b) => b.id));
  expect(topicPath(tree, "deleted")).toBeUndefined();
});
it("groups appendices even with a flat PDF outline and keeps their real jump targets", () => {
  const blocks = [
    block("intro", "1 Introduction", "paragraph_title"),
    block("ab", "We propose a method."),
    block("a", "A Data", "paragraph_title"),
    block("fig", "", "image"),
    block("caption", "Figure 1. Inputs", "figure_title"),
    block("b", "B Details", "paragraph_title"),
    block("b1", "B.1 Data choices", "paragraph_title"),
    block("p", "Results."),
  ];
  const tree = topicTree(
    blocks,
    blocks
      .filter((b) => b.label === "paragraph_title")
      .map((b) => toc(b.id, b.text)),
    levelParagraphs(blocks),
  );
  expect(tree.map((n) => n.id)).toEqual(["intro", "appendix"]);
  expect(tree[1].children.map((n) => n.id)).toEqual(["a", "b"]);
  expect(tree[1].children[0].children[0]).toMatchObject({
    id: "fig",
    label: "Figure 1. Inputs",
  });
  expect(tree[1].children[1].children[0].children[0].block).toBe(blocks[7]);
});
it("uses the outline when headings are missing, then falls back to page groups", () => {
  const blocks = [block("p1", "First."), block("p2", "Next.", "text", 2)];
  const paragraphs = levelParagraphs(blocks);
  const pages = topicTree(blocks, [toc("page-1", "Page 1")], paragraphs);
  expect(pages.map((n) => n.children[0].id)).toEqual(["p1", "p2"]);
  const tree = topicTree(blocks, [toc("p1", "Discussion")], paragraphs);
  expect(tree).toHaveLength(1);
  expect(tree[0].label).toBe("Discussion");
  expect(tree[0].children.map((n) => n.id)).toEqual(["p1", "p2"]);
});
it("nests lettered subsections of a roman-numbered paper and leaves its abstract accessible", () => {
  const blocks = [
    block("abs", "We report an observation.", "abstract"),
    block("v", "V. SEARCHES", "paragraph_title"),
    block("a", "A. Generic", "paragraph_title"),
    block("t", "Test"),
    block("vi", "VI. DISCUSSION", "paragraph_title"),
  ];
  const tree = topicTree(blocks, [], levelParagraphs(blocks));
  expect(tree.map((n) => n.id)).toEqual(["group-abs", "v", "vi"]);
  expect(tree[1].children[0].children[0].id).toBe("t");
});

it("uses the claim when local extraction only finds an isolated Chinese word", () => {
  expect(topicLabel("单个", "对于 GPT-3，我们使用 96 个 GPU 进行微调。")).toBe(
    "对于 GPT-3，我们使用 96 个 GPU 进行微调",
  );
  expect(topicLabel("T4", "我们在 T4 上观察到加速。")).toBe("T4");
  expect(
    topicLabel(
      "最广泛的架构",
      "Transformer 模型 [82] 已成为应用中使用最广泛的架构。",
    ),
  ).toBe("Transformer 模型已成为应用中使用最广泛的架构");
  expect(
    topicLabel("中的 · 理论 · 结果", "[4] 中的理论结果表明，方法有效。"),
  ).toBe("[4] 中的理论结果表明，方法有效");
});

it("keeps the scientific clause when a local topic only matched arXiv metadata", () => {
  expect(
    topicLabel(
      "arXiv",
      withoutPreprintStamp(
        "arXiv:2205.14135v2 [cs.LG] 2022年6月23日 Transformer 模型 [82] 已成为主流。",
      ),
    ),
  ).toBe("Transformer 模型已成为主流");
  expect(topicLabel("残差学习框架", "我们提出残差学习框架。")).toBe(
    "残差学习框架",
  );
});
