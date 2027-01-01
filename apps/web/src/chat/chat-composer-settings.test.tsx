// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatComposer } from "./ChatComposer";

vi.mock("./ChatCommandInput", () => ({ ChatCommandInput: () => null }));
vi.mock("../ProviderIdentity", () => ({ ProviderIcon: () => <span /> }));

it.each([
  { running: true, automation: false, locked: false },
  { running: false, automation: false, locked: true },
  { running: true, automation: true, locked: true },
])("restricts busy composer settings (running=$running, automation=$automation)", async ({ running, automation, locked }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <ChatComposer
        documents={[]} draft={{ prompt: "" }} canSend={false} busy running={running}
        session={{ id: "busy", documentId: "", title: "", provider: "api", createdAt: "", updatedAt: "", automation }}
        onChange={vi.fn()} onSend={vi.fn()} onCancel={vi.fn()} onRefresh={vi.fn()}
        onNew={vi.fn()} onExit={vi.fn()} onSettings={vi.fn()}
      />,
    ));
    const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector);
    expect(button(".model-select-trigger")?.disabled).toBe(locked);
    const permission = button('[aria-label^="工作区权限"]');
    const directory = button('[aria-label^="切换工作区"]');
    if (automation) {
      expect(permission).toBeNull();
      expect(directory).toBeNull();
    } else {
      expect(permission?.disabled).toBe(locked);
      expect(directory?.disabled).toBe(true);
    }
    expect(button('[aria-label="停止生成"]')?.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
