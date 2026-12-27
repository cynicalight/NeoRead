// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ToolActivity } from "@neoread/core";
import { ToolActivities } from "./ToolActivities";

const host = document.createElement("div");
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function call(tool: string, id: string): ToolActivity {
  return {
    id,
    tool,
    kind: "tool",
    title: tool,
    status: "completed",
    startedAt: "2026-12-04T00:00:00Z",
    work: {
      engine: "go",
      request: JSON.stringify({ path: `${id}.md` }),
      result: `内容${id}`,
    },
  };
}

it("groups adjacent file, directory and custom calls by full identity across different parameters", async () => {
  const tools = [
    "workspace_read",
    "workspace_read",
    "workspace_list",
    "workspace_list",
    "read",
    "workspace_read",
    "mcp__alpha__lookup",
    "mcp__alpha__lookup",
    "mcp__beta__lookup",
  ].map((tool, i) => call(tool, String(i)));
  await act(async () => root.render(<ToolActivities tools={tools} />));
  const [outer, ...triggers] = Array.from(host.querySelectorAll("button"));
  expect(outer.getAttribute("aria-expanded")).toBe("false");
  await act(async () => outer.click());
  expect(triggers.map((button) => button.textContent)).toEqual([
    "读取文件",
    "列出目录",
    "读取文件",
    "读取文件",
    "alpha / lookup",
    "beta / lookup",
  ]);
  for (const index of [0, 1, 4])
    await act(async () => triggers[index]?.click());
  const entries = Array.from(
    host.querySelectorAll("li"),
    (item) => item.textContent,
  );
  expect(entries).toHaveLength(6);
  [0, 1, 2, 3, 6, 7].forEach((id, index) => {
    expect(entries[index]).toContain(`${id}.md`);
    expect(entries[index]).toContain(`内容${id}`);
  });
});

it("replays searches in timeline order and separates visible text and later turns", async () => {
  const tools = ["third", "first", "second"].map((id) => ({
    ...call("web_search", id),
    kind: "search" as const,
    title: "搜索网页",
    work: {
      engine: "go" as const,
      request: JSON.stringify({ query: id }),
      result: `结果${id}`,
    },
  }));
  await act(async () =>
    root.render(
      <>
        <ToolActivities
          tools={tools}
          timeline={[
            { kind: "tool", toolId: "first" },
            { kind: "commentary", text: " " },
            { kind: "tool", toolId: "second" },
            { kind: "commentary", text: "请核对下一条" },
            { kind: "tool", toolId: "third" },
          ]}
        />
        <ToolActivities tools={tools} />
      </>,
    ),
  );
  const buttons = host.querySelectorAll("button");
  expect(buttons).toHaveLength(5);
  await act(async () => buttons.item(0).click());
  await act(async () => buttons.item(1).click());
  const entries = Array.from(
    host.querySelectorAll("li"),
    (item) => item.textContent,
  );
  expect(entries).toEqual([
    expect.stringContaining("结果first"),
    expect.stringContaining("结果second"),
  ]);
});

it("keeps a long trace expanded as output and further calls arrive, then collapses only the preview", async () => {
  let resize: (height: number) => void = () => {
    throw new Error("trace not measured");
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(node: Element) {
        if (node.parentElement?.id)
          resize = (height) =>
            this.callback(
              [
                {
                  target: node,
                  contentRect: { height },
                } as ResizeObserverEntry,
              ],
              this,
            );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const tool = call("workspace_read", "first");
  const render = (tools: ToolActivity[]) =>
    act(async () => root.render(<ToolActivities tools={tools} />));
  await render([tool]);
  const [outer, title] = host.querySelectorAll("button");
  if (!outer || !title) throw new Error("Missing tool title");
  await act(async () => outer.click());
  await act(async () => title.click());
  await act(async () => resize(90));
  expect(host.textContent).not.toContain("展开全部");
  const streamed = {
    ...tool,
    work: { engine: "go" as const, output: "一行输出\n".repeat(40) },
  };
  await render([streamed]);
  await act(async () => resize(900));
  const more = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "展开全部",
  );
  if (!more) throw new Error("Missing preview toggle");
  const region = document.getElementById(
    more.getAttribute("aria-controls") ?? "",
  );
  if (!region) throw new Error("Missing controlled preview");
  expect(region.style.maxHeight).toMatch(/px$/);
  await act(async () => more.click());
  await render([streamed, call("workspace_read", "next")]);
  await act(async () => resize(1000));
  expect(host.textContent).toContain("内容next");
  expect(more.textContent).toBe("收起");
  expect(region.style.maxHeight).toBe("");
  more.scrollIntoView = vi.fn();
  more.focus();
  await act(async () => more.click());
  expect(more.scrollIntoView).toHaveBeenCalled();
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(title.getAttribute("aria-expanded")).toBe("true");
  expect(region.style.maxHeight).toMatch(/px$/);
});
