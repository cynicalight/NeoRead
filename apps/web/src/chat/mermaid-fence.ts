import type { Nodes, Root } from "mdast";

/**
 * Where a fenced block sits: how many block quotes enclose it, and the column
 * (after those quote markers) where its list item's content starts.
 */
type FenceContainer = { quotes: number; indent: number };

/**
 * Skips `quotes` block quote markers, then measures in columns the leading
 * characters that `take` accepts. As in CommonMark, a tab advances to the next
 * multiple of four columns, and a marker's optional space may be one column of
 * a tab. Returns undefined when a quote marker is missing.
 */
function measure(line: string, quotes: number, take: (ch: string) => boolean) {
  let col = 0;
  let at = 0;
  // Columns of a tab already spent as a quote marker's optional space.
  let spent = 0;
  for (let q = 0; q < quotes; q++) {
    for (let spaces = 0; spaces < 3 && line[at] === " "; spaces++) at++;
    if (line[at] !== ">") return undefined;
    at++;
    col = at;
    spent = 0;
    if (line[at] === " ") {
      at++;
      col++;
    } else if (line[at] === "\t") spent = 1;
  }
  const base = col + spent;
  while (at < line.length && take(line[at] ?? "")) {
    col = line[at] === "\t" ? col + 4 - (col % 4) : col + 1;
    at++;
  }
  return { indent: col - base, rest: line.slice(at) };
}

const blank = (ch: string) => ch === " " || ch === "\t";

/**
 * Whether a fenced code block's raw Markdown, starting at its opening fence,
 * ends with a closing fence. As in CommonMark, the closing fence uses the same
 * character, is at least as long as the opening fence, is indented at most
 * three columns within its container, and carries nothing but trailing spaces.
 * A deeper indented fence is still code, so a stream paused on one stays open.
 */
export function isClosedFence(
  raw: string,
  container: FenceContainer = { quotes: 0, indent: 0 },
) {
  const lines = raw.split(/\r?\n/);
  if (lines.length < 2) return false;
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1];
  const last = measure(lines.at(-1) ?? "", container.quotes, blank);
  const fence = last && /^(`{3,}|~{3,})[ \t\r]*$/.exec(last.rest)?.[1];
  if (!open || !last || !fence) return false;
  const indent = last.indent - container.indent;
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
  // Everything before the content counts: list markers and their spacing.
  return { quotes, indent: measure(line, quotes, () => true)?.indent ?? 0 };
}

/**
 * Marks diagram fences whose closing fence has arrived. While a response is
 * streaming, an open fence keeps showing its source instead of redrawing a
 * diagram on every token.
 */
export function remarkDiagramFence() {
  return (tree: Root, file: { toString(): string }) => {
    const source = String(file);
    const walk = (node: Nodes, ancestors: Nodes[]) => {
      if (node.type === "code") {
        if (!/^(mermaid|svg)$/i.test(node.lang ?? "")) return;
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined) return;
        const raw = source.slice(start, end);
        if (!isClosedFence(raw, fenceContainer(ancestors, source))) return;
        node.data = {
          ...node.data,
          hProperties: {
            ...(node.data?.hProperties ?? {}),
            dataDiagramClosed: "true",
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
