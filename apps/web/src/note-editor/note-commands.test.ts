// @vitest-environment jsdom
import { EditorSelection } from "@codemirror/state";
import { afterEach, expect, it } from "vitest";
import { createNoteEditor, type NoteEditorInstance } from "./note-editor";
import type { NoteAction } from "./note-actions";
import { slashCommands } from "./note-toolbar-model";

const editors: NoteEditorInstance[] = [];
const hosts: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) void editor.destroy();
  for (const host of hosts.splice(0)) host.remove();
});

/** `|` marks the caret, `«` `»` a selection. */
function mount(text: string, onChange?: (value: string) => void, slash?: (open: boolean) => void) {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const doc = text.replace(/[|«»]/g, "");
  const editor = createNoteEditor(host, doc, onChange ?? (() => {}), {
    onSlash: (state) => slash?.(!!state),
  });
  editors.push(editor);
  const caret = text.indexOf("|");
  const from = text.indexOf("«");
  const selection =
    caret >= 0
      ? EditorSelection.cursor(caret)
      : EditorSelection.range(from, text.indexOf("»") - 1);
  // The user placed the caret: inserts go there, not to the end.
  editor.view.contentDOM.dispatchEvent(new FocusEvent("focus"));
  editor.view.dispatch({ selection });
  return editor;
}
const run = (text: string, action: NoteAction) => {
  const editor = mount(text);
  editor.exec(action);
  return editor.markdown();
};

it("toggles inline formats on the selection and unwraps an existing run", () => {
  expect(run("a «bold» b", { type: "inline", format: "bold" })).toBe("a **bold** b");
  expect(run("a **«bold»** b", { type: "inline", format: "bold" })).toBe("a bold b");
  expect(run("a « x » b", { type: "inline", format: "highlight" })).toBe("a  ==x==  b");
  expect(run("a |b", { type: "inline", format: "code" })).toBe("a ``b");
  expect(run("«删»", { type: "inline", format: "strike" })).toBe("~~删~~");
});

it("writes palette colors as whitelisted HTML and yellow as ==", () => {
  expect(run("«红»", { type: "color", kind: "text", color: "#e8746b" })).toBe(
    '<span style="color:#e8746b">红</span>',
  );
  expect(run("«黄»", { type: "color", kind: "highlight", color: "#e6b94c" })).toBe("==黄==");
  expect(run("==«绿»==", { type: "color", kind: "highlight", color: "#6cc58c" })).toBe(
    '<mark style="background-color:#6cc58c">绿</mark>',
  );
  expect(
    run('<span style="color:#e8746b">«x»</span>', {
      type: "color",
      kind: "text",
      color: null,
    }),
  ).toBe("x");
});

it("clears formatting and note tags around the selection", () => {
  expect(
    run('**a** <span style="color:#e8746b">«b»</span> ==c==', { type: "clear" }),
  ).toBe("**a** b ==c==");
  expect(run("«**a** ==b== <u>c</u>»", { type: "clear" })).toBe("a b c");
});

it("sets block types line by line", () => {
  expect(run("«a\nb»", { type: "block", format: "ordered" })).toBe("1. a\n2. b");
  expect(run("# |a", { type: "block", format: "task" })).toBe("- [ ] a");
  expect(run("> |a", { type: "block", format: "paragraph" })).toBe("a");
  expect(run("|a", { type: "block", format: "h2" })).toBe("## a");
  expect(run("«a»", { type: "block", format: "code" })).toBe("```\na\n```");
});

it("inserts links, tables, formulas and rules as their own blocks", () => {
  expect(run("see «docs»", { type: "link" })).toBe("see [docs]()");
  expect(run("«https://a.b»", { type: "link" })).toBe("[](https://a.b)");
  expect(run("text|", { type: "rule" })).toBe("text\n\n---\n");
  expect(run("a|\n\nb", { type: "rule" })).toBe("a\n\n---\n\nb");
  expect(run("a|\nb", { type: "rule" })).toBe("a\n\n---\n\nb");
  expect(run("|", { type: "math" })).toBe("$$\n\n$$\n");
});

it("continues lists on Enter and ends them on an empty item", () => {
  const editor = mount("- [ ] task|");
  const enter = () =>
    editor.view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  enter();
  expect(editor.markdown()).toBe("- [ ] task\n- [ ] ");
  enter();
  expect(editor.markdown()).toBe("- [ ] task\n");
});

it("opens the slash menu only for a typed / at a word start, never while composing", () => {
  const states: boolean[] = [];
  const editor = mount("text |", undefined, (open) => states.push(open));
  const type = (insert: string, userEvent = "input.type") => {
    const at = editor.view.state.selection.main.head;
    editor.view.dispatch({
      changes: { from: at, insert },
      selection: { anchor: at + insert.length },
      userEvent,
    });
  };
  type("/", "input.type.compose");
  expect(states).toEqual([]);
  editor.view.dispatch({
    changes: { from: 5, to: 6 },
    selection: { anchor: 5 },
  });
  type("/");
  expect(states).toEqual([true]);
  type("bg");
  expect(states).toEqual([true, true]);
  type(" ");
  expect(states).toEqual([true, true, false]);
  const url = mount("a/|", undefined, (open) => states.push(open));
  url.view.dispatch({
    changes: { from: 2, insert: "/" },
    selection: { anchor: 3 },
    userEvent: "input.type",
  });
  expect(states).toEqual([true, true, false]);
});

it("filters slash commands by label and pinyin initials", () => {
  const context = { canUpload: false };
  expect(slashCommands("bg", context).map((c) => c.id)).toEqual(["table"]);
  expect(slashCommands("公式", context).map((c) => c.id)).toEqual(["math"]);
  expect(slashCommands("", context).some((c) => c.id === "image")).toBe(false);
  expect(slashCommands("", { canUpload: true, canCite: true })[0]?.id).toBe("cite");
});

it("inserts images after a code or formula block, never inside it", () => {
  const image = (text: string) => {
    const editor = mount(text);
    expect(editor.insertionPoint().insert("![](a.png)")).toBe(true);
    return editor.markdown();
  };
  expect(image("前\n```\nco|de\n```\n后")).toBe(
    "前\n```\ncode\n```\n\n![](a.png)\n\n后",
  );
  expect(image("$$\nx|^2\n$$")).toBe("$$\nx^2\n$$\n\n![](a.png)");
  expect(image("文字 `co|de` 后")).toBe("文字 `code`![](a.png) 后");
  expect(image("普通|段落")).toBe("普通![](a.png)段落");
});

it("inserts a link at the last caret, or at the end before the user placed one", () => {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const fresh = createNoteEditor(host, "first\n\nsecond", () => {});
  editors.push(fresh);
  fresh.exec({ type: "link" });
  expect(fresh.markdown()).toBe("first\n\nsecond[]()");

  // Blurred after placing the caret: the link goes where the caret was.
  const editor = mount("first| line");
  editor.view.contentDOM.blur();
  editor.view.contentDOM.dispatchEvent(new FocusEvent("blur"));
  editor.exec({ type: "link" });
  expect(editor.markdown()).toBe("first[]() line");
});
