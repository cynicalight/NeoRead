import type {
  Data,
  Parent,
  PhrasingContent,
  Root,
  RootContent,
  Text,
} from "mdast";
import { visit } from "unist-util-visit";
import {
  isNoteLineBreak,
  noteColorName,
  parseNoteTag,
  type NoteTag,
} from "./note-html";

/** A whitelisted note element; rendered only through `data.hName`. */
interface NoteHtml extends Parent {
  type: "noteHtml";
  children: PhrasingContent[];
  data: Data & { hName: string; hProperties: Record<string, string> };
}
declare module "mdast" {
  interface RootContentMap {
    noteHtml: NoteHtml;
  }
  interface PhrasingContentMap {
    noteHtml: NoteHtml;
  }
}

type Opening = Extract<NoteTag, { closing: false }> | { tag: "==" };
type Frame = { open: Opening; raw: string; children: PhrasingContent[] };
type Token =
  | { node: PhrasingContent }
  | { open: Opening; raw: string }
  | { close: NoteTag["tag"] | "=="; raw: string };

const text = (value: string): Text => ({ type: "text", value });

// `==` that is not part of a longer run of equals signs.
const highlightRun = /(?<!=)==(?!=)/g;

function tokens(children: PhrasingContent[]): Token[] {
  const out: Token[] = [];
  children.forEach((node, index) => {
    if (node.type === "html") {
      const tag = parseNoteTag(node.value);
      if (tag?.closing) out.push({ close: tag.tag, raw: node.value });
      else if (tag) out.push({ open: tag, raw: node.value });
      else if (isNoteLineBreak(node.value)) out.push({ node: { type: "break" } });
      // Everything else stays visible as written, never as markup.
      else out.push({ node: text(node.value) });
      return;
    }
    if (node.type !== "text" || !node.value.includes("==")) {
      out.push({ node });
      return;
    }
    // A neighbouring element (`**bold**`) counts as a non-space character.
    const edge = (sibling: PhrasingContent | undefined) =>
      !sibling ? "" : sibling.type === "text" ? sibling.value : "x";
    let start = 0;
    for (const match of node.value.matchAll(highlightRun)) {
      const at = match.index;
      if (at > start) out.push({ node: text(node.value.slice(start, at)) });
      // Opens before a non-space, closes after one, like `**`.
      const before =
        node.value[at - 1] ?? edge(children[index - 1]).slice(-1);
      const after = node.value[at + 2] ?? edge(children[index + 1]).slice(0, 1);
      out.push(
        before && !/\s/.test(before)
          ? { close: "==", raw: "==" }
          : after && !/\s/.test(after)
            ? { open: { tag: "==" }, raw: "==" }
            : { node: text("==") },
      );
      start = at + 2;
    }
    if (start < node.value.length)
      out.push({ node: text(node.value.slice(start)) });
  });
  return out;
}

function element(open: Opening, children: PhrasingContent[]): NoteHtml {
  const color =
    open.tag === "==" ? "#e6b94c" : "color" in open ? open.color : undefined;
  const highlight = open.tag === "==" || open.tag === "mark";
  const name = color ? noteColorName(color) : undefined;
  const properties: Record<string, string> =
    open.tag === "span" || highlight
      ? name || !color
        ? {
            className: highlight ? "note-highlight" : "note-color",
            dataNoteColor: name ?? "yellow",
          }
        : {
            className: highlight ? "note-highlight" : "note-color",
            // Validated by parseNoteTag: always `#rgb` or `#rrggbb`.
            style: `${highlight ? "background-color" : "color"}:${color}`,
          }
      : {};
  const node: NoteHtml = {
    // Rendered through hName only; no raw HTML reaches the output.
    type: "noteHtml",
    data: {
      hName: highlight ? "mark" : open.tag,
      hProperties: properties,
    },
    children,
  };
  return node;
}

/** Pairs whitelisted tags and `==` within one parent; the rest is literal. */
function pair(children: PhrasingContent[]): PhrasingContent[] {
  const root: Frame = { open: { tag: "==" }, raw: "", children: [] };
  const stack: Frame[] = [root];
  const top = () => stack[stack.length - 1] ?? root;
  const pop = () => stack.pop() ?? root;
  const unwind = (frame: Frame) =>
    top().children.push(text(frame.raw), ...frame.children);
  for (const token of tokens(children)) {
    if ("node" in token) {
      top().children.push(token.node);
      continue;
    }
    if ("open" in token) {
      // `==` toggles: inside an open highlight it closes it instead.
      if (
        token.open.tag === "==" &&
        stack.some((frame, i) => i > 0 && frame.open.tag === "==")
      ) {
        closeFrame("==", token.raw);
        continue;
      }
      stack.push({ open: token.open, raw: token.raw, children: [] });
      continue;
    }
    closeFrame(token.close, token.raw);
  }
  function closeFrame(tag: string, raw: string) {
    let index = stack.length - 1;
    while (index > 0 && stack[index]?.open.tag !== tag) index--;
    if (index === 0) {
      top().children.push(text(raw));
      return;
    }
    // Tags opened inside and never closed stay literal.
    while (stack.length - 1 > index) unwind(pop());
    const frame = pop();
    top().children.push(element(frame.open, frame.children));
  }
  while (stack.length > 1) unwind(pop());
  return merge(root.children);
}

/** Joins adjacent text nodes so later text plugins see whole runs. */
function merge(children: PhrasingContent[]) {
  const out: PhrasingContent[] = [];
  for (const node of children) {
    const last = out.at(-1);
    if (node.type === "text" && last?.type === "text") last.value += node.value;
    else out.push(node);
  }
  return out;
}

const phrasingParents = new Set([
  "paragraph",
  "heading",
  "tableCell",
  "emphasis",
  "strong",
  "delete",
  "link",
  "linkReference",
  "noteHtml",
]);
function phrasingParent(
  node: Root | RootContent,
): node is Extract<RootContent, { children: PhrasingContent[] }> {
  return phrasingParents.has(node.type);
}

/**
 * Notes' HTML whitelist and `==highlight==` for read-only Markdown. Paired
 * whitelisted tags become elements built from validated values; every other
 * HTML node becomes text, so nothing is executed or lost.
 */
export function remarkNoteHtml() {
  return (tree: Root) => {
    visit(tree, (node) => {
      if (!("children" in node)) return;
      if (phrasingParent(node)) {
        if (
          node.children.some(
            (child) =>
              child.type === "html" ||
              (child.type === "text" && child.value.includes("==")),
          )
        )
          node.children = pair(node.children);
        return;
      }
      // Block-level HTML is never markup in notes: keep it as text.
      const parent: Parent = node;
      parent.children = parent.children.map((child) =>
        child.type === "html"
          ? {
              type: "paragraph",
              children: [text(child.value)],
            }
          : child,
      );
    });
  };
}
