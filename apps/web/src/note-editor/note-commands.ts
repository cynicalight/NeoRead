import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type SelectionRange,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { noteColorName, parseNoteTag } from "./note-html";

import type { BlockFormat, InlineFormat } from "./note-actions";

/** Inline formats written with symmetric Markdown delimiters. */
const inline: Record<
  InlineFormat,
  { marker: string; node: string; mark: string }
> = {
  bold: { marker: "**", node: "StrongEmphasis", mark: "EmphasisMark" },
  italic: { marker: "*", node: "Emphasis", mark: "EmphasisMark" },
  strike: { marker: "~~", node: "Strikethrough", mark: "StrikethroughMark" },
  code: { marker: "`", node: "InlineCode", mark: "CodeMark" },
  highlight: { marker: "==", node: "Highlight", mark: "HighlightMark" },
};

function ancestor(state: EditorState, range: SelectionRange, name: string) {
  for (
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(range.from, 1);
    node;
    node = node.parent
  )
    if (node.name === name && node.from <= range.from && node.to >= range.to)
      return node;
  // A caret right after the closing marker still belongs to the run.
  for (
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(range.from, -1);
    node;
    node = node.parent
  )
    if (node.name === name && node.from <= range.from && node.to >= range.to)
      return node;
  return null;
}

/** Wraps each selection in the format, or unwraps a run that has it. */
export function toggleInline(view: EditorView, format: InlineFormat) {
  const { marker, node: name, mark } = inline[format];
  const state = view.state;
  const tr = state.changeByRange((range) => {
    const existing = ancestor(state, range, name);
    if (existing) {
      const marks = existing.getChildren(mark);
      const changes = marks.map((m) => ({ from: m.from, to: m.to }));
      const removed = (pos: number) =>
        marks
          .filter((m) => m.to <= pos)
          .reduce((sum, m) => sum + m.to - m.from, 0);
      return {
        changes,
        range: EditorSelection.range(
          range.anchor - removed(range.anchor),
          range.head - removed(range.head),
        ),
      };
    }
    const text = state.sliceDoc(range.from, range.to);
    // Leading and trailing spaces stay outside, or the run would not parse.
    const lead = text.length - text.trimStart().length;
    const trail = text.length - lead ? text.length - text.trimEnd().length : 0;
    const from = range.from + lead;
    const to = range.to - trail;
    return {
      changes: [
        { from, insert: marker },
        { from: to, insert: marker },
      ],
      range: range.empty
        ? EditorSelection.cursor(from + marker.length)
        : EditorSelection.range(from + marker.length, to + marker.length),
    };
  });
  view.dispatch(state.update(tr, { userEvent: "input.format", scrollIntoView: true }));
  return true;
}

/** The innermost paired note tag (`span` or `mark`) around a range. */
function colorTag(
  state: EditorState,
  range: SelectionRange,
  tag: "span" | "mark",
) {
  const line = state.doc.lineAt(range.from);
  const tags: { from: number; to: number; open: boolean }[] = [];
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (node.name !== "HTMLTag") return;
      const parsed = parseNoteTag(state.sliceDoc(node.from, node.to));
      if (parsed?.tag === tag)
        tags.push({ from: node.from, to: node.to, open: !parsed.closing });
    },
  });
  const stack: (typeof tags)[number][] = [];
  let best: { open: (typeof tags)[number]; close: (typeof tags)[number] } | null =
    null;
  for (const item of tags) {
    if (item.open) stack.push(item);
    else {
      const open = stack.pop();
      if (open && open.from <= range.from && item.to >= range.to)
        if (!best || open.from > best.open.from) best = { open, close: item };
    }
  }
  return best;
}

/**
 * Text color or highlight for each selection. `null` removes it. The default
 * yellow highlight is written `==…==`; other colors use whitelisted HTML.
 */
export function setColor(
  view: EditorView,
  kind: "text" | "highlight",
  color: string | null,
) {
  const state = view.state;
  const tag = kind === "text" ? "span" : "mark";
  const tr = state.changeByRange((range) => {
    const changes: ChangeSpec[] = [];
    let start = range.from;
    let end = range.to;
    const existing = colorTag(state, range, tag);
    const highlight =
      kind === "highlight" ? ancestor(state, range, "Highlight") : null;
    // Unwrap what is there, then wrap with the new color.
    if (existing) {
      changes.push(
        { from: existing.open.from, to: existing.open.to },
        { from: existing.close.from, to: existing.close.to },
      );
      start = existing.open.to;
      end = existing.close.from;
    } else if (highlight) {
      const marks = highlight.getChildren("HighlightMark");
      for (const m of marks) changes.push({ from: m.from, to: m.to });
      start = marks[0]?.to ?? start;
      end = marks[1]?.from ?? end;
    }
    let shift = 0;
    if (color && (end > start || (!existing && !highlight))) {
      const yellow = kind === "highlight" && noteColorName(color) === "yellow";
      const open = yellow
        ? "=="
        : kind === "text"
          ? `<span style="color:${color}">`
          : `<mark style="background-color:${color}">`;
      const close = yellow ? "==" : `</${tag}>`;
      changes.push({ from: start, insert: open }, { from: end, insert: close });
      shift = open.length;
    }
    const removedBefore =
      existing ? existing.open.to - existing.open.from
      : highlight ? 2
      : 0;
    const newStart = start - removedBefore + shift;
    const newEnd = end - removedBefore + shift;
    return {
      changes,
      range:
        range.empty && !existing && !highlight
          ? EditorSelection.cursor(newStart)
          : EditorSelection.range(newStart, newEnd),
    };
  });
  view.dispatch(state.update(tr, { userEvent: "input.format", scrollIntoView: true }));
  return true;
}

const formatNodes = new Set([
  "StrongEmphasis",
  "Emphasis",
  "Strikethrough",
  "Highlight",
  "InlineCode",
]);
const formatMarks = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "HighlightMark",
  "CodeMark",
]);

/** Removes inline formatting and note tags that overlap the selection. */
export function clearFormat(view: EditorView) {
  const state = view.state;
  const tr = state.changeByRange((range) => {
    const removed: { from: number; to: number }[] = [];
    const line = state.doc.lineAt(range.from);
    const endLine = state.doc.lineAt(range.to);
    // Formatting runs that overlap the selection.
    syntaxTree(state).iterate({
      from: line.from,
      to: endLine.to,
      enter(node) {
        if (!formatNodes.has(node.name)) return;
        if (node.to < range.from || node.from > range.to) return;
        for (let c = node.node.firstChild; c; c = c.nextSibling)
          if (formatMarks.has(c.name)) removed.push({ from: c.from, to: c.to });
      },
    });
    // Paired note tags that overlap it.
    const stack: { from: number; to: number; tag: string }[] = [];
    syntaxTree(state).iterate({
      from: line.from,
      to: endLine.to,
      enter(node) {
        if (node.name !== "HTMLTag") return;
        const tag = parseNoteTag(state.sliceDoc(node.from, node.to));
        if (!tag) return;
        if (!tag.closing) {
          stack.push({ from: node.from, to: node.to, tag: tag.tag });
          return;
        }
        let i = stack.length - 1;
        while (i >= 0 && stack[i]?.tag !== tag.tag) i--;
        const open = stack[i];
        if (!open) return;
        stack.length = i;
        if (node.to >= range.from && open.from <= range.to)
          removed.push(
            { from: open.from, to: open.to },
            { from: node.from, to: node.to },
          );
      },
    });
    const unique = [...new Map(removed.map((r) => [r.from, r])).values()].sort(
      (a, b) => a.from - b.from,
    );
    const before = (pos: number) =>
      unique
        .filter((r) => r.to <= pos)
        .reduce((sum, r) => sum + r.to - r.from, 0);
    return {
      changes: unique,
      range: EditorSelection.range(
        range.anchor - before(range.anchor),
        range.head - before(range.head),
      ),
    };
  });
  view.dispatch(state.update(tr, { userEvent: "input.format" }));
  return true;
}

const blockPrefix = /^(\s*)(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)?/;

/** Turns every line of the selection into one block type. */
export function setBlock(view: EditorView, format: BlockFormat) {
  const state = view.state;
  if (format === "code") {
    const tr = state.changeByRange((range) => {
      const first = state.doc.lineAt(range.from);
      const last = state.doc.lineAt(range.to);
      const open = "```\n";
      const close = "\n```";
      return {
        changes: [
          { from: first.from, insert: open },
          { from: last.to, insert: close },
        ],
        range: range.empty
          ? EditorSelection.cursor(range.from + open.length)
          : EditorSelection.range(
              first.from + open.length,
              last.to + open.length,
            ),
      };
    });
    view.dispatch(state.update(tr, { userEvent: "input.format", scrollIntoView: true }));
    return true;
  }
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  let number = 1;
  for (const range of state.selection.ranges) {
    for (let pos = range.from; pos <= range.to; ) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (seen.has(line.from)) continue;
      seen.add(line.from);
      const [whole = "", indent = ""] = blockPrefix.exec(line.text) ?? [];
      const prefix =
        format === "h1"
          ? "# "
          : format === "h2"
            ? "## "
            : format === "h3"
              ? "### "
              : format === "bullet"
                ? "- "
                : format === "ordered"
                  ? `${number++}. `
                  : format === "task"
                    ? "- [ ] "
                    : format === "quote"
                      ? "> "
                      : "";
      const insert = indent + prefix;
      if (whole !== insert)
        changes.push({ from: line.from, to: line.from + whole.length, insert });
    }
  }
  view.dispatch({ changes, userEvent: "input.format", scrollIntoView: true });
  return true;
}

/** The block type of the line holding the main cursor, for the Aa menu. */
export function currentBlock(state: EditorState): BlockFormat {
  const line = state.doc.lineAt(state.selection.main.head);
  for (
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(line.from, 1);
    node;
    node = node.parent
  ) {
    if (node.name === "ATXHeading1") return "h1";
    if (node.name === "ATXHeading2") return "h2";
    if (node.name === "ATXHeading3") return "h3";
    if (node.name === "FencedCode") return "code";
    if (node.name === "Blockquote") return "quote";
    if (node.name === "Task") return "task";
    if (node.name === "OrderedList") return "ordered";
    if (node.name === "BulletList")
      return /^\s*[-*+]\s+\[[ xX]\]/.test(line.text) ? "task" : "bullet";
  }
  return "paragraph";
}

const urlLike = /^(https?:\/\/|mailto:|neoread:\/\/)\S+$/i;

/**
 * `[selection](|)` with the caret in the destination; a selected URL becomes
 * the destination with the caret in the label instead.
 */
export function insertLink(view: EditorView) {
  const state = view.state;
  const tr = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    if (urlLike.test(text.trim())) {
      const insert = `[](${text.trim()})`;
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + 1),
      };
    }
    const insert = `[${text}]()`;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: text
        ? EditorSelection.cursor(range.from + insert.length - 1)
        : EditorSelection.cursor(range.from + 1),
    };
  });
  view.dispatch(state.update(tr, { userEvent: "input.format", scrollIntoView: true }));
  return true;
}

/** Wraps the selection in a whitelisted tag without attributes. */
export function wrapTag(view: EditorView, tag: "u" | "sup" | "sub") {
  const state = view.state;
  const open = `<${tag}>`;
  const tr = state.changeByRange((range) => ({
    changes: [
      { from: range.from, insert: open },
      { from: range.to, insert: `</${tag}>` },
    ],
    range: EditorSelection.range(
      range.from + open.length,
      range.to + open.length,
    ),
  }));
  view.dispatch(state.update(tr, { userEvent: "input.format" }));
  return true;
}

/**
 * Inserts Markdown as its own block: on an empty line it fills the line,
 * otherwise it goes after the current line with blank lines around it.
 * With `split`, text after the caret moves below the block instead, so the
 * block lands where the caret is. `caret` is an offset into `markdown`,
 * defaulting to its end.
 */
export function insertBlock(
  view: EditorView,
  markdown: string,
  caret?: number,
  focus = true,
  split = false,
) {
  const state = view.state;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.head);
  const head = line.text.slice(0, range.head - line.from);
  const tail = line.text.slice(range.head - line.from);
  if (split && tail.trim()) {
    // Before the line's text, or between its two halves.
    const start = !head.trim();
    const from = start ? line.from : range.head - (head.length - head.trimEnd().length);
    const to = range.head + (tail.length - tail.trimStart().length);
    const before = start
      ? line.number > 1 && state.doc.line(line.number - 1).text.trim()
        ? "\n"
        : ""
      : "\n\n";
    view.dispatch({
      changes: { from, to, insert: `${before}${markdown}\n\n` },
      selection: EditorSelection.cursor(
        from + before.length + (caret ?? markdown.length),
      ),
      userEvent: "input.insert",
      scrollIntoView: true,
    });
    if (focus) view.focus();
    return true;
  }
  const blank = !line.text.trim();
  const from = blank ? line.from : line.to;
  const to = blank ? line.to : line.to;
  const before = blank
    ? from > 0 && state.doc.lineAt(from - 1).text.trim()
      ? "\n"
      : ""
    : "\n\n";
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  // The line break before `next` stays; add only the blank line it lacks.
  const after = next ? (next.text.trim() ? "\n" : "") : "\n";
  const insert = before + markdown + after;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(
      from + before.length + (caret ?? markdown.length),
    ),
    userEvent: "input.insert",
    scrollIntoView: true,
  });
  if (focus) view.focus();
  return true;
}

export const tableTemplate = "| 列 1 | 列 2 |\n| --- | --- |\n|  |  |";

/** Continues lists and quotes on Enter; an empty item ends the list. */
export function continueMarkup(view: EditorView) {
  const state = view.state;
  const range = state.selection.main;
  if (!range.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(range.head);
  // Inside fenced code or block math, Enter is a plain newline.
  const node = syntaxTree(state).resolveInner(range.head, -1);
  for (let n: SyntaxNode | null = node; n; n = n.parent)
    if (n.name === "FencedCode" || n.name === "BlockMath" || n.name === "Table")
      return false;
  const match =
    /^(\s*)(?:(>\s?)|([-*+])\s+(\[[ xX]\]\s+)?|(\d+)([.)])\s+)/.exec(line.text);
  if (!match || range.head < line.from + match[0].length) return false;
  const [whole, indent = "", quote, bulletMark, task, number, delimiter] = match;
  if (!line.text.slice(whole.length).trim()) {
    // An empty item: end the list (or quote) instead of continuing it.
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: "" },
      userEvent: "delete",
    });
    return true;
  }
  const prefix = quote
    ? `${indent}> `
    : bulletMark
      ? `${indent}${bulletMark} ${task ? "[ ] " : ""}`
      : `${indent}${Number(number) + 1}${delimiter} `;
  view.dispatch({
    changes: { from: range.head, to: range.head, insert: `\n${prefix}` },
    selection: EditorSelection.cursor(range.head + 1 + prefix.length),
    userEvent: "input",
    scrollIntoView: true,
  });
  return true;
}
