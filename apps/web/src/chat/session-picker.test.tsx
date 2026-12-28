// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentChatSession } from "@neoread/core";
import { SessionPicker } from "./SessionPicker";
import { WorkspacePicker } from "./WorkspacePermissionPicker";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  fork: vi.fn(),
  workspaces: vi.fn(),
  chooseDirectory: vi.fn(),
}));
vi.mock("@neoread/api", () => ({
  api: {
    createChatSession: mocks.create,
    updateChatSession: mocks.update,
    deleteChatSession: mocks.remove,
    forkChatSession: mocks.fork,
    chatWorkspaces: mocks.workspaces,
    chooseChatWorkDirectory: mocks.chooseDirectory,
  },
}));
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.workspaces.mockResolvedValue([]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it("creates using the updated settings choice rather than the current session's previous backend", async () => {
  const current: DocumentChatSession = {
    id: "old-session",
    documentId: "doc",
    title: "方法问题",
    provider: "api",
    createdAt: "now",
    updatedAt: "now",
  };
  const onChange = vi.fn(),
    onRefresh = vi.fn().mockResolvedValue(undefined);
  const render = async (provider: string) => {
    await act(async () =>
      root.render(
        <SessionPicker
          documentId="doc"
          showAll={false}
          onShowAllChange={() => {}}
          sessions={[current]}
          current={current}
          provider={provider}
          onChange={onChange}
          onRefresh={onRefresh}
        />,
      ),
    );
  };
  await render("api");
  await render("codex");
  mocks.create.mockResolvedValue({
    ...current,
    id: "new-session",
    provider: "codex",
  });
  await act(async () =>
    (
      host.querySelector('[aria-label="新建会话"]') as HTMLButtonElement
    ).click(),
  );
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith("doc", "codex");
  expect(onChange).toHaveBeenCalledExactlyOnceWith("new-session");
  expect(mocks.update).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="会话后端"]')).toBeNull();
  expect(host.querySelector('[aria-label="选择会话"]')).not.toBeNull();
});

it.each([
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
] as const)(
  "does not show a separate status row for %s sessions",
  async (status) => {
    const current: DocumentChatSession = {
      id: "session",
      documentId: "doc",
      title: "方法问题",
      provider: "api",
      createdAt: "now",
      updatedAt: "now",
      latestRun: {
        id: "old-run",
        sessionId: "session",
        documentId: "doc",
        userMessageId: "question",
        provider: "api",
        status,
        startedAt: "now",
      },
    };
    await act(async () =>
      root.render(
        <SessionPicker
          documentId="doc"
          showAll={false}
          onShowAllChange={() => {}}
          sessions={[current]}
          current={current}
          provider="api"
          onChange={() => {}}
          onRefresh={async () => {}}
        />,
      ),
    );
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.querySelector('[aria-label="选择会话"]')).not.toBeNull();
  },
);

const session = (id: string, title: string): DocumentChatSession => ({
  id,
  documentId: "doc",
  title,
  provider: "api",
  createdAt: "now",
  updatedAt: "now",
});
const button = (label: string) =>
  document.body.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement;
const buttonWithText = (text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (b) => b.textContent === text,
  ) as HTMLButtonElement;

async function renderWorkspaceSession(current: DocumentChatSession) {
  await act(async () =>
    root.render(
      <WorkspacePicker
        session={current}
        disabled={false}
        onRefresh={async () => {}}
      />,
    ),
  );
  return host;
}
const workspaceTrigger = (context: HTMLElement) =>
  context.querySelector<HTMLButtonElement>('[aria-label^="切换工作区"]')!;

it("shows the default workspace until one is assigned, without a session mode switch", async () => {
  const context = await renderWorkspaceSession(session("current", "方法问题"));
  try {
    const trigger = workspaceTrigger(context);
    expect(trigger.getAttribute("aria-label")).toBe(
      "切换工作区，当前为默认工作区",
    );
    expect(document.querySelector('[aria-label="会话模式"]')).toBeNull();
    expect(buttonWithText("Chat")).toBeUndefined();
    expect(buttonWithText("Work")).toBeUndefined();
    expect(
      context.querySelector('[aria-label="工作区权限，当前为仅可查看"]'),
    ).not.toBeNull();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.workspaces).not.toHaveBeenCalled();
  } finally {
    context.remove();
  }
});

it("reuses registered folders and only saves a native pick when confirmed", async () => {
  const workDirectory = "/tmp/NeoRead 工作区";
  const chooseChatWorkDirectory = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(workDirectory);
  vi.stubGlobal("neoreadDesktop", { chooseChatWorkDirectory });
  mocks.workspaces.mockResolvedValue([
    {
      id: "project",
      directory: "/tmp/Project",
      name: "Project",
      isDefault: false,
    },
  ]);
  const context = await renderWorkspaceSession(session("current", "方法问题"));
  try {
    await act(async () => workspaceTrigger(context).click());
    expect(document.querySelector('[role="dialog"] input')).toBeNull();
    await act(async () => buttonWithText("添加工作区").click());
    expect(mocks.update).not.toHaveBeenCalled();
    await act(async () => buttonWithText("Project").click());
    expect(mocks.update).toHaveBeenNthCalledWith(1, "", "current", {
      workspaceId: "project",
    });
    await act(async () => workspaceTrigger(context).click());
    await act(async () => buttonWithText("添加工作区").click());
    expect(mocks.update).toHaveBeenNthCalledWith(2, "", "current", {
      workDirectory,
    });
  } finally {
    context.remove();
  }
});

it("searches workspaces from the composer workspace control", async () => {
  const current: DocumentChatSession = {
    ...session("workspace-search", "方法问题"),
    workDirectory: "/tmp/Alpha",
  };
  mocks.workspaces.mockResolvedValue([
    { id: "alpha", directory: "/tmp/Alpha", name: "Alpha", isDefault: false },
    { id: "beta", directory: "/tmp/Beta", name: "Beta", isDefault: false },
  ]);
  const context = await renderWorkspaceSession(current);
  try {
    const trigger = context.querySelector<HTMLButtonElement>(
      '[aria-label="切换工作区，当前为Alpha"]',
    )!;
    // Icon only: the name is in the accessible label and the tooltip.
    expect(trigger.textContent).toBe("");
    expect(trigger.title).toContain("Alpha");
    await act(async () => trigger.click());
    const query = document.querySelector<HTMLInputElement>(
      '[aria-label="搜索工作区"]',
    )!;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setValue.call(query, "beta");
      query.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // The filter hides the Alpha row; the icon-only trigger has no text.
    expect(buttonWithText("Alpha")).toBeUndefined();
    expect(buttonWithText("Beta")).toBeDefined();
    await act(async () => {
      query.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      "",
      "workspace-search",
      { workspaceId: "beta" },
    );
  } finally {
    context.remove();
  }
});

it.each([
  ["默认权限", "default", "read-only", "仅可查看"],
  ["完全权限", "full-access", "read-only", "仅可查看"],
  ["默认权限", "default", "workspace-write", "受限文件编辑"],
  ["完全权限", "full-access", "workspace-write", "受限文件编辑"],
] as const)(
  "requires directory consent before enabling %s (%s) from %s",
  async (label, permission, previous, previousLabel) => {
    mocks.workspaces.mockResolvedValue([]);
    const context = await renderWorkspaceSession({
      ...session("permission", "方法问题"),
      workDirectory: "/tmp/Alpha",
      workPermission: previous,
    });
    try {
      const trigger = context.querySelector<HTMLButtonElement>(
        `[aria-label="工作区权限，当前为${previousLabel}"]`,
      )!;
      await act(async () => trigger.click());
      const options = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
      ];
      expect(options.map((option) => option.getAttribute("aria-label"))).toEqual(["默认权限", "完全权限"]);
      expect(document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
      const choice = options.find((option) => option.getAttribute("aria-label") === label)!;
      await act(async () => choice.click());
      const warning = document.querySelector('[role="alertdialog"]')!;
      expect(warning.textContent).toContain("/tmp/Alpha");
      expect(warning.textContent).toContain(permission === "default" ? "将解除原有文件限制" : "读写工作区外的文件、运行本机命令");
      expect(!!warning.querySelector('[role="checkbox"]')).toBe(permission === "full-access");
      await act(async () => buttonWithText("取消").click());
      expect(mocks.update).not.toHaveBeenCalled();
      await act(async () => trigger.click());
      await act(async () =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
          .find((option) => option.getAttribute("aria-label") === label)!
          .click(),
      );
      await act(async () => buttonWithText("信任并允许").click());
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
        "",
        "permission",
        {
          workPermission: permission,
          ...(permission === "full-access" && {
            workExtensions: false,
            trustedDirectory: "/tmp/Alpha",
          }),
        },
      );
    } finally {
      context.remove();
    }
  },
);

it.each([false, true])("changes project trust independently in full access (trusted: %s)", async (trusted) => {
  mocks.workspaces.mockResolvedValue([]);
  const context = await renderWorkspaceSession({
    ...session("trust", "研究项目"),
    workDirectory: "/tmp/research",
    workPermission: "full-access",
    workExtensions: trusted,
  });
  try {
    await act(async () => button("工作区权限，当前为完全权限").click());
    const item = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
    expect(item.getAttribute("aria-checked")).toBe(String(trusted));
    await act(async () => item.click());
    if (!trusted) {
      expect(mocks.update).not.toHaveBeenCalled();
      expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("/tmp/research");
      await act(async () => buttonWithText("信任并允许").click());
    }
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      "", "trust",
      trusted ? { workExtensions: false } : { workExtensions: true, trustedDirectory: "/tmp/research" },
    );
  } finally {
    context.remove();
  }
});

it("uses the local host folder chooser in the browser", async () => {
  const directory = "/tmp/Browser Project";
  mocks.workspaces.mockResolvedValue([
    {
      id: "default",
      directory: "/tmp/default-workspace",
      name: "默认工作区",
      isDefault: true,
    },
  ]);
  mocks.chooseDirectory.mockResolvedValue({ directory });
  const context = await renderWorkspaceSession(session("browser", "读取论文"));
  try {
    await act(async () => workspaceTrigger(context).click());
    await act(async () => buttonWithText("添加工作区").click());
    expect(mocks.chooseDirectory).toHaveBeenCalledOnce();
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith("", "browser", {
      workDirectory: directory,
    });
  } finally {
    context.remove();
  }
});

const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent.trim() === label,
  )!;

it("selects an unrelated conversation from all sessions without creating a copy", async () => {
  const local = session("local", "文档问题");
  const global = { ...session("global", "跨文档对话"), documentId: "" };
  const onChange = vi.fn();
  const onShowAllChange = vi.fn();
  const render = (all: boolean) => act(async () =>
    root.render(
      <SessionPicker
        documentId="doc"
        showAll={all}
        onShowAllChange={onShowAllChange}
        sessions={all ? [local, global] : [local]}
        current={local}
        provider="api"
        onChange={onChange}
        onRefresh={async () => {}}
      />,
    ),
  );
  await render(false);
  await act(async () => button("选择会话").click());
  expect(buttonWithText("当前文档").getAttribute("aria-pressed")).toBe("true");
  expect(buttonWithText(global.title)).toBeUndefined();
  await act(async () => buttonWithText("全部").click());
  expect(onShowAllChange).toHaveBeenCalledWith(true);
  await render(true);
  await act(async () => buttonWithText(global.title).click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith(global.id);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("pins the chosen session, not the open conversation", async () => {
  const first = session("first", "方法问题");
  const second = session("second", "结论问题");
  const refresh = vi.fn().mockResolvedValue(undefined);
  await act(async () =>
    root.render(
      <SessionPicker
        documentId="doc"
        showAll
        onShowAllChange={() => {}}
        sessions={[first, second]}
        current={first}
        provider="api"
        onChange={() => {}}
        onRefresh={refresh}
      />,
    ),
  );
  await act(async () => button("选择会话").click());
  await act(async () => button("会话操作：结论问题").click());
  await act(async () => menuItem("置顶").click());
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith("", second.id, { pinned: true });
  expect(refresh).toHaveBeenCalledOnce();
});

it("opens a fork of the chosen conversation without rebinding it to the reader", async () => {
  const current = { ...session("global", "历史会话"), documentId: "" };
  const onChange = vi.fn();
  mocks.fork.mockResolvedValue({ ...current, id: "branch" });
  await act(async () =>
    root.render(
      <SessionPicker
        documentId="doc"
        showAll
        onShowAllChange={() => {}}
        sessions={[current]}
        current={current}
        provider="api"
        onChange={onChange}
        onRefresh={async () => {}}
      />,
    ),
  );
  await act(async () => button("更多会话操作").click());
  await act(async () => menuItem("分叉会话").click());
  expect(mocks.fork).toHaveBeenCalledExactlyOnceWith("global");
  expect(onChange).toHaveBeenCalledExactlyOnceWith("branch");
  expect(mocks.update).not.toHaveBeenCalled();
});

it.each(["current", "other", "last"])("confirms deletion of the %s session and preserves the correct selection", async (target) => {
  const first = session("first", "方法问题"),
    second = session("second", "结论问题");
  const chosen = target === "other" ? second : first;
  const onChange = vi.fn(),
    onRefresh = vi.fn().mockResolvedValue(undefined);
  mocks.remove.mockResolvedValue({ ok: true });
  await act(async () =>
    root.render(
      <SessionPicker
        documentId="doc"
        showAll={false}
        onShowAllChange={() => {}}
        sessions={target === "last" ? [first] : [first, second]}
        current={first}
        provider="api"
        onChange={onChange}
        onRefresh={onRefresh}
      />,
    ),
  );
  await act(async () => button("选择会话").click());
  await act(async () => button(`会话操作：${chosen.title}`).click());
  expect(menuItem("归档")).toBeUndefined();
  await act(async () => menuItem("删除").click());
  expect(onChange).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(`“${chosen.title}”中的所有对话将被删除，且无法恢复。`);
  await act(async () => buttonWithText("删除").click());
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("", chosen.id);
  expect(mocks.update).not.toHaveBeenCalled();
  expect(onRefresh).toHaveBeenCalledOnce();
  if (target === "other") expect(onChange).not.toHaveBeenCalled();
  else expect(onChange).toHaveBeenCalledExactlyOnceWith(target === "last" ? "" : second.id);
});

it("does not delete a running session", async () => {
  const running: DocumentChatSession = {
    ...session("running", "进行中"),
    latestRun: {
      id: "run",
      sessionId: "running",
      documentId: "doc",
      userMessageId: "question",
      provider: "api",
      status: "running",
      startedAt: "now",
    },
  };
  await act(async () =>
    root.render(
      <SessionPicker
        documentId="doc"
        showAll={false}
        onShowAllChange={() => {}}
        sessions={[running]}
        current={running}
        provider="api"
        onChange={() => {}}
        onRefresh={async () => {}}
      />,
    ),
  );
  await act(async () => button("选择会话").click());
  await act(async () => button("会话操作：进行中").click());
  expect(menuItem("删除").getAttribute("aria-disabled")).toBe("true");
});
