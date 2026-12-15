import { Language, defineLanguageFacet } from "@codemirror/language";
import {
  GFM,
  parser,
  type BlockContext,
  type Line,
  type MarkdownConfig,
} from "@lezer/markdown";

const highlightDelimiter = { resolve: "Highlight", mark: "HighlightMark" };
const equals = 61;
const dollar = 36;
const backslash = 92;

/** `==text==`, as Obsidian and Typora write the default highlight. */
const Highlight: MarkdownConfig = {
  defineNodes: [{ name: "Highlight" }, { name: "HighlightMark" }],
  parseInline: [
    {
      name: "Highlight",
      parse(cx, next, pos) {
        if (
          next !== equals ||
          cx.char(pos + 1) !== equals ||
          cx.char(pos + 2) === equals
        )
          return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        const spaceBefore = /^\s?$/.test(before);
        const spaceAfter = /^\s?$/.test(after);
        return cx.addDelimiter(
          highlightDelimiter,
          pos,
          pos + 2,
          !spaceAfter,
          !spaceBefore,
        );
      },
      after: "Emphasis",
    },
  ],
};

/**
 * `$…$` and `$$…$$` inline, and `$$` fenced blocks, as remark-math reads
 * them: an inline formula closes at the next run of the same length.
 */
const Math: MarkdownConfig = {
  defineNodes: [
    { name: "InlineMath" },
    { name: "MathMark" },
    { name: "BlockMath", block: true },
  ],
  parseInline: [
    {
      name: "InlineMath",
      parse(cx, next, pos) {
        if (next !== dollar || cx.char(pos - 1) === dollar) return -1;
        let size = 1;
        while (cx.char(pos + size) === dollar) size++;
        if (size > 2) return -1;
        for (let at = pos + size; at < cx.end; at++) {
          const char = cx.char(at);
          if (char === backslash) {
            at++;
            continue;
          }
          if (char !== dollar) continue;
          let run = 1;
          while (cx.char(at + run) === dollar) run++;
          if (run === size && at > pos + size)
            return cx.addElement(
              cx.elt("InlineMath", pos, at + size, [
                cx.elt("MathMark", pos, pos + size),
                cx.elt("MathMark", at, at + size),
              ]),
            );
          at += run - 1;
        }
        return -1;
      },
      before: "Escape",
    },
  ],
  parseBlock: [
    {
      name: "BlockMath",
      parse(cx: BlockContext, line: Line) {
        if (!/^\$\$\s*$/.test(line.text.slice(line.pos))) return false;
        const start = cx.lineStart + line.pos;
        const marks = [cx.elt("MathMark", start, start + 2)];
        let end = cx.lineStart + line.text.length;
        while (cx.nextLine()) {
          end = cx.lineStart + line.text.length;
          const close = /^\s*\$\$\s*$/.exec(line.text);
          if (close) {
            const at = cx.lineStart + line.text.indexOf("$$");
            marks.push(cx.elt("MathMark", at, at + 2));
            cx.nextLine();
            break;
          }
        }
        cx.addElement(cx.elt("BlockMath", start, end, marks));
        return true;
      },
      before: "FencedCode",
    },
  ],
};

/**
 * Only the parser is used; `@codemirror/lang-markdown` would pull in the
 * HTML, CSS and JavaScript languages for code blocks.
 */
const noteParser = parser.configure([GFM, Highlight, Math]);

export const noteMarkdown = new Language(
  defineLanguageFacet(),
  noteParser,
  [],
  "note-markdown",
);
