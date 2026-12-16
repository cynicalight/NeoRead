import type { PDFBlock, TOCItem, TranslationBlock } from "@neoread/core";
import type { ReadingBranch, ReadingLevelParagraph } from "@neoread/api";
import { t } from "../i18n";
import { pdfOrder } from "../navigation-model";
import { translatedText } from "./reflow";

export interface TopicNode {
  id: string;
  block: PDFBlock;
  label?: string;
  summary?: string;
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

export function argumentTree(blocks: PDFBlock[], branches: ReadingBranch[]) {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const roots: TopicNode[] = [];
  for (const branch of branches) {
    const points: TopicNode[] = [];
    for (const point of branch.points) {
      const children: TopicNode[] = [];
      for (const id of point.sources) {
        const block = byId.get(id);
        if (!block) return [];
        children.push({ id, block, kind: "paragraph", children: [] });
      }
      if (!children.length) return [];
      points.push({
        id: "point-" + children[0].id,
        label: point.title,
        summary: point.summary,
        kind: "section",
        block: children[0].block,
        children,
      });
    }
    if (!points.length) return [];
    roots.push({
      id: "branch-" + points[0].id,
      label: branch.title,
      kind: "section",
      block: points[0].block,
      children: points,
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
    /^(?:的|和|最.+的)|时$/u.test(subject) ||
    /^\p{Script=Han}{1,2}$/u.test(subject);
  if (!point || !useExcerpt) return subject;
  const excerpt = point
    // A leading citation may be the subject of a claim.
    .replace(/(?<=\S)\s*\[\d+(?:[–,\s-]+\d+)*\]\s*/g, " ")
    .replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, "")
    .replace(/^[\s•]+|[。.\s]+$/g, "");
  return excerpt || subject;
}

// Split in reading order into evenly sized groups, so eight items become 4+4.
const groupCount = (node: TopicNode) => Math.ceil(node.children.length / 7);

/** Each expanded ancestor stores the group containing the next node. */
export function topicPath(roots: TopicNode[], id?: string) {
  if (!id) return;
  const path = new Map<string, number>();
  function find(node: TopicNode): boolean {
    if (node.id === id) return true;
    const index = node.children.findIndex(find);
    if (index < 0) return false;
    path.set(
      node.id,
      Math.floor((index * groupCount(node)) / node.children.length),
    );
    return true;
  }
  return roots.some(find) ? path : undefined;
}

// One slot per visible leaf. Branches meet midway between the first and last
// child. Collapsed sections cost one slot, regardless of the paper's length.
export function topicLayout(
  roots: TopicNode[],
  open: Map<string, number>,
  linkSpace = 0,
) {
  const pagers: {
    node: TopicNode;
    page: number;
    total: number;
    branch: number;
    x: number;
    y: number;
  }[] = [];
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
    const x = 302 + depth * 268 + (depth > 1 ? linkSpace : 0);
    const slot = { node, x, y: 0, branch, parent };
    nodes.push(slot);
    width = Math.max(
      width,
      x +
        (node.kind === "section" ? 212 : 254) +
        (node.summary ? linkSpace : 0),
    );
    if (node.children.length && open.has(node.id)) {
      const total = groupCount(node);
      const page = Math.min(open.get(node.id)!, total - 1);
      const boundary = (i: number) =>
        Math.ceil((i * node.children.length) / total);
      const ys = node.children
        .slice(boundary(page), boundary(page + 1))
        .map((child) => place(child, branch, depth + 1, node));
      slot.y = (ys[0] + ys.at(-1)!) / 2;
      if (total > 1) {
        pagers.push({
          node,
          page,
          total,
          branch,
          x: x + 268 + (node.summary ? linkSpace : 0),
          y: cursor + 2,
        });
        cursor += 38;
      }
    } else {
      slot.y = cursor + 26;
      cursor += 52;
    }
    return slot.y;
  }
  const centers = roots.map((n, i) => place(n, i, 0));
  return {
    nodes,
    pagers,
    width,
    height: cursor,
    center: centers.length ? (centers[0] + centers.at(-1)!) / 2 : 0,
  };
}
