import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { answerNote, endsWithAnswer } from "./chat/answer-note";
import { toast } from "sonner";
import { reportDiagnostic } from "./diagnostics";
import { api } from "@neoread/api";
import {
  getPaperNote,
  importWithPaperNotes,
  flushPaperNotes,
  hasPendingPaperNotes,
  mergePaperNotes,
  readPaperNote,
  discardPaperNotes,
  takePaperNoteSaveWarning,
} from "./paper-note-state";
vi.mock("@neoread/api", () => ({
  api: {
    mergeDocuments: vi.fn(async () => ({ trashed: [] })),
    documentNote: vi.fn(async () => ({ body: "original" })),
    saveDocumentNote: vi.fn(async (_id: string, body: string) => ({ body })),
  },
}));
vi.mock("./diagnostics", () => ({ reportDiagnostic: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
let id = 0;
const deferred = () => {
  let resolve!: (value: { body: string; updatedAt: string }) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<{ body: string; updatedAt: string }>(
    (yes, no) => {
      resolve = yes;
      reject = no;
    },
  );
  return {
    promise,
    resolve: (body = "") => resolve({ body, updatedAt: "" }),
    reject,
  };
};
async function note() {
  const entry = getPaperNote(`note-${++id}`);
  const release = entry.subscribe(() => {});
  await entry.load();
  return { entry, release };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  takePaperNoteSaveWarning();
});
afterEach(() => vi.useRealTimers());
it("automatically saves the latest text every five seconds", async () => {
  const { entry, release } = await note();
  entry.edit("one");
  entry.edit("two");
  expect(entry.getSnapshot().status).toBe("dirty");
  await vi.advanceTimersByTimeAsync(4999);
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(entry.id, "two");
  expect(entry.getSnapshot()).toMatchObject({ body: "two", status: "saved" });
  release();
});
it("serializes writes and persists a revert made while an earlier write is in flight", async () => {
  const { entry, release } = await note();
  const first = deferred(),
    second = deferred();
  vi.mocked(api.saveDocumentNote)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  entry.edit("first");
  const saving = entry.flush();
  entry.edit("intermediate");
  entry.edit("original");
  const concurrent = entry.flush();
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  first.resolve("first");
  await Promise.resolve();
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(entry.id, "original");
  expect(entry.getSnapshot().status).toBe("saving");
  second.resolve("original");
  await Promise.all([saving, concurrent]);
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(2);
  expect(entry.getSnapshot()).toMatchObject({
    body: "original",
    status: "saved",
  });
  release();
});
it("discards failed writes after unmount and never retries them", async () => {
  const { entry, release } = await note();
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(new Error("offline"));
  entry.edit("unsaved");
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  expect(entry.getSnapshot().status).toBe("saved");
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  expect(entry.getSnapshot()).toMatchObject({
    body: "original",
    status: "saved",
  });
  expect(hasPendingPaperNotes()).toBe(false);
});
it("saves during continuous typing without restarting the five-second deadline", async () => {
  const { entry, release } = await note();
  entry.edit("first");
  await vi.advanceTimersByTimeAsync(4000);
  entry.edit("still typing");
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(
    entry.id,
    "still typing",
  );
  entry.edit("next batch");
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(entry.id, "next batch");
  release();
});
it("does not write an empty note after a failed initial read", async () => {
  vi.mocked(api.documentNote).mockRejectedValueOnce(new Error("offline"));
  const entry = getPaperNote(`note-${++id}`);
  const release = entry.subscribe(() => {});
  await expect(entry.load()).rejects.toThrow("offline");
  entry.edit("blank overwrite");
  expect(entry.getSnapshot()).toMatchObject({ body: "", status: "load-error" });
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  await entry.load();
  expect(entry.getSnapshot().body).toBe("original");
  release();
});
it("keeps a single load and draft across a strict-mode unsubscribe/subscribe", async () => {
  const entry = getPaperNote(`note-${++id}`);
  const request = deferred();
  vi.mocked(api.documentNote).mockReturnValueOnce(request.promise);
  const release = entry.subscribe(() => {});
  const loading = entry.load();
  release();
  const again = entry.subscribe(() => {});
  const duplicate = entry.load();
  request.resolve("loaded");
  await Promise.all([loading, duplicate]);
  expect(api.documentNote).toHaveBeenCalledTimes(1);
  entry.edit("draft");
  await entry.load();
  expect(entry.getSnapshot().body).toBe("draft");
  await flushPaperNotes();
  expect(entry.getSnapshot().status).toBe("saved");
  again();
});
it("discards rejected oversized edits and allows fresh edits", async () => {
  const { entry, release } = await note();
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(
    new Error("server limit: 100000"),
  );
  entry.edit("😀".repeat(100001));
  await expect(entry.flush()).rejects.toThrow("100000");
  expect(entry.getSnapshot().body).toBe("original");
  expect(api.saveDocumentNote).toHaveBeenCalledWith(
    entry.id,
    "😀".repeat(100001),
  );
  expect(entry.getSnapshot().error).toBe("");
  entry.edit("😀".repeat(100000));
  await entry.flush();
  expect(entry.getSnapshot().status).toBe("saved");
  release();
});

it("does not retry discarded text even when subsequent edits revert to the saved text", async () => {
  const { entry, release } = await note();
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(
    new Error("response lost"),
  );
  entry.edit("possibly reached server");
  await expect(entry.flush()).rejects.toThrow("response lost");
  entry.edit("another edit");
  entry.edit("original");
  await entry.flush();
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  expect(entry.getSnapshot().status).toBe("saved");
  release();
});

it("keeps document queues separate and restores the same draft on re-entry during a PUT", async () => {
  const a = await note(),
    b = await note();
  const request = deferred();
  vi.mocked(api.saveDocumentNote).mockReturnValueOnce(request.promise);
  a.entry.edit("A");
  const saving = a.entry.flush();
  a.release();
  await Promise.resolve();
  const returned = getPaperNote(a.entry.id);
  const release = returned.subscribe(() => {});
  await returned.load();
  returned.edit("A latest");
  b.entry.edit("");
  await b.entry.flush();
  expect(b.entry.getSnapshot()).toMatchObject({ body: "", status: "saved" });
  expect(returned.getSnapshot().status).toBe("saving");
  request.resolve("A");
  await saving;
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(a.entry.id, "A latest");
  release();
  b.release();
});

it("flushes documents that become dirty while an earlier flush batch is awaiting writes", async () => {
  const a = await note(),
    b = await note();
  const first = deferred();
  vi.mocked(api.saveDocumentNote).mockReturnValueOnce(first.promise);
  a.entry.edit("first document");
  const flushing = flushPaperNotes();
  b.entry.edit("late second document");
  first.resolve("first document");
  await flushing;
  expect(api.saveDocumentNote).toHaveBeenCalledWith(
    b.entry.id,
    "late second document",
  );
  expect(hasPendingPaperNotes()).toBe(false);
  a.release();
  b.release();
});

it("refreshes a cached master after merging so later edits do not overwrite the winner", async () => {
  const { entry, release } = await note();
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: "longer merged note",
    updatedAt: "",
  });
  await mergePaperNotes(entry.id, ["duplicate"]);
  expect(entry.getSnapshot()).toMatchObject({
    body: "longer merged note",
    status: "saved",
  });
  expect(await readPaperNote(entry.id)).toBe("longer merged note");
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  entry.edit(entry.getSnapshot().body + " edited");
  await entry.flush();
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(
    entry.id,
    "longer merged note edited",
  );
  release();
});
it("saves participating drafts before the merge request", async () => {
  const a = await note(),
    b = await note();
  a.entry.edit("master draft");
  b.entry.edit("longer duplicate draft");
  vi.mocked(api.mergeDocuments).mockImplementationOnce(async () => {
    expect(api.saveDocumentNote).toHaveBeenCalledWith(
      a.entry.id,
      "master draft",
    );
    expect(api.saveDocumentNote).toHaveBeenCalledWith(
      b.entry.id,
      "longer duplicate draft",
    );
    return {} as Awaited<ReturnType<typeof api.mergeDocuments>>;
  });
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: "longer duplicate draft",
    updatedAt: "",
  });
  await mergePaperNotes(a.entry.id, [b.entry.id]);
  expect(a.entry.getSnapshot().body).toBe("longer duplicate draft");
  a.release();
  b.release();
});
it("does not merge when saving a participating draft fails", async () => {
  const { entry, release } = await note();
  entry.edit("pending");
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(new Error("offline"));
  await expect(mergePaperNotes(entry.id, ["duplicate"])).rejects.toThrow(
    "offline",
  );
  expect(api.mergeDocuments).not.toHaveBeenCalled();
  expect(entry.getSnapshot().body).toBe("original");
  await entry.flush();
  release();
});
it("blocks stale autosave after a failed refresh and retries the read first", async () => {
  const { entry, release } = await note();
  vi.mocked(api.documentNote).mockRejectedValueOnce(new Error("offline"));
  await mergePaperNotes(entry.id, ["duplicate"]);
  expect(entry.getSnapshot().status).toBe("load-error");
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: "longer merged note",
    updatedAt: "",
  });
  expect(await entry.flush()).toBe("longer merged note");
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  expect(entry.hasPending()).toBe(false);
  release();
});
it("waits for merge reconciliation before saving a longer concurrent draft", async () => {
  const { entry, release } = await note();
  const merging = deferred();
  vi.mocked(api.mergeDocuments).mockReturnValueOnce(
    merging.promise as unknown as ReturnType<typeof api.mergeDocuments>,
  );
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: "server winner",
    updatedAt: "",
  });
  const work = mergePaperNotes(entry.id, ["duplicate"]);
  await vi.waitFor(() => expect(api.mergeDocuments).toHaveBeenCalled());
  entry.edit("a much longer local draft typed while merging");
  await vi.advanceTimersByTimeAsync(900);
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  merging.resolve();
  await work;
  await entry.flush();
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(
    entry.id,
    "a much longer local draft typed while merging",
  );
  release();
});
it.each([
  ["中文", "abc", "abc"],
  ["other", "first", "first"],
  ["longer local draft", "short", "longer local draft"],
])(
  "reconciles local %s and remote %s by Unicode length, preferring the server on ties",
  async (local, remote, expected) => {
    const { entry, release } = await note();
    entry.edit(local);
    vi.mocked(api.documentNote).mockResolvedValueOnce({
      body: remote,
      updatedAt: "",
    });
    await mergePaperNotes(entry.id, ["duplicate"]);
    expect(entry.getSnapshot().body).toBe(expected);
    await entry.flush();
    expect(entry.hasPending()).toBe(false);
    release();
  },
);
it("refreshes before writing again after an uncertain merge failure", async () => {
  const { entry, release } = await note();
  vi.mocked(api.mergeDocuments).mockRejectedValueOnce(
    new Error("response lost"),
  );
  await expect(mergePaperNotes(entry.id, ["duplicate"])).rejects.toThrow(
    "response lost",
  );
  vi.mocked(api.documentNote).mockResolvedValueOnce({
    body: "longer result already on server",
    updatedAt: "",
  });
  await entry.flush();
  expect(entry.getSnapshot().body).toBe("longer result already on server");
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  release();
});

it("removes a permanently deleted note from retry and shutdown queues", async () => {
  const { entry, release } = await note();
  entry.edit("pending deletion");
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(new Error("offline"));
  await expect(entry.flush()).rejects.toThrow();
  discardPaperNotes([entry.id]);
  await vi.advanceTimersByTimeAsync(15000);
  await flushPaperNotes();
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  expect(hasPendingPaperNotes()).toBe(false);
  release();
});
it("ignores an in-flight write failure after permanent deletion", async () => {
  const { entry, release } = await note();
  const request = deferred();
  vi.mocked(api.saveDocumentNote).mockReturnValueOnce(request.promise);
  entry.edit("pending");
  const saving = entry.flush();
  discardPaperNotes([entry.id]);
  request.reject(new Error("document deleted"));
  await saving;
  await vi.advanceTimersByTimeAsync(15000);
  expect(entry.hasPending()).toBe(false);
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  release();
});

it("reports discarded writes without leaking note text or exception messages", async () => {
  const { entry, release } = await note();
  entry.edit("private note text");
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(
    new TypeError("private note text"),
  );
  await expect(entry.flush()).rejects.toThrow();
  expect(reportDiagnostic).toHaveBeenCalledExactlyOnceWith({
    level: "error",
    event: "paper_note.save_failed_discarded",
    detail: "TypeError",
  });
  expect(toast.error).toHaveBeenCalledWith(
    "论文笔记保存失败，本次未保存的修改已丢弃",
  );
  expect(takePaperNoteSaveWarning()).toBe(true);
  expect(takePaperNoteSaveWarning()).toBe(false);
  expect(entry.getSnapshot().body).toBe("original");
  expect(entry.hasPending()).toBe(false);
  await vi.advanceTimersByTimeAsync(15000);
  expect(api.saveDocumentNote).toHaveBeenCalledTimes(1);
  release();
});

it("refreshes an open note after import and holds autosave during import", async () => {
  const note = getPaperNote("import-" + ++id);
  const release = note.subscribe(() => {});
  await note.load();
  const gate = deferred();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const importing = importWithPaperNotes(async () => {
    started();
    await gate.promise;
    vi.mocked(api.documentNote).mockResolvedValue({
      body: "long imported note from Zotero",
    });
    return "imported";
  });
  await ready;
  note.edit("local edit");
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  gate.resolve();
  expect(await importing).toBe("imported");
  expect(await note.flush()).toBe("long imported note from Zotero");
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  release();
});

it("saves a cited answer after pending edits and retries without duplicating it", async () => {
  const { entry, release } = await note();
  entry.edit("未保存的草稿");
  const content = "见 [S1] [R2] [R2]、`[R3]` 和 [网页](https://example.org)";
  const answer = answerNote(
    {
      content,
      documentId: "doc",
      references: [
        { sourceId: "S1", text: "原文", location: { type: "pdf", page: 3 } },
      ],
    },
    [
      {
        id: "R2",
        documentId: "other",
        title: "论文 B",
        kind: "annotation",
        annotationId: "mark",
      },
      { id: "R3", documentId: "unused", title: "未引用", kind: "document" },
    ],
  );
  expect(answer).toContain(content);
  expect(answer).toContain("neoread://open?id=doc&page=3");
  expect(
    answer.match(/neoread:\/\/open\?id=other&annotation=mark/g),
  ).toHaveLength(1);
  expect(answer).not.toContain("unused");
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(new Error("offline"));
  await expect(entry.append(answer)).rejects.toThrow("offline");
  const draft = entry.getSnapshot().body;
  expect(draft).toBe("未保存的草稿\n\n" + answer);
  await entry.append(answer);
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(entry.id, draft);
  release();
});

it("ignores source IDs in chat math without rewriting the answer", () => {
  const content = String.raw`$[R1]$ and \([R1]\)

$$
[R1]
$$

\[[R1]\]`;
  const refs = [{ id: "R1", documentId: "only-in-math", title: "A", kind: "document" as const }];
  expect(answerNote({ documentId: "doc", content }, refs)).toBe(content);
  expect(answerNote({ documentId: "doc", content: content + "\n\n[R1]" }, refs)).toContain("neoread://open?id=only-in-math");
});

it("rejects an oversized append before it can change the draft", async () => {
  const { entry, release } = await note();
  entry.edit("😀".repeat(99998));
  await expect(entry.append("x")).rejects.toThrow("100000");
  expect(entry.getSnapshot().body.length).toBe(99998 * 2);
  expect(api.saveDocumentNote).not.toHaveBeenCalled();
  await entry.flush();
  release();
});

it("waits for a new note to load and save when closing during an append", async () => {
  const read = deferred();
  const write = deferred();
  vi.mocked(api.documentNote).mockReturnValueOnce(read.promise);
  vi.mocked(api.saveDocumentNote).mockReturnValueOnce(write.promise);
  const entry = getPaperNote(`note-${++id}`);
  const append = entry.append("answer");
  const pendingAtClose = hasPendingPaperNotes();
  const closed = vi.fn();
  const closing = flushPaperNotes().then(closed);
  await vi.advanceTimersByTimeAsync(0);
  const closedBeforeRead = closed.mock.calls.length;
  read.resolve("original");
  await vi.advanceTimersByTimeAsync(0);
  const closedBeforeWrite = closed.mock.calls.length;
  write.resolve("original\n\nanswer");
  await Promise.all([closing, append]);
  expect(pendingAtClose).toBe(true);
  expect([closedBeforeRead, closedBeforeWrite]).toEqual([0, 0]);
  expect(closed).toHaveBeenCalledOnce();
  expect(api.saveDocumentNote).toHaveBeenCalledExactlyOnceWith(
    entry.id,
    "original\n\nanswer",
  );
  expect(hasPendingPaperNotes()).toBe(false);
});

it.each([
  "edited first paragraph\n\nanswer",
  "edited first paragraph\r\n\r\nanswer\r\n  \r\n",
  "answer\n",
])("preserves the draft %j when retrying an answer", async (draft) => {
  const { entry, release } = await note();
  entry.edit(draft);
  vi.mocked(api.saveDocumentNote).mockRejectedValueOnce(new Error("offline"));
  await expect(entry.append("answer")).rejects.toThrow("offline");
  const retained = entry.getSnapshot().body;
  await entry.append("answer");
  release();
  expect(retained).toBe(draft);
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(entry.id, draft);
});

it("compares Markdown formatting without losing meaningful changes", () => {
  expect(endsWithAnswer("Notes\n\n**Conclusion**", "__Conclusion__")).toBe(true);
  expect(endsWithAnswer("Notes\n\n`Conclusion`", "__Conclusion__")).toBe(false);
  expect(endsWithAnswer("[S1](doc-a)", "[S1](doc-b)")).toBe(false);
});

it.each([
  ["* Notes\n* Last", "- First\n- Last"],
  ["* Notes\n* First\n* Last", "- First"],
  ["1. Notes\n2. Last", "- Last"],
  ["* Notes\n* [x] Last", "- [ ] Last"],
  ["* Notes\n  * Last", "- Last"],
])("does not drop a distinct list answer after %j", (draft, answer) => {
  expect(endsWithAnswer(draft, answer)).toBe(false);
});

it.each([
  "Value $x_2$",
  "Changed $x_1$",
  "Value `$x_1$`",
  "Value [$x_1$](neoread://open?id=other)",
  "Value $x_1$\n\nMore notes",
])("appends a math answer when the draft ends in %j", async (draft) => {
  const { entry, release } = await note();
  entry.edit(draft);
  const answer = "Value \\(x_1\\)";
  await entry.append(answer);
  release();
  expect(entry.getSnapshot().body).toBe(draft + "\n\n" + answer);
});

it("waits for queued duplicate answers before merging papers", async () => {
  const master = await note();
  const duplicate = getPaperNote(`note-${++id}`);
  const read = deferred();
  const write = deferred();
  vi.mocked(api.documentNote).mockReturnValueOnce(read.promise);
  vi.mocked(api.saveDocumentNote).mockReturnValueOnce(write.promise);
  const answer = duplicate.append("answer");
  const merging = mergePaperNotes(master.entry.id, [duplicate.id]);
  await vi.advanceTimersByTimeAsync(0);
  read.resolve("original");
  await vi.advanceTimersByTimeAsync(0);
  const premature = vi.mocked(api.mergeDocuments).mock.calls.length;
  write.resolve("original\n\nanswer");
  await Promise.all([answer, merging]);
  master.release();
  expect(premature).toBe(0);
  expect(api.mergeDocuments).toHaveBeenCalledOnce();
});

it("isolates the outcome of overlapping answer appends to the same note", async () => {
  const first = deferred();
  const entry = getPaperNote(`note-${++id}`);
  vi.mocked(api.documentNote).mockResolvedValueOnce({ body: "original", updatedAt: "" });
  vi.mocked(api.saveDocumentNote)
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new Error("offline"));
  const a = entry.append("A");
  await vi.advanceTimersByTimeAsync(0);
  const b = getPaperNote(entry.id).append("B");
  const settled = Promise.allSettled([a, b]);
  await vi.advanceTimersByTimeAsync(0);
  first.resolve("original\n\nA");
  expect((await settled).map((result) => result.status)).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(entry.getSnapshot().body).toBe("original\n\nA\n\nB");
  await entry.append("B");
  expect(api.saveDocumentNote).toHaveBeenLastCalledWith(entry.id, "original\n\nA\n\nB");
  expect(hasPendingPaperNotes()).toBe(false);
});

it.each(["    ", "\t"])("keeps first-line code indentation %j", (indent) => {
  const block = indent + "one\n" + indent + "two";
  expect(answerNote({ documentId: "doc", content: " \r\n\n" + block + "\n  \n" }, [])).toBe(block);
});
