import type { Nodes, Root, Strong, Text } from "mdast";
import type { Plugin } from "unified";
import { readingReferenceRanges } from "../reading-links";
import { SKIP, visit } from "unist-util-visit";

export interface TextRange {
  start: number;
  end: number;
}

export type MarkdownEmphasis = "all" | readonly TextRange[];

/** Decorate parsed prose while keeping the Markdown and its rendered text intact. */
export const remarkEmphasis: Plugin<[MarkdownEmphasis], Root> =
  (emphasis) => (tree, file) => {
    const source = file.toString();
    visit(tree, (node, index, parent) => {
      if (
        node.type === "strong" ||
        node.type === "link" ||
        node.type === "linkReference"
      ) {
        return SKIP;
      }
      if (
        node.type !== "text" ||
        !node.value.trim() ||
        index === undefined ||
        !parent
      )
        return;
      let spans: TextRange[];
      if (emphasis === "all") {
        spans = [{ start: 0, end: node.value.length }];
      } else {
        const from = node.position?.start.offset;
        const to = node.position?.end.offset;
        if (
          from === undefined ||
          to === undefined ||
          source.slice(from, to) !== node.value
        )
          return;
        spans = emphasis
          .filter((range) => range.start >= from && range.end <= to)
          .map((range) => ({
            start: range.start - from,
            end: range.end - from,
          }))
          .sort((a, b) => a.start - b.start || b.end - a.end);
      }
      if (emphasis !== "all" && spans.length) {
        const references = readingReferenceRanges(node.value);
        spans = spans.filter(
          ({ start, end }) =>
            !references.some(
              (ref) =>
                (ref.start < start && start < ref.end) ||
                (ref.start < end && end < ref.end),
            ),
        );
      }
      if (!spans.length) return;

      const pieces: (Text | Strong)[] = [];
      let offset = 0;
      for (const { start, end } of spans) {
        if (start < offset || end <= start) continue;
        if (start > offset)
          pieces.push({ type: "text", value: node.value.slice(offset, start) });
        pieces.push({
          type: "strong",
          children: [{ type: "text", value: node.value.slice(start, end) }],
        });
        offset = end;
      }
      if (!pieces.length) return;
      if (offset < node.value.length)
        pieces.push({ type: "text", value: node.value.slice(offset) });
      (parent.children as Nodes[]).splice(index, 1, ...pieces);
      return [SKIP, index + pieces.length];
    });
  };
