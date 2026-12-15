import type { PDFBlock, TOCItem, TranslationBlock } from "@neoread/core";
import type { ReadingLevelParagraph } from "@neoread/api";
import { t } from "../i18n";
import { pdfOrder } from "../navigation-model";
import { translatedText } from "./reflow";

export interface TopicNode {
  id: string;
  block: PDFBlock;
  label?: string;
  kind: "section" | "paragraph" | "asset";
  children: TopicNode[];
}

// Match outline entries to source headings before looking at their translations.
// A PDF destination can also point straight at text with no parsed heading.
function outlineStarts(outline: TOCItem[], blocks: PDFBlock[]) {
  const starts = new Map<string, { label: string; depth: number }>();
  const key = (s: string) =>
    s
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  function visit(items: TOCItem[], depth: number) {
    for (const item of items) {
      const loc = item.location;
      if (loc.type !== "pdf" || item.id.startsWith("page-")) continue;
      const page = blocks.filter((b) => b.page === loc.page);
      const headings = page.filter((b) => b.label === "paragraph_title");
      const dest =
        page.find((b) => b.id === loc.reflowBlockId) ??
        headings.find(
          (b) => key(b.text) === key(item.originalLabel ?? item.label),
        ) ??
        (!headings.length
          ? page[Math.max(0, Math.floor(pdfOrder(loc, page)[1]))]
          : undefined);
      if (dest && dest.label !== "doc_title" && !starts.has(dest.id))
        starts.set(dest.id, { label: item.label, depth });
      visit(item.children, depth + 1);
    }
  }
  visit(outline, 1);
  return starts;
}

export function topicTree(
  blocks: PDFBlock[],
  outline: TOCItem[],
  paragraphs: Map<string, ReadingLevelParagraph>,
  translations?: Map<string, TranslationBlock>,
) {
  const roots: TopicNode[] = [];
  const stack: TopicNode[] = [];
  const headings = outlineStarts(outline, blocks);
  const text = (b: PDFBlock) =>
    translatedText(translations?.get(b.id)) || b.text.trim();
  const append = (node: TopicNode) =>
    (stack.at(-1)?.children ?? roots).push(node);
  function section(b: PDFBlock, label: string, depth: number, id = b.id) {
    stack.length = Math.min(stack.length, depth - 1);
    const node: TopicNode = {
      id,
      block: b,
      label,
      kind: "section",
      children: [],
    };
    append(node);
    stack.push(node);
  }
  const paged =
    !headings.size &&
    !blocks.some((b) => b.label === "paragraph_title" && b.text.trim());
  let roman = false,
    appendix = false;
  const hasAppendix = blocks.some(
    (b) => b.label === "paragraph_title" && /^B\.?\s/.test(b.text.trim()),
  );
  for (const [i, b] of blocks.entries()) {
    const heading = headings.get(b.id);
    const parsed = b.label === "paragraph_title";
    if (heading || (parsed && b.text.trim())) {
      const source = (parsed ? b.text : heading!.label).trim();
      const number = source.match(/^(\d+(?:\.\d+)*)\.?\s/)?.[1];
      const letter = source.match(/^[A-Z](?:\.\d+)*\.?\s/);
      if (/^[IVXLCDM]+\.\s/.test(source)) roman = true;
      if (
        !roman &&
        !appendix &&
        /^A\.?\s/.test(source) &&
        (hasAppendix || /^A\.\s/.test(source)) &&
        roots.length
      ) {
        section(b, t("附录"), 1, "appendix");
        appendix = true;
      }
      let depth = heading?.depth ?? 1;
      if (appendix)
        depth = letter
          ? letter[0].trim().replace(/\.$/, "").split(".").length + 1
          : 3;
      else if (number) depth = Math.max(depth, number.split(".").length);
      else if (roman && letter && !/^[IVXLCDM]\./.test(source)) depth = 2;
      section(
        b,
        parsed ? text(b) : heading!.label,
        depth,
        parsed ? b.id : "toc-" + b.id,
      );
      if (parsed) continue;
    }
    const paragraph = paragraphs.has(b.id);
    if (
      !paragraph &&
      !["image", "chart", "table", "display_formula"].includes(b.label)
    )
      continue;
    if (!stack.length || (paged && stack[0].block.page !== b.page))
      section(
        b,
        b.label === "abstract"
          ? t("摘要")
          : t("第 {{page}} 页", { page: b.page }),
        1,
        "group-" + b.id,
      );
    const next = blocks[i + 1];
    const label = paragraph
      ? undefined
      : next?.label === "figure_title" && next.page === b.page
        ? text(next)
        : b.caption ||
          (b.label === "table"
            ? t("表格")
            : b.label === "display_formula"
              ? t("公式")
              : t("图表"));
    append({
      id: b.id,
      block: b,
      kind: paragraph ? "paragraph" : "asset",
      label,
      children: [],
    });
  }
  return roots;
}

// Keyword lists from the local extractor can reduce whole claims to generic
// words. In the map use the actual clause, leaving the source anchor intact.
export function topicLabel(subject: string, point: string) {
  const useExcerpt =
    subject.includes(" · ") ||
    /^arXiv\b/i.test(subject) ||
    /^\p{Script=Han}{1,2}$/u.test(subject);
  if (!point || !useExcerpt) return subject;
  const excerpt = point
    .replace(/\s*\[\d+(?:[–,\s-]+\d+)*\]\s*/g, " ")
    .replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, "")
    .replace(/^[\s•]+|[。.\s]+$/g, "");
  return excerpt || subject;
}

// One slot per visible leaf. Branches meet midway between the first and last
// child. Collapsed sections cost one slot, regardless of the paper's length.
export function topicLayout(roots: TopicNode[], open: Set<string>) {
  const nodes: {
    node: TopicNode;
    x: number;
    y: number;
    branch: number;
    parent?: TopicNode;
  }[] = [];
  let cursor = 0,
    width = 0;
  function place(
    node: TopicNode,
    branch: number,
    depth: number,
    parent?: TopicNode,
  ): number {
    const x = 302 + depth * 268;
    const slot = { node, x, y: 0, branch, parent };
    nodes.push(slot);
    width = Math.max(width, x + (node.kind === "section" ? 212 : 254));
    if (node.children.length && open.has(node.id)) {
      const ys = node.children.map((child) =>
        place(child, branch, depth + 1, node),
      );
      slot.y = (ys[0] + ys.at(-1)!) / 2;
    } else {
      slot.y = cursor + 26;
      cursor += 52;
    }
    return slot.y;
  }
  const centers = roots.map((n, i) => place(n, i, 0));
  return {
    nodes,
    width,
    height: cursor,
    center: centers.length ? (centers[0] + centers.at(-1)!) / 2 : 0,
  };
}
