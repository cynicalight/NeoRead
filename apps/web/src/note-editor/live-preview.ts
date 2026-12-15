import { syntaxTree } from "@codemirror/language";
import {
  Facet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
  type SelectionRange,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { isNoteImagePath } from "@neoread/api";
import { t } from "../i18n";
import { acquireNoteImage, type NoteImageRequest } from "../note-images";
import {
  isNoteLineBreak,
  noteColorName,
  parseNoteTag,
  type NoteTag,
} from "./note-html";
import { renderNoteMath } from "./note-math";
import type { NeoReadLinkTarget } from "@neoread/core";
import { citationLink, type NoteCitationInfo } from "./note-citations";

type OpenTag = Extract<NoteTag, { closing: false }>;

/** Host callbacks the live preview needs; the latest value wins. */
export interface NoteEditorHost {
  openImage?: (request: NoteImageRequest) => void;
  /** Resolves the annotation a citation link points to, for its color. */
  citation?: (target: NeoReadLinkTarget) => NoteCitationInfo | undefined;
}
export const noteEditorHost = Facet.define<NoteEditorHost, NoteEditorHost>({
  combine: (values) => {
    const host: NoteEditorHost = {};
    for (const value of values) Object.assign(host, value);
    return host;
  },
});
/** Dispatched when citation lookups change, so chips recolor. */
export const refreshPreview = StateEffect.define();

const hidden = Decoration.replace({});
const strong = Decoration.mark({ class: "cm-note-strong" });
const emphasis = Decoration.mark({ class: "cm-note-em" });
const strike = Decoration.mark({ class: "cm-note-strike" });
const code = Decoration.mark({ class: "cm-note-code" });
const link = Decoration.mark({ class: "cm-note-link" });
const muted = Decoration.mark({ class: "cm-note-muted" });
const tagMarks = {
  u: Decoration.mark({ class: "cm-note-u" }),
  sup: Decoration.mark({ class: "cm-note-sup" }),
  sub: Decoration.mark({ class: "cm-note-sub" }),
};
const quoteLine = Decoration.line({ class: "cm-note-quote" });
const codeLine = Decoration.line({ class: "cm-note-codeblock" });
const headings = new Map(
  ["1", "2", "3", "4", "5", "6"].map((level) => [
    level,
    Decoration.line({ class: `cm-note-h cm-note-h${level}` }),
  ]),
);

function colorMark(kind: "text" | "highlight", color = "#e6b94c") {
  const name = noteColorName(color);
  const property = kind === "text" ? "color" : "background-color";
  return Decoration.mark({
    class: kind === "text" ? "cm-note-color" : "cm-note-highlight",
    // Palette colors follow the theme; other hex values show as written.
    // `color` comes from parseNoteTag, so it is always a validated hex.
    attributes: name
      ? { "data-note-color": name }
      : { style: `${property}:${color}` },
  });
}

/** Moves the caret into a rendered element so its source shows. */
function reveal(view: EditorView, dom: HTMLElement, offset: number) {
  const pos = view.posAtDOM(dom);
  view.dispatch({ selection: { anchor: pos + offset } });
  view.focus();
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const dom = document.createElement("span");
    dom.className = "cm-note-bullet";
    dom.textContent = "•";
    return dom;
  }
}
const bullet = Decoration.replace({ widget: new BulletWidget() });

class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: TaskWidget) {
    return other.checked === this.checked;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-note-task";
    box.checked = this.checked;
    box.setAttribute("aria-label", t("完成任务"));
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", (event) => {
      event.preventDefault();
      const pos = view.posAtDOM(box);
      const mark = view.state.sliceDoc(pos, pos + 3);
      if (!/^\[[ xX]\]$/.test(mark)) return;
      view.dispatch({
        changes: { from: pos + 1, to: pos + 2, insert: this.checked ? " " : "x" },
        userEvent: "input.toggle",
      });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

class RuleWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const dom = document.createElement("span");
    dom.className = "cm-note-rule";
    dom.setAttribute("role", "separator");
    return dom;
  }
}
const rule = Decoration.replace({ widget: new RuleWidget() });

/** `<br>` in older notes: a line break, as read-only rendering shows it. */
class BreakWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const dom = document.createElement("span");
    dom.className = "cm-note-break";
    dom.append(document.createElement("br"));
    return dom;
  }
}
const lineBreak = Decoration.replace({ widget: new BreakWidget() });

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly offset: number,
  ) {
    super();
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement(this.display ? "div" : "span");
    dom.className = this.display ? "cm-note-math display" : "cm-note-math";
    renderNoteMath(dom, this.tex, this.display);
    dom.title = t("点击编辑公式");
    dom.addEventListener("mousedown", (event) => {
      event.preventDefault();
      reveal(view, dom, this.offset);
    });
    return dom;
  }
  get estimatedHeight() {
    return this.display ? 48 : -1;
  }
  ignoreEvent() {
    return true;
  }
}

class ImageWidget extends WidgetType {
  release?: () => void;
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("span");
    dom.className = "note-image-node";
    const label = t("[图片：{{alt}}]", { alt: this.alt || t("未加载") });
    dom.textContent = label;
    dom.addEventListener("mousedown", (event) => event.preventDefault());
    if (!isNoteImagePath(this.src)) return dom;
    const image = acquireNoteImage(this.src);
    this.release = () => image.release();
    image.url.then(
      (url) => {
        const img = document.createElement("img");
        img.src = url;
        img.alt = this.alt;
        img.draggable = false;
        dom.replaceChildren(img);
      },
      () => {
        dom.textContent = t("[图片加载失败：{{alt}}]", {
          alt: this.alt || t("未加载"),
        });
      },
    );
    dom.addEventListener("dblclick", (event) => {
      const open = view.state.facet(noteEditorHost).openImage;
      if (!open) return;
      event.preventDefault();
      open({ path: this.src, alt: this.alt });
    });
    const openImage = view.state.facet(noteEditorHost).openImage;
    if (openImage) dom.title = t("双击查看大图");
    return dom;
  }
  destroy() {
    this.release?.();
  }
  ignoreEvent() {
    return true;
  }
}

class TableWidget extends WidgetType {
  constructor(
    readonly rows: string[][],
    readonly source: string,
  ) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-note-table";
    const table = document.createElement("table");
    this.rows.forEach((cells, index) => {
      const row = document.createElement("tr");
      for (const cell of cells) {
        const element = document.createElement(index ? "td" : "th");
        element.textContent = cell;
        row.append(element);
      }
      table.append(row);
    });
    wrap.append(table);
    wrap.addEventListener("mousedown", (event) => {
      event.preventDefault();
      reveal(view, wrap, 0);
    });
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/** Plain cell text: inline markup and link targets are left out. */
const cellText = (raw: string) =>
  raw
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|==|`)(.+?)\1/g, "$2")
    .replace(/<[^>]+>/g, "")
    .replace(/\\([\\|*_`~=[\]()#<>])/g, "$1")
    .trim();

class CitationIcon extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const icon = document.createElement("span");
    icon.className = "cm-note-cite-icon";
    icon.setAttribute("aria-hidden", "true");
    return icon;
  }
}
const citationIcon = Decoration.widget({ widget: new CitationIcon(), side: 1 });

/** Block nodes whose inline content may hold notes' HTML. */
const inlineBlock = /^(Paragraph|ATXHeading[1-6]|SetextHeading[12]|TableCell)$/;

/**
 * Builds the inline live-preview decorations for `from`–`to`. Markup touched
 * by a selection range stays visible so it can be edited; elsewhere it is
 * hidden and the content is styled. The document text itself never changes.
 */
export function livePreviewDecorations(
  state: EditorState,
  from: number,
  to: number,
  focused: boolean,
): DecorationSet {
  const ranges = focused ? state.selection.ranges : [];
  const touches = (start: number, end: number) =>
    ranges.some(
      (range: SelectionRange) => range.from <= end && range.to >= start,
    );
  const lineTouched = (start: number, end: number) => {
    const first = state.doc.lineAt(start).from;
    const last = state.doc.lineAt(end).to;
    return touches(first, last);
  };
  const host = state.facet(noteEditorHost);
  const out: Range<Decoration>[] = [];
  const hide = (start: number, end: number) => {
    if (end > start) out.push(hidden.range(start, end));
  };
  const hideMarks = (node: SyntaxNode, mark: string) => {
    for (let child = node.firstChild; child; child = child.nextSibling)
      if (child.name === mark) hide(child.from, child.to);
  };
  const eachLine = (start: number, end: number, line: Decoration) => {
    for (let pos = start; pos <= end; ) {
      const current = state.doc.lineAt(pos);
      out.push(line.range(current.from));
      pos = current.to + 1;
    }
  };
  syntaxTree(state).iterate({
    from,
    to,
    enter(ref) {
      const { name, from: start, to: end } = ref;
      const heading = headings.get(/^ATXHeading([1-6])$/.exec(name)?.[1] ?? "");
      if (heading) {
        out.push(heading.range(state.doc.lineAt(start).from));
        if (!lineTouched(start, end)) {
          for (
            let child = ref.node.firstChild;
            child;
            child = child.nextSibling
          )
            if (child.name === "HeaderMark") {
              // The space between the marker and the title goes with it.
              const text = state.doc.sliceString(child.to, child.to + 1);
              if (child.from === start)
                hide(child.from, child.to + (text === " " ? 1 : 0));
              else {
                const before = state.doc.sliceString(
                  child.from - 1,
                  child.from,
                );
                hide(child.from - (before === " " ? 1 : 0), child.to);
              }
            }
        }
      }
      if (inlineBlock.test(name)) inlineTags(ref.node);
      switch (name) {
        case "StrongEmphasis":
        case "Emphasis":
        case "Strikethrough":
        case "InlineCode":
        case "Highlight": {
          const decoration =
            name === "StrongEmphasis"
              ? strong
              : name === "Emphasis"
                ? emphasis
                : name === "Strikethrough"
                  ? strike
                  : name === "InlineCode"
                    ? code
                    : colorMark("highlight");
          out.push(decoration.range(start, end));
          if (!touches(start, end))
            hideMarks(
              ref.node,
              name === "InlineCode"
                ? "CodeMark"
                : name === "Highlight"
                  ? "HighlightMark"
                  : name === "Strikethrough"
                    ? "StrikethroughMark"
                    : "EmphasisMark",
            );
          // Code content is literal: no nested decorations.
          if (name === "InlineCode") return false;
          break;
        }
        case "Escape":
          if (!touches(start, end)) hide(start, start + 1);
          break;
        case "Link": {
          const node = ref.node;
          const [open, close, paren] = node.getChildren("LinkMark");
          const url = node.getChild("URL");
          // Inline links only: `[text](url)`. References stay literal.
          if (!url || !open || !close || !paren) break;
          const target = state.doc.sliceString(url.from, url.to);
          const citation = citationLink(target);
          if (close.from > open.to) {
            if (citation) {
              const info = host.citation?.(citation);
              out.push(
                Decoration.mark({
                  class: "cm-note-cite",
                  // The icon widget at the start sits inside the chip.
                  inclusiveStart: true,
                  attributes: {
                    "data-note-cite": target,
                    ...(info?.color &&
                      /^#[0-9a-f]{6}$/i.test(info.color) && {
                        style: `--cite-color: ${info.color}`,
                      }),
                    ...(info?.missing && { "data-cite-missing": "" }),
                  },
                }).range(open.to, close.from),
              );
            } else out.push(link.range(open.to, close.from));
          }
          if (!touches(start, end)) {
            hide(open.from, open.to);
            hide(close.from, end);
            if (citation && close.from > open.to) {
              out.push(citationIcon.range(open.to));
              // `([label](…))`: the chip replaces the parentheses too.
              if (
                state.doc.sliceString(start - 1, start) === "(" &&
                state.doc.sliceString(end, end + 1) === ")" &&
                !touches(start - 1, end + 1)
              ) {
                hide(start - 1, start);
                hide(end, end + 1);
              }
            }
          }
          break;
        }
        case "Image": {
          const node = ref.node;
          const url = node.getChild("URL");
          const [open, close] = node.getChildren("LinkMark");
          if (!url || !open || !close || touches(start, end)) break;
          const alt = state.doc.sliceString(open.to, close.from);
          out.push(
            Decoration.replace({
              widget: new ImageWidget(
                state.doc.sliceString(url.from, url.to),
                alt,
              ),
            }).range(start, end),
          );
          return false;
        }
        case "InlineMath": {
          if (touches(start, end)) {
            out.push(code.range(start, end));
            return false;
          }
          const text = state.doc.sliceString(start, end);
          const size = text.startsWith("$$") ? 2 : 1;
          out.push(
            Decoration.replace({
              widget: new MathWidget(
                text.slice(size, text.length - size),
                false,
                size,
              ),
            }).range(start, end),
          );
          return false;
        }
        case "Blockquote": {
          // A quote that cites an annotation is a citation card edged in
          // the annotation's color.
          const cited = /\]\((neoread:[^)\s]+)\)/.exec(
            state.doc.sliceString(start, end),
          );
          const citation = cited?.[1] ? citationLink(cited[1]) : null;
          if (!citation) {
            eachLine(start, end, quoteLine);
            break;
          }
          const color = host.citation?.(citation)?.color;
          eachLine(
            start,
            end,
            Decoration.line({
              class: "cm-note-quote cm-note-citation",
              attributes:
                color && /^#[0-9a-f]{6}$/i.test(color)
                  ? { style: `--cite-color: ${color}` }
                  : {},
            }),
          );
          break;
        }
        case "QuoteMark":
          if (!lineTouched(start, end)) {
            const space = state.doc.sliceString(end, end + 1) === " " ? 1 : 0;
            hide(start, end + space);
          }
          break;
        case "BlockMath":
          eachLine(start, end, codeLine);
          return false;
        case "FencedCode":
          eachLine(start, end, codeLine);
          for (const child of ["CodeMark", "CodeInfo"])
            for (const mark of ref.node.getChildren(child))
              out.push(muted.range(mark.from, mark.to));
          return false;
        case "ListMark": {
          const parent = ref.node.parent?.parent;
          const task = ref.node.nextSibling?.name === "Task";
          if (parent?.name === "BulletList" && !touches(start, end + 1))
            out.push((task ? hidden : bullet).range(start, task ? end + 1 : end));
          else out.push(muted.range(start, end));
          break;
        }
        case "TaskMarker": {
          if (touches(start, end)) break;
          const checked = /x/i.test(state.doc.sliceString(start, end));
          out.push(
            Decoration.replace({ widget: new TaskWidget(checked) }).range(
              start,
              end,
            ),
          );
          break;
        }
        case "HorizontalRule":
          if (!lineTouched(start, end)) out.push(rule.range(start, end));
          break;
        case "HTMLTag":
          if (
            isNoteLineBreak(state.doc.sliceString(start, end)) &&
            !touches(start, end)
          )
            out.push(lineBreak.range(start, end));
          // Literal tags read as source; paired whitelisted ones were hidden.
          else out.push(muted.range(start, end));
          break;
      }
    },
  });

  function inlineTags(block: SyntaxNode) {
    const open: { node: SyntaxNode; tag: OpenTag }[] = [];
    const cursor = block.cursor();
    const blockEnd = block.to;
    // Every inline HTML tag inside this block, in document order. Tags pair
    // within the block; an unpaired tag stays literal text.
    while (cursor.next() && cursor.from < blockEnd) {
      if (cursor.name !== "HTMLTag") continue;
      const tag = parseNoteTag(state.doc.sliceString(cursor.from, cursor.to));
      if (!tag) continue;
      if (!tag.closing) {
        open.push({ node: cursor.node, tag });
        continue;
      }
      let index = open.length - 1;
      while (index >= 0 && open[index]?.tag.tag !== tag.tag) index--;
      const opening = open[index];
      if (!opening) continue;
      open.length = index;
      const start = opening.node.to;
      const end = cursor.from;
      const kind = opening.tag;
      if (end > start)
        out.push(
          (kind.tag === "span"
            ? colorMark("text", kind.color)
            : kind.tag === "mark"
              ? colorMark("highlight", kind.color)
              : tagMarks[kind.tag]
          ).range(start, end),
        );
      if (!touches(opening.node.from, cursor.to)) {
        hide(opening.node.from, opening.node.to);
        hide(cursor.from, cursor.to);
      }
    }
  }

  return Decoration.set(out, true);
}

/**
 * Block widgets (tables and `$$` formulas) span line breaks, which only a
 * state field may decorate. They show as source while a selection touches.
 */
function blockDecorations(state: EditorState, focused: boolean) {
  const ranges = focused ? state.selection.ranges : [];
  const touches = (start: number, end: number) =>
    ranges.some((range) => range.from <= end && range.to >= start);
  const out: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter(ref) {
      const { name, from, to } = ref;
      if (name === "Table") {
        if (!touches(from, to)) {
          const rows: string[][] = [];
          for (const row of ref.node.getChildren("TableHeader").concat(
            ref.node.getChildren("TableRow"),
          ))
            rows.push(
              row
                .getChildren("TableCell")
                .map((cell) => cellText(state.sliceDoc(cell.from, cell.to))),
            );
          out.push(
            Decoration.replace({
              widget: new TableWidget(rows, state.sliceDoc(from, to)),
              block: true,
            }).range(from, to),
          );
        }
        return false;
      }
      if (name === "BlockMath") {
        const [open, close] = ref.node.getChildren("MathMark");
        if (open && close && !touches(from, to)) {
          const tex = state.sliceDoc(open.to, close.from);
          out.push(
            Decoration.replace({
              widget: new MathWidget(tex.trim(), true, 3),
              block: true,
            }).range(from, to),
          );
        }
        return false;
      }
      // Block widgets must cover whole lines: only top-level blocks qualify.
      return name === "Document";
    },
  });
  return Decoration.set(out, true);
}

const setFocus = StateEffect.define<boolean>();
const blockField = StateField.define<{ focused: boolean; set: DecorationSet }>({
  create: (state) => ({ focused: false, set: blockDecorations(state, false) }),
  update(value, tr) {
    let focused = value.focused;
    for (const effect of tr.effects) if (effect.is(setFocus)) focused = effect.value;
    if (
      focused === value.focused &&
      !tr.docChanged &&
      !tr.selection &&
      syntaxTree(tr.startState) === syntaxTree(tr.state)
    )
      return value;
    return { focused, set: blockDecorations(tr.state, focused) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.set),
});

/** Counters for the development page and IME checks. */
export interface LivePreviewProbe {
  builds: number;
  buildsWhileComposing: number;
  lastBuildMs: number;
  frozenUpdates: number;
}

export function livePreview(probe?: LivePreviewProbe): Extension {
  return [
    blockField,
    EditorView.focusChangeEffect.of((_state, focusing) => setFocus.of(focusing)),
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        stale = false;
        constructor(readonly view: EditorView) {
          this.decorations = this.build();
        }
        build() {
          const started = performance.now();
          const { from, to } = this.view.viewport;
          const set = livePreviewDecorations(
            this.view.state,
            from,
            to,
            this.view.hasFocus,
          );
          if (probe) {
            probe.builds++;
            if (this.view.composing) probe.buildsWhileComposing++;
            probe.lastBuildMs = performance.now() - started;
          }
          return set;
        }
        update(update: ViewUpdate) {
          // Rebuilding while an IME composes would hide or reveal markup next
          // to the composition and break pinyin input. Keep every decoration
          // where it is (mapped through the typed text) until it ends.
          if (update.view.composing) {
            this.decorations = this.decorations.map(update.changes);
            this.stale = true;
            if (probe) probe.frozenUpdates++;
            return;
          }
          if (
            this.stale ||
            update.docChanged ||
            update.viewportChanged ||
            update.selectionSet ||
            update.focusChanged ||
            syntaxTree(update.startState) !== syntaxTree(update.state) ||
            update.transactions.some((tr) =>
              tr.effects.some((effect) => effect.is(refreshPreview)),
            )
          ) {
            this.stale = false;
            this.decorations = this.build();
          }
        }
      },
      { decorations: (plugin) => plugin.decorations },
    ),
    EditorView.domEventHandlers({
      compositionend(_event, view) {
        // `composing` clears after the event; rebuild once it has.
        setTimeout(() => {
          if (!view.composing && view.dom.isConnected)
            view.dispatch({ effects: refreshPreview.of(null) });
        });
      },
    }),
  ];
}
