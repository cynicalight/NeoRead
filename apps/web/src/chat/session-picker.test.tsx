// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentChatSession } from "@neoread/core";
import { SessionPicker } from "./SessionPicker";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  workspaces: vi.fn(),
  chooseDirectory: vi.fn(),
}));
vi.mock("@neoread/api", () => ({
  api: {
    createChatSession: mocks.create,
    updateChatSession: mocks.update,
    deleteChatSession: mocks.remove,
    chatWorkspaces: mocks.workspaces,
    chooseChatWorkDirectory: mocks.chooseDirectory,
  },
}));
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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

async function renderWorkspaceSession(
  current: DocumentChatSession,
  workContext?: HTMLElement,
) {
  await act(async () =>
    root.render(
      <SessionPicker
        documentId="doc"
        sessions={[current, session("other", "结论问题")]}
        current={current}
        provider="api"
        workContext={workContext}
        onChange={() => {}}
        onRefresh={async () => {}}
      />,
    ),
  );
}

it("activates the default workspace on first use and can return to Chat", async () => {
  const current = session("current", "方法问题");
  const workDirectory = "/tmp/Documents/NeoRead/default-workspace";
  mocks.workspaces.mockResolvedValue([]);
  await renderWorkspaceSession(current);
  expect(buttonWithText("Chat").getAttribute("aria-pressed")).toBe("true");
  expect(mocks.workspaces).not.toHaveBeenCalled();
  await act(async () => buttonWithText("Work").click());
  expect(mocks.update).toHaveBeenNthCalledWith(1, "doc", "current", {
    mode: "work",
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const context = document.createElement("div");
  await renderWorkspaceSession({ ...current, mode: "work", workDirectory, workPermission: "default" }, context);
  expect(context.querySelector('[aria-label="Work 权限，当前为默认权限"]')).not.toBeNull();
  expect(buttonWithText("Work").getAttribute("aria-pressed")).toBe("true");
  await act(async () => buttonWithText("Chat").click());
  expect(mocks.update).toHaveBeenNthCalledWith(2, "doc", "current", {
    mode: "chat",
  });
  await renderWorkspaceSession({ ...current, mode: "chat" }, context);
  expect(context.querySelector("button")).toBeNull();
});

it("reuses registered folders and only saves a native pick when confirmed", async () => {
  const current = session("current", "方法问题");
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
  await renderWorkspaceSession(current);
  await act(async () => buttonWithText("Work").click());
  expect(document.querySelector('[role="dialog"] input')).toBeNull();
  await act(async () => buttonWithText("添加工作区").click());
  expect(mocks.update).not.toHaveBeenCalled();
  await act(async () => buttonWithText("Project").click());
  expect(mocks.update).toHaveBeenNthCalledWith(1, "doc", "current", {
    mode: "work",
    workspaceId: "project",
  });
  await act(async () => buttonWithText("Work").click());
  await act(async () => buttonWithText("添加工作区").click());
  expect(mocks.update).toHaveBeenNthCalledWith(2, "doc", "current", {
    mode: "work",
    workDirectory,
  });
});

it("searches Work directories from the composer workspace control", async () => {
  const context = document.createElement("div");
  document.body.append(context);
  const current: DocumentChatSession = {
    ...session("workspace-search", "方法问题"),
    mode: "work",
    workDirectory: "/tmp/Alpha",
  };
  mocks.workspaces.mockResolvedValue([
    { id: "alpha", directory: "/tmp/Alpha", name: "Alpha", isDefault: false },
    { id: "beta", directory: "/tmp/Beta", name: "Beta", isDefault: false },
  ]);
  try {
    await renderWorkspaceSession(current, context);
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
      "doc",
      "workspace-search",
      { mode: "work", workspaceId: "beta" },
    );
  } finally {
    context.remove();
  }
});

it.each([
  ["默认权限", "default"],
  ["完全权限", "full-access"],
])(
  "does not grant %s until the Work directory is trusted",
  async (name, workPermission) => {
    const context = document.createElement("div");
    document.body.append(context);
    mocks.workspaces.mockResolvedValue([]);
    try {
      await renderWorkspaceSession(
        {
          ...session("permission", "方法问题"),
          workPermission: "read-only",
          mode: "work",
          workDirectory: "/tmp/Alpha",
        },
        context,
      );
      const trigger = context.querySelector<HTMLButtonElement>(
        '[aria-label="Work 权限，当前为仅可查看"]',
      )!;
      const select = async () => {
        await act(async () => trigger.click());
        const options = Array.from(
          document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
        );
        expect(options.map((option) => option.getAttribute("aria-label"))).toEqual(["默认权限", "完全权限"]);
        expect(document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
        const item = options.find((option) => option.getAttribute("aria-label") === name);
        await act(async () => item!.click());
      };
      await select();
      const notice = document.querySelector(
        '[role="alertdialog"]',
      )?.textContent;
      expect(notice).toContain("/tmp/Alpha");
      expect(notice).toContain(workPermission === "default" ? "将解除原有文件限制" : "读写工作区外的文件");
      expect(!!document.querySelector('[role="alertdialog"] [role="checkbox"]')).toBe(workPermission === "full-access");
      await act(async () => buttonWithText("取消").click());
      expect(mocks.update).not.toHaveBeenCalled();
      await select();
      await act(async () => buttonWithText("信任并允许").click());
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
        "doc",
        "permission",
        {
          workPermission,
          ...(workPermission === "full-access" && {
            trustedDirectory: "/tmp/Alpha",
            workExtensions: false,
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
  const context = document.createElement("div");
  document.body.append(context);
  await renderWorkspaceSession({
    ...session("trust", "研究项目"),
    mode: "work",
    workDirectory: "/tmp/research",
    workPermission: "full-access",
    workExtensions: trusted,
  }, context);
  try {
    await act(async () => button("Work 权限，当前为完全权限").click());
    const item = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
    expect(item.getAttribute("aria-checked")).toBe(String(trusted));
    await act(async () => item.click());
    if (!trusted) {
      expect(mocks.update).not.toHaveBeenCalled();
      expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("/tmp/research");
      await act(async () => buttonWithText("信任并允许").click());
    }
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      "doc", "trust",
      trusted ? { workExtensions: false } : { workExtensions: true, trustedDirectory: "/tmp/research" },
    );
  } finally {
    context.remove();
  }
});

it("uses the local host folder chooser in the browser", async () => {
  const current = session("browser", "读取论文");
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
  await renderWorkspaceSession(current);
  await act(async () => buttonWithText("Work").click());
  await act(async () => buttonWithText("添加工作区").click());
  expect(mocks.chooseDirectory).toHaveBeenCalledOnce();
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith("doc", "browser", {
    mode: "work",
    workDirectory: directory,
  });
});

it("deletes the current session after confirmation and switches to another one", async () => {
  const first = session("first", "方法问题"),
    second = session("second", "结论问题");
  const onChange = vi.fn(),
    onRefresh = vi.fn().mockResolvedValue(undefined);
  mocks.remove.mockResolvedValue({ ok: true });
  await act(async () =>
    root.render(
      <SessionPicker
        documentId="doc"
        sessions={[first, second]}
        current={first}
        provider="api"
        onChange={onChange}
        onRefresh={onRefresh}
      />,
    ),
  );
  await act(async () => button("选择会话").click());
  const deletes = document.body.querySelectorAll('[aria-label="删除会话"]');
  expect(deletes).toHaveLength(2);
  await act(async () => (deletes[0] as HTMLButtonElement).click());
  expect(onChange).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("“方法问题”中的所有对话将被删除");
  await act(async () => buttonWithText("删除").click());
  expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("doc", "first");
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onChange).toHaveBeenCalledExactlyOnceWith("second");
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
        sessions={[running]}
        current={running}
        provider="api"
        onChange={() => {}}
        onRefresh={async () => {}}
      />,
    ),
  );
  await act(async () => button("选择会话").click());
  expect(button("删除会话").disabled).toBe(true);
});
