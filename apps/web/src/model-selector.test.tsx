// @vitest-environment jsdom
import { loadModelCatalog } from "./model-catalog";
import { ModelSettingsButton } from "./ModelSettingsButton";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@neoread/api";
import type { AIConfig, AgentModel } from "@neoread/core";
import { ModelSelector, selectedAgentModel } from "./ModelSelector";
import { useReaderStore } from "./store";
vi.mock("@neoread/api", () => ({
  api: { agentModels: vi.fn(), aiConfig: vi.fn(), saveAIConfig: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
// Branding has its own tests. Keep model interactions independent of Lobe's
// avatar style runtime, while exercising the real Base UI popover/select/slider.
vi.mock("./ProviderIdentity", () => ({ ProviderIcon: () => <span /> }));
const models: AgentModel[] = [
  {
    id: "model-a",
    name: "Model A",
    description: "First model",
    isDefault: true,
    aliases: ["fast"],
    effortInfo: {
      mode: "levels",
      note: "",
      available: ["low", "medium", "high", "max"],
      default: "medium",
    },
  },
  {
    id: "model-b",
    name: "Model B",
    description: "Second model",
    isDefault: false,
  },
];
let root: Root;
let host: HTMLDivElement;
let config: AIConfig;
const onSettings = vi.fn();
async function render() {
  await act(async () =>
    root.render(<ModelSelector disabled={false} onSettings={onSettings} />),
  );
}
async function open() {
  if (!document.querySelector(".effort-panel")) {
    await act(async () =>
      (
        host.querySelector(
          '[aria-label="选择模型和思考强度"]',
        ) as HTMLButtonElement
      ).click(),
    );
  }
  await act(async () =>
    (
      document.querySelector('[aria-label="选择模型"]') as HTMLButtonElement
    ).click(),
  );
}
async function chooseB() {
  await open();
  const option = Array.from(document.querySelectorAll('[role="option"]')).find(
    (item) => item.textContent?.includes("Model B"),
  )!;
  expect(option).toBeDefined();
  await act(async () => {
    option.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    (option as HTMLElement).click();
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  config = {
    primary: "codex",
    models: { codex: "model-a", claude: "sonnet" },
    capabilities: {},
    api: { url: "", model: "", hasKey: false },
    textAPI: { url: "", model: "", hasKey: false },
    imageAPI: { url: "", model: "", hasKey: false },
  };
  useReaderStore.setState({ aiConfig: config, aiModelSaving: false });
  vi.mocked(api.agentModels).mockResolvedValue(models);
  vi.mocked(api.aiConfig).mockImplementation(async () => config);
  vi.mocked(api.saveAIConfig).mockImplementation(async (value) => value);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it("saves the selected model while preserving the latest SDK and API configuration", async () => {
  await render();
  config = {
    ...config,
    textAPI: {
      url: "https://example.test/v1",
      model: "external-model",
      hasKey: true,
    },
  };
  await chooseB();
  expect(api.saveAIConfig).toHaveBeenCalledWith({
    ...config,
    models: { ...config.models, codex: "model-b" },
  });
  expect(host.querySelector(".model-trigger-name")?.textContent).toBe(
    "Model B",
  );
  expect(useReaderStore.getState().aiModelSaving).toBe(false);
});
it("keeps the previous model after a failed save", async () => {
  vi.mocked(api.saveAIConfig).mockRejectedValue(new Error("save failed"));
  await render();
  await chooseB();
  expect(host.querySelector(".model-trigger-name")?.textContent).toBe(
    "Model A",
  );
  expect(useReaderStore.getState().aiConfig?.models.codex).toBe("model-a");
  expect(useReaderStore.getState().aiModelSaving).toBe(false);
});
it("rejects a model save when the SDK changed elsewhere", async () => {
  await render();
  config = { ...config, primary: "claude" };
  await chooseB();
  expect(api.saveAIConfig).not.toHaveBeenCalled();
  expect(useReaderStore.getState().aiConfig?.primary).toBe("claude");
});
it("does not replace the new SDK catalog with a late response", async () => {
  let finish!: (value: AgentModel[]) => void;
  vi.mocked(api.agentModels).mockImplementation((provider) =>
    provider === "codex"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve([
          { id: "sonnet", name: "Sonnet", description: "", isDefault: true },
        ]),
  );
  await render();
  const signal = vi.mocked(api.agentModels).mock.calls[0]![1]!;
  await act(async () =>
    useReaderStore.getState().setAIConfig({ ...config, primary: "claude" }),
  );
  await act(async () => finish(models));
  expect(signal.aborted).toBe(true);
  expect(host.querySelector(".model-trigger-name")?.textContent).toBe("Sonnet");
});
it("resolves aliases and preserves custom model IDs", () => {
  expect(selectedAgentModel(models, "fast")?.id).toBe("model-a");
  expect(selectedAgentModel(models, "custom-model")?.id).toBe("custom-model");
  expect(selectedAgentModel(models, "")?.id).toBe("model-a");
  const recommended = [
    models[0]!,
    { ...models[1]!, recommendedFor: ["chat" as const] },
  ];
  expect(selectedAgentModel(recommended, "")?.id).toBe("model-b");
  expect(selectedAgentModel(recommended, "", "translation")?.id).toBe(
    "model-a",
  );
});

async function openEffort() {
  await act(async () =>
    (
      host.querySelector(
        '[aria-label="选择模型和思考强度"]',
      ) as HTMLButtonElement
    ).click(),
  );
}
async function effortKey(key: string) {
  const slider = document.querySelector('input[type="range"]')!;
  await act(async () => {
    slider.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    slider.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
  });
}
it.each([
  {
    provider: "codex",
    available: ["low", "medium", "high", "xhigh"],
    preferred: "medium",
    last: "xhigh",
    label: "XHigh",
  },
  {
    provider: "claude",
    available: ["low", "medium", "high", "max"],
    preferred: "high",
    last: "max",
    label: "Max",
  },
  {
    provider: "kimi",
    available: ["low", "high", "max"],
    preferred: "high",
    last: "max",
    label: "Max",
  },
  {
    provider: "api",
    available: ["quick", "deep"],
    preferred: "quick",
    last: "deep",
    label: "deep",
  },
])(
  "uses $provider's catalog stops and default",
  async ({ provider, available, preferred, last, label }) => {
    config = {
      ...config,
      primary: provider,
      models: { [provider]: "model-a" },
    };
    useReaderStore.setState({ aiConfig: config });
    vi.mocked(api.agentModels).mockResolvedValue([
      {
        ...models[0]!,
        effortInfo: { mode: "levels", note: "", available, default: preferred },
      },
    ]);
    await render();
    await openEffort();
    const slider = document.querySelector('input[type="range"]')!;
    expect(slider.getAttribute("max")).toBe(String(available.length - 1));
    expect((slider as HTMLInputElement).value).toBe(
      String(available.indexOf(preferred)),
    );
    await effortKey("End");
    expect(api.saveAIConfig).toHaveBeenCalledWith({
      ...config,
      efforts: { [provider]: { "model-a": last } },
    });
    expect(document.querySelector(".effort-title")?.textContent).toBe(label);
  },
);
it("displays the middle available level when a saved level disappears", async () => {
  config = { ...config, efforts: { codex: { "model-a": "max" } } };
  useReaderStore.setState({ aiConfig: config });
  vi.mocked(api.agentModels).mockResolvedValue([
    {
      ...models[0]!,
      effortInfo: {
        mode: "levels",
        note: "",
        available: ["minimal", "low", "high", "xhigh"],
        default: "low",
      },
    },
  ]);
  await render();
  await openEffort();
  const slider = document.querySelector<HTMLInputElement>(
    'input[type="range"]',
  )!;
  expect(slider.value).toBe("1");
  expect(slider.getAttribute("aria-valuetext")).toBe("Low");
  expect(document.querySelector(".effort-title")?.textContent).toBe("Low");
  expect(api.saveAIConfig).not.toHaveBeenCalled();
});
it("restores the previous effort if saving fails", async () => {
  config = { ...config, efforts: { codex: { "model-a": "high" } } };
  useReaderStore.setState({ aiConfig: config });
  vi.mocked(api.saveAIConfig).mockRejectedValue(new Error("save failed"));
  await render();
  await openEffort();
  await effortKey("Home");
  expect(document.querySelector(".effort-title")?.textContent).toBe("High");
  expect(useReaderStore.getState().aiModelSaving).toBe(false);
});
it("resets to Medium while preserving other model preferences", async () => {
  config = {
    ...config,
    efforts: {
      codex: { "model-a": "max", "model-b": "low" },
      claude: { sonnet: "high" },
    },
  };
  useReaderStore.setState({ aiConfig: config });
  await render();
  await openEffort();
  await act(async () =>
    (
      document.querySelector(
        '[aria-label="恢复默认思考强度"]',
      ) as HTMLButtonElement
    ).click(),
  );
  expect(api.saveAIConfig).toHaveBeenCalledWith({
    ...config,
    efforts: {
      ...config.efforts,
      codex: { "model-a": "medium", "model-b": "low" },
    },
  });
  expect(document.querySelector(".effort-title")?.textContent).toBe("Medium");
});
it("does not save effort to a model that changed elsewhere", async () => {
  await render();
  await openEffort();
  config = { ...config, models: { ...config.models, codex: "model-b" } };
  await effortKey("End");
  expect(api.saveAIConfig).not.toHaveBeenCalled();
  expect(useReaderStore.getState().aiConfig?.models.codex).toBe("model-b");
});

it("drags the thumb through effort levels and saves only on release", async () => {
  await render();
  await openEffort();
  const thumb = document.querySelector(
    '[data-slot="slider-thumb"]',
  ) as HTMLElement;
  const control = thumb.parentElement!;
  const rect = (left: number, width: number) => ({
    x: left,
    y: 0,
    left,
    right: left + width,
    top: 0,
    bottom: 32,
    width,
    height: 32,
    toJSON() {},
  });
  vi.spyOn(control, "getBoundingClientRect").mockReturnValue(rect(0, 300));
  vi.spyOn(thumb, "getBoundingClientRect").mockImplementation(() => {
    const value = Number(
      (thumb.querySelector("input") as HTMLInputElement).value,
    );
    return rect((272 * value) / 3, 28);
  });
  const pointer = (type: string, x: number, buttons = 1) =>
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons,
      clientX: x,
      clientY: 16,
    });
  await act(async () => {
    thumb.dispatchEvent(pointer("pointerdown", 105));
  });
  await act(async () => {
    document.dispatchEvent(pointer("pointermove", 196));
  });
  expect(document.querySelector(".effort-title")?.textContent).toBe("High");
  expect(api.saveAIConfig).not.toHaveBeenCalled();
  await act(async () => {
    document.dispatchEvent(pointer("pointermove", 287));
  });
  expect(document.querySelector(".effort-title")?.textContent).toBe("Max");
  await act(async () => {
    document.dispatchEvent(pointer("pointerup", 287, 0));
  });
  expect(api.saveAIConfig).toHaveBeenCalledExactlyOnceWith({
    ...config,
    efforts: { codex: { "model-a": "max" } },
  });
});

it("keeps the slider interactive during saving and persists the latest choice", async () => {
  let finish!: (value: AIConfig) => void;
  vi.mocked(api.saveAIConfig).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await openEffort();
  const panel = document.querySelector(".effort-panel");
  await effortKey("End");
  expect(useReaderStore.getState().aiModelSaving).toBe(true);
  expect(
    (document.querySelector('input[type="range"]') as HTMLInputElement)
      .disabled,
  ).toBe(false);
  expect(document.querySelector(".effort-panel")).toBe(panel);
  await effortKey("Home");
  expect(document.querySelector(".effort-title")?.textContent).toBe("Low");
  expect(api.saveAIConfig).toHaveBeenCalledTimes(1);
  await act(async () =>
    finish({ ...config, efforts: { codex: { "model-a": "max" } } }),
  );
  expect(api.saveAIConfig).toHaveBeenCalledTimes(2);
  expect(useReaderStore.getState().aiConfig?.efforts?.codex?.["model-a"]).toBe(
    "low",
  );
  expect(document.querySelector(".effort-title")?.textContent).toBe("Low");
  expect(useReaderStore.getState().aiModelSaving).toBe(false);
});
it("reads only cached models and does not reload on open or capability changes", async () => {
  config = { ...config, primary: "codex", models: { codex: "model-a" } };
  useReaderStore.setState({ aiConfig: config });
  await render();
  expect(api.agentModels).toHaveBeenCalledExactlyOnceWith(
    "codex",
    expect.any(AbortSignal),
    false,
    true,
  );
  const toggle = () =>
    act(async () => {
      (
        host.querySelector(
          '[aria-label="选择模型和思考强度"]',
        ) as HTMLButtonElement
      ).click();
    });
  await toggle();
  expect(api.agentModels).toHaveBeenCalledTimes(1);
  await act(async () =>
    useReaderStore.setState({
      aiConfig: {
        ...config,
        capabilities: {
          codex: { text: true, vision: false, checkedAt: "updated" },
        },
      },
    }),
  );
  expect(api.agentModels).toHaveBeenCalledTimes(1);
  await toggle();
  await toggle();
  expect(api.agentModels).toHaveBeenCalledTimes(1);
});

it("receives a refreshed settings snapshot without fetching on picker open", async () => {
  await render();
  vi.mocked(api.agentModels).mockResolvedValueOnce([
    { ...models[0], name: "Updated model" },
  ]);
  await act(async () => {
    await loadModelCatalog("codex", undefined, true);
  });
  expect(host.textContent).toContain("Updated model");
  expect(api.agentModels).toHaveBeenCalledTimes(2);
  await open();
  expect(api.agentModels).toHaveBeenCalledTimes(2);
});

it("keeps a published settings snapshot when an older cached read finishes", async () => {
  let finish!: (models: AgentModel[]) => void;
  vi.mocked(api.agentModels).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  vi.mocked(api.agentModels).mockResolvedValueOnce([
    { ...models[0], name: "New settings snapshot" },
  ]);
  await act(async () => {
    await loadModelCatalog("codex", undefined, true);
  });
  await act(async () => finish(models));
  expect(host.textContent).toContain("New settings snapshot");
  expect(host.querySelector(".model-trigger-name")?.textContent).not.toBe(
    "Model A",
  );
});

it("slides only over the configured model's available levels", async () => {
  const id = "model-a";
  config = {
    ...config,
    primary: "api",
    models: { api: id },
    efforts: { api: { [id]: "low" } },
    api: {
      ...config.api,
      modelSettings: {
        [id]: {
          thinkingLevelMap: {
            off: null,
            minimal: null,
            medium: null,
            max: null,
            xhigh: "xhigh",
          },
        },
      },
    },
  };
  useReaderStore.setState({ aiConfig: config });
  vi.mocked(api.agentModels).mockResolvedValue([
    {
      ...models[0]!,
      effortInfo: {
        mode: "levels",
        note: "",
        available: ["low", "high", "xhigh"],
      },
    },
  ]);
  await render();
  await openEffort();
  const slider = document.querySelector('input[type="range"]')!;
  expect(slider.getAttribute("max")).toBe("2");
  await effortKey("ArrowRight");
  expect(
    vi.mocked(api.saveAIConfig).mock.lastCall?.[0].efforts?.api?.[id],
  ).toBe("high");
  await effortKey("End");
  expect(
    vi.mocked(api.saveAIConfig).mock.lastCall?.[0].efforts?.api?.[id],
  ).toBe("xhigh");
});

async function openModelSettings(
  onSave: Parameters<typeof ModelSettingsButton>[0]["onSave"],
  effortInfo: AgentModel["effortInfo"],
  settings?: Parameters<typeof ModelSettingsButton>[0]["settings"],
) {
  await act(async () =>
    root.render(
      <ModelSettingsButton
        model={{ ...models[0]!, effortInfo }}
        connectionId="local"
        disabled={false}
        settings={settings}
        onSave={onSave}
      />,
    ),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="模型设置 model-a"]')!
      .click(),
  );
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}

async function submitSettings(dialog: Element) {
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}

it("keeps all seven levels editable when one is unavailable", async () => {
  const onSave = vi.fn(async () => true);
  const available = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const editor = await openModelSettings(
    onSave,
    { mode: "levels", note: "", available },
    { thinkingLevelMap: { medium: null, xhigh: "high", low: null } },
  );
  const rows = Array.from(
    editor.querySelectorAll<HTMLButtonElement>("fieldset button"),
  );
  expect(rows.map((r) => r.querySelector("span")?.textContent)).toEqual([
    "关闭",
    "Minimal",
    "Low",
    "Medium",
    "High",
    "XHigh",
    "Max",
  ]);
  const medium = rows[3]!;
  expect(medium.textContent).toContain("禁用");
  await act(async () => medium.click());
  const radios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
  );
  expect(radios).toHaveLength(3);
  expect(radios[1]!.checked).toBe(true);
  await act(async () => radios[2]!.click());
  expect(
    document.querySelector<HTMLInputElement>('[aria-label="Medium 发送值"]')
      ?.value,
  ).toBe("medium");
  await act(async () =>
    document
      .querySelector<HTMLInputElement>('[aria-label="Medium 发送值"]')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
  );
  await act(async () => rows[5]!.click());
  const enable = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
  ).find(
    (radio) =>
      radio.closest("label")?.textContent?.includes("启用") &&
      radio.closest("label")?.textContent?.includes("xhigh"),
  );
  expect(enable).toBeDefined();
  await act(async () => enable!.click());
  await submitSettings(editor);
  expect(onSave).toHaveBeenCalledWith("local", {
    thinkingLevelMap: { low: null, medium: "medium", xhigh: "xhigh" },
  });
});

it("inserts, deletes and reloads numbered manual effort rows in order", async () => {
  const onSave = vi.fn(async () => true);
  const unknown = { mode: "unknown", note: "" } as const;
  const dialog = await openModelSettings(onSave, unknown);
  const fields = () =>
    Array.from(dialog.querySelectorAll<HTMLInputElement>("fieldset input"));
  const button = (label: string) =>
    dialog.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  const typeValue = async (index: number, value: string) =>
    act(async () => {
      const field = fields()[index]!;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect(fields().map((field) => field.value)).toEqual([""]);
  await typeValue(0, "discard");
  await act(async () => button("删除第 1 个档位").click());
  expect(fields().map((field) => field.value)).toEqual([""]);
  await typeValue(0, "quick");
  await act(async () => button("在第 1 行后添加档位").click());
  await typeValue(1, "ultra");
  await act(async () => button("在第 1 行后添加档位").click());
  expect(document.activeElement).toBe(fields()[1]);
  await typeValue(1, "deep");
  await act(async () => button("在第 2 行后添加档位").click());
  await typeValue(2, "deep");
  expect(
    dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled,
  ).toBe(true);
  await act(async () => button("删除第 3 个档位").click());
  expect(
    fields().map((field) => [field.getAttribute("aria-label"), field.value]),
  ).toEqual([
    ["第 1 个思考档位", "quick"],
    ["第 2 个思考档位", "deep"],
    ["第 3 个思考档位", "ultra"],
  ]);
  await submitSettings(dialog);
  expect(onSave).toHaveBeenCalledWith(
    "local",
    expect.objectContaining({ manualEfforts: ["quick", "deep", "ultra"] }),
  );
  const reopened = await openModelSettings(onSave, unknown, {
    manualEfforts: ["quick", "deep", "ultra"],
  });
  expect(
    Array.from(
      reopened.querySelectorAll<HTMLInputElement>("fieldset input"),
      (field) => field.value,
    ),
  ).toEqual(["quick", "deep", "ultra"]);
});
