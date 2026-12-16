import type { ReadingBranch, ReadingLevel, ReadingLink } from "@neoread/api";
import type { PDFBlock } from "@neoread/core";
import { t } from "../i18n";

export const kindLabels = () => ({
  support: t("支持"),
  limit: t("限制"),
  contrast: t("对比"),
  extend: t("补充"),
});

export type EvidenceGraph = ReturnType<typeof connect>;
export type Point = ReadingBranch["points"][number] & {
  branch: string;
  id: string;
};
type End = { point: Point; block: PDFBlock; quote: string; index: number };
export type Edge = { from: End; to: End; link: ReadingLink };

export interface LinkPosition {
  focus: string;
  edge?: number;
}

export function connect(
  blocks: PDFBlock[],
  branches: ReadingBranch[],
  saved: Map<string, ReadingLevel>,
  links: ReadingLink[],
) {
  const points = new Map<string, Point>();
  const edges: Edge[] = [];
  const neighbours = new Map<Point, Edge[]>();
  const byBlock = new Map<string, Edge[]>();
  if (!links.length) return { edges, neighbours, byBlock, points, hubs: [] };
  const byId = new Map(blocks.map((b) => [b.id, b]));
  for (const branch of branches) {
    for (const p of branch.points) {
      const point = { ...p, id: p.sources[0], branch: branch.title };
      for (const id of p.sources) points.set(id, point);
    }
  }
  function resolve({ blockId, index }: ReadingLink["from"]): End | undefined {
    const block = byId.get(blockId),
      point = points.get(blockId),
      level = saved.get(blockId);
    const quote = level?.evidence[index];
    if (
      !block ||
      !point ||
      !quote ||
      level?.source !== block.text ||
      !block.text.includes(quote)
    )
      return;
    return { block, point, quote, index };
  }
  for (const link of links) {
    const from = resolve(link.from),
      to = resolve(link.to);
    if (!from || !to || from.point === to.point) continue;
    const edge = { link, from, to };
    edges.push(edge);
    for (const end of [from, to]) {
      const list = neighbours.get(end.point) ?? [];
      list.push(edge);
      neighbours.set(end.point, list);
      const local = byBlock.get(end.block.id) ?? [];
      local.push(edge);
      byBlock.set(end.block.id, local);
    }
  }
  const hubs = [...neighbours.keys()].sort(
    (a, b) => neighbours.get(b)!.length - neighbours.get(a)!.length,
  );
  return { edges, neighbours, hubs, byBlock, points };
}
