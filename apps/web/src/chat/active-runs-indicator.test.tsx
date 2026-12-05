// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveChatRunsResponse } from "@neoread/core";
import { ActiveRunsIndicator } from "./ActiveRunsIndicator";

const activeChatRuns = vi.hoisted(() =>
  vi.fn<() => Promise<ActiveChatRunsResponse>>(),
);
const stopActiveChatRun = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, stopped: true })),
);

vi.mock("@neoread/api", () => ({
  api: {
    activeChatRuns,
    stopActiveChatRun,
  },
}));

describe("ActiveRunsIndicator", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    activeChatRuns.mockReset();
    stopActiveChatRun.mockClear();
  });

  it("renders nothing when no runs are active", async () => {
    activeChatRuns.mockResolvedValue({ maxConcurrency: 4, runs: [] });
    await act(async () =>
      root.render(<ActiveRunsIndicator onOpenRun={vi.fn()} pollMs={60_000} />),
    );
    expect(host.textContent).toBe("");
  });

  it("shows active count pill, navigates to a run, and stops a run", async () => {
    const onOpenRun = vi.fn();
    activeChatRuns.mockResolvedValue({
      maxConcurrency: 4,
      runs: [
        {
          id: "r1",
          sessionId: "s1",
          kind: "library",
          sessionTitle: "RAG 论文对比",
          provider: "codex",
          startedAt: new Date(Date.now() - 12_000).toISOString(),
        },
        {
          id: "r2",
          sessionId: "s2",
          kind: "document",
          documentId: "d1",
          documentTitle: "Attention",
          sessionTitle: "公式推导",
          provider: "claude",
          startedAt: new Date(Date.now() - 5_000).toISOString(),
        },
      ],
    });
    await act(async () =>
      root.render(
        <ActiveRunsIndicator onOpenRun={onOpenRun} pollMs={60_000} />,
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="运行中的 AI 任务 2/4"]',
    )!;
    expect(trigger.textContent).toContain("AI 运行中 2/4");

    await act(async () => trigger.click());
    const jump = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="跳转到 RAG 论文对比"]',
    )!;
    await act(async () => jump.click());
    expect(onOpenRun).toHaveBeenCalledWith(
      expect.objectContaining({ id: "r1", kind: "library" }),
    );

    await act(async () => trigger.click());
    const stop = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="停止 公式推导"]',
    )!;
    await act(async () => stop.click());
    expect(stopActiveChatRun).toHaveBeenCalledWith("r2");
  });
});
