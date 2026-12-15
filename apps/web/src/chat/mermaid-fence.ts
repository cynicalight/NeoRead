import type { Nodes, Root } from "mdast";

/**
 * Where a fenced block sits: how many block quotes enclose it, and the column
 * (after those quote markers) where its list item's content starts.
 */
type FenceContainer = { quotes: number; indent: number };

const quoteMarker = /^ {0,3}>[ ]?/;

/** Removes `count` block quote markers, or undefined when one is missing. */
function stripQuotes(line: string, count: number) {
  let rest = line;
  for (let i = 0; i < count; i++) {
    const marker = quoteMarker.exec(rest);
    if (!marker) return undefined;
    rest = rest.slice(marker[0].length);
  }
  return rest;
}

/**
 * Whether a fenced code block's raw Markdown, starting at its opening fence,
 * ends with a closing fence. As in CommonMark, the closing fence uses the same
 * character, is at least as long as the opening fence, is indented at most
 * three spaces within its container, and carries nothing but trailing spaces.
 * A deeper indented fence is still code, so a stream paused on one stays open.
 */
export function isClosedFence(
  raw: string,
  container: FenceContainer = { quotes: 0, indent: 0 },
) {
  const lines = raw.split(/\r?\n/);
  if (lines.length < 2) return false;
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1];
  const last = stripQuotes(lines.at(-1) ?? "", container.quotes);
  const close =
    last === undefined ? undefined : /^( *)(`{3,}|~{3,})[ \t\r]*$/.exec(last);
  if (!open || !close) return false;
  const indent = (close[1] ?? "").length - container.indent;
  const fence = close[2] ?? "";
  return (
    indent >= 0 &&
    indent <= 3 &&
    fence[0] === open[0] &&
    fence.length >= open.length
  );
}

/** The container of a code node, read from its ancestors and the source. */
function fenceContainer(ancestors: Nodes[], source: string): FenceContainer {
  const quotes = ancestors.filter((node) => node.type === "blockquote").length;
  const item = [...ancestors]
    .reverse()
    .find((node) => node.type === "listItem");
  const content = item?.type === "listItem" ? item.children[0] : undefined;
  const start = content?.position?.start.offset;
  if (start === undefined) return { quotes, indent: 0 };
  const line = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
  return { quotes, indent: stripQuotes(line, quotes)?.length ?? 0 };
}

/**
 * Marks Mermaid fences whose closing fence has arrived. While a response is
 * streaming, an open fence keeps showing its source instead of redrawing a
 * diagram on every token.
 */
export function remarkMermaidFence() {
  return (tree: Root, file: { toString(): string }) => {
    const source = String(file);
    const walk = (node: Nodes, ancestors: Nodes[]) => {
      if (node.type === "code") {
        if (node.lang?.toLowerCase() !== "mermaid") return;
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined) return;
        const raw = source.slice(start, end);
        if (!isClosedFence(raw, fenceContainer(ancestors, source))) return;
        node.data = {
          ...node.data,
          hProperties: {
            ...(node.data?.hProperties ?? {}),
            dataMermaidClosed: "true",
          },
        };
        return;
      }
      if ("children" in node)
        for (const child of node.children) walk(child, [...ancestors, node]);
    };
    walk(tree, []);
  };
}
