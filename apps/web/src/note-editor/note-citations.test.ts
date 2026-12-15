// @vitest-environment jsdom
import { EditorSelection, EditorState } from "@codemirror/state";
import type { Annotation, DocumentNavigation, TOCItem } from "@neoread/core";
import { neoreadLink, parseNeoReadLink } from "@neoread/core";
import { afterEach, expect, it, vi } from "vitest";
import { paper } from "../papers/fixtures";
import { emptyNavigation } from "../navigation-model";
import {
  annotationCitation,
  paperNoteCitations,
} from "../paper-note-citations";
import { livePreviewDecorations, noteEditorHost } from "./live-preview";
import {
  citationBlock,
  citationHref,
  citationLabel,
  escapeCitationText,
} from "./note-citation-format";
import { createNoteEditor, type NoteEditorInstance } from "./note-editor";
import { noteMarkdown } from "./note-markdown";

const doc = "0123456789abcdef0123456789abcdef";
const ann = "fedcba9876543210fedcba9876543210";
const pdfMark = (patch: Partial<Annotation> = {}): Annotation => ({
  id: ann,
  documentId: doc,
  kind: "highlight",
  location: { type: "pdf", page: 3 },
  quote: "Attention is all you need",
  note: "",
  color: "#e6b94c",
  createdAt: "2026-10-01",
  ...patch,
});
const paperDoc = paper({
  id: doc,
  author: "Ashish Vaswani, Noam Shazeer",
  metadata: { date: "2017-06-12" },
});

it("labels PDF citations with author, year and page", () => {
  expect(citationLabel(paperDoc, pdfMark(), "第 3 页")).toBe(
    "Vaswani 等, 2017, p. 3",
  );
  const single = paper({
    author: "",
    metadata: { creators: [{ family: "Meadows", given: "Donella" }], date: "2008" },
  });
  expect(citationLabel(single, pdfMark(), "")).toBe("Meadows, 2008, p. 3");
  const inverted = paper({
    metadata: { creators: [{ name: "Vaswani, Ashish" }, { name: "Shazeer, Noam" }], date: "2017" },
  });
  expect(citationLabel(inverted, pdfMark(), "")).toBe("Vaswani 等, 2017, p. 3");
  const han = paper({ author: "王小明", metadata: {} });
  expect(citationLabel(han, pdfMark(), "")).toBe("王小明, p. 3");
});

it("labels EPUB citations with the chapter, never a page", () => {
  const epub = pdfMark({
    location: { type: "epub", href: "ch03.xhtml", blockId: "b1", start: 0, end: 5 },
  });
  const book = paper({ type: "epub", title: "Thinking in Systems", author: "", metadata: {} });
  expect(citationLabel(book, epub, "第三章 反馈回路")).toBe(
    "Thinking in Systems, 第三章 反馈回路",
  );
  expect(citationHref(doc, epub)).toBe(neoreadLink({ id: doc, annotation: ann }));
});

it("keeps the id and annotation prefix so the digest dedupe still matches", () => {
  const href = citationHref(doc, pdfMark());
  expect(href.startsWith(neoreadLink({ id: doc, annotation: ann }))).toBe(true);
  expect(parseNeoReadLink(href)).toEqual({ id: doc, annotation: ann, page: 3 });
});

it("escapes Markdown in quotes and labels so they stay literal", () => {
  expect(escapeCitationText("a *b* [c] <span> ==d== $x$ \\ `e`\n f")).toBe(
    "a \\*b\\* \\[c\\] \\<span> \\=\\=d\\=\\= \\$x\\$ \\\\ \\`e\\` f",
  );
  expect(citationBlock("“x”\n", "A, 2020, p. 1", "neoread://open?id=a")).toBe(
    "> ““x”” ([A, 2020, p. 1](neoread://open?id=a))",
  );
});

it("cites annotations in reading order and reports deleted ones", () => {
  const second = pdfMark({
    id: "1".repeat(32),
    location: { type: "pdf", page: 1 },
    quote: "first",
  });
  const bookmark = pdfMark({ id: "2".repeat(32), kind: "bookmark" });
  const source = paperNoteCitations(
    paperDoc,
    [pdfMark(), second, bookmark],
    [],
    emptyNavigation(),
    true,
  );
  expect(source.items.map((item) => item.quote)).toEqual([
    "first",
    "Attention is all you need",
  ]);
  expect(source.markdown(ann, false)).toBe(
    `> “Attention is all you need” ([Vaswani 等, 2017, p. 3](neoread://open?id=${doc}&annotation=${ann}&page=3))`,
  );
  expect(source.markdown(ann, true)).toBe(
    `([Vaswani 等, 2017, p. 3](neoread://open?id=${doc}&annotation=${ann}&page=3))`,
  );
  expect(source.lookup(ann, doc)).toMatchObject({ color: "#e6b94c" });
  expect(source.lookup("9".repeat(32), doc)).toEqual({ missing: true });
  // Before annotations load, an unknown one is not reported as deleted.
  const loading = paperNoteCitations(paperDoc, [], [], emptyNavigation(), false);
  expect(loading.lookup(ann, doc)).toEqual({});
});

it("names the EPUB chapter from the outline", () => {
  const outline: TOCItem[] = [
    {
      id: "c3",
      label: "第三章",
      location: { type: "epub", href: "ch03.xhtml" },
      children: [],
    } as unknown as TOCItem,
  ];
  const navigation: DocumentNavigation = emptyNavigation();
  const epub = pdfMark({
    quote: "loop",
    location: { type: "epub", href: "ch03.xhtml#p2", blockId: "b", start: 0, end: 4 },
  });
  const book = paper({ id: doc, type: "epub", author: "Donella Meadows", metadata: { date: "2008" } });
  expect(annotationCitation(book, epub, "第三章")).toBe(
    `> “loop” ([Meadows, 2008, 第三章](neoread://open?id=${doc}&annotation=${ann}))`,
  );
  const source = paperNoteCitations(book, [epub], outline, navigation, true);
  expect(source.items[0]?.place).toBe("第三章");
});

function citationDecorations(text: string, cursor?: number) {
  let state = EditorState.create({
    doc: text,
    extensions: [
      noteMarkdown,
      noteEditorHost.of({ citation: () => ({ color: "#5b9fe8" }) }),
    ],
  });
  if (cursor !== undefined)
    state = state.update({ selection: EditorSelection.cursor(cursor) }).state;
  const out: { from: number; to: number; spec: Record<string, unknown> }[] = [];
  livePreviewDecorations(state, 0, text.length, cursor !== undefined).between(
    0,
    text.length,
    (from, to, value) => {
      out.push({ from, to, spec: value.spec as Record<string, unknown> });
    },
  );
  return out;
}

it("renders citation links as colored chips inside a citation card", () => {
  const link = `neoread://open?id=${doc}&annotation=${ann}&page=3`;
  const text = `> “quote” ([A, 2020, p. 3](${link}))`;
  const out = citationDecorations(text);
  const card = out.find((d) => String(d.spec.class).includes("cm-note-citation"));
  expect(card?.spec.attributes).toEqual({ style: "--cite-color: #5b9fe8" });
  const chip = out.find((d) => d.spec.class === "cm-note-cite");
  expect(text.slice(chip?.from, chip?.to)).toBe("A, 2020, p. 3");
  expect(chip?.spec.attributes).toMatchObject({
    "data-note-cite": link,
    style: "--cite-color: #5b9fe8",
  });
  // The parentheses around the chip hide with the link markup.
  const hidden = out
    .filter((d) => !d.spec.class && !d.spec.attributes && !d.spec.widget && d.to > d.from)
    .map((d) => text.slice(d.from, d.to));
  expect(hidden).toContain("(");
  expect(hidden).toContain(")");
  // With the caret inside, the source shows again.
  const editing = citationDecorations(text, text.indexOf("A,"));
  expect(
    editing.some((d) => d.to > d.from && text.slice(d.from, d.to) === "("),
  ).toBe(false);
});

it("leaves unsafe colors out of the chip style", () => {
  const state = EditorState.create({
    doc: `([x](neoread://open?id=${doc}&annotation=${ann}))`,
    extensions: [
      noteMarkdown,
      noteEditorHost.of({
        citation: () => ({ color: "red; background: url(x)" }),
      }),
    ],
  });
  const specs: Record<string, unknown>[] = [];
  livePreviewDecorations(state, 0, state.doc.length, false).between(
    0,
    state.doc.length,
    (_from, _to, value) => {
      specs.push(value.spec as Record<string, unknown>);
    },
  );
  const chip = specs.find((spec) => spec.class === "cm-note-cite");
  expect(chip?.attributes).not.toHaveProperty("style");
});

const editors: NoteEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) void editor.destroy();
  document.body.replaceChildren();
});

function mountEditor(text: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const onChange = vi.fn();
  const editor = createNoteEditor(host, text, onChange);
  editors.push(editor);
  return { editor, onChange };
}

it("puts outside insertions at the end until the user places the caret", () => {
  const { editor, onChange } = mountEditor("first\n\nsecond");
  editor.insertExternal("> cited");
  expect(editor.markdown()).toBe("first\n\nsecond\n\n> cited\n");
  expect(onChange).toHaveBeenLastCalledWith("first\n\nsecond\n\n> cited\n");
  // Focus stays where it was.
  expect(editor.view.hasFocus).toBe(false);

  const other = mountEditor("first\n\nsecond").editor;
  other.view.contentDOM.dispatchEvent(new FocusEvent("focus"));
  other.view.dispatch({ selection: EditorSelection.cursor(5) });
  other.insertExternal("> cited");
  expect(other.markdown()).toBe("first\n\n> cited\n\nsecond");
});

it("inserts reader and picker citations at the caret, splitting the line", () => {
  const at = (text: string, insert: (editor: NoteEditorInstance) => void) => {
    const { editor } = mountEditor(text.replace("|", ""));
    editor.view.contentDOM.dispatchEvent(new FocusEvent("focus"));
    editor.view.dispatch({ selection: EditorSelection.cursor(text.indexOf("|")) });
    insert(editor);
    return editor.markdown();
  };
  const reader = (editor: NoteEditorInstance) => editor.insertExternal("> cited");
  const picker = (editor: NoteEditorInstance) =>
    editor.exec({ type: "block-markdown", markdown: "> cited" });
  for (const insert of [reader, picker]) {
    expect(at("before | after", insert)).toBe("before\n\n> cited\n\nafter");
    expect(at("a\n|line", insert)).toBe("a\n\n> cited\n\nline");
    expect(at("|line", insert)).toBe("> cited\n\nline");
    expect(at("line|", insert)).toBe("line\n\n> cited\n");
  }
});
