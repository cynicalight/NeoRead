// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import type {
  ActionProposal,
  ActionProposalItem,
  Annotation,
  Message,
} from "@neoread/core";
import { discardPaperNotes, getPaperNote } from "../paper-note-state";
import { useReaderStore } from "../store";
import { paper } from "../papers/fixtures";
import { ProposalCard } from "./ProposalCard";
import { AssistantPanel } from "./AssistantPanel";
import { ChatSession, type ChatTransport } from "./chat-session";

vi.mock("./MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("../ProviderIdentity", () => ({ ProviderGlyph: () => null }));

const item = (
  kind: ActionProposal["kind"],
  fields: Partial<ActionProposalItem> = {},
): ActionProposalItem => ({
  id: "i1",
  documentId: "doc",
  summary: "提案项目",
  kind,
  payload: {},
  ...fields,
});
const proposal = (...items: ActionProposalItem[]): ActionProposal => ({
  id: "p",
  kind: items[0].kind,
  status: "pending",
  items,
  createdAt: "",
});
const edits = proposal(
  item("paper_edits", {
    reason: "按研究进度整理",
    before: {
      favorite: false,
      rating: 0,
      readingStatus: "reading",
      remark: "待复核",
    },
    after: { favorite: true, rating: 4, readingStatus: "done", remark: "" },
    payload: {
      addTags: ["图谱"],
      removeTags: ["待读"],
      addFolders: ["方法"],
      removeFolders: ["收件箱"],
      addRelatedIds: ["r1"],
      removeRelatedIds: ["r2"],
    },
  }),
  item("paper_edits", { id: "i2", summary: "另一篇论文" }),
);
const longContent = "新增的内容".repeat(70);
const note = proposal(
  item("note_update", {
    reason: "补充实验",
    payload: {
      mode: "append",
      content: longContent,
      afterBody: "原文\n" + longContent,
    },
  }),
);

let host: HTMLDivElement, root: Root;
const originalGetAnimations = Element.prototype.getAnimations;
const apply = vi.fn(async () => {});
const dismiss = vi.fn(async () => {});
const render = (p: ActionProposal, streaming = false) =>
  act(async () =>
    root.render(
      <ProposalCard
        proposal={p}
        streaming={streaming}
        onApply={apply}
        onDismiss={dismiss}
      />,
    ),
  );
const button = (text: string) =>
  [...host.querySelectorAll("button")].find(
    (node) => node.textContent === text,
  );
const click = (element: HTMLElement) => act(async () => element.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.getAnimations = () => [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  discardPaperNotes(["doc"]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Element.prototype.getAnimations = originalGetAnimations;
});

it("previews each paper diff, enables saved items, and submits just the checked IDs", async () => {
  await render(edits, true);
  for (const text of [
    "+标签 图谱",
    "-标签 待读",
    "+分类 方法",
    "-分类 收件箱",
    "备注 待复核 → 无",
    "阅读状态 在读 → 已读",
    "收藏 未收藏 → 已收藏",
    "评分 未评分 → 4 / 5",
    "+关联论文 r1",
    "-关联论文 r2",
    "按研究进度整理",
    "回答完成后可确认",
  ])
    expect(host.textContent).toContain(text);
  expect(button("应用更改")!.disabled).toBe(true);
  expect(button("忽略")!.disabled).toBe(true);
  const checks = () => [
    ...host.querySelectorAll<HTMLElement>('[role="checkbox"]'),
  ];
  await click(checks()[1]);
  await click(button("应用更改")!);
  expect(
    checks().every((check) => check.getAttribute("aria-checked") === "true"),
  ).toBe(true);
  expect(apply).not.toHaveBeenCalled();

  await render(edits);
  expect(button("应用更改")!.disabled).toBe(false);
  await click(checks()[1]);
  await click(button("应用所选")!);
  expect(apply).toHaveBeenCalledExactlyOnceWith({ selectedItemIds: ["i1"] });
  await render({
    ...edits,
    status: "partial",
    items: [
      { ...edits.items[0], status: "applied" },
      { ...edits.items[1], status: "skipped" },
    ],
  });
  expect(host.textContent).toContain("部分应用");
  expect(host.textContent).toContain("已应用");
  expect(host.textContent).toContain("已跳过");
  expect(checks()).toHaveLength(0);
  expect(button("应用所选")).toBeUndefined();
});

it("retries a failed item and can dismiss the remainder", async () => {
  const partial: ActionProposal = {
    ...edits,
    status: "partial",
    items: [
      { ...edits.items[0], status: "applied" },
      { ...edits.items[1], status: "failed", error: "folders_conflict" },
    ],
  };
  await render(partial);
  expect(host.textContent).toContain("失败");
  expect(host.textContent).toContain("论文分类已变更");
  await click(button("应用所选")!);
  expect(apply).toHaveBeenCalledExactlyOnceWith({ selectedItemIds: ["i2"] });
  await click(button("忽略")!);
  expect(dismiss).toHaveBeenCalledOnce();
  await render({ ...partial, status: "dismissed" });
  expect(host.textContent).toContain("已忽略");
  expect(button("忽略")).toBeUndefined();
  expect(host.querySelector('[role="checkbox"]')).toBeNull();
});

it.each([
  ["paper_edits", "paper_conflict", "待修改的论文信息已变更"],
  ["annotation", "question_conflict", "提问批注已变更"],
] as const)(
  "explains how to renew a stale %s preview",
  async (kind, error, reason) => {
    await render(proposal(item(kind, { status: "failed", error })));
    expect(host.textContent).toContain(reason);
    expect(host.textContent).toContain("重新生成提案");
    expect(button("强制覆盖笔记")).toBeUndefined();
    await click(button("忽略")!);
    expect(dismiss).toHaveBeenCalledOnce();
  },
);

it("compares current and proposed values for conflicting fields on the affected item", async () => {
  const rows = () =>
    [...host.querySelectorAll("tbody tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent),
    );
  await render(
    proposal(
      item("paper_edits", {
        status: "failed",
        error: "paper_conflict",
        before: { remark: "预览时的备注", rating: 0 },
        after: { remark: "拟写备注", rating: 4 },
        current: { remark: "手动编辑", rating: 2 },
      }),
      item("paper_edits", {
        id: "rolled-back",
        status: "failed",
        error: "paper_conflict",
      }),
    ),
  );
  expect(host.querySelectorAll("table")).toHaveLength(1);
  expect(rows()).toEqual([
    ["备注", "手动编辑", "拟写备注"],
    ["评分", "2 / 5", "4 / 5"],
  ]);
  await render(
    proposal(
      item("annotation", {
        status: "failed",
        error: "question_conflict",
        payload: {
          action: "answer_question",
          note: "拟写批注",
          resolved: true,
          bindAnswer: true,
        },
        current: { note: "我写的批注", resolved: false, answerId: "my-answer" },
      }),
    ),
  );
  expect(rows()).toEqual([
    ["批注内容", "我写的批注", "拟写批注"],
    ["问题状态", "未解决", "已解决"],
    ["关联回答", "my-answer", "本条 AI 回复"],
  ]);
  expect(button("强制覆盖笔记")).toBeUndefined();
});

it.each([
  ["append", "追加笔记"],
  ["replace_section", "替换章节"],
  ["replace_all", "替换全文"],
])(
  "previews %s without expanding a long note in the chat",
  async (mode, label) => {
    await render(
      proposal({
        ...note.items[0],
        payload: { mode, heading: "方法", content: longContent },
      }),
    );
    expect(host.textContent).toContain(label);
    expect(host.textContent).toContain("补充实验");
    if (mode === "replace_section") expect(host.textContent).toContain("方法");
    expect(button("预览内容")!.getAttribute("aria-expanded")).toBe("false");
    await click(button("预览内容")!);
    expect(button("预览内容")!.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain(longContent);
  },
);

it("previews annotation creation and answers with their quote, note, tags and resolution", async () => {
  const annotation = {
    kind: "highlight",
    quote: "原文引句",
    note: "重点内容",
    tags: ["方法"],
  };
  await render(
    proposal(item("annotation", { payload: { action: "create", annotation } })),
  );
  for (const text of ["新建高亮", "原文引句", "重点内容", "#方法"])
    expect(host.textContent).toContain(text);
  await render(
    proposal(
      item("annotation", {
        before: { quote: "问题原文" },
        payload: {
          action: "answer_question",
          resolved: true,
          note: "答复内容",
        },
      }),
    ),
  );
  for (const text of ["回复批注问题", "已解决", "问题原文", "答复内容"])
    expect(host.textContent).toContain(text);
});

it("requires an explicit overwrite for an unsaved editor, preserving the draft before confirmation", async () => {
  vi.spyOn(api, "documentNote").mockResolvedValue({
    body: "原文",
    updatedAt: "",
  });
  const entry = getPaperNote("doc");
  const release = entry.subscribe(() => {});
  await entry.load();
  entry.edit("未保存的草稿");
  await render(note);
  await click(button("应用更改")!);
  expect(apply).not.toHaveBeenCalled();
  expect(host.textContent).toContain("未保存的本地修改");
  expect(entry.getSnapshot().body).toBe("未保存的草稿");
  await click(button("强制覆盖笔记")!);
  expect(apply).toHaveBeenCalledExactlyOnceWith({
    selectedItemIds: ["i1"],
    forceNoteOverwrite: true,
  });
  discardPaperNotes(["doc"]);
  release();
});

it("requires explicit force after a server conflict, syncs the note, and persists a separate dismissal", async () => {
  const other = { ...edits, id: "other" };
  const session = new ChatSession("doc", {
    messages: async () => [
      {
        id: "answer",
        documentId: "doc",
        role: "assistant",
        content: "",
        createdAt: "",
        proposals: [note, other],
      },
    ],
    stream: async () => {},
  });
  const result = {
    updatedDocuments: [],
    updatedNotes: [],
    updatedAnnotations: [],
  };
  const conflict: ActionProposal = {
    ...note,
    items: [{ ...note.items[0], status: "failed", error: "note_conflict" }],
  };
  const applied: ActionProposal = {
    ...note,
    status: "applied",
    items: [{ ...note.items[0], status: "applied" }],
  };
  const dismissed: ActionProposal = { ...other, status: "dismissed" };
  vi.spyOn(api, "documentNote").mockResolvedValue({
    body: "当前笔记",
    updatedAt: "",
  });
  const editor = getPaperNote("doc");
  const release = editor.subscribe(() => {});
  const confirm = vi
    .spyOn(api, "applyChatProposal")
    .mockResolvedValueOnce({ ...result, proposal: conflict })
    .mockResolvedValueOnce({
      ...result,
      proposal: applied,
      updatedNotes: [{ documentId: "doc", body: "覆盖结果", updatedAt: "now" }],
    });
  const ignore = vi
    .spyOn(api, "dismissChatProposal")
    .mockResolvedValue({ proposal: dismissed });
  try {
    await editor.load();
    await session.load();
    await act(async () =>
      root.render(
        <AssistantPanel
          session={session}
          empty={null}
          extras={() => null}
          references={() => null}
          onRegenerate={() => {}}
        />,
      ),
    );
    await click(button("应用更改")!);
    expect(confirm).toHaveBeenCalledExactlyOnceWith("p", {
      selectedItemIds: ["i1"],
    });
    expect(host.textContent).toContain("笔记已在提案生成后修改");
    expect(editor.getSnapshot().body).toBe("当前笔记");
    await click(button("查看覆盖后的全文")!);
    expect(host.textContent).toContain("原文\n" + longContent);
    editor.edit("另一个本地草稿");
    await click(button("强制覆盖笔记")!);
    expect(confirm).toHaveBeenNthCalledWith(2, "p", {
      selectedItemIds: ["i1"],
      forceNoteOverwrite: true,
    });
    expect(editor.getSnapshot()).toMatchObject({
      body: "覆盖结果",
      status: "saved",
    });
    expect(button("强制覆盖笔记")).toBeUndefined();
    await click(button("忽略")!);
    expect(ignore).toHaveBeenCalledExactlyOnceWith("other");
    expect(session.getSnapshot().messages[0].proposals).toEqual([
      applied,
      dismissed,
    ]);
    expect(host.textContent).toContain("已忽略");
  } finally {
    discardPaperNotes(["doc"]);
    release();
    session.dispose();
  }
});

it("reconciles a live preview and mentions with history, then synchronizes a confirmed result", async () => {
  const annotations = vi.fn();
  const mentions = [
    { kind: "document" as const, id: "doc", label: "目标论文" },
  ];
  const preview = proposal(
    item("annotation", {
      payload: {
        action: "create",
        annotation: { kind: "note", quote: "原文" },
      },
    }),
  );
  const updated = { ...preview, status: "applied" as const };
  const updatedDocument = paper({ id: "doc", title: "论文", noteCount: 1 });
  const previousDocument = { ...updatedDocument, noteCount: 0 };
  const other = { ...updatedDocument, id: "other" };
  const state = useReaderStore.getState();
  useReaderStore.setState({
    documents: [previousDocument, other],
    active: previousDocument,
  });
  const annotation = { id: "a", documentId: "doc", kind: "note" } as Annotation;
  const confirm = vi.spyOn(api, "applyChatProposal").mockResolvedValue({
    proposal: updated,
    updatedDocuments: [updatedDocument],
    updatedNotes: [],
    updatedAnnotations: [annotation],
  });
  let emit!: Parameters<ChatTransport["stream"]>[3],
    finish!: () => void,
    userId = "";
  const history: Message[] = [];
  const session = new ChatSession("doc", {
    messages: async () => history,
    stream: async (_id, input, _signal, callback) => {
      userId = input.userMessageId!;
      emit = callback;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
  });
  try {
    await session.load();
    await act(async () =>
      root.render(
        <AssistantPanel
          session={session}
          empty={null}
          extras={() => null}
          references={() => null}
          onRegenerate={() => {}}
          onAnnotationsUpdated={annotations}
        />,
      ),
    );
    let sent!: Promise<void>;
    await act(async () => {
      sent = session.send({
        prompt: "整理",
        context: "",
        provider: "api",
        references: [],
        attachments: [],
        mentions,
      });
      emit({ event: "proposal", data: preview });
    });
    expect(host.textContent).toContain("@目标论文");
    expect(button("应用更改")!.disabled).toBe(true);
    history.push(
      {
        id: userId,
        documentId: "doc",
        role: "user",
        content: "整理",
        mentions,
        createdAt: "",
      },
      {
        id: "answer",
        documentId: "doc",
        role: "assistant",
        content: "",
        proposals: [preview],
        createdAt: "",
      },
    );
    await act(async () => {
      emit({ event: "done", data: { ok: true } });
      finish();
      await sent;
    });
    expect(host.textContent).toContain("@目标论文");
    expect(host.querySelectorAll('[aria-label="批注修改"]')).toHaveLength(1);
    await click(button("应用更改")!);
    expect(confirm).toHaveBeenCalledExactlyOnceWith("p", {
      selectedItemIds: ["i1"],
    });
    expect(host.textContent).toContain("已应用");
    expect(session.getSnapshot().messages[1].proposals).toEqual([updated]);
    expect(useReaderStore.getState().documents).toEqual([
      updatedDocument,
      other,
    ]);
    expect(useReaderStore.getState().active).toBe(updatedDocument);
    expect(annotations).toHaveBeenCalledExactlyOnceWith([annotation]);
  } finally {
    session.dispose();
    useReaderStore.setState(state);
  }
});
