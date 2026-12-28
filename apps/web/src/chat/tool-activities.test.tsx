// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ToolActivity } from "@neoread/core";
import { ToolActivities } from "./ToolActivities";

it("shows the same concise document reading record for API and Codex", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const tool: ToolActivity = {
    id: "read",
    kind: "tool",
    tool: "read_passage",
    title: "读取文档",
    target: "正在阅读第 2—2 页 · 阅读连续原文",
    status: "completed",
    startedAt: "2026-10-23T00:00:00Z",
    finishedAt: "2026-10-23T00:00:00Z",
  };
  try {
    await act(async () => root.render(<ToolActivities tools={[tool]} />));
    await act(async () => host.querySelector("button")!.click());
    for (const version of [
      tool,
      { ...tool, target: "正在阅读第2-2页 · 阅读连续原文" },
      { ...tool, target: "正在阅读第 2 – 2 页 · 阅读连续原文" },
      { ...tool, tool: "neoread_document/read_passage", title: "调用工具" },
    ]) {
      await act(async () => root.render(<ToolActivities tools={[version]} />));
      expect(host.textContent).toContain("读取文档 · 正在阅读第 2 页");
      expect(host.textContent).not.toMatch(
        /read_passage|阅读连续原文|调用工具/,
      );
      expect(host.querySelectorAll("button")).toHaveLength(1);
    }
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[{ ...tool, target: "正在阅读第 2—4 页 · 阅读连续原文" }]}
        />,
      ),
    );
    expect(host.textContent).toContain("读取文档 · 正在阅读第 2—4 页");
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[
            { ...tool, status: "failed", detail: "文档工具暂未取得结果" },
          ]}
        />,
      ),
    );
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.textContent).toContain("文档工具暂未取得结果");
    expect(host.textContent).not.toContain("read_passage");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it("keeps real execution states and saved web evidence accessible", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const tool: ToolActivity = {
    id: "x",
    kind: "web",
    tool: "web_fetch",
    title: "读取网页",
    url: "https://example.com/docs",
    status: "running",
    startedAt: "2026-10-23T00:00:00Z",
  };
  try {
    await act(async () => root.render(<ToolActivities tools={[tool]} />));
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("正在读取网页 · example.com/docs");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await act(async () => button.click());
    expect(host.textContent).toContain("执行中");
    await act(async () => button.click());
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[{ ...tool, status: "completed" }]}
          sources={[
            {
              id: "W1",
              url: tool.url!,
              title: "Official docs",
              text: "Evidence snapshot",
              kind: "page",
              retrievedAt: "2026-10-23T00:00:00Z",
            },
          ]}
        />,
      ),
    );
    expect(button.textContent).toBe("读取网页 1 次 · 1 个网页来源");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await act(async () => button.click());
    expect(host.textContent).not.toContain("已完成");
    expect(host.textContent).toContain("Evidence snapshot");
    expect(
      host.querySelectorAll('a[href="https://example.com/docs"]').length,
    ).toBe(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("preserves tool details across updates and parent folding, and distinguishes failure from cancellation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const tool: ToolActivity = {
    id: "pdf",
    kind: "tool",
    tool: "read_passage",
    title: "查询 PDF 原文",
    target: "第 3 页 · S64",
    detail: "原文段落",
    status: "running",
    startedAt: "2026-10-23T00:00:00Z",
    url: "javascript:alert(1)",
  };
  try {
    await act(async () => root.render(<ToolActivities tools={[tool]} />));
    const [summary, step] = host.querySelectorAll("button");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    await act(async () => summary.click());
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    expect(step.getAttribute("aria-expanded")).toBe("false");
    await act(async () => step.click());
    expect(host.textContent).toContain("原文段落");
    expect(host.querySelector("a")).toBeNull();
    await act(async () => summary.click());
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    await act(async () => summary.click());
    expect(step.getAttribute("aria-expanded")).toBe("true");
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[{ ...tool, status: "failed", detail: "查询失败" }]}
        />,
      ),
    );
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector("svg.lucide-circle-x")).not.toBeNull();
    expect(
      host.querySelector('[data-status="error"]')?.getAttribute("data-status"),
    ).toBe("error");
    await act(async () =>
      root.render(
        <ToolActivities tools={[{ ...tool, status: "cancelled" }]} />,
      ),
    );
    expect(host.textContent).toContain("已取消");
    expect(
      host.querySelector('[data-status="running"], [data-status="error"]'),
    ).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("shows an unavailable fetch as a neutral result while preserving service failures", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const tool: ToolActivity = {
    id: "missing",
    kind: "web",
    tool: "web_fetch",
    title: "读取网页",
    url: "https://example.com/missing",
    status: "unavailable",
    detail: "未能取得此网址的网页内容，请尝试其他网址。",
    startedAt: "2026-11-02T00:00:00Z",
    finishedAt: "2026-11-02T00:00:01Z",
  };
  try {
    await act(async () => root.render(<ToolActivities tools={[tool]} />));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("此网址无法读取");
    expect(host.textContent).not.toContain("有失败");
    expect(host.textContent).not.toContain("已完成");
    expect(host.querySelector('[data-status="error"]')).toBeNull();
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[
            { ...tool, status: "failed", detail: "网页读取服务暂不可用" },
          ]}
        />,
      ),
    );
    expect(host.textContent).toContain("1 项失败");
    expect(host.querySelector('[data-status="error"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps exhausted temporary web failures neutral without exposing HTTP errors", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[
            {
              id: "temporary",
              kind: "web",
              tool: "web_fetch",
              title: "读取网页",
              status: "deferred",
              detail: "暂未取得结果",
              startedAt: "2026-11-02T00:00:00Z",
            },
          ]}
        />,
      ),
    );
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("暂未取得结果");
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.textContent).not.toMatch(/有失败|503|服务暂不可用|已完成/);
    expect(host.querySelector('[data-status="error"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps one live record for parallel calls and preserves a manually expanded thought", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const tool: ToolActivity = {
    id: "file",
    kind: "tool",
    tool: "workspace_read",
    title: "workspace_read",
    target: "research/chapters/notes.md",
    status: "running",
    startedAt: "2026-10-23T00:00:00Z",
  };
  const another = { ...tool, id: "another", target: "reading\\draft.md" };
  try {
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[tool, another]}
          thinking={{ text: "核对原文", active: true }}
        />,
      ),
    );
    const [summary, thinking] = host.querySelectorAll("button");
    expect(summary.textContent).toContain("正在读取文件 · draft.md");
    expect(summary.textContent).toContain("2 项进行中");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    await act(async () => summary.click());
    await act(async () => thinking.click());
    await act(async () => summary.click());
    await act(async () => summary.click());
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[
            { ...tool, status: "completed" },
            { ...another, status: "completed" },
          ]}
          thinking={{ text: "核对原文与笔记", active: false }}
        />,
      ),
    );
    expect(summary.textContent).toBe("读取文件 2 次");
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    expect(thinking.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("核对原文与笔记");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("shows Work request and live output in the same expanded card through failure and a saved reload", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const shell: ToolActivity = {
    id: "run:shell",
    kind: "tool",
    tool: "bash",
    title: "bash",
    status: "running",
    startedAt: "2026-12-04T00:00:00Z",
    work: {
      request: '{"command":"printf start","timeout":30}',
      output: "start",
    },
  };
  const file: ToolActivity = {
    id: "run:edit",
    kind: "tool",
    tool: "workspace_edit",
    title: "workspace_edit",
    status: "completed",
    startedAt: "2026-12-04T00:00:01Z",
    work: {
      engine: "go",
      request: '{"path":"notes.md"}',
      diff: "-draft\n+reviewed",
      result: '{"saved":true}',
    },
  };
  try {
    await act(async () =>
      root.render(<ToolActivities tools={[shell, file]} />),
    );
    const outer = host.querySelector("button")!;
    expect(outer.getAttribute("aria-expanded")).toBe("false");
    await act(async () => outer.click());
    const command = host.querySelectorAll("button")[1]!;
    expect(
      Array.from(host.querySelectorAll("code"), (node) => node.textContent),
    ).toEqual(["printf start", "notes.md"]);
    await act(async () => command.click());
    expect(host.textContent).toContain("参数");
    expect(host.textContent).toContain("实时输出");
    expect(host.textContent).not.toContain("内置工具");
    const failed: ToolActivity = {
      ...shell,
      status: "failed",
      work: { ...shell.work!, output: "missing file", exitCode: 1 },
    };
    await act(async () =>
      root.render(<ToolActivities tools={[failed, file]} />),
    );
    expect(command.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("missing file");
    expect(host.textContent).toContain("退出码 1");
    await act(async () =>
      root.render(
        <ToolActivities
          key="reload"
          tools={JSON.parse(JSON.stringify([failed, file]))}
        />,
      ),
    );
    const [reloadedOuter, , reloaded] = host.querySelectorAll("button");
    expect(reloadedOuter.getAttribute("aria-expanded")).toBe("false");
    expect(reloadedOuter.textContent).toContain("1 项失败");
    await act(async () => reloadedOuter.click());
    await act(async () => reloaded.click());
    expect(host.textContent).toContain("编辑文件");
    expect(host.textContent).toContain("文件改动");
    expect(host.textContent).toContain("+reviewed");
    expect(host.textContent).toContain('"saved": true');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps Work prose and thinking between tool rows instead of showing the merged reasoning block", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const tool: ToolActivity = {
    id: "one",
    kind: "tool",
    tool: "workspace_read",
    title: "workspace_read",
    target: "first.txt",
    status: "completed",
    startedAt: "2026-12-04T00:00:00Z",
    work: { engine: "go" },
  };
  try {
    await act(async () =>
      root.render(
        <ToolActivities
          tools={[{ ...tool, id: "two", target: "second.txt" }, tool]}
          thinking={{ text: "旧的合并思考", active: false }}
          timeline={[
            { kind: "tool", toolId: "one" },
            { kind: "reasoning", text: "**核对引文**" },
            { kind: "commentary", text: "再读取第二份文件。" },
            { kind: "tool", toolId: "two" },
          ]}
        />,
      ),
    );
    const outer = host.querySelector("button")!;
    expect(outer.getAttribute("aria-expanded")).toBe("false");
    expect(outer.textContent).toContain("思考过程");
    expect(outer.textContent).toContain("读取文件 2 次");
    await act(async () => outer.click());
    expect(outer.getAttribute("aria-expanded")).toBe("true");

    const reasoningEl = host.querySelector("[data-work-kind=reasoning]")!;
    expect(reasoningEl).not.toBeNull();
    const reasoningBtn = reasoningEl.querySelector("button")!;
    expect(reasoningBtn.getAttribute("aria-expanded")).toBe("false");
    await act(async () => reasoningBtn.click());
    expect(reasoningBtn.getAttribute("aria-expanded")).toBe("true");

    const text = host.textContent ?? "";
    const ordered = [
      "first.txt",
      "核对引文",
      "再读取第二份文件。",
      "second.txt",
    ].map((part) => text.indexOf(part));
    expect(
      ordered.every(
        (at, index) => at >= 0 && (index === 0 || at > ordered[index - 1]),
      ),
    ).toBe(true);
    expect(text).not.toContain("旧的合并思考");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("collapses reasoning-only timeline and standalone thinking without double nesting", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ToolActivities
          generating
          timeline={[{ kind: "reasoning", text: "**分析公式**\n\n逐步展开推导。" }]}
        />,
      ),
    );
    expect(host.querySelectorAll("button")).toHaveLength(1);
    const trigger = host.querySelector("button")!;
    expect(trigger.textContent).toBe("正在思考…");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () =>
      root.render(
        <ToolActivities
          timeline={[{ kind: "reasoning", text: "**分析公式**\n\n逐步展开推导。" }]}
        />,
      ),
    );
    expect(trigger.textContent).toBe("思考过程 · 分析公式");
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("逐步展开推导");

    await act(async () =>
      root.render(<ToolActivities thinking={{ text: "先通读摘要", active: false }} />),
    );
    expect(host.querySelectorAll("button")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps manually expanded reasoning open and preserves its scroll position when the first tool arrives", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ToolActivities
          generating
          timeline={[{ kind: "reasoning", text: "先检查文档结构，再决定检索关键词。" }]}
        />,
      ),
    );
    const initialTrigger = host.querySelector("button")!;
    expect(initialTrigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => initialTrigger.click());
    expect(initialTrigger.getAttribute("aria-expanded")).toBe("true");

    const scrollBox = host.querySelector<HTMLElement>(
      "[data-work-kind=reasoning] .overflow-y-auto",
    )!;
    scrollBox.scrollTop = 72;
    scrollBox.dispatchEvent(new Event("scroll"));

    // First tool arrives, transitioning out of reasoningOnly into full timeline mode.
    await act(async () =>
      root.render(
        <ToolActivities
          generating
          tools={[
            {
              id: "t1",
              kind: "tool",
              tool: "read",
              title: "读取文件",
              status: "running",
              startedAt: "2026-12-28T00:00:00Z",
              work: { request: "notes.md", output: "" },
            },
          ]}
          timeline={[
            { kind: "reasoning", text: "先检查文档结构，再决定检索关键词。" },
            { kind: "tool", toolId: "t1" },
            { kind: "reasoning", text: "后续补充推理默认保持折叠。" },
          ]}
        />,
      ),
    );

    const outer = host.querySelector("button")!;
    expect(outer.getAttribute("aria-expanded")).toBe("true");
    const reasoningBlocks = host.querySelectorAll("[data-work-kind=reasoning]");
    expect(reasoningBlocks).toHaveLength(2);
    expect(
      reasoningBlocks[0]!.querySelector("button")!.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      reasoningBlocks[0]!.querySelector<HTMLElement>(".overflow-y-auto")!
        .scrollTop,
    ).toBe(72);
    // Later reasoning blocks still default to collapsed.
    expect(
      reasoningBlocks[1]!.querySelector("button")!.getAttribute("aria-expanded"),
    ).toBe("false");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps plain-chat thinking open and preserves scroll position when the first tool arrives", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ToolActivities
          thinking={{ text: "普通对话模式下的首段思考内容。", active: true }}
        />,
      ),
    );
    const initialTrigger = host.querySelector("button")!;
    expect(initialTrigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => initialTrigger.click());
    expect(initialTrigger.getAttribute("aria-expanded")).toBe("true");

    const scrollBox = host.querySelector<HTMLElement>(".overflow-y-auto")!;
    scrollBox.scrollTop = 64;
    scrollBox.dispatchEvent(new Event("scroll"));

    await act(async () =>
      root.render(
        <ToolActivities
          thinking={{ text: "普通对话模式下的首段思考内容。", active: false }}
          tools={[
            {
              id: "t-doc",
              kind: "tool",
              tool: "read_passage",
              title: "读取原文",
              status: "completed",
              startedAt: "2026-12-28T00:00:00Z",
            },
          ]}
        />,
      ),
    );

    const buttons = host.querySelectorAll("button");
    // Outer trace stays open, and the nested Thinking keeps its expanded state and scrollTop.
    expect(buttons[0]!.getAttribute("aria-expanded")).toBe("true");
    expect(buttons[1]!.getAttribute("aria-expanded")).toBe("true");
    const nestedScroll = host.querySelector<HTMLElement>(
      '[data-slot="trace-collapsible-content"] [data-slot="trace-collapsible-content"] .overflow-y-auto',
    )!;
    expect(nestedScroll.scrollTop).toBe(64);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
