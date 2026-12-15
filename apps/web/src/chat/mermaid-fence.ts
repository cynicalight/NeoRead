import type { Root } from "mdast";
import { visit } from "unist-util-visit";

/** Whether a fenced code block's raw Markdown ends with its closing fence. */
export function isClosedFence(raw: string) {
  const lines = raw.split(/\r?\n/);
  if (lines.length < 2) return false;
  const open = /^[ \t>]*(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1];
  const close = /^[ \t>]*(`{3,}|~{3,})[ \t\r]*$/.exec(lines.at(-1) ?? "")?.[1];
  return Boolean(
    open && close && close[0] === open[0] && close.length >= open.length,
  );
}

/**
 * Marks Mermaid fences whose closing fence has arrived. While a response is
 * streaming, an open fence keeps showing its source instead of redrawing a
 * diagram on every token.
 */
export function remarkMermaidFence() {
  return (tree: Root, file: { toString(): string }) => {
    const source = String(file);
    visit(tree, "code", (node) => {
      if (node.lang?.toLowerCase() !== "mermaid") return;
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      if (!isClosedFence(source.slice(start, end))) return;
      node.data = {
        ...node.data,
        hProperties: {
          ...(node.data?.hProperties ?? {}),
          dataMermaidClosed: "true",
        },
      };
    });
  };
}
