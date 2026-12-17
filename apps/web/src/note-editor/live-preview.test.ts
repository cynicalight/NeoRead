// @vitest-environment jsdom
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { Decoration } from "@codemirror/view";
import { afterEach, expect, it } from "vitest";
import { livePreviewDecorations } from "./live-preview";
import { createNoteEditor, textChange } from "./note-editor";
import { noteMarkdown } from "./note-markdown";
import { largeNote, sampleNote } from "./note-samples";

function decorations(doc: string, cursor?: number) {
  let state = EditorState.create({ doc, extensions: [noteMarkdown] });
  if (cursor !== undefined)
    state = state.update({
      selection: EditorSelection.cursor(cursor),
    }).state;
  const set = livePreviewDecorations(
    state,
    0,
    doc.length,
    cursor !== undefined,
  );
  const hidden: string[] = [];
  const marks: { from: number; text: string; spec: Decoration["spec"] }[] = [];
  const lines: string[] = [];
  set.between(0, doc.length, (from, to, value) => {
    const spec: Decoration["spec"] = value.spec;
    if (spec.class && from === to) lines.push(String(spec.class));
    else if (spec.class === "cm-note-muted") return;
    else if (spec.class || spec.attributes)
      marks.push({ from, text: doc.slice(from, to), spec });
    else hidden.push(doc.slice(from, to));
  });
  // Nested marks may come back in any order; compare them by position.
  marks.sort((a, b) => a.from - b.from);
  return { hidden, marks, lines };
}

it("hides bold, heading and link markup away from the cursor", () => {
  const { hidden, marks, lines } = decorations(
    "# 标题\n\n正文 **粗体** 与 [链接](https://example.com)\n",
  );
  expect(hidden).toEqual(["# ", "**", "**", "[", "](https://example.com)"]);
  expect(lines).toEqual(["cm-note-h cm-note-h1"]);
  expect(marks.map((mark) => [mark.text, mark.spec.class])).toEqual([
    ["**粗体**", "cm-note-strong"],
    ["链接", "cm-note-link"],
  ]);
});

it("reveals only the markup the cursor touches", () => {
  const doc = "# 标题\n\n**粗体** 与 **另一个**\n";
  // Cursor inside the first bold run.
  const { hidden } = decorations(doc, doc.indexOf("粗"));
  expect(hidden).toEqual(["# ", "**", "**"]);
  // Cursor on the heading line.
  expect(decorations(doc, 1).hidden).toEqual(["**", "**", "**", "**"]);
});

it("colors whitelisted span and mark pairs and the == highlight", () => {
  const doc =
    '<span style="color:#E8746B">红</span> <mark style="background-color:#123456">自定</mark> ==黄== <mark>默</mark>\n';
  const { hidden, marks } = decorations(doc);
  expect(hidden).toEqual([
    '<span style="color:#E8746B">',
    "</span>",
    '<mark style="background-color:#123456">',
    "</mark>",
    "==",
    "==",
    "<mark>",
    "</mark>",
  ]);
  expect(marks.map((mark) => [mark.text, mark.spec.attributes])).toEqual([
    ["红", { "data-note-color": "red" }],
    ["自定", { style: "background-color:#123456" }],
    ["==黄==", { "data-note-color": "yellow" }],
    ["默", { "data-note-color": "yellow" }],
  ]);
});

it("renders legacy <br> as a line break until the cursor touches it", () => {
  const doc = "第一行<br>第二行<br />第三行 `<br>`";
  const breaks = (cursor?: number) => {
    let state = EditorState.create({ doc, extensions: [noteMarkdown] });
    if (cursor !== undefined)
      state = state.update({ selection: EditorSelection.cursor(cursor) }).state;
    const out: string[] = [];
    livePreviewDecorations(state, 0, doc.length, cursor !== undefined).between(
      0,
      doc.length,
      (from, to, value) => {
        const widget = (value.spec as { widget?: { toDOM: () => HTMLElement } })
          .widget;
        if (widget?.toDOM().querySelector("br")) out.push(doc.slice(from, to));
      },
    );
    return out;
  };
  // Inline code keeps its `<br>` literal, as read-only rendering does.
  expect(breaks()).toEqual(["<br>", "<br />"]);
  expect(breaks(doc.indexOf("<br />") + 2)).toEqual(["<br>"]);
});

it("leaves unsafe, unpaired and cross-paragraph HTML literal", () => {
  const doc = [
    '<span onclick="x">a</span>',
    '<span style="color:red">b</span>',
    '<span style="color:#fff;background:url(javascript:alert(1))">c</span>',
    '<mark style="background-color:expression(alert(1))">d</mark>',
    '<span style="color:#fff">e',
    "",
    "f</span>",
    "<script>g</script> <svg>h</svg> <img onerror=x>",
  ].join("\n");
  const { hidden, marks } = decorations(doc);
  expect(hidden).toEqual([]);
  expect(marks).toEqual([]);
});

it("parses == only as a two-character delimiter", () => {
  const state = EditorState.create({
    doc: "a ==b== c === d",
    extensions: [noteMarkdown],
  });
  const names: string[] = [];
  syntaxTree(state).iterate({ enter: (node) => void names.push(node.name) });
  expect(names.filter((name) => name === "Highlight")).toHaveLength(1);
});

it("computes the smallest replacement", () => {
  expect(textChange("abc", "abc")).toBeNull();
  expect(textChange("abcdef", "abXYef")).toEqual({
    from: 2,
    to: 4,
    insert: "XY",
  });
  expect(textChange("aaa", "aaaa")).toEqual({ from: 3, to: 3, insert: "a" });
});

const hosts: HTMLElement[] = [];
const editors: { destroy: () => Promise<void> }[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) void editor.destroy();
  for (const host of hosts.splice(0)) host.remove();
});

it("loads notes byte for byte and reports only user edits", () => {
  const changes: string[] = [];
  const body = `${sampleNote}\\* 转义 <br /> 和 &nbsp;\n\n`;
  const editor = mount(body, (next) => changes.push(next));
  expect(editor.view.state.sliceDoc()).toBe(body);
  editor.setMarkdown(`${sampleNote}外部修改`);
  expect(changes).toEqual([]);
  editor.view.dispatch({
    changes: { from: 0, insert: "新" },
    userEvent: "input.type",
  });
  expect(changes).toEqual([`新${sampleNote}外部修改`]);
});

it("keeps CRLF notes in CRLF", () => {
  const changes: string[] = [];
  const editor = mount("# 标题\r\n\r\n正文\r\n", (next) => changes.push(next));
  editor.view.dispatch({
    changes: { from: editor.view.state.doc.length, insert: "尾" },
  });
  expect(changes).toEqual(["# 标题\r\n\r\n正文\r\n尾"]);
});

function mount(body: string, onChange: (next: string) => void) {
  const host = document.createElement("div");
  hosts.push(host);
  document.body.append(host);
  const editor = createNoteEditor(host, body, onChange);
  editors.push(editor);
  return editor;
}

it("builds a 100k-character note", () => {
  expect(largeNote().length).toBeGreaterThanOrEqual(100_000);
});
