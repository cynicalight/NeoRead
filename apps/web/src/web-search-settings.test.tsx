// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { WebSearchConfig } from "@neoread/core";
import { WebSearchSettings } from "./WebSearchSettings";

const value: WebSearchConfig = {
  provider: "deepseek",
  url: "https://search.example/v1",
  hasKey: true,
};
async function harness(
  save: (config: WebSearchConfig) => Promise<boolean>,
  initial?: WebSearchConfig,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <WebSearchSettings value={initial} disabled={false} onSave={save} />,
    ),
  );
  const choose = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === label,
    )!;
  const url = () => host.querySelector('input[id$="-url"]') as HTMLInputElement;
  const password = () =>
    host.querySelector("input[type=password]") as HTMLInputElement;
  const type = async (element: HTMLInputElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(element, text);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const blur = async (element: HTMLInputElement) =>
    act(async () => {
      element.focus();
      element.blur();
    });
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  };
  return { host, choose, url, password, type, blur, close };
}

it("defaults to keyless auto and lets the user explicitly opt out", async () => {
  const save = vi.fn(async () => true),
    h = await harness(save);
  try {
    expect(h.choose("自动").getAttribute("aria-selected")).toBe("true");
    expect(h.host.querySelector("input")).toBeNull();
    expect(h.choose("无").getAttribute("aria-selected")).toBe("true");
    expect(h.host.textContent).toContain("搜索词发送至：Parallel");
    expect(h.host.textContent).toContain("网页地址发送至：Parallel");
    expect(save).not.toHaveBeenCalled();
    await act(async () => h.choose("关闭").click());
    expect(save).toHaveBeenCalledExactlyOnceWith({
      provider: "off",
      url: "https://api.deepseek.com",
      hasKey: false,
    });
    expect(h.choose("关闭").getAttribute("aria-selected")).toBe("true");
  } finally {
    await h.close();
  }
});

it("upgrades a legacy opt-out to auto without activating a saved key", async () => {
  const save = vi.fn(async () => true),
    h = await harness(save, { ...value, provider: "" });
  try {
    expect(h.choose("自动").getAttribute("aria-selected")).toBe("true");
    expect(h.choose("无").getAttribute("aria-selected")).toBe("true");
    expect(save).not.toHaveBeenCalled();
    await act(async () => h.choose("关闭").click());
    expect(save).toHaveBeenCalledExactlyOnceWith({ ...value, provider: "off" });
    expect(h.host.textContent).toContain("已为所有模型关闭");
  } finally {
    await h.close();
  }
});

it("retains an inactive custom key at its address across off and auto", async () => {
  const save = vi.fn(async () => true),
    h = await harness(save, { ...value, provider: "off" });
  try {
    expect(h.choose("关闭").getAttribute("aria-selected")).toBe("true");
    await act(async () => h.choose("自动").click());
    expect(save).toHaveBeenLastCalledWith({ ...value, provider: "auto" });
    expect(h.host.querySelector("input")).toBeNull();
    await act(async () => h.choose("DeepSeek").click());
    expect(save).toHaveBeenLastCalledWith(value);
    expect(h.url().value).toBe(value.url);
    expect(h.password().value).toBe("");
  } finally {
    await h.close();
  }
});

it("saves a search provider change immediately without a Save button and preserves the masked key", async () => {
  const save = vi.fn(async () => true),
    h = await harness(save, value);
  try {
    expect(h.choose("自动").getAttribute("aria-selected")).toBe("true");
    expect(h.choose("DeepSeek").getAttribute("aria-selected")).toBe("true");
    expect(h.password().value).toBe("");
    expect(h.host.textContent).toContain("可能产生费用");
    expect(h.host.textContent).not.toContain("保存联网设置");
    await act(async () => h.choose("关闭").click());
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...value,
      provider: "off",
    });
    expect(h.choose("关闭").getAttribute("aria-selected")).toBe("true");
  } finally {
    await h.close();
  }
});

it("rolls back a rejected toggle save and displays the failure", async () => {
  const save = vi.fn(async () => false),
    h = await harness(save, value);
  try {
    await act(async () => h.choose("关闭").click());
    expect(h.choose("DeepSeek").getAttribute("aria-selected")).toBe("true");
    expect(h.host.querySelector('[role="alert"]')?.textContent).toContain(
      "保存失败",
    );
  } finally {
    await h.close();
  }
});

it("auto-saves a changed address only with a replacement key, retains failed edits and removes a key immediately", async () => {
  const save = vi.fn(async () => false),
    h = await harness(save, value);
  try {
    await h.type(h.url(), "https://other.example");
    await h.blur(h.url());
    expect(save).not.toHaveBeenCalled();
    expect(h.host.textContent).toContain("填写此服务的 API Key 后自动保存");
    await h.type(h.password(), "replacement");
    await h.blur(h.password());
    expect(save).toHaveBeenLastCalledWith({
      ...value,
      url: "https://other.example",
      key: "replacement",
      hasKey: false,
    });
    expect(h.password().value).toBe("replacement");
    save.mockResolvedValue(true);
    await act(async () =>
      [...h.host.querySelectorAll("button")]
        .find((button) => button.textContent === "移除 API Key")!
        .click(),
    );
    expect(save).toHaveBeenLastCalledWith({
      ...value,
      provider: "auto",
      hasKey: false,
    });
    expect(h.choose("自动").getAttribute("aria-selected")).toBe("true");
    expect(h.host.querySelector("input")).toBeNull();
  } finally {
    await h.close();
  }
});

it("switches fallbacks without carrying a saved key to another address", async () => {
  const save = vi.fn(async () => true),
    h = await harness(save, value);
  try {
    await act(async () => h.choose("Keenable").click());
    expect(save).toHaveBeenLastCalledWith({
      ...value,
      provider: "keenable",
      url: "https://api.keenable.ai",
      hasKey: false,
    });
    expect(h.url()).toBeNull();
    expect(h.choose("自动").getAttribute("aria-selected")).toBe("true");
    expect(h.password().placeholder).toContain("启用备用服务");
    await act(async () => h.choose("DeepSeek").click());
    expect(save).toHaveBeenLastCalledWith({
      ...value,
      provider: "deepseek",
      url: "https://api.deepseek.com",
      hasKey: false,
    });
  } finally {
    await h.close();
  }
});

it.each([true, false])(
  "binds a queued key to DeepSeek only (switch accepted: %s)",
  async (accepted) => {
    const keenable: WebSearchConfig = {
      provider: "keenable",
      url: "https://api.keenable.ai",
      hasKey: false,
    };
    const pending: Array<(ok: boolean) => void> = [];
    const save = vi.fn(
        () => new Promise<boolean>((resolve) => pending.push(resolve)),
      ),
      h = await harness(save, keenable);
    try {
      await act(async () => h.choose("DeepSeek").click());
      expect(h.url().value).toBe("https://api.deepseek.com");
      await h.type(h.password(), "deepseek-key");
      await h.blur(h.password());
      await act(async () => pending.shift()!(accepted));
      if (!accepted) {
        expect(save).toHaveBeenCalledTimes(1);
        expect(h.choose("Keenable").getAttribute("aria-selected")).toBe("true");
        expect(h.url()).toBeNull();
        expect(h.password().value).toBe("");
        return;
      }
      await act(async () => pending.shift()!(true));
      expect(save).toHaveBeenLastCalledWith({
        provider: "deepseek",
        url: "https://api.deepseek.com",
        key: "deepseek-key",
        hasKey: false,
      });
    } finally {
      await h.close();
    }
  },
);

it("never reuses a failed key draft after changing the endpoint or provider", async () => {
  const save = vi.fn(async () => false),
    h = await harness(save, value);
  try {
    await h.type(h.password(), "original-only");
    await h.blur(h.password());
    await h.type(h.url(), "https://other.example");
    await h.blur(h.url());
    expect(h.password().value).toBe("");
    expect(save).toHaveBeenCalledTimes(1);
    await h.type(h.password(), "replacement");
    await h.blur(h.password());
    save.mockResolvedValue(true);
    await act(async () => h.choose("无").click());
    expect(save).toHaveBeenLastCalledWith({ ...value, provider: "auto" });
    await act(async () => h.choose("Keenable").click());
    expect(h.password().value).toBe("");
    expect(save).toHaveBeenLastCalledWith({
      provider: "keenable",
      url: "https://api.keenable.ai",
      hasKey: false,
    });
  } finally {
    await h.close();
  }
});

it("removes only the keyed Keenable fallback, leaving automatic search on", async () => {
  const keyed: WebSearchConfig = {
    provider: "keenable",
    url: "https://api.keenable.ai",
    hasKey: true,
  };
  const save = vi.fn(async () => true),
    h = await harness(save, keyed);
  try {
    await act(async () =>
      [...h.host.querySelectorAll("button")]
        .find((button) => button.textContent === "移除 API Key")!
        .click(),
    );
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...keyed,
      provider: "auto",
      hasKey: false,
    });
    expect(h.choose("自动").getAttribute("aria-selected")).toBe("true");
    expect(h.choose("无").getAttribute("aria-selected")).toBe("true");
  } finally {
    await h.close();
  }
});
