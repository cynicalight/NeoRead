// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import { tabCloseWarning } from "./document-tab-guards";
import type { Annotation } from "@neoread/core";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { PaperNote } from "./PaperNote";
import { paper } from "./papers/fixtures";
import { insertIntoPaperNote, insertPaperNoteTemplate } from "./paper-note-insert";
import { copyText } from "./chat/clipboard";
import { openNoteLink } from "./note-editor/note-links";
import {
  getPaperNote,
  flushPaperNote,
  flushPaperNotes,
  importWithPaperNotes,
} from "./paper-note-state";
vi.mock("@neoread/api", () => ({
  api: {
    noteTemplates: vi.fn(async () => ({
      templates: [
        { name: "研读", body: "## 摘要  \n" },
        { name: "记录", body: "{{literal}}" },
      ],
      defaultName: "研读",
    })),
    documentNote: vi.fn(async () => ({ body: "original", updatedAt: "v1" })),
    saveDocumentNote: vi.fn(async (_id: string, body: string) => ({
      body,
      updatedAt: "",
    })),
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("./chat/clipboard", () => ({ copyText: vi.fn() }));
vi.mock("./note-editor/note-links", () => ({ openNoteLink: vi.fn() }));
let root: Root,
  host: HTMLDivElement,
  id = 0;
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === text || node.ariaLabel === text,
  )!;
/** The disabled plain field shown while the note cannot be edited. */
const field = () =>
  host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="编辑论文笔记"]',
  );
const richField = () =>
  document.querySelector<HTMLDivElement>(
    '.paper-note-rich .cm-content[aria-label="编辑论文笔记"]',
  );
const view = () => EditorView.findFromDOM(richField()!)!;
const value = () => view().state.doc.toString();
const waitForRich = async () =>
  act(async () => {
    await vi.waitFor(() => expect(richField()).not.toBeNull(), { timeout: 8000 });
  });
/** Replaces the whole note as typed input. */
const type = async (body: string) => {
  await waitForRich();
  await act(async () =>
    view().dispatch({
      changes: { from: 0, to: view().state.doc.length, insert: body },
      userEvent: "input.type",
    }),
  );
};
const mount = async () =>
  act(async () =>
    root.render(<PaperNote document={paper({ id: `editor-${++id}` })} annotations={[]} />),
  );
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: () => {},
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it("keeps a failed read disabled and allows retrying without writing an empty note", async () => {
  vi.mocked(api.documentNote).mockRejectedValueOnce(new Error("offline"));
  await mount();
  expect(field()!.disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "offline",
  );
  await act(async () => button("重试").click());
  await waitForRich();
  expect(field()).toBeNull();
  expect(value()).toBe("original");
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
});
it("discards unsaved edits on failure and restores the last saved note", async () => {
  await mount();
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(new Error("offline"));
  await type("discard this draft");
  await act(async () =>
    richField()!.dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
  );
  await act(async () => {
    await vi.waitFor(() => expect(value()).toBe("original"));
  });
  expect(tabCloseWarning(`editor-${id}`)).toBeNull();
  expect(button("重试")).toBeUndefined();
});
it("loads the note byte for byte and never saves merely by opening, focusing and closing", async () => {
  const original = "##  Original\n\n* list\n\n$x_{1}$\n\\* 转义 <br />\n";
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: original,
    updatedAt: "",
  });
  await mount();
  await act(async () => button("展开论文笔记").click());
  await waitForRich();
  expect(value()).toBe(original);
  await act(async () => richField()!.focus());
  await act(async () => button("Close").click());
  await waitForRich();
  expect(value()).toBe(original);
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  expect(button("编辑")).toBeUndefined();
  expect(button("源码")).toBeUndefined();
});

it("shares mixed Chinese/English edits immediately with the expanded editor and native-close flush", async () => {
  await mount();
  const noteId = `editor-${id}`;
  await act(async () => button("展开论文笔记").click());
  await type("## Source 中文\n\n最新 draft 中文 English $x_{2}$\n");
  expect(getPaperNote(noteId).getSnapshot().body).toBe(
    "## Source 中文\n\n最新 draft 中文 English $x_{2}$\n",
  );
  expect(richField()!.querySelector(".katex")).not.toBeNull();
  await act(async () => {
    await flushPaperNotes();
  });
  expect(await flushPaperNote(noteId)).toBe(
    "## Source 中文\n\n最新 draft 中文 English $x_{2}$\n",
  );
  await act(async () => button("Close").click());
  await waitForRich();
  expect(value()).toContain("Source 中文");
});

it("keeps unsupported existing HTML as literal text and never renders it", async () => {
  const original = "before\n\n<div data-x=old>keep this</div>\n\nafter";
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: original,
    updatedAt: "",
  });
  await mount();
  await act(async () => button("展开论文笔记").click());
  await waitForRich();
  expect(value()).toBe(original);
  expect(richField()!.textContent).toContain("<div data-x=old>");
  expect(document.querySelector("[data-x=old]")).toBeNull();
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
});

it("isolates pending editor mounts under StrictMode", async () => {
  await act(async () =>
    root.render(
      <StrictMode>
        <PaperNote document={paper({ id: `editor-${++id}` })} annotations={[]} />
      </StrictMode>,
    ),
  );
  await act(async () => button("展开论文笔记").click());
  await type("latest 快速切换");
  expect(document.querySelectorAll(".paper-note-rich .cm-editor")).toHaveLength(
    1,
  );
  await act(async () => button("Close").click());
  await waitForRich();
  expect(document.querySelectorAll(".paper-note-rich .cm-editor")).toHaveLength(
    1,
  );
  expect(value()).toBe("latest 快速切换");
});
it("lets application shortcuts bubble from the editor and toolbar", async () => {
  await mount();
  await act(async () => button("展开论文笔记").click());
  await waitForRich();
  const globalShortcut = vi.fn();
  window.addEventListener("keydown", globalShortcut);
  await act(async () =>
    richField()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
    ),
  );
  await act(async () =>
    button("链接").dispatchEvent(
      new KeyboardEvent("keydown", { key: "o", ctrlKey: true, bubbles: true }),
    ),
  );
  window.removeEventListener("keydown", globalShortcut);
  expect(globalShortcut).toHaveBeenCalledTimes(2);
});

it("syncs an external draft into the editor before subsequent typing", async () => {
  await mount();
  const note = getPaperNote(`editor-${id}`);
  await act(async () => button("展开论文笔记").click());
  await waitForRich();
  const originalDOM = richField();
  await act(async () => note.edit("## External change\n\nnew text\n\n$x_2$"));
  expect(richField()).toBe(originalDOM);
  expect(value()).toBe("## External change\n\nnew text\n\n$x_2$");
  await act(async () =>
    view().dispatch({
      changes: { from: view().state.doc.length, insert: " appended" },
      userEvent: "input.type",
    }),
  );
  expect(note.getSnapshot().body).toBe(
    "## External change\n\nnew text\n\n$x_2$ appended",
  );
});

it("flushes the shared draft when the note tab becomes inactive and clears the close guard after discarding a failed write", async () => {
  await mount();
  const noteId = `editor-${id}`;
  await type("Pending tab draft");
  expect(tabCloseWarning(noteId)?.message).toContain("论文笔记");
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(new Error("offline"));
  await act(async () =>
    root.render(
      <PaperNote document={paper({ id: noteId })} annotations={[]} active={false} />,
    ),
  );
  expect(richField()).toBeNull();
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(
    noteId,
    "Pending tab draft",
    "v1",
  );
  expect(tabCloseWarning(noteId)).toBeNull();
  await act(async () =>
    root.render(<PaperNote document={paper({ id: noteId })} annotations={[]} />),
  );
  await waitForRich();
  expect(value()).toBe("original");
  expect(tabCloseWarning(noteId)).toBeNull();
});
it("preserves the exact draft and returns focus after expanded editing", async () => {
  await mount();
  await act(async () => button("展开论文笔记").click());
  const raw = "# My note\n\n[原文](reader://document/p)\n\n**bold**";
  await type(raw);
  await act(async () => button("Close").click());
  await act(async () => {
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(button("展开论文笔记")),
    );
  });
  await waitForRich();
  expect(value()).toBe(raw);
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(
    `editor-${id}`,
    raw,
    "v1",
  );
});
it("uses NeoRead links for excerpts while retaining legacy content", async () => {
  const noteId = `editor-${++id}`;
  const annotations: Annotation[] = [
    {
      id: "mark",
      documentId: noteId,
      kind: "highlight",
      location: { type: "pdf", page: 1 },
      quote: "Evidence",
      note: "",
      color: "yellow",
      createdAt: "2026-10-01",
    },
  ];
  await act(async () =>
    root.render(<PaperNote document={paper({ id: noteId })} annotations={annotations} />),
  );
  const legacy =
    "## Existing note\n\n[source](reader://open?id=old)\n\n$x_{1}$\n\n  ";
  await type(legacy);
  await act(async () => button("摘录批注").click());
  expect(value().startsWith(legacy.trimEnd() + "\n\n")).toBe(true);
  expect(value()).toContain(`neoread://open?id=${noteId}&annotation=mark`);
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(
    noteId,
    value(),
    "v1",
  );
  expect(button("摘录批注").disabled).toBe(true);
});

it("autosaves edits after five seconds", async () => {
  await mount();
  await waitForRich();
  vi.useFakeTimers();
  try {
    await type("Main contribution");
    expect(api.saveDocumentNote).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(5000));
    expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(
      `editor-${id}`,
      "Main contribution",
      "v1",
    );
  } finally {
    vi.useRealTimers();
  }
});
it("closes expanded editing when its document becomes inactive without rewriting Markdown", async () => {
  await mount();
  await act(async () => button("展开论文笔记").click());
  await waitForRich();
  await act(async () =>
    root.render(
      <PaperNote document={paper({ id: `editor-${id}` })} annotations={[]} active={false} />,
    ),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(richField()).toBeNull();
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
});

const citedDoc = "a".repeat(32);
const citedMark: Annotation = {
  id: "b".repeat(32),
  documentId: citedDoc,
  kind: "highlight",
  location: { type: "pdf", page: 2 },
  quote: "Evidence\ntext",
  note: "",
  color: "#6cc58c",
  createdAt: "2026-10-01",
};
const citedPaper = paper({
  id: citedDoc,
  author: "Ada Lovelace",
  metadata: { date: "1843" },
});
const citedLink = `neoread://open?id=${citedDoc}&annotation=${citedMark.id}&page=2`;
it("cites an annotation from the picker, shows its chip and opens it", async () => {
  await act(async () =>
    root.render(<PaperNote document={citedPaper} annotations={[citedMark]} />),
  );
  await waitForRich();
  await act(async () => button("插入引用").click());
  expect(
    document.querySelector('input[aria-label="搜索本书批注"]'),
  ).not.toBeNull();
  await act(async () =>
    document.querySelector<HTMLButtonElement>(".note-cite-item")!.click(),
  );
  // Never clicked into, the note takes the citation at its end.
  expect(value()).toBe(
    `original\n\n> “Evidence text” ([Lovelace, 1843, p. 2](${citedLink}))\n`,
  );
  expect(document.querySelector(".note-cite-picker")).toBeNull();
  const chip = document.querySelector<HTMLElement>(".cm-note-cite");
  expect(chip?.style.getPropertyValue("--cite-color")).toBe("#6cc58c");
  await act(async () =>
    chip!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
  );
  expect(document.querySelector(".note-cite-card")?.textContent).toContain(
    "Evidence",
  );
  await act(async () => button("跳转").click());
  expect(openNoteLink).toHaveBeenCalledWith(citedLink);

  // The reader's 「引用到笔记」 goes to the open editor's caret.
  let where = "";
  await act(async () => {
    where = await insertIntoPaperNote(citedDoc, "> reader");
  });
  expect(where).toBe("caret");
  expect(value()).toContain("> reader");
});
it("appends a reader citation to the end and saves it when the note is closed", async () => {
  const closedDoc = "c".repeat(32);
  await act(async () =>
    root.render(
      <PaperNote
        document={paper({ id: closedDoc })}
        annotations={[]}
        active={false}
      />,
    ),
  );
  let where = "";
  await act(async () => {
    where = await insertIntoPaperNote(closedDoc, "> reader");
  });
  expect(where).toBe("end");
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(
    closedDoc,
    "original\n\n> reader\n",
    "v1",
  );
});

it("keeps explicit creation available after importing unrelated papers", async () => {
  vi.mocked(api.documentNote)
    .mockResolvedValueOnce({ body: "" })
    .mockResolvedValueOnce({ body: "" });
  await mount();
  await waitForRich();
  expect(button("新建笔记")).toBeDefined();
  await act(async () => {
    await importWithPaperNotes(async () => ({ documentId: "other" }));
  });
  await waitForRich();
  expect(value()).toBe("");
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  expect(button("新建笔记")).toBeDefined();
  await act(async () => button("新建笔记").click());
  expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(
    `editor-${id}`, "## 摘要  \n", "",
  );
  expect(button("新建笔记")).toBeUndefined();
});

it.each([
  { name: "a previously cleared note", initial: { body: "", updatedAt: "v1" }, remote: { body: "" } },
  { name: "a newly saved empty note", initial: { body: "" }, remote: { body: "", updatedAt: "v1" } },
  { name: "new remote text", initial: { body: "" }, remote: { body: "Agent" } },
  { name: "a local edit undone during import", initial: { body: "" }, remote: { body: "" }, edit: true },
])("does not offer creation after import for $name", async ({ initial, remote, edit }) => {
  vi.mocked(api.documentNote)
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(remote);
  await mount();
  await waitForRich();
  await act(async () => {
    await importWithPaperNotes(async () => {
      if (edit) {
        const note = getPaperNote(`editor-${id}`);
        note.edit("typed");
        note.edit("");
      }
    });
  });
  await waitForRich();
  expect(value()).toBe(remote.body);
  expect(button("新建笔记")).toBeUndefined();
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
});

it("creates on request only once and keeps an undone note empty on reopen", async () => {
  vi.mocked(api.documentNote).mockResolvedValueOnce({ body: "" });
  await mount();
  await waitForRich();
  expect(value()).toBe("");
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  const docId = `editor-${id}`;
  vi.mocked(api.saveDocumentNote).mockResolvedValueOnce({
    body: "## 摘要  \n", updatedAt: "v1",
  });
  await act(async () => button("新建笔记").click());
  expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(
    docId, "## 摘要  \n", "",
  );
  expect(value()).toBe("## 摘要  \n");
  expect(insertPaperNoteTemplate(docId, "again", true)).toBe(false);
  await act(async () => { expect(undo(view())).toBe(true); });
  expect(value()).toBe("");
  expect(button("新建笔记")).toBeUndefined();
  await act(async () => button("保存").click());
  await act(async () => root.render(null));
  vi.mocked(api.documentNote).mockResolvedValueOnce({ body: "", updatedAt: "v2" });
  await act(async () =>
    root.render(<PaperNote document={paper({ id: docId })} annotations={[]} />),
  );
  await waitForRich();
  expect(value()).toBe("");
  expect(button("新建笔记")).toBeUndefined();
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(2);
});

it("inserts literally at the selection head in the expanded editor", async () => {
  const original = "甲  乙  丙";
  vi.mocked(api.documentNote).mockResolvedValueOnce({ body: original, updatedAt: "v1" });
  await mount();
  await act(async () => button("展开论文笔记").click());
  await waitForRich();
  await act(async () => {
    view().focus();
    view().dispatch({ selection: { anchor: 0, head: 4 } });
  });
  await act(async () => button("插入模板").click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(el => el.textContent === "记录");
  await act(async () => item!.click());
  expect(value()).toBe("甲  乙{{literal}}  丙");
  expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(
    `editor-${id}`, value(), "v1",
  );
  await act(async () => { expect(undo(view())).toBe(true); });
  expect(value()).toBe(original);
});

it("never appends during loading or over a concurrent Agent creation", async () => {
  let resolve!: (note: {body:string}) => void;
  vi.mocked(api.documentNote).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await mount();
  const docId = `editor-${id}`;
  expect(button("插入模板").disabled).toBe(true);
  expect(insertPaperNoteTemplate(docId, "late")).toBe(false);
  await act(async () => resolve({ body: "" }));
  await waitForRich();
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce({ status: 409 });
  vi.mocked(api.documentNote).mockResolvedValueOnce({ body: "Agent", updatedAt: "agent" });
  await act(async () => button("新建笔记").click());
  await waitForRich();
  expect(value()).toBe("Agent");
  expect(button("新建笔记")).toBeUndefined();
  await act(async () => flushPaperNotes());
  expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(docId, "## 摘要  \n", "");
});

it("rejects an insertion while the editor still shows the previous Agent revision", async () => {
  await mount();
  await waitForRich();
  const note = getPaperNote(`editor-${id}`);
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: "Agent revision",
    updatedAt: "v2",
  });
  let inserted = false;
  const release = note.subscribe(() => {
    if (note.getSnapshot().body === "Agent revision")
      inserted = insertPaperNoteTemplate(note.id, "stale");
  });
  try {
    await act(async () => note.refreshSaved());
    expect(inserted).toBe(false);
    expect(value()).toBe("Agent revision");
    expect(api.saveDocumentNote).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

async function chooseRecord(focus: "trigger" | "popup" | "none" = "none") {
  const trigger = button("插入模板");
  if (focus === "trigger") await act(async () => trigger.focus());
  await act(async () => trigger.click());
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((el) => el.textContent === "记录")!;
  if (focus === "popup") await act(async () => item.focus());
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  await act(async () => item.click());
}

it.each(["trigger", "popup"] as const)(
  "keeps dirty text when focus moves to the template %s",
  async (focus) => {
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: "A",
      updatedAt: "v1",
    });
    await mount();
    await type("A|before");
    await act(async () => {
      view().focus();
      view().dispatch({ selection: { anchor: 8 } });
    });
    vi.mocked(api.saveDocumentNote).mockRejectedValueOnce({ status: 409 });
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: "Agent",
      updatedAt: "v2",
    });
    await chooseRecord(focus);
    expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(
      `editor-${id}`,
      "A|before{{literal}}",
      "v1",
    );
    expect(value()).toBe("A|before{{literal}}");
    expect(tabCloseWarning(`editor-${id}`)?.blocked).toBe(true);
    await act(async () => button("处理冲突").click());
    expect(
      document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="书库版本"]',
      )?.value,
    ).toBe("Agent");
    await act(async () => button("使用书库版本").click());
    expect(value()).toBe("Agent");
    expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  },
);

it.each([false, true])(
  "keeps handwritten changes on a 409 after a menu insertion (first saved: %s)",
  async (firstSaved) => {
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: "A",
      updatedAt: "v1",
    });
    await mount();
    await waitForRich();
    let accept!: (note: { body: string; updatedAt: string }) => void;
    let reject!: (reason: unknown) => void;
    const first = new Promise<{ body: string; updatedAt: string }>(
      (yes, no) => {
        accept = yes;
        reject = no;
      },
    );
    vi.mocked(api.saveDocumentNote).mockReturnValueOnce(first);
    if (firstSaved)
      vi.mocked(api.saveDocumentNote).mockRejectedValueOnce({ status: 409 });
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: "Agent",
      updatedAt: "v3",
    });
    await chooseRecord();
    const docId = `editor-${id}`;
    const inserted = "A{{literal}}";
    expect(value()).toBe(inserted);
    const local = inserted + "|after";
    await type(local);
    await act(async () => {
      if (firstSaved) accept({ body: inserted, updatedAt: "v2" });
      else reject({ status: 409 });
    });
    expect(value()).toBe(local);
    expect(getPaperNote(docId).getSnapshot().status).toBe("conflict");
    if (firstSaved)
      expect(api.saveDocumentNote).toHaveBeenLastCalledWith(docId, local, "v2");
    await act(async () => button("处理冲突").click());
    await act(async () => button("用草稿替换书库版本").click());
    expect(api.saveDocumentNote).toHaveBeenLastCalledWith(docId, local, "v3");
    expect(tabCloseWarning(docId)).toBeNull();
  },
);

it("keeps a conflicted blur draft copyable offline and blocks tab close across remount", async () => {
  await mount();
  await type("handwritten");
  const docId = `editor-${id}`;
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce({ status: 409 });
  vi.mocked(api.documentNote).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    view().focus();
    button("展开论文笔记").focus();
  });
  expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(
    docId,
    "handwritten",
    "v1",
  );
  await act(async () => root.render(null));
  expect(tabCloseWarning(docId)?.blocked).toBe(true);
  await act(async () =>
    root.render(<PaperNote document={paper({ id: docId })} annotations={[]} />),
  );
  await waitForRich();
  expect(value()).toBe("handwritten");
  await act(async () => button("处理冲突").click());
  await act(async () => button("复制草稿").click());
  expect(copyText).toHaveBeenCalledWith("handwritten", "已复制");
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: "Agent",
    updatedAt: "v2",
  });
  await act(async () => button("重试").click());
  expect(
    document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="本地草稿"]',
    )?.value,
  ).toBe("handwritten");
  await act(async () => button("使用书库版本").click());
  expect(value()).toBe("Agent");
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  expect(tabCloseWarning(docId)).toBeNull();
});

it("keeps edits typed during the very first default template PUT", async () => {
  vi.mocked(api.documentNote).mockResolvedValueOnce({ body: "" });
  await mount();
  await waitForRich();
  let reject!: (reason: unknown) => void;
  vi.mocked(api.saveDocumentNote).mockReturnValueOnce(
    new Promise((_, no) => {
      reject = no;
    }),
  );
  await act(async () => button("新建笔记").click());
  await type(value() + "after");
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: "Agent",
    updatedAt: "v1",
  });
  await act(async () => reject({ status: 409 }));
  expect(value()).toBe("## 摘要  \nafter");
  expect(button("新建笔记")).toBeUndefined();
  await act(async () => button("处理冲突").click());
  await act(async () => button("使用书库版本").click());
  expect(value()).toBe("Agent");
});
