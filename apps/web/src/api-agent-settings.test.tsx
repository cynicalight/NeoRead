// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AIConfig, AgentModel, ProxySettingsState } from "@neoread/core";
import { api, type PaperRefreshProgress } from "@neoread/api";
import { toast } from "sonner";
import { Settings } from "./Settings";
import { sectionTarget } from "./settings-destinations";
import { useReaderStore } from "./store";
import { readEmptyOCRStatus } from "./ocr-test-fixture";

vi.mock("@neoread/api", () => ({
  api: {
    ocr: () => readEmptyOCRStatus(),
    connectorStatus: vi.fn(async () => ({ available: true })),
    paperRefreshStatus: vi.fn(async () => ({
      status: "idle",
      total: 0,
      processed: 0,
      failed: 0,
      skipped: 0,
    })),
    startPaperRefresh: vi.fn(async () => ({
      status: "done",
      total: 0,
      processed: 0,
      failed: 0,
      skipped: 0,
    })),
    journalRankConfig: vi.fn(async () => ({
      enabled: true,
      hasKey: false,
      selected: [],
      available: [],
    })),
    providers: vi.fn(),
    agentQuota: vi.fn(async () => ({ error: "未读取" })),
    aiConfig: vi.fn(),
    saveAIConfig: vi.fn(),
    testAI: vi.fn(),
    agentModels: vi.fn(async () => []),
    saveLibraryPreferences: vi.fn(async (value) => value),
  },
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock("@neoread/ui/components/dialog", () => {
  const Content = ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? <div>{children}</div> : null,
    DialogContent: Content,
    DialogFooter: Content,
    DialogHeader: Content,
    DialogTitle: Content,
    DialogDescription: Content,
  };
});
// These tests cover Agent requests and configuration, not hidden appearance or
// paper-library panels. Keep the real tabs and the controls exercised below.
const libraryPanel = vi.hoisted(() => ({ visible: false }));
vi.mock("@neoread/ui/components/tabs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@neoread/ui/components/tabs")>();
  return {
    ...actual,
    TabsContent: (props: ComponentProps<typeof actual.TabsContent>) =>
      props.value === "display" ||
      (props.value === "papers" && !libraryPanel.visible) ? null : (
        <actual.TabsContent {...props} />
      ),
  };
});

let root: Root;
let host: HTMLDivElement;
let config: AIConfig;
// Listed by the endpoint; the value says whether the model passes vision.
let listed: Record<string, boolean>;
const input = (label: string) =>
  host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
const type = async (label: string, value: string) => {
  const element = input(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const submit = async () =>
  act(async () =>
    input("Base URL").form!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
const click = async (selector: string) =>
  act(async () => (host.querySelector(selector) as HTMLButtonElement).click());
// Agent controls live in the deck, which opens from the stacked cards.
const expand = async () => {
  if (!host.querySelector('[data-tour="agent-deck"]'))
    await click('[aria-label="展开 Agent 卡片"]');
};
const openAPI = async () => {
  await expand();
  await click('[aria-label="配置 API Key"]');
};
const apiCard = '[data-tour="agent-card"][data-agent="api"]';
const selectAPI = async () => {
  await expand();
  await click(`${apiCard} [role="radio"]`);
};
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.clearAllMocks();
  // The status endpoint observes the same task state as the start endpoint.
  let paperProgress: PaperRefreshProgress = {
    status: "idle",
    total: 0,
    processed: 0,
    failed: 0,
    skipped: 0,
  };
  vi.mocked(api.paperRefreshStatus).mockImplementation(
    async () => paperProgress,
  );
  vi.mocked(api.startPaperRefresh).mockImplementation(async () => {
    paperProgress = { ...paperProgress, status: "done" };
    return paperProgress;
  });
  config = {
    primary: "api",
    models: {},
    capabilities: {},
    api: { url: "", model: "", hasKey: false },
    textAPI: { url: "", model: "", hasKey: false },
    imageAPI: { url: "", model: "", hasKey: false },
  };
  useReaderStore.getState().setTheme({ reducedMotion: true });
  useReaderStore.setState({ aiConfig: undefined, aiModelSaving: false });
  vi.mocked(api.providers).mockImplementation(async () => [
    {
      id: "api",
      installed: !!config.api.url,
      authenticated: config.api.hasKey,
      status: config.api.url ? "已配置" : "未配置",
    },
  ]);
  vi.mocked(api.aiConfig).mockImplementation(async () => config);
  listed = { "deepseek-flash": true, "deepseek-v4-pro": false };
  vi.mocked(api.saveAIConfig).mockImplementation(async (next) => {
    if (next.apiProfiles) {
      const apiProfiles = next.apiProfiles.map(({ key, ...profile }) => ({
        ...profile,
        hasKey: !!key || profile.hasKey,
      }));
      const active =
        apiProfiles.find(({ id }) => id === next.activeAPIProfile) ??
        apiProfiles[0];
      const changed =
        config.activeAPIProfile !== active?.id ||
        config.api.url !== active?.url ||
        config.api.protocol !== active?.protocol ||
        !!next.apiProfiles.find(({ id }) => id === active?.id)?.key;
      config = {
        ...next,
        api: {
          url: active?.url ?? "",
          protocol: active?.protocol,
          model: "",
          hasKey: active?.hasKey ?? false,
        },
        apiProfiles,
        activeAPIProfile: active?.id,
        capabilities: changed ? {} : next.capabilities,
      };
      return config;
    }
    const { key, ...rest } = next.api;
    const changed = next.api.url !== config.api.url || !!key;
    config = {
      ...next,
      api: { ...rest, hasKey: !!key || next.api.hasKey },
      capabilities: changed ? {} : next.capabilities,
    };
    return config;
  });
  vi.mocked(api.agentModels).mockImplementation(async () =>
    [...Object.keys(listed), ...(config.apiModels ?? [])].map(
      (id): AgentModel => ({
        id,
        name: id,
        description: "",
        isDefault: false,
        custom: !(id in listed),
        disabled: config.apiDisabledModels?.includes(id),
        capability: config.capabilities[`api:${id}`],
      }),
    ),
  );
  vi.mocked(api.testAI).mockImplementation(async (_provider, stage, model) => {
    const capability = {
      text: true,
      vision: stage === "vision" && !!listed[model!],
      checkedAt: "2026-10-09",
      pendingVision: stage === "text",
    };
    config = {
      ...config,
      capabilities: { ...config.capabilities, [`api:${model}`]: capability },
    };
    return capability;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  useReaderStore.getState().setTheme({ reducedMotion: false });
  host.remove();
  delete window.neoreadDesktop;
  vi.unstubAllGlobals();
});

it("opens the requested settings destination while the dialog is open", async () => {
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  const activeTab = () =>
    host.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  await act(async () =>
    root.render(
      <Settings
        open
        target={{ tab: "reading", anchor: "settings-ocr" }}
        onOpenChange={() => {}}
      />,
    ),
  );
  expect(activeTab()).toBe("阅读");
  await vi.waitFor(() => expect(scrolled).toHaveBeenCalled());
  await act(async () =>
    root.render(
      <Settings open target={{ tab: "diagnostics" }} onOpenChange={() => {}} />,
    ),
  );
  expect(activeTab()).toBe("诊断");
});

it("reveals the block quick search names", async () => {
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  await act(async () =>
    root.render(
      <Settings
        open
        target={{ tab: "agent", anchor: "settings-web-search" }}
        onOpenChange={() => {}}
      />,
    ),
  );
  await vi.waitFor(() => expect(scrolled).toHaveBeenCalled());
});
it("groups proxy settings and log export under diagnostics without a network tab", async () => {
  const exportLogs = vi.fn(async () => true);
  window.neoreadDesktop = {
    platform: "darwin",
    proxySettings: vi.fn(async (): Promise<ProxySettingsState> => ({
      settings: { mode: "manual", host: "127.0.0.1", port: 7890 },
      restartRequired: false,
    })),
    saveProxySettings: vi.fn(),
    checkProxy: vi.fn(),
    restart: vi.fn(),
    exportDiagnostics: exportLogs,
    checkForUpdates: vi.fn(),
    writeClipboardText: vi.fn(),
    writeClipboardImage: vi.fn(),
    setAppearance: vi.fn(),
    importFiles: vi.fn(),
    importLargePapers: vi.fn(),
    showDocumentFile: vi.fn(),
    openDocumentFile: vi.fn(),
    openExternal: vi.fn(),
    onBeforeClose: vi.fn(),
    onLibraryChanged: vi.fn(),
  };
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  const tabs = Array.from(
    host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  );
  expect(tabs.map((tab) => tab.textContent)).not.toContain("网络");
  const diagnostics = tabs.find((tab) => tab.textContent === "诊断")!;
  await act(async () => diagnostics.click());
  const panel = input("代理地址").closest('[role="tabpanel"]')!;
  expect(panel.getAttribute("aria-labelledby")).toBe(diagnostics.id);
  expect(panel.textContent).toContain("chatgpt.com/robots.txt");
  expect(panel.textContent).toContain("刷新论文信息");
  const startButton = Array.from(
    panel.querySelectorAll<HTMLButtonElement>("button"),
  ).find((button) => button.textContent === "开始")!;
  await act(async () => startButton.click());
  expect(api.startPaperRefresh).toHaveBeenCalled();
  expect(panel.textContent).toContain("处理完成：0/0 篇");
  const exportButton = Array.from(
    panel.querySelectorAll<HTMLButtonElement>("button"),
  ).find((button) => button.textContent === "导出全部日志")!;
  await act(async () => exportButton.click());
  expect(exportLogs).toHaveBeenCalledOnce();
});
// These multi-step integration cases exercise real Base UI controls and both
// capability checks; 10s is too tight on the shared CI runner.
it("saves the API endpoint and key, then tests the new connection", async () => {
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  expect(input("Base URL")).toBeNull();
  expect(api.testAI).not.toHaveBeenCalled();
  await openAPI();
  expect(input("Base URL").value).toBe("https://api.deepseek.com");
  await type("API Key", "sk-test");
  await submit();
  expect(api.saveAIConfig).toHaveBeenLastCalledWith(
    expect.objectContaining({
      apiProfiles: [
        {
          id: expect.any(String),
          name: "api.deepseek.com",
          url: "https://api.deepseek.com",
          protocol: "openai",
          key: "sk-test",
          hasKey: false,
        },
      ],
    }),
  );
  // Each listed model is checked on its own, text first, then vision.
  for (const model of ["deepseek-flash", "deepseek-v4-pro"])
    for (const stage of ["text", "vision"])
      expect(api.testAI).toHaveBeenCalledWith("api", stage, model);
  expect(api.testAI).toHaveBeenCalledTimes(4);
  expect(
    host.querySelectorAll('.api-model-list [aria-label="图片理解：已通过"]'),
  ).toHaveLength(1);
  expect(toast.warning).not.toHaveBeenCalled();
  expect(input("API Key").value).toBe("");
  expect(input("API Key").placeholder).toBe("已保存，留空保持不变");
}, 30_000);
it("switches profiles in Settings without carrying the draft key or old models", async () => {
  const alpha = {
    id: "profile-alpha",
    name: "Alpha",
    url: "https://alpha.example",
    protocol: "openai",
    hasKey: true,
  } as const;
  const beta = {
    id: "profile-beta",
    name: "Beta",
    url: "https://beta.example",
    protocol: "responses",
    hasKey: true,
  } as const;
  config.api = {
    url: alpha.url,
    protocol: alpha.protocol,
    model: "",
    hasKey: true,
  };
  config.apiProfiles = [alpha, beta];
  config.activeAPIProfile = alpha.id;
  listed = { "alpha-model": true };
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  await openAPI();
  expect(host.querySelector(".api-model-list")?.textContent).toContain(
    "alpha-model",
  );
  await type("API Key", "draft-key-for-alpha");
  listed = { "beta-model": true };
  await click('[aria-label="API 连接模板"]');
  const option = Array.from(
    document.querySelectorAll<HTMLElement>('[role="option"]'),
  ).find((item) => item.textContent === "Beta")!;
  await act(async () => {
    option.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    option.click();
  });
  expect(config.activeAPIProfile).toBe(beta.id);
  expect(api.saveAIConfig).toHaveBeenLastCalledWith(
    expect.objectContaining({
      activeAPIProfile: beta.id,
      apiProfiles: [alpha, beta],
    }),
  );
  expect(input("API Key").value).toBe("");
  expect(input("Base URL").value).toBe(beta.url);
  const models = host.querySelector(".api-model-list")?.textContent;
  expect(models).toContain("beta-model");
  expect(models).not.toContain("alpha-model");
}, 60_000);
it("selects the API agent from its card once a model passes", async () => {
  config.primary = "";
  config.api = { url: "https://api.example.com", model: "", hasKey: true };
  config.capabilities = {
    "api:deepseek-flash": { text: true, vision: true, checkedAt: "saved" },
    "api:deepseek-v4-pro": { text: true, vision: false, checkedAt: "saved" },
  };
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  await selectAPI();
  expect(toast.warning).not.toHaveBeenCalled();
  expect(api.saveAIConfig).toHaveBeenLastCalledWith(
    expect.objectContaining({ primary: "api" }),
  );
  expect(host.querySelector(apiCard)?.hasAttribute("data-selected")).toBe(true);
});
it.each(["codex", "claude"] as const)(
  "does not warn about API vision failures while using %s, but warns when API is selected",
  async (primary) => {
    config.primary = primary;
    config.api = { url: "https://api.example.com", model: "", hasKey: true };
    config.capabilities = {
      [primary]: { text: true, vision: true, checkedAt: "saved" },
    };
    listed = { "text-only": false };
    vi.mocked(api.providers).mockResolvedValue([
      { id: primary, installed: true, authenticated: true, status: "已登录" },
      { id: "api", installed: true, authenticated: true, status: "已配置" },
    ]);
    await act(async () =>
      root.render(<Settings open onOpenChange={() => {}} />),
    );
    expect(
      useReaderStore.getState().aiConfig?.capabilities["api:text-only"],
    ).toMatchObject({ text: true, vision: false });
    expect(toast.warning).not.toHaveBeenCalled();
    await selectAPI();
    expect(useReaderStore.getState().aiConfig?.primary).toBe("api");
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("图片理解"),
    );
  },
);
it("opens the API settings from an unconfigured card", async () => {
  config.primary = "";
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  await selectAPI();
  expect(input("Base URL")).not.toBeNull();
  expect(api.saveAIConfig).not.toHaveBeenCalled();
});
it("keeps selection auto-copy opt-in and lets reading settings toggle it", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const previous = useReaderStore.getState().theme;
  useReaderStore.setState({
    theme: { ...previous, autoCopySelection: undefined },
  });
  try {
    await act(async () =>
      root.render(<Settings open onOpenChange={() => {}} />),
    );
    const reading = [
      ...host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ].find((tab) => tab.textContent === "阅读")!;
    await act(async () => reading.click());
    const toggle = host.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="自动复制选中文字"]',
    )!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle.click());
    expect(useReaderStore.getState().theme.autoCopySelection).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle.click());
    expect(useReaderStore.getState().theme.autoCopySelection).toBe(false);
  } finally {
    await act(async () => useReaderStore.setState({ theme: previous }));
  }
});

it("rechecks a saved API model without changing configuration", async () => {
  config.api = { url: "https://api.example.com", model: "", hasKey: true };
  listed = { "slow-model": true };
  config.capabilities = {
    "api:slow-model": {
      text: false,
      vision: false,
      checkedAt: "saved",
      error: "检测超时",
    },
  };
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  await openAPI();
  const retry = () =>
    host.querySelector<HTMLButtonElement>('[aria-label="重新检测 slow-model"]');
  expect(retry()).not.toBeNull();
  await act(async () => retry()!.click());
  expect(api.testAI).toHaveBeenCalledWith("api", "text", "slow-model");
  expect(api.testAI).toHaveBeenCalledWith("api", "vision", "slow-model");
  expect(retry()).not.toBeNull();
  expect(api.saveAIConfig).not.toHaveBeenCalled();
}, 30_000);

it("keeps saved failure details out of the model row", async () => {
  config.api = { url: "https://api.example.com", model: "", hasKey: true };
  listed = { observed: true, old: false };
  config.capabilities = {
    "api:old": {
      text: false,
      vision: false,
      checkedAt: "saved",
      error: "连接失败",
    },
  };
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  await openAPI();
  const rows = host.querySelectorAll(".api-model-list li");
  // Failure details live in the status icon's tooltip, not inline.
  expect(rows[1].textContent).not.toContain("连接失败");
  expect(
    rows[1].querySelector('[aria-label="文本推理：未通过"]'),
  ).not.toBeNull();
});

it.each(["text", "vision"] as const)(
  "marks the model failed after a %s request fails",
  async (failedStage) => {
    config.api = { url: "https://api.example.com", model: "", hasKey: true };
    listed = { observed: true };
    config.capabilities = {
      "api:observed": {
        text: true,
        vision: true,
        checkedAt: "saved",
      },
    };
    vi.mocked(api.testAI).mockImplementation(async (_provider, stage) => {
      if (stage === failedStage) throw new Error("Failed to fetch");
      return {
        text: true,
        vision: false,
        checkedAt: "new",
        pendingVision: true,
      };
    });
    await act(async () =>
      root.render(<Settings open onOpenChange={() => {}} />),
    );
    await openAPI();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[aria-label="重新检测 observed"]')!
        .click(),
    );
    const row = host.querySelector(".api-model-list li")!;
    expect(
      row.querySelector(
        `[aria-label="${failedStage === "text" ? "文本推理" : "图片理解"}：未通过"]`,
      ),
    ).not.toBeNull();
  },
);

it("shows only library location in the books tab for the current library", async () => {
  const previous = useReaderStore.getState().libraryPreferences;
  libraryPanel.visible = true;
  useReaderStore.setState({
    libraryPreferences: { ...previous, mode: "books", primaryMode: "papers" },
  });
  window.neoreadDesktop = {
    libraryLocation: vi.fn(async () => "/test/library"),
    moveLibrary: vi.fn(),
    importLibrary: vi.fn(),
  } as unknown as NonNullable<typeof window.neoreadDesktop>;
  try {
    await act(async () =>
      root.render(<Settings open onOpenChange={() => {}} />),
    );
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.some((tab) => tab.textContent === "论文库")).toBe(false);
    const books = tabs.find((tab) => tab.textContent === "图书库")!;
    expect(books).toBeDefined();
    await act(async () => books.click());
    const panel = host.querySelector(
      `[role="tabpanel"][aria-labelledby="${books.id}"]`,
    )!;
    expect(panel.textContent).toContain("书库位置");
    expect(panel.textContent).toContain("/test/library");
    expect(panel.querySelectorAll("section")).toHaveLength(1);
    expect(panel.textContent).not.toContain("导入设置");
    expect(panel.textContent).not.toContain("论文显示作者名字");
  } finally {
    libraryPanel.visible = false;
    await act(async () =>
      useReaderStore.setState({ libraryPreferences: previous }),
    );
  }
});

it("checks installed providers' shared catalog caches whenever settings opens", async () => {
  config.capabilities = {
    codex: { text: true, vision: true, checkedAt: "checked" },
    claude: { text: true, vision: true, checkedAt: "checked" },
  };
  vi.mocked(api.providers).mockResolvedValue([
    { id: "codex", installed: true, authenticated: true, status: "ready" },
    { id: "claude", installed: true, authenticated: true, status: "ready" },
    { id: "kimi", installed: false, authenticated: false, status: "missing" },
  ]);
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  expect(api.agentModels).toHaveBeenCalledWith("codex");
  expect(api.agentModels).toHaveBeenCalledWith("claude");
  expect(
    vi.mocked(api.agentModels).mock.calls.some(([id]) => id === "kimi"),
  ).toBe(false);
  vi.mocked(api.agentModels).mockClear();
  await act(async () =>
    root.render(<Settings open={false} onOpenChange={() => {}} />),
  );
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  expect(api.agentModels).toHaveBeenCalledWith("codex");
  expect(api.agentModels).toHaveBeenCalledWith("claude");
});

it("does not overwrite freshly updated capabilities with a slower settings snapshot", async () => {
  let release!: (providers: Awaited<ReturnType<typeof api.providers>>) => void;
  vi.mocked(api.providers).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  const updated = {
    ...config,
    capabilities: {
      ...config.capabilities,
      codex: { text: true, vision: true, checkedAt: "new-check" },
    },
  };
  await act(async () => useReaderStore.getState().setAIConfig(updated));
  await act(async () => release([]));
  expect(useReaderStore.getState().aiConfig?.capabilities.codex).toEqual(
    updated.capabilities.codex,
  );
});

it("saves the last navigated ready agent when the previous save is still running", async () => {
  config.capabilities = {
    codex: { text: true, vision: true, checkedAt: "saved" },
    claude: { text: true, vision: true, checkedAt: "saved" },
  };
  vi.mocked(api.providers).mockResolvedValue(
    (["codex", "claude"] as const).map((id) => ({
      id,
      installed: true,
      authenticated: true,
      status: "已登录",
    })),
  );
  let finishFirst!: () => void;
  vi.mocked(api.saveAIConfig).mockImplementationOnce(
    (next) =>
      new Promise((resolve) => {
        finishFirst = () => {
          config = next;
          resolve(next);
        };
      }),
  );
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  await expand();
  // Focus centres the starting card; arrow navigation performs the selection.
  await act(async () =>
    host.querySelector<HTMLElement>('[aria-label="使用 ChatGPT"]')!.focus(),
  );
  const navigate = async (key: string) => {
    await act(async () => {
      host
        .querySelector('[role="radiogroup"][aria-label="Agent"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  };
  await navigate("ArrowDown");
  expect(api.saveAIConfig).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ primary: "claude" }),
  );
  await navigate("ArrowUp");
  await click('[aria-label="收起"]');
  await act(async () => finishFirst());
  expect(api.saveAIConfig).toHaveBeenLastCalledWith(
    expect.objectContaining({ primary: "codex" }),
  );
  expect(useReaderStore.getState().aiConfig?.primary).toBe("codex");
});

it.each([
  ["自动复制选中文字", "autoCopySelection"],
  ["悬停时对照原文和译文", "linkTranslationAnnotations"],
  ["点击段落聚焦", "blockFocus"],
] as const)("changes %s only when its switch is clicked", async (name, key) => {
  const theme = useReaderStore.getState().theme;
  try {
    useReaderStore.getState().setTheme({ [key]: false });
    await act(async () =>
      root.render(<Settings open onOpenChange={() => {}} />),
    );
    const control = host.querySelector<HTMLElement>(
      `[role="switch"][aria-label="${name}"]`,
    )!;
    const row = control.parentElement!;
    await act(async () => row.querySelector("span")!.click());
    expect(useReaderStore.getState().theme[key]).toBe(false);
    await act(async () => row.click());
    expect(useReaderStore.getState().theme[key]).toBe(false);
    await act(async () => control.click());
    expect(useReaderStore.getState().theme[key]).toBe(true);
    await act(async () => control.click());
    expect(useReaderStore.getState().theme[key]).toBe(false);
  } finally {
    await act(async () => useReaderStore.getState().setTheme(theme));
  }
});

it("edits an unknown account model once in its connection settings", async () => {
  config.primary = "kimi";
  config.models = { kimi: "k-unknown" };
  config.accountEfforts = { kimi: { connectionId: "active-login" } };
  config.capabilities = {
    kimi: { text: true, vision: true, checkedAt: "now" },
  };
  vi.mocked(api.providers).mockResolvedValue([
    { id: "kimi", installed: true, authenticated: true, status: "已连接" },
  ]);
  vi.mocked(api.agentModels).mockResolvedValue([
    {
      id: "k-unknown",
      name: "Kimi custom",
      description: "",
      isDefault: true,
      effortInfo: { mode: "unknown", note: "" },
    },
    {
      id: "k-fixed",
      name: "Kimi fixed",
      description: "",
      isDefault: false,
      effortInfo: { mode: "fixed", note: "" },
    },
  ]);
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  expect(
    host.querySelector('[aria-label="填写思考档位 k-unknown"]'),
  ).toBeNull();
  await expand();
  await click('[data-agent="kimi"] button[aria-label^="配置"]');
  expect(
    host.querySelectorAll('[aria-label="填写思考档位 k-unknown"]'),
  ).toHaveLength(1);
  expect(host.querySelector('[aria-label="填写思考档位 k-fixed"]')).toBeNull();
  await click('[aria-label="填写思考档位 k-unknown"]');
  const field = host.querySelector<HTMLInputElement>(
    '[aria-label="第 1 个思考档位"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, "deep");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    field
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(config.accountEfforts?.kimi?.models).toEqual({
    "k-unknown": ["deep"],
  });
});

it("keeps API model settings and the disable/enable controls in the API configuration", async () => {
  const id = "deepseek-flash";
  const profile = {
    id: "local",
    name: "Local",
    url: "http://localhost:8000",
    hasKey: false,
    protocol: "openai" as const,
  };
  config = {
    ...config,
    activeAPIProfile: "local",
    apiProfiles: [profile],
    api: { ...config.api, ...profile },
  };
  await act(async () => root.render(<Settings open onOpenChange={() => {}} />));
  expect(
    host.querySelector("#settings-task-models")?.textContent,
  ).not.toContain("填写档位");
  await openAPI();
  expect(host.querySelector(`[aria-label="模型设置 ${id}"]`)).not.toBeNull();
  await click(`[aria-label="停用 ${id}"]`);
  expect(config.apiDisabledModels).toContain(id);
  await click(`[aria-label="启用 ${id}"]`);
  expect(config.apiDisabledModels).not.toContain(id);
});
