import { useEffect, useState } from "react";
import type {
  ToolActivity,
  WorkTimelinePart,
  WorkToolTrace,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { ToolActivities } from "./ToolActivities";
import { LibraryResourceScope } from "./LibraryResourceLinks";
import { MessageMarkdown } from "./MessageMarkdown";

const modes = ["running", "completed", "failed", "cancelled"] as const;
const labels = {
  running: "运行中",
  completed: "完成",
  failed: "失败",
  cancelled: "取消",
};
type Mode = (typeof modes)[number];

function examples(mode: Mode, outputLines: number): ToolActivity[] {
  const time = "2026-12-04T08:00:00Z";
  const step = (
    tool: string,
    work: WorkToolTrace,
    options: Partial<ToolActivity> = {},
  ): ToolActivity => ({
    id: tool,
    kind: "tool",
    tool,
    title: tool,
    startedAt: time,
    finishedAt: "2026-12-04T08:00:02Z",
    status: "completed",
    work,
    ...options,
  });
  const running = mode === "running";
  const shellResult = [
    "读取参考文献…",
    "已找到 12 条记录",
    "检查引用格式…",
    "完成：12 条有效引用",
  ]
    .slice(0, running ? outputLines : 4)
    .join("\n");
  return [
    step(
      "bash",
      {
        engine: "pi",
        request: JSON.stringify({
          command: "python3 scripts/check_references.py notes.md",
          timeout: 30,
        }),
        output:
          mode === "failed" ? "ValueError: 引用编号 S42 未找到" : shellResult,
        exitCode:
          running || mode === "cancelled"
            ? undefined
            : mode === "failed"
              ? 1
              : 0,
        durationMs: running ? undefined : 3240,
      },
      {
        status: mode,
        finishedAt: running ? undefined : "2026-12-04T08:00:03Z",
        detail: mode === "failed" ? "命令退出码为 1" : undefined,
      },
    ),
    step("edit", {
      engine: "pi",
      request: JSON.stringify({
        path: "research/notes.md",
        oldText: "待核对",
        newText: "已核对",
      }),
      diff: "--- notes.md\n+++ notes.md\n-引用状态：待核对\n+引用状态：已核对",
      durationMs: 34,
    }),
    step(
      "mcp__catalog__lookup",
      {
        engine: "pi",
        request: JSON.stringify({ query: "attention", limit: 2 }),
        result: running
          ? undefined
          : JSON.stringify({
              total: 2,
              records: [
                { title: "Attention Is All You Need", year: 2017 },
                { title: "Transformer XL", year: 2019 },
              ],
            }),
        durationMs: running ? undefined : 570,
      },
      {
        status: running ? "running" : "completed",
        finishedAt: running ? undefined : "2026-12-04T08:00:01Z",
      },
    ),
    step("workspace_read", {
      engine: "go",
      request: JSON.stringify({ path: "research/notes.md", offset: 0 }),
      result: JSON.stringify({ content: "# 阅读笔记\n引用状态：已核对" }),
    }),
    step(
      "read_passage",
      {
        engine: "go",
        request: JSON.stringify({ pages: { from: 3, to: 3 } }),
        result: JSON.stringify({
          page: 3,
          excerpt: "The model follows an encoder-decoder structure.",
          blockId: "S42",
        }),
      },
      { title: "读取文档", target: "第 3 页" },
    ),
    step(
      "library_search",
      {
        engine: "go",
        request: JSON.stringify({ query: "encoder", limit: 3 }),
        result: JSON.stringify({
          matches: [{ title: "Attention Is All You Need", page: 3 }],
          total: 1,
        }),
      },
      {
        title: "搜索书库正文",
        target: "encoder",
        resources: [
          {
            id: "R1",
            kind: "document",
            documentId: "0123456789abcdef0123456789abcdef",
            title: "Attention Is All You Need",
          },
        ],
      },
    ),
    step(
      "web_fetch",
      {
        engine: "go",
        request: JSON.stringify({ url: "https://example.com/transformer" }),
        result: JSON.stringify({
          source: { title: "Transformer references", id: "W1" },
        }),
      },
      {
        kind: "web",
        title: "读取网页",
        url: "https://example.com/transformer",
      },
    ),
  ];
}

export default function WorkTracePreview() {
  const [mode, setMode] = useState<Mode>("running");
  const [dark, setDark] = useState(
    () => new URLSearchParams(location.search).get("theme") === "dark",
  );
  const [work, setWork] = useState(true);
  const [outputLines, setOutputLines] = useState(1);
  useEffect(() => {
    if (mode !== "running" || outputLines >= 4) return;
    const id = window.setTimeout(() => setOutputLines((n) => n + 1), 700);
    return () => window.clearTimeout(id);
  }, [mode, outputLines]);
  const tools = examples(mode, outputLines);
  const timeline: WorkTimelinePart[] = [
    {
      kind: "reasoning",
      text: "**核对引用位置**\n\n先找到笔记和原文里对应的段落。",
    },
    { kind: "commentary", text: "我先检查现有笔记里的引用。" },
    ...tools.flatMap<WorkTimelinePart>((tool, index) => [
      { kind: "tool", toolId: tool.id },
      ...(index === 2
        ? [{ kind: "reasoning" as const, text: "**比对原文与书库资料**" }]
        : []),
    ]),
  ];
  return (
    <main
      className={`${dark ? "dark " : ""}min-h-screen bg-background px-5 py-8 text-foreground`}
    >
      <div className="mx-auto max-w-2xl">
        <h1 className="mb-4 text-xl font-semibold">执行过程预览</h1>
        <div className="mb-4 flex flex-wrap gap-2" aria-label="预览设置">
          <Button
            size="sm"
            variant={work ? "secondary" : "outline"}
            aria-pressed={work}
            onClick={() => setWork(true)}
          >
            Work
          </Button>
          <Button
            size="sm"
            variant={!work ? "secondary" : "outline"}
            aria-pressed={!work}
            onClick={() => setWork(false)}
          >
            Chat
          </Button>
          {modes.map((state) => (
            <Button
              key={state}
              size="sm"
              variant={mode === state ? "secondary" : "outline"}
              aria-pressed={mode === state}
              onClick={() => {
                setMode(state);
                setOutputLines(1);
              }}
            >
              {labels[state]}
            </Button>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDark((value) => !value)}
          >
            {dark ? "浅色" : "深色"}
          </Button>
        </div>
        <p className="mb-3 text-xs text-muted-foreground">
          示例数据。可拖动卡片区右下角测试窄侧栏。
        </p>
        <section className="w-[460px] min-w-[240px] max-w-full resize-x overflow-auto rounded-xl border border-border bg-background p-4">
          <div className="mb-4 ml-auto w-fit rounded-lg bg-muted/70 px-3 py-2 text-sm">
            核对阅读笔记里的引用
          </div>
          <ToolActivities
            tools={
              work ? tools : tools.map((tool) => ({ ...tool, work: undefined }))
            }
            timeline={work ? timeline : undefined}
            thinking={{
              text: "先检查阅读笔记，再对照文档原文和书库资料。",
              active: false,
            }}
          />
          {mode === "completed" && (
            <LibraryResourceScope tools={tools}>
              <MessageMarkdown content="已核对 12 条引用，并更新阅读笔记。参考文档 [R1]。" />
            </LibraryResourceScope>
          )}
        </section>
      </div>
    </main>
  );
}
