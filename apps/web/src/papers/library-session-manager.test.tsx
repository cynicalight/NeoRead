// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document, LibraryChatSession } from "@neoread/core";
import { LibrarySessionManagerDialog } from "./LibrarySessionManagerDialog";

const docs: Document[] = [
  {
    id: "p1",
    type: "pdf",
    title: "FlashAttention",
    author: "Dao",
    size: 100,
    createdAt: "2026-01-01T00:00:00Z",
    lastOpenedAt: "",
    favorite: false,
    percentage: 0,
    category: "paper",
    categorySource: "default",
    classificationStatus: "idle",
    classificationError: "",
    tags: ["attention"],
    folders: ["Systems"],
    library: "papers",
    metadata: {},
    readingStatus: "reading",
    noteCount: 0,
    highlightCount: 0,
    openQuestionCount: 0,
    related: [],
  },
];

const sessions: LibraryChatSession[] = [
  {
    id: "draft:1",
    title: "新对话",
    provider: "codex",
    scope: { mode: "all" },
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "s1",
    title: "硬件优化对比",
    provider: "codex",
    scope: { mode: "custom", documentIds: ["p1"] },
    createdAt: "2026-12-01T01:00:00Z",
    updatedAt: "2026-12-01T02:00:00Z",
  },
  {
    id: "s2",
    title: "全库综述",
    provider: "claude",
    scope: { mode: "all" },
    createdAt: "2026-12-01T01:00:00Z",
    updatedAt: "2026-12-01T03:00:00Z",
    latestRun: {
      id: "r1",
      sessionId: "s2",
      documentId: "",
      userMessageId: "m1",
      provider: "claude",
      status: "running",
      startedAt: "2026-12-01T03:00:00Z",
    },
  },
];

describe("LibrarySessionManagerDialog", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    if (typeof PointerEvent === "undefined") {
      vi.stubGlobal("PointerEvent", MouseEvent);
    }
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("filters by involved paper title and batch deletes idle sessions while protecting running ones", async () => {
    const onSelect = vi.fn();
    const onDeleteMany = vi.fn(async () => {});
    await act(async () =>
      root.render(
        <LibrarySessionManagerDialog
          open
          onOpenChange={vi.fn()}
          sessions={sessions}
          currentId="s1"
          documents={docs}
          onSelect={onSelect}
          onDeleteMany={onDeleteMany}
        />,
      ),
    );

    // Local draft is excluded; both persisted sessions are listed.
    expect(document.body.textContent).toContain("共 2 个会话");
    expect(document.body.textContent).toContain("FlashAttention");
    expect(document.body.textContent).toContain("运行中");

    const runningCheckbox = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="选择会话 全库综述"]',
    )!;
    expect(runningCheckbox.getAttribute("aria-disabled")).toBe("true");

    const idleCheckbox = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="选择会话 硬件优化对比"]',
    )!;
    await act(async () => idleCheckbox.click());

    const deleteBtn = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("删除所选 (1)"),
    )!;
    await act(async () => deleteBtn.click());
    expect(onDeleteMany).toHaveBeenCalledWith(["s1"]);
  });
});
