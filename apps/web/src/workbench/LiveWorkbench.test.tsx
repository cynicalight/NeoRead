// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { api, watchChatRun } from "@neoread/api";
import { defaultTheme } from "@neoread/core";
import { toast } from "sonner";
import type * as Sonner from "sonner";
import type * as NeoReadAPI from "@neoread/api";
import type {
  AIConfig,
  ChatRun,
  DocumentChatSession,
  Message,
  WorkbenchArtifactDetail,
  WorkbenchAutomation,
  WorkbenchAutomationRun,
  WorkbenchFolderPlan,
} from "@neoread/core";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import { DocumentTabs, ReadingWorkspaces } from "../DocumentTabs";
import { paper } from "../papers/fixtures";
import { useReaderStore } from "../store";
import { LiveWorkbench } from "./LiveWorkbench";
import { WorkbenchActivityProvider, WorkbenchTaskList } from "./WorkbenchActivity";
import { createWorkbenchComposerStore } from "./composer-store";

vi.mock("@lobehub/icons", () => import("../provider-icons.test-fixtures"));
vi.mock("@neoread/api", async (importOriginal) => {
  const original = await importOriginal<typeof NeoReadAPI>();
  return {
    ...original,
    api: {
      ...original.api,
      aiConfig: vi.fn(),
      agentModels: vi.fn(async () => []),
      chatSessions: vi.fn(),
      chatSession: vi.fn(),
      customPromptPreferences: vi.fn(async () => ({ prompts: [] })),
      skills: vi.fn(async () => []),
      createChatSession: vi.fn(),
      forkChatSession: vi.fn(),
      updateChatSession: vi.fn(),
      startChatRun: vi.fn(),
      steerChatRun: vi.fn(),
      resolveChatApproval: vi.fn(),
      sessionMessages: vi.fn(),
      chatWorkspaces: vi.fn(async () => []),
      defaultChatWorkDirectory: vi.fn(),
      chooseChatWorkDirectory: vi.fn(),
      registerChatWorkspace: vi.fn(),
      renameChatWorkspace: vi.fn(),
      deleteChatWorkspaceSessions: vi.fn(),
      deleteChatSession: vi.fn(),
      removeChatWorkspace: vi.fn(),
      workbenchActivity: vi.fn(),
      dismissWorkbenchActivity: vi.fn(),
      workbenchArtifacts: vi.fn(async () => []),
      workbenchArtifact: vi.fn(),
      workbenchArtifactFile: vi.fn(),
      saveWorkbenchArtifact: vi.fn(),
      deleteWorkbenchReport: vi.fn(),
      workbenchAutomations: vi.fn(async () => []),
      createWorkbenchAutomation: vi.fn(),
      workbenchAutomationRuns: vi.fn(async () => []),
      workbenchAutomationRunsForSession: vi.fn(async () => []),
      runWorkbenchAutomation: vi.fn(),
      deleteWorkbenchAutomation: vi.fn(),
    },
    watchChatRun: vi.fn(),
  };
});
vi.mock("sonner", async (importOriginal) => {
  const original = await importOriginal<typeof Sonner>();
  vi.spyOn(original.toast, "error").mockReturnValue(0);
  return original;
});
vi.mock("../ModelSelector", () => ({ ModelSelector: () => null }));
vi.mock("../Workspace", () => ({ Workspace: () => null }));
vi.mock("../chat/MessageMarkdown", () => ({
  MessageMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

function workbenchScenario(
  scenario: "create" | "report" | "resave" | "sidebar" | "activity" | "scope",
  composerStore = createWorkbenchComposerStore(),
) {
  vi.clearAllMocks();
  const previousReader = useReaderStore.getState();
  const sessionId = `global-ui-${scenario}`;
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
  const getAnimations = Element.prototype.getAnimations;
  Element.prototype.getAnimations = () => [];
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const catalog: DocumentChatSession[] = [];
  const transcript: Message[] = [];
  function updateCatalogSession(
    id: string,
    update: (current: DocumentChatSession) => DocumentChatSession,
  ) {
    const index = catalog.findIndex((item) => item.id === id);
    const current = catalog[index];
    if (!current) throw new Error(`Missing test session ${id}`);
    const updated = update(current);
    catalog[index] = updated;
    return updated;
  }
  const config = { primary: "api", models: {}, capabilities: {} } as AIConfig;
  useReaderStore.setState({
    documents: [],
    aiConfig: config,
    aiModelSaving: false,
  });
  vi.mocked(api.aiConfig).mockResolvedValue(config);
  vi.mocked(api.chatSessions).mockImplementation(async () => [...catalog]);
  vi.mocked(api.chatSession).mockImplementation(async (id) => catalog.find((item) => item.id === id)!);
  vi.mocked(api.sessionMessages).mockImplementation(async (_doc, id) =>
    transcript.filter((message) => message.sessionId === id),
  );
  vi.mocked(api.createChatSession).mockImplementation(
    async (_id, _provider, _title, workspaceId) => {
      const item: DocumentChatSession = {
        id: sessionId,
        documentId: "",
        title: "新会话",
        hasMessages: false,
        provider: "api",
        createdAt: "",
        updatedAt: "",
        workDirectory:
          workspaceId === "research" ? "/tmp/research" : "/tmp/default-workspace",
        workPermission: "default",
      };
      catalog.push(item);
      return item;
    },
  );
  const research = {
    id: "research",
    directory: "/tmp/research",
    name: "research",
    isDefault: false,
  };
  let workspaceCatalog = [
    {
      id: "default",
      directory: "/tmp/default-workspace",
      name: "默认工作区",
      isDefault: true,
    },
    {
      id: "empty",
      directory: "/tmp/empty",
      name: "empty",
      isDefault: false,
    },
  ];
  if (scenario !== "create") {
    workspaceCatalog.push(research);
    const userMessageId = `question-${sessionId}`;
    const latestRun: ChatRun = {
      id: `completed-${sessionId}`, sessionId, documentId: "", userMessageId,
      provider: "api", status: "completed", startedAt: "",
    };
    catalog.push({
      id: sessionId, documentId: "", provider: "api", title: "查看工作区",
      createdAt: "", updatedAt: "", workDirectory: research.directory,
      workPermission: "read-only", latestRun,
    });
    transcript.push(
      { id: userMessageId, documentId: "", sessionId, role: "user", content: "查看工作区", createdAt: "" },
      { id: "global-answer", documentId: "", sessionId, role: "assistant", content: "读取了工作区文件", createdAt: "" },
    );
  }
  vi.mocked(api.chatWorkspaces).mockImplementation(async () => workspaceCatalog);
  vi.mocked(api.chooseChatWorkDirectory).mockResolvedValue({
    directory: "/tmp/research",
  });
  vi.mocked(api.registerChatWorkspace).mockImplementation(async () => {
    workspaceCatalog = [...workspaceCatalog, research];
    return research;
  });
  vi.mocked(api.renameChatWorkspace).mockImplementation(async (id, name) => {
    const updated = { ...workspaceCatalog.find((item) => item.id === id)!, name };
    workspaceCatalog = workspaceCatalog.map((item) =>
      item.id === id ? updated : item,
    );
    return updated;
  });
  vi.mocked(api.removeChatWorkspace).mockImplementation(async (id) => {
    workspaceCatalog = workspaceCatalog.filter((item) => item.id !== id);
    return { ok: true };
  });
  vi.mocked(api.deleteChatWorkspaceSessions).mockImplementation(async (id) => {
    const workspace = workspaceCatalog.find((item) => item.id === id)!;
    const kept = catalog.filter((session) => session.workDirectory !== workspace.directory);
    const deleted = catalog.length - kept.length;
    catalog.splice(0, catalog.length, ...kept);
    return { deleted };
  });
  const initialDraft = { title: "初版检查报告", content: "初稿的检查结果" };
  const revisedDraft = { title: "工作区检查报告", content: "修订后的检查结果" };
  const report: WorkbenchArtifactDetail = {
    id: "saved-report",
    title: revisedDraft.title,
    source: "manual",
    kind: "markdown",
    createdAt: "2026-12-07T00:00:00Z",
    sessionId: sessionId,
    messageId: scenario === "sidebar" ? "global-answer" : "revised-report",
    workspaceId: "research",
    workspaceName: "research",
    content: revisedDraft.content,
    available: true,
  };
  vi.mocked(api.workbenchArtifacts).mockResolvedValue(scenario === "sidebar" ? [report] : []);
  let finishSave!: () => void;
  const savingReport = new Promise<void>((resolve) => { finishSave = resolve; });
  vi.mocked(api.saveWorkbenchArtifact).mockReset()
    .mockRejectedValueOnce(new Error("暂时无法保存报告"))
    .mockImplementation(async () => {
      await savingReport;
      vi.mocked(api.workbenchArtifacts).mockResolvedValue([report]);
      return report;
    });
  vi.mocked(api.workbenchArtifact).mockResolvedValue(report);
  if (scenario === "resave") {
    transcript.push({
      id: "revised-report", documentId: "", sessionId, role: "assistant",
      content: "请审阅报告。", workbenchReportDraft: revisedDraft, createdAt: "",
    });
    const other = { ...report, id: "other", title: "另一份报告", messageId: "global-answer" };
    const list = vi.mocked(api.workbenchArtifacts).mockResolvedValue([other]);
    let saves = 0;
    vi.mocked(api.saveWorkbenchArtifact).mockReset().mockImplementation(async () => {
      const saved = { ...report, id: `saved-${++saves}` };
      list.mockResolvedValue([saved, other]);
      return saved;
    });
    vi.mocked(api.deleteWorkbenchReport).mockReset()
      .mockRejectedValueOnce(new Error("删除失败"))
      .mockImplementation(async () => { list.mockResolvedValue([other]); });
  }
  vi.mocked(api.updateChatSession).mockImplementation(
    async (_id, sessionId, patch) => updateCatalogSession(sessionId, (current) => ({
      ...current,
      workPermission: patch.workPermission ?? current.workPermission,
      workExtensions: patch.workPermission === "default" ? false : patch.workExtensions ?? current.workExtensions,
      pinned: patch.pinned ?? current.pinned,
    })),
  );
  let run: ChatRun;
  let finishRevision!: () => void;
  const revisingReport = new Promise<void>((resolve) => { finishRevision = resolve; });
  // This test target uses ES2022, before Promise.withResolvers.
  let confirmInstruction!: () => void;
  const instructionAccepted = new Promise<void>((resolve) => { confirmInstruction = resolve; });
  vi.mocked(api.steerChatRun).mockReset()
    .mockRejectedValueOnce(new Error("无法发送补充指令"))
    .mockImplementationOnce(async (_document, _session, _run, input) => {
      await instructionAccepted;
      return { ...input, status: "queued" };
    })
    .mockImplementationOnce(async (_document, _session, _run, input) => ({
      ...input,
      status: "queued",
    }));
  vi.mocked(api.startChatRun).mockImplementation(
    async (documentId, sessionId, input) => {
      run = {
        id: `global-run-${transcript.length}`,
        sessionId,
        documentId,
        userMessageId: input.userMessageId!,
        provider: "api",
        status: "running",
        startedAt: "",
      };
      updateCatalogSession(sessionId, (current) => ({
        ...current,
        title: current.latestRun ? current.title : input.prompt,
        hasMessages: true,
        latestRun: run,
      }));
      transcript.push({
        id: run.userMessageId,
        documentId,
        sessionId,
        role: "user",
        content: input.prompt,
        libraries: input.libraries,
        documentIds: input.documentIds,
        skill: input.skill,
        createdAt: "",
      });
      return run;
    },
  );
  vi.mocked(watchChatRun).mockImplementation(
    async (_document, _session, _run, _signal, emit) => {
      const prompt = transcript.at(-1)?.content;
      const revision = prompt === "补充检查结果";
      const drafted = prompt === "起草检查报告";
      if (revision) await revisingReport;
      const content = drafted || revision ? "请审阅报告。" : "读取了工作区文件";
      emit({ event: "delta", data: { text: content } });
      transcript.push({
        id: revision ? "revised-report" : drafted ? "initial-report" :
          transcript.some((message) => message.id === "global-answer") ? `answer-${run.id}` : "global-answer",
        documentId: run.documentId,
        sessionId: run.sessionId,
        role: "assistant",
        content,
        workbenchReportDraft: revision ? revisedDraft : drafted ? initialDraft : undefined,
        createdAt: "",
      });
      updateCatalogSession(run.sessionId, (current) => ({
        ...current,
        latestRun: { ...run, status: "completed" },
      }));
      emit({ event: "done", data: { ok: true } });
    },
  );
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) =>
        el.getAttribute("aria-label") === name ||
        el.textContent.trim() === name,
    );
  const click = async (name: string) => {
    const el = button(name);
    expect(el, name).toBeDefined();
    await act(async () => el!.click());
  };
  const clickMenuItem = async (name: string) => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((el) => el.textContent.trim() === name);
    expect(item, name).toBeDefined();
    await act(async () => item!.click());
  };
  // The outputs page opens on the default workspace; these reports live in others.
  const openArtifacts = async () => {
    await click("产出");
    await click("选择工作区：默认工作区");
    await clickMenuItem("全部工作区");
  };
  const typeInput = async (input: HTMLInputElement, text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!
        .set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const activeDraftRow = () =>
    [...host.querySelectorAll('[aria-label="工作区会话"] [aria-current="page"]')].find(
      (item) => item.textContent.trim() === "新会话",
    );
  const composerInput = () =>
    host.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入消息"]')!;
  const typeMessage = async (text: string) => {
    const input = composerInput();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
        .set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const enter = async (options?: KeyboardEventInit) => {
    await act(async () => {
      composerInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options }),
      );
    });
  };
  const send = async (text: string) => {
    await typeMessage(text);
    await click("发送");
  };
  const review = (id: string) =>
    host.querySelector(`[data-message-id="${id}"] section[aria-labelledby]`)!;
  const approval = (id: string) =>
    [...review(id).querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "确认保存",
    );
  const openSettings = vi.fn();
  const openAbout = vi.fn();
  onTestFinished(async () => {
    await act(async () => {
      finishRevision();
      confirmInstruction();
      finishSave();
      root.unmount();
    });
    host.remove();
    Element.prototype.getAnimations = getAnimations;
    useReaderStore.setState(previousReader);
    vi.unstubAllGlobals();
  });
  const mount = async () => {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <LiveWorkbench
            active
            composerStore={composerStore}
            onSettings={openSettings}
            onAbout={openAbout}
            onQuickFind={() => {}}
          />
        </TooltipProvider>,
      ),
    );
  };
  return { root, transcript, host, button, click, clickMenuItem, openArtifacts, typeInput, activeDraftRow, composerInput, typeMessage, enter, send, review, approval, openSettings, openAbout, catalog, initialDraft, revisedDraft, finishSave, finishRevision, confirmInstruction, sessionId, mount };
}

it("keeps history without runs, drafts and live tasks while hiding renamed empty sessions", async () => {
  const store = createWorkbenchComposerStore();
  const { catalog, mount, host } = workbenchScenario("sidebar", store);
  const history = catalog[0]!;
  const run = history.latestRun!;
  history.title = "默认会话";
  history.hasMessages = true;
  history.latestRun = undefined;
  const empty = { ...history, id: "empty-reader", documentId: "paper", title: "已改名", hasMessages: false };
  catalog.push(
    empty,
    { ...empty, id: "empty-new", title: "新会话", documentId: "" },
    { ...empty, id: "draft", title: "保留草稿" },
    { ...empty, id: "running", title: "执行中", latestRun: { ...run, sessionId: "running", status: "running" } },
    { ...empty, id: "finished", title: "无消息的已结束任务", latestRun: { ...run, sessionId: "finished" } },
  );
  store.setState({ drafts: { draft: { prompt: "待发送" } } });
  await mount();
  const rows = host.querySelector('[aria-label="工作区会话"]')!;
  expect(rows.textContent).toContain("默认会话");
  expect(rows.textContent).not.toContain("已改名");
  expect(rows.textContent).not.toContain("新会话");
  expect(rows.textContent).not.toContain("无消息的已结束任务");
  expect(rows.textContent).toContain("执行中");
  expect(rows.textContent).toContain("保留草稿");
  await act(async () => store.setState({ drafts: {} }));
  expect(rows.textContent).not.toContain("保留草稿");
});

it("mentions a document without limiting tools or changing sessions when filtering history", async () => {
  const { catalog, sessionId, mount, click, button, send, typeMessage, composerInput } =
    workbenchScenario("scope");
  const first = paper({ id: "focus-a", title: "论文 A" });
  const second = paper({ id: "focus-b", title: "论文 B" });
  catalog[0]!.relatedDocumentIds = [first.id];
  catalog.push({
    ...catalog[0]!, id: "secondary", title: "论文 B 的相关会话",
    latestRun: undefined, relatedDocumentIds: [second.id],
  });
  useReaderStore.setState({ documents: [first, second] });
  await mount();
  expect(button("只看已归档会话")).toBeUndefined();
  expect(button("论文 B 的相关会话")).toBeDefined();
  await click("查看工作区");
  await typeMessage("对比");
  await click("提及文档");
  await act(async () => document.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')!.click());
  expect(composerInput().value).toBe("对比@《论文 A》 ");
  expect(api.startChatRun).not.toHaveBeenCalled();
  await click("按文档筛选会话");
  await click(second.title);
  expect(button("查看工作区")).toBeUndefined();
  expect(button("论文 B 的相关会话")).toBeDefined();
  await click("工作区操作：research");
  const menu = document.querySelector<HTMLElement>('[role="menu"][data-open]')!;
  const bulk = [...menu.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === "删除全部会话");
  expect(bulk?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(composerInput().value).toBe("对比@《论文 A》 ");
  await click("发送");
  expect(api.startChatRun).toHaveBeenLastCalledWith("", sessionId, expect.objectContaining({ prompt: "对比@《论文 A》" }));
  await send("再搜索论文 B");
  for (const [, , input] of vi.mocked(api.startChatRun).mock.calls) {
    expect(input.focusedDocumentId).toBeFalsy();
    expect(input.libraries).toBeUndefined();
    expect(input.documentIds).toBeUndefined();
  }
  expect(api.createChatSession).not.toHaveBeenCalled();
});

it("keeps a deduplicated workbench scope across turns until its documents are removed", async () => {
  const { mount, typeMessage, enter, composerInput, button, click, send, sessionId } = workbenchScenario("create");
  useReaderStore.setState({
    documents: [
      paper({ id: "a", title: "甲", folders: ["方法/检索", "方法/排序"], tags: ["NLP"] }),
      paper({ id: "b", title: "乙", library: "books", tags: ["nlp"] }),
      paper({ id: "c", title: "丙", tags: ["NLP"], deletedAt: "now" }),
    ],
  });
  await mount();
  await typeMessage("总结@方法");
  await enter();
  expect(composerInput().value).toBe("总结");
  expect(button("移除《甲》")).toBeDefined();
  await typeMessage("总结#nlp");
  await enter({ key: "Tab" });
  expect(button("移除《乙》")).toBeDefined();
  expect(api.startChatRun).not.toHaveBeenCalled();
  await enter();
  expect(api.startChatRun).toHaveBeenLastCalledWith("", sessionId,
    expect.objectContaining({ prompt: "总结", documentIds: ["a", "b"] }));
  await click("移除《甲》");
  await send("再查一次");
  expect(vi.mocked(api.startChatRun).mock.calls.at(-1)?.[2].documentIds).toEqual(["b"]);
  await click("移除《乙》");
  await send("查全部");
  expect(vi.mocked(api.startChatRun).mock.calls.at(-1)?.[2].documentIds).toBeUndefined();
});

it("keeps the document query open when typing @C# and inserts the title", async () => {
  const { mount, typeMessage, enter, composerInput } = workbenchScenario("create");
  useReaderStore.setState({ documents: [paper({ title: "C# in Depth" })] });
  await mount();
  await typeMessage("查阅@C");
  await typeMessage("查阅@C#");
  expect(composerInput().hasAttribute("aria-controls")).toBe(true);
  await enter();
  expect(composerInput().value).toBe("查阅@《C# in Depth》 ");
  expect(api.startChatRun).not.toHaveBeenCalled();
});

it("selects a C# category and still recognizes a later tag trigger", async () => {
  const { mount, typeMessage, enter, composerInput, button } = workbenchScenario("create");
  useReaderStore.setState({ documents: [
    paper({ id: "a", title: "语言基础", folders: ["C#"] }),
    paper({ id: "b", title: "开发实践", tags: ["编程"] }),
  ] });
  await mount();
  await typeMessage("总结@C#");
  expect(composerInput().hasAttribute("aria-controls")).toBe(true);
  await enter();
  expect(composerInput().value).toBe("总结");
  expect(button("移除《语言基础》")).toBeDefined();
  await typeMessage("总结@C# #编程");
  await enter();
  expect(composerInput().value).toBe("总结@C# ");
  expect(button("移除《开发实践》")).toBeDefined();
  expect(button("移除《语言基础》")).toBeDefined();
});

it.each(["@", "#"])("corrects a %s query in place without consuming the following text", async (prefix) => {
  const { mount, composerInput, typeMessage, enter, button } = workbenchScenario("create");
  useReaderStore.setState({ documents: [paper({ title: "甲", folders: ["检索实验"], tags: ["检索实验"] })] });
  await mount();
  const input = composerInput();
  await act(async () => input.focus());
  await typeMessage("总结的结果");
  const edit = async (query: string, caret: number) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
        .set!.call(input, "总结" + prefix + query + "的结果");
      input.setSelectionRange(caret, caret);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await edit("检索试验", 7);
  expect(input.hasAttribute("aria-controls")).toBe(true);
  await enter();
  expect(api.startChatRun).not.toHaveBeenCalled();
  await enter({ key: "ArrowLeft" });
  await act(async () => {
    input.setSelectionRange(6, 6);
    input.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }));
  });
  expect(input.hasAttribute("aria-controls")).toBe(false);
  await edit("检索验", 5);
  await edit("检索实验", 6);
  await enter({ isComposing: true });
  expect(button("移除《甲》")).toBeUndefined();
  await enter();
  expect(input.value).toBe("总结的结果");
  expect(button("移除《甲》")).toBeDefined();
});

it("distinguishes same-name smart categories by rule and respects each library's child setting", async () => {
  const { mount, typeMessage, enter, button, composerInput } = workbenchScenario("create");
  useReaderStore.setState({
    libraryPreferences: {
      papers: { subcategoryItems: false, smartCategories: [
        { id: "first", name: "综述", tags: ["NLP"] },
        { id: "second", name: "综述", tags: ["NLP", "RAG"] },
      ] },
      books: { subcategoryItems: true },
    },
    documents: [
      paper({ id: "a", title: "甲", folders: ["专题/论文"], tags: ["nlp"] }),
      paper({ id: "b", title: "乙", tags: ["NLP", "RAG"] }),
      paper({ id: "c", title: "丙", library: "books", folders: ["专题/读物"], tags: ["NLP", "RAG"] }),
    ],
  });
  await mount();
  await typeMessage("对比@综述");
  const selected = () => document.getElementById(composerInput().getAttribute("aria-activedescendant")!)!;
  expect(selected().textContent).toContain("#NLP");
  await enter({ key: "ArrowDown" });
  expect(selected().textContent).toContain("#NLP #RAG");
  await enter({ keyCode: 229 });
  expect(button("移除《乙》")).toBeUndefined();
  await enter();
  expect(button("移除《甲》")).toBeUndefined();
  expect(button("移除《乙》")).toBeDefined();
  expect(button("移除《丙》")).toBeUndefined();
  await typeMessage("对比@专题");
  await act(async () => selected().click());
  expect(button("移除《甲》")).toBeUndefined();
  expect(button("移除《丙》")).toBeDefined();
  await typeMessage("/im");
  await enter();
  expect(composerInput().value).toBe("/import ");
  expect(button("移除《乙》")).toBeDefined();
});

it("allows 32 unique documents and rejects an oversized union intact", async () => {
  const { mount, typeMessage, enter, composerInput, host, click } = workbenchScenario("create");
  const documents = Array.from({ length: 33 }, (_, i) =>
    paper({ id: String(i), title: String(i), tags: i === 0 ? ["甲"] : i === 32 ? ["乙"] : ["甲", "乙"] }),
  );
  useReaderStore.setState({ documents });
  await mount();
  await typeMessage("总结#甲");
  await enter();
  await typeMessage("总结#甲");
  await enter();
  expect(composerInput().value).toBe("总结");
  await typeMessage("总结#乙");
  const option = document.getElementById(composerInput().getAttribute("aria-activedescendant")!)!;
  expect(option.getAttribute("aria-disabled")).toBe("true");
  expect(option.textContent).toContain("最多选 32 份");
  await act(async () => option.click());
  await enter();
  expect(composerInput().value).toBe("总结#乙");
  expect(host.querySelectorAll('[aria-label="文档范围"] button')).toHaveLength(32);
  await enter({ key: "Escape" });
  await act(async () => useReaderStore.setState({ documents: documents.slice(1) }));
  await click("发送");
  expect(toast.error).toHaveBeenCalledWith("所选文档已移动或不可用，请检查本轮范围。");
  expect(api.startChatRun).not.toHaveBeenCalled();
});

it("leaves headings, email, dismissed tags and command arguments as text", async () => {
  const { mount, typeMessage, composerInput, enter } = workbenchScenario("create");
  await mount();
  for (const text of ["# 标题", "mail@host.com", "/import /tmp/#file.pdf"]) {
    await typeMessage(text);
    expect(composerInput().hasAttribute("aria-controls")).toBe(false);
  }
  await typeMessage("总结#未知");
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain("没有匹配的资料");
  await enter({ key: "Escape" });
  expect(composerInput().value).toBe("总结#未知");
  expect(composerInput().hasAttribute("aria-controls")).toBe(false);
});

it("keeps independent unsent drafts when opening a search from another view", async () => {
  const store = createWorkbenchComposerStore();
  const { mount, click, clickMenuItem, composerInput, typeMessage } =
    workbenchScenario("create", store);
  await mount();
  await typeMessage("整理批注");
  await click("产出");
  await act(async () => store.getState().requestDraft("搜索论文 A"));
  expect(composerInput().value).toBe("搜索论文 A");
  await typeMessage("搜索论文 A 的修订版");
  await act(async () => store.getState().requestDraft("搜索论文 B"));
  expect(composerInput().value).toBe("搜索论文 B");
  await click("其他草稿");
  await clickMenuItem("整理批注");
  expect(composerInput().value).toBe("整理批注");
  await click("其他草稿");
  await clickMenuItem("搜索论文 A 的修订版");
  expect(composerInput().value).toBe("搜索论文 A 的修订版");
  expect(api.createChatSession).not.toHaveBeenCalled();
  expect(api.startChatRun).not.toHaveBeenCalled();
});

it("acknowledges only visible saved turns after sidebar scroll and a historical task jump", async () => {
  const { root, host, sessionId, transcript, catalog, click, send } =
    workbenchScenario("activity");
  const latest = catalog[0]!.latestRun!;
  transcript[0]!.chatRun = latest;
  const earlier = ["first", "second", "third"].map((id) => ({
    ...latest,
    id,
    userMessageId: "question-" + id,
  }));
  transcript.unshift(
    ...earlier.flatMap((chatRun): Message[] => [
      { ...transcript[0]!, id: chatRun.userMessageId, chatRun },
      { ...transcript[1]!, id: "answer-" + chatRun.id, content: chatRun.id },
    ]),
  );
  const dismissed = new Set<string>();
  const dismiss = vi
    .mocked(api.dismissWorkbenchActivity)
    .mockImplementation(async (id) => {
      dismissed.add(id);
      return undefined;
    });
  vi.mocked(api.workbenchActivity).mockImplementation(async () => {
    const runs = [...earlier, latest];
    const current = catalog[0]!.latestRun!;
    if (current.id !== latest.id) runs.push(current);
    return runs
      .filter((run) => !dismissed.has(run.id))
      .map((run) => ({
        runId: run.id,
        questionId: run.userMessageId,
        sessionId,
        title: run.id,
        workspace: "research",
        directory: "",
        startedAt: "2026-01-01T00:00:00Z",
        completed: run.status === "completed",
      }));
  });
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.useFakeTimers();
  const previous = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  onTestFinished(() => {
    vi.useRealTimers();
    focus.mockRestore();
    hidden.mockRestore();
    if (previous)
      Object.defineProperty(Element.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });
  const observed = new Map<Element, IntersectionObserverCallback>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(row: Element) {
        observed.set(row, this.callback);
      }
      unobserve(row: Element) {
        observed.delete(row);
      }
      disconnect() {
        for (const [row, callback] of observed) {
          if (callback === this.callback) observed.delete(row);
        }
      }
    },
  );
  const intersect = (id: string, visible: boolean) => {
    const row = host.querySelector('[data-message-id="' + id + '"]')!;
    observed.get(row)?.(
      [
        {
          target: row,
          isIntersecting: visible,
          intersectionRatio: visible ? 1 : 0,
        } as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    );
  };
  const show = async (id: string) => {
    intersect(id, true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
  };
  await act(async () =>
    root.render(
      <TooltipProvider>
        <WorkbenchActivityProvider enabled>
          <WorkbenchTaskList onOpen={() => {}} />
          <LiveWorkbench
            active
            composerStore={createWorkbenchComposerStore()}
            onSettings={() => {}}
            onAbout={() => {}}
            onQuickFind={() => {}}
          />
        </WorkbenchActivityProvider>
      </TooltipProvider>,
    ),
  );
  expect(dismiss).not.toHaveBeenCalled();
  await click("查看工作区");
  intersect("answer-first", true);
  intersect("answer-first", false);
  await show("global-answer");
  expect([...dismissed]).toEqual([latest.id]);
  focus.mockReturnValue(false);
  await show("answer-second");
  expect(dismiss).toHaveBeenCalledTimes(1);
  focus.mockReturnValue(true);
  intersect("answer-second", true);
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(dismiss).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await show("answer-second");
  expect([...dismissed]).toEqual([latest.id, "second"]);

  const jump = host.querySelector<HTMLButtonElement>('button[title="first"]')!;
  await act(async () => jump.click());
  await show("answer-first");
  expect([...dismissed]).toEqual([latest.id, "second", "first"]);
  await send("起草检查报告");
  await show("initial-report");
  expect([...dismissed]).toEqual([
    latest.id,
    "second",
    "first",
    catalog[0]!.latestRun!.id,
  ]);
  expect(host.querySelector('button[title="third"]')).not.toBeNull();
});

async function selectFullAccess(click: (name: string) => Promise<void>) {
  await click("工作区权限，当前为默认权限");
  const item = document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="完全权限"]')!;
  await act(async () => item.click());
}

it("resolves the full access directory on send, keeps a denied draft and sends with default permissions without a grant", async () => {
  const { mount, click, send, composerInput, button } = workbenchScenario("create");
  vi.mocked(api.chatWorkspaces).mockResolvedValue([]);
  vi.mocked(api.defaultChatWorkDirectory).mockResolvedValue({ directory: "/tmp/default-workspace" });
  await mount();
  expect(button("工作区权限，当前为默认权限")?.textContent).toContain("默认权限");
  await selectFullAccess(click);
  expect(api.defaultChatWorkDirectory).not.toHaveBeenCalled();
  await send("保留这条草稿");
  const dialog = document.querySelector('[role="alertdialog"]');
  expect(dialog?.textContent).toContain("/tmp/default-workspace");
  expect(dialog?.textContent).toContain("工作区外的文件");
  await click("取消");
  expect(api.createChatSession).not.toHaveBeenCalled();
  expect(api.startChatRun).not.toHaveBeenCalled();
  expect(composerInput().value).toBe("保留这条草稿");
  await click("工作区权限，当前为完全权限");
  await act(async () => document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="默认权限"]')!.click());
  expect(button("工作区权限，当前为默认权限")).toBeDefined();
  expect(api.updateChatSession).not.toHaveBeenCalled();
  expect(api.startChatRun).not.toHaveBeenCalled();
  await click("发送");
  expect(api.startChatRun).toHaveBeenCalledWith("", expect.any(String), expect.objectContaining({ prompt: "保留这条草稿" }));
  expect(api.updateChatSession).not.toHaveBeenCalled();
});

it("does not send or grant access when a workspace is missing or changes after confirmation", async () => {
  const { mount, click, send, composerInput } = workbenchScenario("create");
  vi.mocked(api.chatWorkspaces).mockResolvedValue([]);
  vi.mocked(api.defaultChatWorkDirectory)
    .mockRejectedValueOnce(new Error("默认工作区不可用"))
    .mockResolvedValueOnce({ directory: "/tmp/old" });
  await mount();
  await selectFullAccess(click);
  await send("检查文件");
  expect(toast.error).toHaveBeenCalledWith("默认工作区不可用");
  expect(api.createChatSession).not.toHaveBeenCalled();
  await click("发送");
  await click("信任并发送");
  expect(toast.error).toHaveBeenCalledWith("工作区或权限已变化，请重新确认。");
  expect(api.updateChatSession).not.toHaveBeenCalled();
  expect(api.startChatRun).not.toHaveBeenCalled();
  expect(composerInput().value).toBe("检查文件");
});

it("keeps the first turn local if the created session has no workspace", async () => {
  const { mount, send, composerInput } = workbenchScenario("create");
  vi.mocked(api.createChatSession).mockResolvedValueOnce({
    id: "unassigned", documentId: "", title: "新会话", provider: "api",
    createdAt: "", updatedAt: "", workPermission: "default",
  });
  await mount();
  await send("检查论文");
  expect(toast.error).toHaveBeenCalledWith("工作区已不可用，请选择其他工作区。");
  expect(api.updateChatSession).not.toHaveBeenCalled();
  expect(api.startChatRun).not.toHaveBeenCalled();
  expect(composerInput().value).toBe("检查论文");
});
it.each(["permission", "directory"])("resumes the same draft after %s failure and catalog polling", async (failure) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { mount, send, click, button, composerInput, catalog } = workbenchScenario("create");
  const id = `unfinished-${failure}`;
  const directory = failure === "permission" ? "/tmp/default-workspace" : "/tmp/actual";
  vi.mocked(api.createChatSession).mockImplementationOnce(async () => {
    const session: DocumentChatSession = {
      id, documentId: "", title: "新会话", provider: "api", createdAt: "", updatedAt: "",
      workDirectory: directory, workPermission: "default",
    };
    catalog.push(session);
    return session;
  });
  if (failure === "permission")
    vi.mocked(api.updateChatSession).mockRejectedValueOnce(new Error("权限未保存"));
  await mount();
  await selectFullAccess(click);
  await send("检查工作区");
  await click("信任并发送");
  expect(toast.error).toHaveBeenCalledWith(failure === "permission" ? "权限未保存" : "工作区或权限已变化，请重新确认。");
  const polls = vi.mocked(api.chatSessions).mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(vi.mocked(api.chatSessions).mock.calls.length).toBeGreaterThan(polls);
  expect(composerInput().value).toBe("检查工作区");
  expect(button("工作区权限，当前为完全权限")).toBeDefined();
  await click("发送");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(directory);
  await click("取消");
  expect(api.startChatRun).not.toHaveBeenCalled();
  expect(api.updateChatSession).toHaveBeenCalledTimes(failure === "permission" ? 1 : 0);
  expect(composerInput().value).toBe("检查工作区");
  await click("发送");
  await click("信任并发送");
  expect(api.createChatSession).toHaveBeenCalledTimes(1);
  expect(api.deleteChatSession).not.toHaveBeenCalled();
  expect(api.updateChatSession).toHaveBeenLastCalledWith("", id, {
    workPermission: "full-access",
    workExtensions: false,
    trustedDirectory: directory,
  });
  expect(api.startChatRun).toHaveBeenCalledExactlyOnceWith("", id, expect.objectContaining({ prompt: "检查工作区" }));
  expect(vi.mocked(api.updateChatSession).mock.invocationCallOrder.at(-1))
    .toBeLessThan(vi.mocked(api.startChatRun).mock.invocationCallOrder[0]!);
});

it("does not mistake a lost permission response for permission to send after a downgrade", async () => {
  const { mount, send, click, catalog } = workbenchScenario("create");
  vi.mocked(api.updateChatSession).mockImplementationOnce(async () => {
    catalog[0] = { ...catalog[0]!, workPermission: "full-access", workExtensions: true };
    throw new Error("响应丢失");
  });
  await mount();
  await selectFullAccess(click);
  await send("降权后再发");
  await act(async () => document.querySelector<HTMLElement>('[role="checkbox"][aria-label="信任项目扩展和 MCP"]')!.click());
  await click("信任并发送");
  expect(api.startChatRun).not.toHaveBeenCalled();
  await click("工作区权限，当前为完全权限");
  await act(async () => document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="默认权限"]')!.click());
  await click("发送");
  expect(api.createChatSession).toHaveBeenCalledTimes(1);
  expect(api.updateChatSession).toHaveBeenLastCalledWith("", catalog[0]!.id, { workPermission: "default" });
  expect(catalog[0]).toMatchObject({ workPermission: "default", workExtensions: false });
  expect(api.startChatRun).toHaveBeenCalledTimes(1);
});

it("starts a default task without granting full access and approves only its pending command", async () => {
  const { host, button, click, mount, send, sessionId } = workbenchScenario("create");
  const finish = vi.mocked(watchChatRun).getMockImplementation()!;
  let resume!: () => void;
  vi.mocked(watchChatRun).mockImplementationOnce(async (doc, threadId, turnId, signal, emit) => {
    emit({ event: "approval", data: {
      id: "shell", threadId, turnId, attemptId: "a", itemId: "item",
      name: "bash", args: { command: "printf '%s' '<script>hello</script>'" },
      deadline: new Date(Date.now() + 30_000).toISOString(),
    } });
    await new Promise<void>((resolve) => { resume = resolve; });
    emit({ event: "approval_end", data: { id: "shell", decision: "approve" } });
    await finish(doc, threadId, turnId, signal, emit);
  });
  vi.mocked(api.resolveChatApproval).mockImplementationOnce(async () => {
    resume();
    return { ok: true as const };
  });
  await mount();
  await send("检查命令");
  expect(api.updateChatSession).not.toHaveBeenCalled();
  expect(vi.mocked(api.startChatRun).mock.calls[0]![2].approvalPolicy).toBeUndefined();
  expect(host.textContent).toContain("printf '%s' '<script>hello</script>'");
  expect(host.querySelector("script")).toBeNull();
  expect(button("本会话记住此操作")).toBeUndefined();
  await click("允许一次");
  expect(api.resolveChatApproval).toHaveBeenCalledExactlyOnceWith(
    "", sessionId, "global-run-0", "shell", "approve", expect.any(AbortSignal),
  );
  expect(button("允许一次")).toBeUndefined();
  expect(host.textContent).toContain("读取了工作区文件");
});

it("registers a workspace independently and sends a global task in its group", async () => {
  const { host, button, click, clickMenuItem, activeDraftRow, send, openSettings, openAbout, sessionId, mount } = workbenchScenario("create");
  await mount();
  expect(host.textContent).toContain("今天我们来做点什么？");
  const workspaceHeading = host.querySelector("aside h2")!;
  for (const name of ["自动化任务", "产出"]) {
    expect(button(name)?.compareDocumentPosition(workspaceHeading)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  }
  const footer = host.querySelector("aside footer");
  expect(footer?.contains(button("设置")!)).toBe(true);
  expect(footer?.contains(button("指南")!)).toBe(true);
  expect(footer?.contains(button("关于 NeoRead")!)).toBe(true);
  await click("设置");
  await click("关于 NeoRead");
  expect(openSettings).toHaveBeenCalledTimes(1);
  expect(openAbout).toHaveBeenCalledTimes(1);
  await click("指南");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("工作台指南");
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await click("工作区操作：empty");
  await clickMenuItem("移除工作区");
  await click("移除工作区");
  expect(api.removeChatWorkspace).toHaveBeenCalledExactlyOnceWith("empty");
  expect(button("empty")).toBeUndefined();
  await click("自动化任务");
  expect(host.textContent).toContain("暂无自动化任务");
  await click("产出");
  expect(host.textContent).toContain("暂无产出");
  await click("默认工作区");
  expect(button("默认工作区")?.getAttribute("aria-expanded")).toBe("false");
  expect(host.textContent).toContain("暂无产出");
  await click("在默认工作区新建会话");
  expect(button("默认工作区")?.getAttribute("aria-expanded")).toBe("true");
  expect(activeDraftRow()).toBeDefined();
  await click("添加工作区");
  expect(api.registerChatWorkspace).toHaveBeenCalledExactlyOnceWith(
    "/tmp/research",
  );
  expect(api.createChatSession).not.toHaveBeenCalled();
  expect(button("research")?.getAttribute("aria-current")).toBe("location");
  expect(activeDraftRow()).toBeDefined();
  await selectFullAccess(click);
  await send("查看工作区");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("/tmp/research");
  expect(api.updateChatSession).not.toHaveBeenCalled();
  expect(api.startChatRun).not.toHaveBeenCalled();
  const extensions = document.querySelector<HTMLElement>('[role="checkbox"][aria-label="信任项目扩展和 MCP"]')!;
  expect(extensions.getAttribute("aria-checked")).toBe("false");
  await act(async () => extensions.click());
  await click("信任并发送");
  expect(api.updateChatSession).toHaveBeenCalledExactlyOnceWith("", sessionId, {
    workPermission: "full-access",
    workExtensions: true,
    trustedDirectory: "/tmp/research",
  });
  expect(api.updateChatSession).toHaveBeenCalledBefore(vi.mocked(api.startChatRun));
  expect(api.createChatSession).toHaveBeenCalledExactlyOnceWith(
    "",
    "api",
    undefined,
    "research",
  );
  expect(api.startChatRun).toHaveBeenCalledWith(
    "",
    sessionId,
    expect.objectContaining({
      prompt: "查看工作区",
    }),
  );
  await vi.waitFor(
    () => expect(button("查看工作区")?.getAttribute("aria-current")).toBe("page"),
    { timeout: 4500 },
  );
  expect(host.querySelector('[data-message-id="global-answer"]')?.textContent).toContain("读取了工作区文件");
  expect(button("保存为产出")).toBeUndefined();
  expect(button("确认保存")).toBeUndefined();
});

it("steers an active report revision and only saves the latest approved draft", async () => {
  const store = createWorkbenchComposerStore();
  const { host, button, click, openArtifacts, typeMessage, composerInput, enter, send, review, approval, catalog, initialDraft, revisedDraft, finishSave, finishRevision, confirmInstruction, sessionId, mount } = workbenchScenario("report", store);
  await mount();
  await click("查看工作区");
  await send("起草检查报告");
  expect(review("initial-report").textContent).toContain(initialDraft.title);
  expect(review("initial-report").textContent).toContain(initialDraft.content);
  expect(approval("initial-report")?.disabled).toBe(false);
  await click("产出");
  expect(host.textContent).toContain("暂无产出");
  expect(api.saveWorkbenchArtifact).not.toHaveBeenCalled();
  await click("查看工作区");
  expect(button("继续修改")).toBeUndefined();

  // Changing library tabs must not silently narrow the conversation.
  await act(async () =>
    useReaderStore.setState({ libraryPreferences: { mode: "books" } }),
  );
  await send("补充检查结果");
  expect(approval("initial-report")?.disabled).toBe(true);
  expect(api.startChatRun).toHaveBeenLastCalledWith(
    "",
    sessionId,
    expect.objectContaining({ prompt: "补充检查结果" }),
  );
  const revisionInput = vi.mocked(api.startChatRun).mock.calls.at(-1)?.[2];
  expect(revisionInput?.libraries).toBeUndefined();
  expect(revisionInput?.documentIds).toBeUndefined();
  expect(button("停止生成")).toBeDefined();
  expect(button("发送")).toBeUndefined();
  await typeMessage("  请核对第二项  ");
  await act(async () => store.getState().requestDraft("查找另一篇论文"));
  expect(composerInput().value).toBe("查找另一篇论文");
  expect(button("停止生成")).toBeUndefined();
  await click("查看工作区");
  expect(button("停止生成")).toBeDefined();
  expect(composerInput().value).toBe("  请核对第二项  ");
  const watches = vi.mocked(watchChatRun).mock.calls.length;
  await enter({ isComposing: true });
  await enter({ shiftKey: true });
  expect(api.steerChatRun).not.toHaveBeenCalled();
  await enter();
  expect(toast.error).toHaveBeenCalledWith("无法发送补充指令");
  expect(composerInput().value).toBe("  请核对第二项  ");
  await enter();
  await enter();
  expect(api.steerChatRun).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.steerChatRun).mock.calls[1]?.slice(0, 4)).toEqual([
    "",
    sessionId,
    catalog[0]?.latestRun?.id,
    { id: expect.any(String), text: "请核对第二项" },
  ]);
  await typeMessage("再检查第三项");
  await act(async () => confirmInstruction());
  expect(composerInput().value).toBe("再检查第三项");
  await enter();
  expect(composerInput().value).toBe("");
  expect(button("停止生成")).toBeDefined();
  expect(api.startChatRun).toHaveBeenCalledTimes(2);
  expect(watchChatRun).toHaveBeenCalledTimes(watches);
  await act(async () => finishRevision());
  expect(review("initial-report").textContent).toContain(initialDraft.content);
  expect(approval("initial-report")).toBeUndefined();
  expect(review("revised-report").textContent).toContain(revisedDraft.content);
  await click("确认保存");
  expect(review("revised-report").querySelector('[role="alert"]')?.textContent).toContain("暂时无法保存报告");
  const approve = approval("revised-report")!;
  await act(async () => {
    approve.click();
    approve.click();
  });
  expect(button("正在保存…")?.disabled).toBe(true);
  expect(api.saveWorkbenchArtifact).toHaveBeenCalledTimes(2);
  expect(api.saveWorkbenchArtifact).toHaveBeenLastCalledWith(sessionId, "revised-report");
  await act(async () => finishSave());
  expect(review("revised-report").textContent).toContain("已保存报告");
  expect(button("确认保存")).toBeUndefined();
  await openArtifacts();
  expect(host.querySelector('[aria-label="产出预览"]')).toBeNull();
  expect(button("工作区检查报告")?.textContent).not.toContain("保存");
  await click("工作区检查报告");
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(host.querySelector('[aria-label="产出预览"]')?.textContent).toContain(revisedDraft.content);
  expect(host.querySelector('[aria-label="产出预览"]')?.textContent).not.toContain("保存");
});

it("allows saving the same draft again only after its report is deleted without reloading", async () => {
  const { button, click, openArtifacts, approval, review, sessionId, mount } = workbenchScenario("resave");
  await mount();
  await click("查看工作区");
  await click("确认保存");
  expect(review("revised-report").textContent).toContain("已保存报告");
  await openArtifacts();
  await click("删除报告「工作区检查报告」");
  await click("取消");
  expect(api.deleteWorkbenchReport).not.toHaveBeenCalled();
  await click("删除报告「工作区检查报告」");
  await click("删除报告");
  expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("无法删除报告");
  await click("取消");
  await click("查看工作区");
  expect(approval("revised-report")).toBeUndefined();
  expect(review("revised-report").textContent).toContain("已保存报告");

  await openArtifacts();
  await click("删除报告「工作区检查报告」");
  await click("删除报告");
  expect(button("工作区检查报告")).toBeUndefined();
  expect(button("另一份报告")).toBeDefined();
  await click("查看工作区");
  const saveAgain = approval("revised-report")!;
  await act(async () => {
    saveAgain.click();
    saveAgain.click();
  });
  expect(api.saveWorkbenchArtifact).toHaveBeenCalledTimes(2);
  expect(api.saveWorkbenchArtifact).toHaveBeenLastCalledWith(sessionId, "revised-report");
  expect(review("revised-report").textContent).toContain("已保存报告");
  await openArtifacts();
  expect(button("工作区检查报告")).toBeDefined();
  expect(button("另一份报告")).toBeDefined();
});

it("preserves workspace navigation and report provenance through deleting all workspace sessions", async () => {
  const { host, button, click, openArtifacts, clickMenuItem, typeInput, activeDraftRow, sessionId, mount } = workbenchScenario("sidebar");
  await mount();
  await click("查看工作区");
  expect(button("查看工作区")?.getAttribute("aria-current")).toBe("page");
  expect(activeDraftRow()).toBeUndefined();
  expect(api.createChatSession).not.toHaveBeenCalled();
  await click("research");
  expect(button("research")?.getAttribute("aria-expanded")).toBe("false");
  expect(button("查看工作区")).toBeUndefined();
  expect(
    host.querySelector('[data-message-id="global-answer"]'),
  ).not.toBeNull();
  await click("research");
  expect(button("查看工作区")?.getAttribute("aria-current")).toBe("page");
  const openTooltip = () =>
    document.querySelector('[role="tooltip"][data-open]');
  const hoverEvents = ["pointerover", "mouseover", "mouseenter", "mousemove"];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (const [name, label] of [
      ["在research新建会话", "新建会话"],
      ["删除：查看工作区", "删除"],
      ["置顶：查看工作区", "置顶"],
      ["会话操作：查看工作区", "更多操作"],
    ] as const) {
      const trigger = button(name)!;
      await act(async () => {
        for (const type of hoverEvents) {
          trigger.dispatchEvent(new MouseEvent(type, { bubbles: true }));
        }
        await vi.advanceTimersByTimeAsync(499);
      });
      expect(openTooltip()).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(openTooltip()?.textContent.trim()).toBe(label);
      await act(async () => {
        trigger.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(openTooltip()).toBeNull();
    }
  } finally {
    vi.useRealTimers();
  }
  await click("会话操作：查看工作区");
  const actionMenu = document.querySelector('[role="menu"]')!;
  expect(actionMenu.textContent).toContain("重命名");
  await act(async () => {
    actionMenu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await click("置顶：查看工作区");
  expect(api.updateChatSession).toHaveBeenCalledWith("", sessionId, {
    pinned: true,
  });
  expect(button("取消置顶：查看工作区")).toBeDefined();
  expect(
    host.querySelector('[data-message-id="global-answer"]')?.textContent,
  ).toContain("读取了工作区文件");
  expect(
    host.querySelector('aside[aria-label="任务上下文"]')?.textContent,
  ).toContain("参考资料");
  await click("工作区操作：research");
  await clickMenuItem("重命名工作区");
  await typeInput(
    document.querySelector<HTMLInputElement>('input[aria-label="工作区名称"]')!,
    "研究资料",
  );
  await click("保存");
  expect(api.renameChatWorkspace).toHaveBeenCalledExactlyOnceWith(
    "research",
    "研究资料",
  );
  expect(button("研究资料")).toBeDefined();
  vi.mocked(api.updateChatSession).mockClear();
  await click("工作区操作：研究资料");
  await clickMenuItem("删除全部会话");
  const dialog = document.querySelector('[role="alertdialog"]');
  expect(dialog?.textContent).toContain("删除全部会话？");
  expect(dialog?.textContent).toContain("无法恢复");
  await click("删除全部会话");
  expect(api.deleteChatWorkspaceSessions).toHaveBeenCalledExactlyOnceWith(
    "research",
  );
  expect(api.updateChatSession).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(button("查看工作区")).toBeUndefined());
  expect(host.querySelector('[data-message-id="global-answer"]')).toBeNull();
  expect(activeDraftRow()).toBeUndefined();
  expect(host.querySelector(".workbench-trash-nav")).toBeNull();
  await openArtifacts();
  await click("工作区检查报告");
  await click("来源对话");
  expect(host.querySelector('[aria-label="产出预览"]')).not.toBeNull();
  expect(host.querySelector('[data-message-id="global-answer"]')).toBeNull();
});

it.each([true, false])("recovers a pending draft after workspace deletion (deleted: %s)", async (deleted) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { mount, click, clickMenuItem, send, composerInput, button, catalog } = workbenchScenario("sidebar");
  const history = catalog[0]!;
  let next = 0;
  vi.mocked(api.createChatSession).mockImplementation(async (_doc, provider, _title, workspaceId) => {
    const session: DocumentChatSession = {
      id: `draft-${deleted}-${++next}`, documentId: "", title: "新会话", provider,
      createdAt: "", updatedAt: "", workPermission: "default",
      workDirectory: workspaceId === "research" ? "/tmp/research" : "/tmp/default-workspace",
    };
    catalog.push(session);
    return session;
  });
  vi.mocked(api.updateChatSession)
    .mockRejectedValueOnce(new Error("权限未保存"))
    .mockRejectedValueOnce(new Error("权限未保存"));
  await mount();
  await selectFullAccess(click);
  await send("默认工作区的草稿");
  await click("信任并发送");
  const other = catalog[1]!;
  await click("在research新建会话");
  await selectFullAccess(click);
  await send("研究草稿");
  await click("信任并发送");
  const pending = catalog[2]!;
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  await click("工作区操作：research");
  await clickMenuItem("删除全部会话");
  if (!deleted) vi.mocked(api.deleteChatWorkspaceSessions).mockRejectedValueOnce(new Error("删除失败"));
  vi.mocked(api.chatSessions).mockRejectedValueOnce(new Error("列表暂不可用"));
  await click("删除全部会话");
  if (!deleted) {
    expect(toast.error).toHaveBeenCalledWith("删除失败");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await click("发送");
  }
  expect(toast.error).toHaveBeenCalledWith("列表暂不可用");
  expect(api.startChatRun).not.toHaveBeenCalled();
  expect(api.createChatSession).toHaveBeenCalledTimes(2);
  await click("在默认工作区新建会话");
  expect(composerInput().value).toBe("默认工作区的草稿");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  await click("在research新建会话");
  expect(composerInput().value).toBe("研究草稿");
  expect(button("工作区权限，当前为完全权限")).toBeDefined();
  await click("发送");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("/tmp/research");
  await click("取消");
  expect(api.createChatSession).toHaveBeenCalledTimes(2);
  expect(api.startChatRun).not.toHaveBeenCalled();
  await click("发送");
  await click("信任并发送");
  const target = deleted ? `draft-${deleted}-3` : pending.id;
  expect(api.createChatSession).toHaveBeenCalledTimes(deleted ? 3 : 2);
  expect(api.updateChatSession).toHaveBeenLastCalledWith("", target, {
    workPermission: "full-access", trustedDirectory: "/tmp/research", workExtensions: false,
  });
  expect(api.startChatRun).toHaveBeenCalledExactlyOnceWith("", target, expect.objectContaining({ prompt: "研究草稿" }));
  expect(catalog.includes(history)).toBe(!deleted);
  expect(catalog).toContain(other);
  expect(api.deleteChatSession).not.toHaveBeenCalled();
  await click("在默认工作区新建会话");
  expect(composerInput().value).toBe("默认工作区的草稿");
  await click("发送");
  await click("信任并发送");
  expect(api.startChatRun).toHaveBeenLastCalledWith("", other.id, expect.objectContaining({ prompt: "默认工作区的草稿" }));
  expect(api.createChatSession).toHaveBeenCalledTimes(deleted ? 3 : 2);
});
it("copies, forks and permanently deletes sessions after confirmation", async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const writeClipboardText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("neoreadDesktop", { writeClipboardText });
  const previousAnimations = Element.prototype.getAnimations;
  Element.prototype.getAnimations = () => [];
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const workspace = { id: "session-menu-workspace", name: "会话资料", directory: "/tmp/session-menu", isDefault: true };
  const original: DocumentChatSession = {
    id: "session-menu-source-a1",
    documentId: "",
    title: "来源会话",
    provider: "api",
    workDirectory: workspace.directory,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    automation: true,
  };
  const fork: DocumentChatSession = {
    ...original,
    id: "session-menu-independent-fork-b2",
    title: "来源会话（分叉）",
    updatedAt: "2026-12-02T00:00:00Z",
    automation: false,
  };
  const catalog = [original];
  let finishFork!: (session: DocumentChatSession) => void;
  const pendingFork = new Promise<DocumentChatSession>((resolve) => { finishFork = resolve; });
  vi.mocked(api.aiConfig).mockResolvedValue({ primary: "api", models: {}, capabilities: {} } as AIConfig);
  vi.mocked(api.chatWorkspaces).mockResolvedValue([workspace]);
  vi.mocked(api.chatSessions).mockImplementation(async () => [...catalog]);
  vi.mocked(api.chatSession).mockImplementation(async (id) => catalog.find((item) => item.id === id)!);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  vi.mocked(api.forkChatSession)
    .mockRejectedValueOnce(new Error("此会话尚无已完成的回复"))
    .mockReturnValueOnce(pendingFork);
  vi.mocked(api.deleteChatSession).mockImplementation(async (_documentId, id) => {
    catalog.splice(catalog.findIndex((item) => item.id === id), 1);
    return { ok: true };
  });

  const button = (name: string, scope: ParentNode = host) =>
    [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.getAttribute("aria-label") === name || el.textContent.trim() === name,
    );
  const menu = () => document.querySelector<HTMLElement>('[role="menu"][data-open]')!;
  const menuItem = (name: string, scope: ParentNode = document) =>
    [...scope.querySelectorAll<HTMLElement>(
      '[role="menu"][data-open] [role="menuitem"], [role="menu"][data-open] [role="menuitemradio"]',
    )].find((el) => el.textContent.trim() === name);
  const click = async (el: HTMLElement | undefined) => {
    expect(el).toBeDefined();
    await act(async () => el!.click());
  };
  const openOriginalActions = () => click(button(`会话操作：${original.title}`));

  try {
    await act(async () => root.render(
      <TooltipProvider>
        <LiveWorkbench
          active
          composerStore={createWorkbenchComposerStore()}
          onSettings={() => {}}
          onAbout={() => {}}
          onQuickFind={() => {}}
        />
      </TooltipProvider>,
    ));
    expect(host.querySelector(".workbench-trash-nav")).toBeNull();
    const originalButton = await vi.waitFor(() => {
      const item = button(original.title);
      expect(item).toBeDefined();
      return item!;
    }, { timeout: 4500 });
    await act(async () => originalButton.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: 40,
      clientY: 20,
    })));
    const contextPopup = document.querySelector('[data-slot="context-menu-content"]');
    expect(contextPopup).not.toBeNull();
    expect(contextPopup!.textContent).not.toContain("归档");
    const copy = [...contextPopup!.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((el) => el.textContent.trim() === "复制 Session ID");
    await click(copy);
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(original.id);
    expect(button(original.title)?.getAttribute("aria-current")).toBeNull();

    await openOriginalActions();
    await click(menuItem("分叉会话"));
    expect(toast.error).toHaveBeenCalledWith("此会话尚无已完成的回复");
    expect(button(original.title)).toBeDefined();
    expect(button(fork.title)).toBeUndefined();

    await openOriginalActions();
    await click(menuItem("分叉会话"));
    await openOriginalActions();
    expect(menuItem("分叉会话")?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => menu().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ));
    expect(vi.mocked(api.forkChatSession).mock.calls).toEqual([[original.id], [original.id]]);
    await act(async () => {
      catalog.push(fork);
      finishFork(fork);
    });
    expect(button(fork.title)?.getAttribute("aria-current")).toBe("page");
    expect(button(original.title)).toBeDefined();
    expect(button(fork.title)?.closest(".workbench-workspace-group")).toBe(
      button(original.title)?.closest(".workbench-workspace-group"),
    );

    await openOriginalActions();
    expect(menuItem("删除")).toBeDefined();
    expect(menuItem("归档")).toBeUndefined();
    expect(menuItem("移到回收站")).toBeUndefined();
    await act(async () => menu().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ));

    // Cancelling the confirmation keeps the session.
    await click(button(`删除：${original.title}`));
    const dialog = () => document.querySelector('[role="alertdialog"]');
    expect(dialog()?.textContent).toContain("删除会话？");
    expect(dialog()?.textContent).toContain(`“${original.title}”中的所有对话将被删除，且无法恢复。`);
    await act(async () => dialog()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ));
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(api.deleteChatSession).not.toHaveBeenCalled();

    await click(button("更多会话操作"));
    await click(menuItem("删除"));
    await click(button("删除", document));
    expect(api.deleteChatSession).toHaveBeenCalledExactlyOnceWith("", fork.id);
    expect(api.updateChatSession).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(button(fork.title)).toBeUndefined());
    expect(button(original.title)).toBeDefined();
    expect(host.querySelector('[aria-current="page"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Element.prototype.getAnimations = previousAnimations;
    vi.unstubAllGlobals();
  }
});

it("keeps an unsent automation draft after a rejected save and opens the exact historical turn", async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const previousAnimations = Element.prototype.getAnimations;
  Element.prototype.getAnimations = () => [];
  const previousScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const workspace = { id: "task-workspace", name: "论文汇总区", directory: "/tmp/workbench-review", isDefault: true };
  const unconfigured = { url: "", model: "", hasKey: false };
  const config: AIConfig = {
    primary: "api",
    models: { api: "local-model" },
    capabilities: {},
    api: unconfigured,
    textAPI: unconfigured,
    imageAPI: unconfigured,
  };
  useReaderStore.setState({ documents: [], aiConfig: config, aiModelSaving: false });
  vi.mocked(api.aiConfig).mockResolvedValue(config);
  vi.mocked(api.chatWorkspaces).mockResolvedValue([workspace]);
  const when = "2026-12-07T09:00:00Z";
  const session: DocumentChatSession = {
    id: "automated-transcript",
    documentId: "",
    title: "任务专用对话",
    automation: true,
    provider: "api",
    createdAt: when,
    updatedAt: when,
    workPermission: "read-only",
    workDirectory: workspace.directory,
  };
  const run: WorkbenchAutomationRun = {
    id: "automation-occurrence",
    automationId: "import-summary",
    sessionId: session.id,
    chatRunId: "import-summary-chat-run",
    userMessageId: "historical-question",
    status: "completed",
    trigger: "manual",
    scheduledAt: when,
    startedAt: when,
    finishedAt: when,
  };
  const file: WorkbenchArtifactDetail = {
    id: "changed-file",
    title: "已生成的摘录",
    filename: "Paper-Notes.txt",
    source: "agent",
    kind: "file",
    available: false,
    changed: true,
    mediaType: "text/plain",
    sessionId: session.id,
    chatRunId: run.chatRunId,
    automationRunId: run.id,
    createdAt: when,
  };
  let tasks: WorkbenchAutomation[] = [];
  let rejectSave!: (error: Error) => void;
  const pendingSave = new Promise<WorkbenchAutomation>((_resolve, reject) => {
    rejectSave = reject;
  });
  const history: WorkbenchAutomationRun[] = [];
  vi.mocked(api.chatSessions).mockImplementation(async () => history.length ? [session] : []);
  vi.mocked(api.chatSession).mockResolvedValue(session);
  vi.mocked(api.workbenchAutomations).mockImplementation(async () => [...tasks]);
  vi.mocked(api.workbenchAutomationRuns).mockImplementation(async () => [...history]);
  vi.mocked(api.workbenchAutomationRunsForSession).mockImplementation(async () => [...history]);
  vi.mocked(api.workbenchArtifacts).mockImplementation(async () => history.length ? [file] : []);
  vi.mocked(api.workbenchArtifact).mockResolvedValue(file);
  const messages: Message[] = [
    { id: "historical-question", documentId: "", role: "user", content: "首次记录", createdAt: when },
    { id: "historical-answer", documentId: "", role: "assistant", content: "历史摘要", createdAt: when },
    { id: "later-question", documentId: "", role: "user", content: "稍后的问题", createdAt: when },
    { id: "later-answer", documentId: "", role: "assistant", content: "不同的回答", createdAt: when },
  ];
  vi.mocked(api.sessionMessages).mockImplementation(async () => [...messages]);
  vi.mocked(api.startChatRun).mockImplementation(async (_documentId, sessionId, input) => {
    const userMessageId = input.userMessageId!;
    messages.push({ id: userMessageId, documentId: "", sessionId, role: "user", content: input.prompt, createdAt: when });
    return { id: "manual-follow-up", documentId: "", sessionId, userMessageId, provider: "api", status: "running", startedAt: when };
  });
  vi.mocked(watchChatRun).mockImplementation(async (_documentId, sessionId, chatRunId, _signal, emit) => {
    expect(chatRunId).toBe("manual-follow-up");
    const content = "上一轮的自动摘要包含两处引用。";
    emit({ event: "delta", data: { text: content } });
    messages.push({ id: "manual-follow-up-answer", documentId: "", sessionId, role: "assistant", content, createdAt: when });
    emit({ event: "done", data: { ok: true } });
  });
  vi.mocked(api.createWorkbenchAutomation)
    .mockReturnValueOnce(pendingSave)
    .mockImplementation(async (input) => {
      const task: WorkbenchAutomation = { ...input, id: run.automationId, status: "enabled", createdAt: when, updatedAt: when };
      tasks = [task];
      return task;
    });
  vi.mocked(api.runWorkbenchAutomation).mockImplementation(async () => {
    history.push(run);
    return run;
  });
  vi.mocked(api.deleteWorkbenchAutomation).mockImplementation(async () => {
    tasks = tasks.map((task) => ({ ...task, status: "deleted" }));
  });
  const findButton = (name: string, parent: ParentNode = document) =>
    Array.from(parent.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.getAttribute("aria-label") === name || button.textContent.trim() === name,
    );
  const click = async (name: string, parent?: ParentNode) => {
    const button = findButton(name, parent);
    expect(button, name).toBeDefined();
    await act(async () => button!.click());
  };
  const taskAction = async (name: string) => {
    await click("更多任务操作");
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((element) => element.textContent.trim() === name);
    expect(item, name).toBeDefined();
    await act(async () => item!.click());
  };
  try {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <LiveWorkbench
            active
            composerStore={createWorkbenchComposerStore()}
            onSettings={() => {}}
            onAbout={() => {}}
            onQuickFind={() => {}}
          />
        </TooltipProvider>,
      ),
    );
    const editor = () =>
      host.querySelector<HTMLFormElement>("form.workbench-automation-editor")!;
    await click("自动化任务");
    expect(host.querySelector('[aria-label="自动化任务详情"]')).toBeNull();
    await click("新建任务");
    expect(editor()).not.toBeNull();
    expect(editor().textContent).not.toContain("联网搜索");
    expect(editor().textContent).not.toContain("将回答保存为产出");
    await click("关闭任务编辑");
    expect(editor()).toBeNull();
    await click("在论文汇总区新建会话");
    const prompt = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入消息"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(prompt, "整理新导入论文");
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("自动化任务");
    await click("新建任务");
    expect(editor()).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const fill = async (selector: string, value: string, type: typeof HTMLInputElement | typeof HTMLTextAreaElement) => {
      const field = editor().querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(type.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await fill('input[aria-label="任务名称"]', "整理新导入论文", HTMLInputElement);
    await fill('textarea[aria-label="任务指令"]', "整理新导入论文", HTMLTextAreaElement);
    const choose = async (field: string, name: string) => {
      await click(field, editor());
      const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((item) => item.textContent === name)!;
      expect(option, name).toBeDefined();
      await act(async () => {
        option.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        option.click();
      });
    };
    await choose("工作区", workspace.name);
    await choose("触发方式", "导入论文时");
    await click("保存", editor());
    await click("产出");
    await click("自动化任务");
    await click("新建任务");
    expect(findButton("正在保存…", editor())?.disabled).toBe(true);
    await act(async () => rejectSave(new Error("工作区暂时不可用")));
    expect(editor().querySelector('[role="alert"]')?.textContent).toContain("工作区暂时不可用");
    expect(editor().querySelector<HTMLTextAreaElement>('textarea[aria-label="任务指令"]')?.value).toBe("整理新导入论文");
    await click("保存", editor());
    expect(api.startChatRun).not.toHaveBeenCalled();
    expect(tasks[0]).toMatchObject({
      prompt: "整理新导入论文", workspaceId: workspace.id, model: "local-model",
      target: "reuse", rule: { kind: "paper-import" },
    });
    expect(host.textContent).toContain("等待导入论文");
    await click("关闭任务详情");
    expect(host.querySelector('input[aria-label="搜索任务"]')).toBeNull();
    await click("已暂停");
    expect(findButton("整理新导入论文")).toBeUndefined();
    await click("已启用");
    await click("整理新导入论文");
    expect(host.querySelector('[aria-label="自动化任务详情"] [role="tab"][aria-selected="true"]')?.textContent).toBe("规则");
    await taskAction("立即运行");
    expect(host.querySelector('[aria-label="自动化任务详情"] [role="tab"][aria-selected="true"]')?.textContent).toBe("运行记录");
    expect(host.querySelector('[aria-label="运行记录"]')?.textContent).toContain("已完成");
    await taskAction("删除任务");
    await click("删除任务", document.querySelector('[role="alertdialog"]')!);
    expect(host.querySelector('[aria-label="自动化任务详情"]')?.textContent).toContain("任务已移除");
    await click("查看本次对话");
    expect(host.querySelector('[data-message-id="historical-question"]')?.classList.contains("workbench-turn-highlight")).toBe(true);
    expect(host.querySelector('[data-message-id="later-question"]')?.classList.contains("workbench-turn-highlight")).toBe(false);
    const sessionRow = findButton("任务专用对话", host.querySelector('[aria-label="工作区会话"]')!);
    expect(sessionRow?.textContent).toContain("自动化");
    expect(sessionRow?.getAttribute("aria-description")).toContain("自动化任务会话");
    const followUp = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入消息"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
        .set!.call(followUp, "上一轮摘要里有几处引用？");
      followUp.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("发送");
    expect(api.startChatRun).toHaveBeenCalledExactlyOnceWith(
      "", session.id, expect.objectContaining({ prompt: "上一轮摘要里有几处引用？" }),
    );
    expect(host.textContent).toContain("上一轮的自动摘要包含两处引用。");
    const artifact = Array.from(host.querySelectorAll<HTMLButtonElement>('aside[aria-label="任务上下文"] button')).find((button) => button.textContent.includes("已生成的摘录"))!;
    await act(async () => artifact.click());
    expect(host.querySelector('[aria-label="产出预览"]')?.textContent).toContain("原文件已变更");
    await click("关闭产出预览");
    expect(host.querySelector('[aria-label="产出预览"]')).toBeNull();
    await click("报告");
    expect(findButton("已生成的摘录", host)).toBeUndefined();
    await click("文件");
    const outputSearch = host.querySelector<HTMLInputElement>(
      'input[aria-label="搜索产出"]',
    )!;
    const searchOutputs = async (query: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!
          .set!.call(outputSearch, query);
        outputSearch.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await searchOutputs("找不到的产出");
    expect(findButton("已生成的摘录", host)).toBeUndefined();
    await searchOutputs("  paper-notes  ");
    expect(findButton("已生成的摘录", host)).toBeDefined();
    await searchOutputs("找不到的产出");
    await click("清空搜索");
    expect(findButton("已生成的摘录", host)).toBeDefined();
    await click("已生成的摘录");
    expect(findButton("导出")).toBeUndefined();
    expect(api.workbenchArtifactFile).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Element.prototype.getAnimations = previousAnimations;
    if (previousScrollIntoView)
      Object.defineProperty(Element.prototype, "scrollIntoView", previousScrollIntoView);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  }
  // A long flow through two select menus; on loaded CI runners it nears 45s.
}, 90_000);

it("restores unsent new-task and thread drafts after either workbench close", async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const previousAnimations = Element.prototype.getAnimations;
  Element.prototype.getAnimations = () => [];
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const previousReader = useReaderStore.getState();
  const documents = [
    paper({ id: "draft-paper", title: "Draft Paper" }),
    paper({ id: "draft-book", title: "Draft Book" }),
  ];
  const theme = { ...defaultTheme, reducedMotion: true };
  const config = { primary: "api", models: {}, capabilities: {} } as AIConfig;
  const thread: DocumentChatSession = {
    id: "workbench-draft-thread",
    documentId: "",
    title: "继续整理",
    provider: "api",
    createdAt: "",
    updatedAt: "",
  };
  useReaderStore.setState({
    documents,
    active: null,
    tabIds: [],
    visitedTabs: [],
    closedTabGroups: [],
    workbench: null,
    theme,
    aiConfig: config,
    aiModelSaving: false,
  });
  vi.mocked(api.aiConfig).mockResolvedValue(config);
  vi.mocked(api.chatWorkspaces).mockResolvedValue([]);
  vi.mocked(api.chatSessions).mockResolvedValue([thread]);
  vi.mocked(api.chatSession).mockResolvedValue(thread);
  vi.mocked(api.sessionMessages).mockResolvedValue([]);
  vi.mocked(api.workbenchArtifacts).mockResolvedValue([]);
  vi.mocked(api.workbenchAutomationRunsForSession).mockResolvedValue([]);
  vi.mocked(api.startChatRun).mockImplementation(async (_documentId, sessionId, input) => ({
    id: "submitted-workbench-draft",
    sessionId,
    documentId: "",
    userMessageId: input.userMessageId!,
    provider: input.provider,
    status: "running",
    startedAt: "",
  }));
  vi.mocked(watchChatRun).mockImplementation(async (_doc, _session, _run, _signal, emit) => {
    emit({ event: "done", data: { ok: true } });
  });

  const button = (name: string, scope: ParentNode = host) =>
    [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.getAttribute("aria-label") === name || el.textContent.trim() === name,
    );
  const click = async (name: string, scope?: ParentNode) => {
    const el = button(name, scope);
    expect(el, name).toBeDefined();
    await act(async () => el!.click());
  };
  const prompt = () => host.querySelector<HTMLTextAreaElement>('[aria-label="输入消息"]')!;
  const draft = async (text: string, documentTitle: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
        .set!.call(prompt(), text);
      prompt().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("提及文档");
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((item) => item.textContent.includes(documentTitle))!;
    await act(async () => option.click());
  };
  const expectDraft = (text: string, documentTitle: string) => {
    expect(prompt().value).toBe(`${text}@《${documentTitle}》 `);
  };
  const reopen = () => click("打开工作台");
  const expectClosed = () => {
    expect(host.querySelector("#reader-workbench-tab")).toBeNull();
    expect(host.querySelector("#reader-workbench-panel")).toBeNull();
  };
  const onLibrary = () => useReaderStore.getState().open(null);
  try {
    await act(async () => root.render(
      <TooltipProvider>
        <DocumentTabs onSelect={useReaderStore.getState().open} onLibrary={onLibrary} onNew={onLibrary} />
        <ReadingWorkspaces theme={theme} jobs={[]} onLibrary={onLibrary} onSettings={() => {}} onAbout={() => {}} onQuickFind={() => {}} />
        <button type="button" onClick={() => useReaderStore.getState().openWorkbench()}>
        打开工作台
      </button>
      </TooltipProvider>,
    ));
    await reopen();
    await draft("整理新任务", "Draft Paper");
    await click(thread.title);
    await draft("继续现有任务", "Draft Book");

    await click("关闭工作台");
    expectClosed();
    await reopen();
    expectDraft("整理新任务", "Draft Paper");
    await click(thread.title);
    expectDraft("继续现有任务", "Draft Book");

    const close = new KeyboardEvent("keydown", {
      key: "w",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => prompt().dispatchEvent(close));
    expect(close.defaultPrevented).toBe(true);
    expectClosed();
    await reopen();
    expectDraft("整理新任务", "Draft Paper");
    await click(thread.title);
    expectDraft("继续现有任务", "Draft Book");

    await click("发送");
    expect(api.startChatRun).toHaveBeenCalledExactlyOnceWith(
      "",
      thread.id,
      expect.objectContaining({
        prompt: "继续现有任务@《Draft Book》",
      }),
    );
    await click("关闭工作台");
    await reopen();
    expectDraft("整理新任务", "Draft Paper");
    await click(thread.title);
    expect(prompt().value).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useReaderStore.setState(previousReader);
    Element.prototype.getAnimations = previousAnimations;
    vi.unstubAllGlobals();
  }
});

it.each(["folders", "paper trash"] as const)("only applies the reviewed Workbench plan on confirmation and restores its saved status (%s)", async (operation) => {
  const movingToTrash = operation === "paper trash";
  const approveLabel = movingToTrash ? "确认移入回收站" : "确认应用";
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const previousAnimations = Element.prototype.getAnimations;
  Element.prototype.getAnimations = () => [];
  const previousReader = useReaderStore.getState();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const composerStore = createWorkbenchComposerStore();
  const config = { primary: "api", models: {}, capabilities: {} } as AIConfig;
  const when = "2026-12-08T00:00:00Z";
  const thread: DocumentChatSession = {
    id: "folder-review-session",
    documentId: "",
    title: "整理扩散模型论文",
    provider: "api",
    createdAt: when,
    updatedAt: when,
  };
  const plan: WorkbenchFolderPlan = {
    library: "papers",
    create: movingToTrash ? [] : ["生成模型/扩散"],
    ...(movingToTrash && { trashPapers: [{ documentId: "diffusion-id", title: "Diffusion Models", createdAt: when }] }),
    assignments: movingToTrash ? [] : [
      { documentId: "diffusion-id", title: "Diffusion Models", before: ["待整理", "生成模型"], from: "待整理", to: "生成模型/扩散" },
      { documentId: "score-id", title: "Score Matching", before: [], to: "生成模型/扩散" },
    ],
  };
  let answer: Message = {
    id: "folder-review-answer",
    documentId: "",
    role: "assistant",
    createdAt: when,
    content: "已整理好待确认的计划。",
    workbenchFolderPlan: plan,
  };
  const filedPaper = paper({ id: "diffusion-id", folders: ["生成模型", "生成模型/扩散"] });
  useReaderStore.setState({
    documents: [],
    trash: [],
    libraryPreferences: { mode: movingToTrash ? "papers" : "books", primaryMode: movingToTrash ? "papers" : "books", papers: { categories: ["待整理"] } },
    aiConfig: config,
    aiModelSaving: false,
  });
  vi.mocked(api.aiConfig).mockResolvedValue(config);
  vi.mocked(api.chatWorkspaces).mockResolvedValue([]);
  vi.mocked(api.chatSessions).mockResolvedValue([thread]);
  vi.mocked(api.chatSession).mockResolvedValue(thread);
  vi.mocked(api.workbenchArtifacts).mockResolvedValue([]);
  vi.mocked(api.workbenchAutomationRunsForSession).mockResolvedValue([]);
  vi.mocked(api.sessionMessages).mockImplementation(async () => [
    { ...answer, id: "folder-request", role: "user", content: "请归类论文" },
    { ...answer, id: "folder-text-only", workbenchFolderPlan: undefined, content: "确认应用文件夹变更" },
    answer,
  ]);
  const documents = vi.spyOn(api, "documents").mockResolvedValue(movingToTrash ? [] : [filedPaper]);
  const trashedPaper = { ...filedPaper, deletedAt: when };
  const trash = vi.spyOn(api, "trash").mockResolvedValue([trashedPaper]);
  // The test target is ES2022, before Promise.withResolvers.
  let finishApply!: (response: Response) => void;
  const pendingApply = new Promise<Response>((resolve) => { finishApply = resolve; });
  const apply = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: "当前归类与计划不一致。" }, { status: 409 }))
    .mockReturnValueOnce(pendingApply);
  vi.stubGlobal("fetch", (path: string, init: RequestInit) =>
    path === "/api/preferences/library"
      ? Promise.resolve(Response.json({ mode: "papers", papers: { categories: ["待整理", ...plan.create] } }))
      : apply(path, init),
  );
  const button = (name: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.getAttribute("aria-label") === name || el.textContent.trim() === name,
    );
  const click = async (name: string) => {
    const el = button(name);
    expect(el, name).toBeDefined();
    await act(async () => el!.click());
  };
  const review = () => host.querySelector('[data-message-id="folder-review-answer"] section')!;
  const render = (key: string) => act(async () => root.render(
    <TooltipProvider>
      <LiveWorkbench key={key} active composerStore={composerStore} onSettings={() => {}} onAbout={() => {}} onQuickFind={() => {}} />
    </TooltipProvider>,
  ));
  try {
    await render("original");
    await click(thread.title);
    expect(review().textContent).toContain("论文库");
    if (movingToTrash) {
      expect(review().textContent).toContain("将论文移入回收站");
      expect(review().textContent).toContain("Diffusion Models");
    } else {
      expect(review().textContent).toContain("新建文件夹生成模型/扩散");
      const [moved, filed] = review().querySelectorAll('[aria-label="文档归类"] > li');
      expect(moved?.textContent).toContain("Diffusion Models");
      expect(moved?.textContent).toContain("移出：待整理");
      expect(moved?.textContent).toContain("归入：生成模型/扩散");
      expect([...moved!.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["待整理", "生成模型"]);
      expect(filed?.textContent).toContain("Score Matching");
      expect(filed?.textContent).toContain("原有归类：未分类");
      expect(filed?.textContent).toContain("归入：生成模型/扩散");
    }
    expect([...host.querySelectorAll("button")].filter((el) => el.textContent.trim() === approveLabel)).toHaveLength(1);
    expect(apply).not.toHaveBeenCalled();
    await act(async () => composerStore.setState({ preparing: true }));
    expect(button(approveLabel)).toBeUndefined();
    await act(async () => composerStore.setState({ preparing: false }));

    await click(approveLabel);
    expect(apply).toHaveBeenCalledExactlyOnceWith(
      "/api/chat-sessions/folder-review-session/messages/folder-review-answer/folder-plan/apply",
      expect.objectContaining({ method: "POST" }),
    );
    expect(apply.mock.calls[0]?.[1].body).toBeUndefined();
    expect(review().querySelector('[role="alert"]')?.textContent).toBe("当前归类与计划不一致。");
    expect(documents).not.toHaveBeenCalled();

    const confirm = button(approveLabel)!;
    await act(async () => {
      confirm.click();
      confirm.click();
    });
    expect(button(approveLabel)).toBeUndefined();
    expect(review().textContent).toContain("正在应用…");
    expect(apply).toHaveBeenCalledTimes(2);
    expect(documents).not.toHaveBeenCalled();
    expect(useReaderStore.getState().trash).toEqual([]);

    const applied = { ...plan, appliedAt: when };
    answer = { ...answer, workbenchFolderPlan: applied };
    await act(async () => finishApply(Response.json(applied)));
    expect(review().textContent).toContain("已应用");
    expect(review().querySelector('[role="alert"]')).toBeNull();
    expect(button(approveLabel)).toBeUndefined();
    expect(useReaderStore.getState().documents).toEqual(movingToTrash ? [] : [filedPaper]);
    expect(useReaderStore.getState().trash).toEqual(movingToTrash ? [trashedPaper] : []);
    expect(useReaderStore.getState().libraryPreferences).toMatchObject({
      mode: movingToTrash ? "papers" : "books",
      papers: { categories: ["待整理", ...plan.create] },
    });

    await render("reopened");
    await click(thread.title);
    expect(review().textContent).toContain("已应用");
    expect(button(approveLabel)).toBeUndefined();
    expect(apply).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    documents.mockRestore();
    trash.mockRestore();
    useReaderStore.setState(previousReader);
    Element.prototype.getAnimations = previousAnimations;
    vi.unstubAllGlobals();
  }
});
