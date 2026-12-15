/**
 * The HTML that notes may use for what Markdown cannot express (text color
 * and colored highlights). Everything else stays literal text. Every
 * renderer decides through `parseNoteTag`, so the rule exists only once.
 */

type NoteTagName = "span" | "mark" | "u" | "sup" | "sub";

export type NoteTag =
  | { tag: "span"; closing: false; color: string }
  | { tag: "mark"; closing: false; color?: string }
  | { tag: "u" | "sup" | "sub"; closing: false }
  | { tag: NoteTagName; closing: true };

/** The reader highlight palette; notes offer only these colors. */
const noteColors = {
  "#e6b94c": "yellow",
  "#6cc58c": "green",
  "#5b9fe8": "blue",
  "#e8746b": "red",
} as const satisfies Record<string, string>;

export type NoteColorName = (typeof noteColors)[keyof typeof noteColors];

const declaration =
  /^\s*(color|background-color)\s*:\s*(#[0-9a-f]{3}(?:[0-9a-f]{3})?)\s*;?\s*$/i;
// One optional double-quoted style attribute, nothing else. Entities, other
// attributes, unquoted or single-quoted values are not notes' HTML.
const openTag = /^<(span|mark|u|sup|sub)(?:\s+style="([^"<>&]*)")?\s*>$/i;
const closeTag = /^<\/(span|mark|u|sup|sub)\s*>$/i;
const lineBreak = /^<br\s*\/?\s*>$/i;

const tagNames: readonly NoteTagName[] = ["span", "mark", "u", "sup", "sub"];
// The tag patterns only match these names.
const tagName = (name = ""): NoteTagName =>
  tagNames.find((tag) => tag === name.toLowerCase()) ?? "span";

/** `<br>`, `<br/>` and `<br />`, the line break notes already contain. */
export const isNoteLineBreak = (raw: string) => lineBreak.test(raw.trim());

export function parseNoteTag(raw: string): NoteTag | null {
  const close = closeTag.exec(raw);
  if (close) return { tag: tagName(close[1]), closing: true };
  const open = openTag.exec(raw);
  if (!open) return null;
  const tag = tagName(open[1]);
  const style = open[2];
  if (tag === "u" || tag === "sup" || tag === "sub")
    return style === undefined ? { tag, closing: false } : null;
  if (style === undefined)
    return tag === "mark" ? { tag, closing: false } : null;
  const [, property = "", hex = ""] = declaration.exec(style) ?? [];
  const color = hex.toLowerCase();
  if (tag === "span" && property.toLowerCase() === "color")
    return { tag, closing: false, color };
  if (tag === "mark" && property.toLowerCase() === "background-color")
    return { tag, closing: false, color };
  return null;
}

/** The theme token name for a palette color; other hex values stay as written. */
export function noteColorName(color: string): NoteColorName | undefined {
  return (noteColors as Record<string, NoteColorName>)[color.toLowerCase()];
}
