// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import type {
  ActionProposal,
  AIConfig,
  LibraryChatSession,
  Message,
  SourceReference,
} from "@neoread/core";
import { useReaderStore } from "../store";
import { paper } from "./fixtures";
import LibraryAgentPanel from "./LibraryAgentPanel";
import { useLibraryComposers, usePaperUI } from "./state";

vi.mock("../chat/MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("../ProviderIdentity", () => ({
  ProviderIcon: () => null,
  ProviderGlyph: () => null,
}));

const connection = { url: "", model: "", hasKey: false };
const config: AIConfig = {
  primary: "codex",
  models: { codex: "test" },
  capabilities: {},
  api: connection,
  textAPI: connection,
  imageAPI: connection,
  efforts: { codex: { test: "high" } },
  webSearch: {
    provider: "keenable",
    url: "https://example.test",
    hasKey: false,
  },
};
const docs = [
  paper({ id: "pdf", title: "模型结构", folders: ["方法"], tags: ["图谱"] }),
  paper({ id: "epub", type: "epub", title: "模型评估", folders: ["实验"] }),
];
const saved = (
  id: string,
  title: string,
  folder: string,
): LibraryChatSession => ({
  id,
  title,
  scope: { mode: "filtered", folder, label: `分类：${folder}` },
  provider: "codex",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
});
const refs: SourceReference[] = [
  {
    documentId: "pdf",
    sourceId: "pdf-b1",
    text: "权重",
    location: { type: "pdf", page: 3, x: 0.2, y: 0.6 },
  },
  {
    documentId: "epub",
    sourceId: "epub-b2",
    text: "阈值",
    location: {
      type: "epub",
      href: "eval.xhtml",
      order: { chapter: 2, block: 0 },
      blockId: "b2",
      start: 3,
      end: 5,
    },
  },
];
const proposed: ActionProposal = {
  id: "mark",
  kind: "paper_edits",
  status: "pending",
  createdAt: "",
  items: [
    {
      id: "i",
      documentId: "pdf",
      kind: "paper_edits",
      summary: "标记模型结构",
      payload: { addTags: ["已核对"] },
    },
  ],
};
const history: Message[] = [
  {
    id: "answer",
    documentId: "",
    role: "assistant",
    content: "比较结果",
    references: refs,
    proposals: [proposed],
    createdAt: "",
    usage: {
      inputTokens: 80,
      cachedInputTokens: 40,
      outputTokens: 20,
      totalTokens: 100,
    },
  },
];

let host: HTMLDivElement, root: Root;
const button = (label: string) =>
  host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const click = (el: HTMLElement) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    el.click();
  });
const render = () =>
  act(async () =>
    root.render(<LibraryAgentPanel documents={docs} visible={docs} />),
  );
async function select(title: string) {
  await click(button("选择会话"));
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((item) => item.textContent?.includes(title));
  expect(option).toBeDefined();
  await click(option!);
}
const previousAnimations = Element.prototype.getAnimations;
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
  vi.spyOn(api, "agentModels").mockResolvedValue([]);
  vi.spyOn(api, "aiConfig").mockResolvedValue(config);
  vi.spyOn(api, "customPromptPreferences").mockResolvedValue({ prompts: [] });
  vi.spyOn(api, "libraryChatMessages").mockResolvedValue({
    messages: [],
    latestRun: null,
  });
  useReaderStore.setState({
    aiConfig: config,
    aiModelSaving: false,
    documents: docs,
    active: null,
    libraryPreferences: { mode: "papers" },
    linkTarget: null,
  });
  usePaperUI.setState({
    view: "folder:方法",
    query: "",
    picking: false,
    picked: new Set(),
    tagFilter: { match: "all", tags: [] },
  });
  useLibraryComposers.setState({ composers: {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Element.prototype.getAnimations = previousAnimations;
});

it("keeps every saved session selectable across sidebar changes and patches only the selected session's scope", async () => {
  const methods = saved("methods", "方法比较", "方法");
  const results = saved("results", "结果比较", "实验");
  const list = vi
    .spyOn(api, "libraryChatSessions")
    .mockResolvedValue([methods, results]);
  const update = vi
    .spyOn(api, "updateLibraryChatSession")
    .mockImplementation(async (id, patch) => ({
      ...(id === methods.id ? methods : results),
      ...patch,
    }));
  await render();
  await select(results.title);
  expect(host.querySelector('[aria-label="对话范围"]')?.textContent).toContain(
    "分类：实验",
  );
  await act(async () => usePaperUI.getState().setView("tag:图谱"));
  expect(button("选择会话").textContent).toContain(results.title);
  await click(button("选择会话"));
  const options = document.querySelector('[role="listbox"]')!;
  expect(options.textContent).toContain(methods.title);
  expect(options.textContent).toContain(results.title);
  await click(
    [...options.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes(results.title),
    )!,
  );
  expect(update).not.toHaveBeenCalled();
  await click(button("切换到全部论文"));
  expect(update).toHaveBeenCalledWith("results", { scope: { mode: "all" } });
  const applyFilter = [...host.querySelectorAll("button")].find(
    (el) => el.textContent === "使用当前筛选",
  )!;
  await click(applyFilter);
  expect(update).toHaveBeenCalledWith("results", {
    scope: expect.objectContaining({ mode: "filtered", tags: ["图谱"] }),
  });
  expect(list).toHaveBeenCalled();
});

it("applies a library answer's proposal to the reader store and opens both native citation locations", async () => {
  const thread = saved("evidence", "跨论文引用", "方法");
  vi.spyOn(api, "libraryChatSessions").mockResolvedValue([thread]);
  vi.mocked(api.libraryChatMessages).mockResolvedValue({
    messages: history,
    latestRun: null,
  });
  vi.spyOn(api, "processing").mockResolvedValue(
    docs.map((doc) => ({
      documentId: doc.id,
      phase: "ready",
      status: "complete",
      pagesDone: 1,
      pagesTotal: 1,
      translationsDone: 0,
      translationsTotal: 0,
      detail: "",
      updatedAt: "",
    })),
  );
  const validate = vi
    .spyOn(api, "validateEvidence")
    .mockResolvedValue({ valid: true });
  const changed = { ...docs[0], tags: ["已核对"] };
  const apply = vi.spyOn(api, "applyChatProposal").mockResolvedValue({
    proposal: { ...proposed, status: "applied" },
    updatedAnnotations: [],
    updatedNotes: [],
    updatedDocuments: [changed],
  });
  await render();
  await select(thread.title);
  expect(host.textContent).toContain("100 tokens · 缓存 50%");
  const applyButton = [...host.querySelectorAll("button")].find(
    (el) => el.textContent === "应用更改",
  )!;
  await click(applyButton);
  expect(apply).toHaveBeenCalledWith("mark", { selectedItemIds: ["i"] });
  expect(useReaderStore.getState().documents).toEqual([changed, docs[1]]);
  for (const [i, reference] of refs.entries()) {
    const jump = [
      ...host.querySelectorAll<HTMLButtonElement>(
        '[aria-label="引用论文"] button',
      ),
    ].find((el) => el.textContent?.includes(docs[i].title))!;
    expect(jump.textContent).toContain(i === 0 ? "第 3 页" : "第 3 章");
    await click(jump);
    expect(validate).toHaveBeenCalledWith(
      docs[i].id,
      "answer",
      reference.sourceId,
      expect.any(AbortSignal),
    );
    expect(useReaderStore.getState().active?.id).toBe(docs[i].id);
    expect(useReaderStore.getState().linkTarget).toEqual({
      id: docs[i].id,
      reference: { location: reference.location, text: reference.text },
    });
  }
});

it("sends the selected skill, structured mention, effort and search choice with the first turn", async () => {
  const sessions: LibraryChatSession[] = [];
  const messages: Message[] = [];
  vi.spyOn(api, "skills").mockResolvedValue([
    { name: "review", description: "评审", source: "agents" },
  ]);
  vi.spyOn(api, "libraryChatSessions").mockImplementation(async () => sessions);
  vi.mocked(api.libraryChatMessages).mockImplementation(async () => ({
    messages,
    latestRun: null,
  }));
  const create = vi
    .spyOn(api, "createLibraryChatSession")
    .mockImplementation(async (request) => {
      const session = {
        ...saved(request!.id!, "新会话", "方法"),
        scope: request!.scope!,
      };
      sessions.push(session);
      return session;
    });
  const stream = vi
    .spyOn(api, "streamLibraryChat")
    .mockImplementation(async (sessionId, turn, _signal, emit) => {
      messages.push(
        {
          id: turn.userMessageId!,
          sessionId,
          documentId: "",
          role: "user",
          content: turn.question!,
          mentions: turn.mentions,
          skill: turn.skill,
          createdAt: "",
        },
        {
          id: "reply",
          sessionId,
          documentId: "",
          role: "assistant",
          content: "回答",
          createdAt: "",
        },
      );
      emit({ event: "done", data: { ok: true } });
    });
  await render();
  await click(button("新建会话"));
  const input = host.querySelector("textarea")!;
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.setSelectionRange(value.length, value.length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const enter = () =>
    act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await act(async () => input.focus());
  await type("/rev");
  await enter();
  await type("比较 @模型结构");
  await enter();
  expect(input.value).toBe("比较 ");
  expect(create).not.toHaveBeenCalled();
  await click(button("联网搜索"));
  await click(button("发送问题"));
  expect(create).toHaveBeenCalledOnce();
  expect(stream).toHaveBeenCalledExactlyOnceWith(
    sessions[0].id,
    expect.objectContaining({
      question: "比较",
      skill: "review",
      mentions: [{ kind: "document", id: "pdf", label: "模型结构" }],
      effort: "high",
      webSearch: false,
    }),
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(host.querySelector("textarea")!.value).toBe("");
  expect(host.querySelectorAll(".chat-message.user")).toHaveLength(1);
  expect(host.querySelector(".chat-message.user")?.textContent).toContain(
    "@模型结构",
  );
  expect(host.querySelector(".chat-message.assistant")?.textContent).toContain(
    "回答",
  );
});
