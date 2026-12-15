/**
 * Editing actions the toolbars send to the editor. Types only, so toolbars
 * load without the CodeMirror chunk.
 */
export type InlineFormat = "bold" | "italic" | "strike" | "code" | "highlight";

export type BlockFormat =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "bullet"
  | "ordered"
  | "task"
  | "quote"
  | "code";

export type NoteAction =
  | { type: "inline"; format: InlineFormat }
  | { type: "block"; format: BlockFormat }
  | { type: "color"; kind: "text" | "highlight"; color: string | null }
  | { type: "clear" }
  | { type: "link" }
  | { type: "tag"; tag: "u" | "sup" | "sub" }
  | { type: "table" }
  | { type: "math" }
  | { type: "rule" }
  /** Markdown as its own block at the caret. */
  | { type: "block-markdown"; markdown: string }
  /** Markdown inline at the caret, replacing the selection. */
  | { type: "text"; markdown: string };

/** A screen rectangle for floating UI. */
export interface NoteRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
