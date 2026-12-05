import { useState } from "react";
import { Button } from "@neoread/ui/components/button";
import type { ToolActivity, WebSource, WebSearchConfig } from "@neoread/core";
import { ToolActivities } from "./ToolActivities";
import { WebSearchSettings } from "../WebSearchSettings";
import { MessageMarkdown } from "./MessageMarkdown";

const states = {
  running: "运行中",
  completed: "完成",
  failed: "失败",
  cancelled: "取消",
} as const;
export default function WebSearchPreview() {
  const [dark, setDark] = useState(false),
    [state, setState] = useState<keyof typeof states>("running");
  const [searchConfig, setSearchConfig] = useState<WebSearchConfig>({
    provider: "",
    url: "https://api.deepseek.com",
    hasKey: false,
  });
  const tools: ToolActivity[] = [
    {
      id: "search",
      kind: "search",
      tool: "web_search",
      title: "搜索网页",
      target: "NeoRead document tools official documentation",
      status: "completed",
      startedAt: "2026-10-23T00:00:00Z",
    },
    {
      id: "file",
      kind: "tool",
      tool: "workspace_read",
      title: "workspace_read",
      target: "research/transformer/reading-notes/attention-notes.md",
      detail: "已读取笔记中的问题列表与待核对引用。",
      status: "completed",
      startedAt: "2026-10-23T00:00:00Z",
      finishedAt: "2026-10-23T00:00:01Z",
    },
    {
      id: "page",
      kind: "web",
      tool: "web_fetch",
      title: "读取网页",
      url: "https://example.com/docs",
      status: state,
      detail: state === "failed" ? "示例：网页暂时不可访问" : "",
      startedAt: "2026-10-23T00:00:01Z",
    },
    {
      id: "pdf",
      kind: "tool",
      tool: "read_passage",
      title: "查询 PDF 原文",
      target: "Attention Is All You Need · 第 3 页 · S64",
      status: state,
      detail:
        state === "failed"
          ? "示例：页面读取失败，可重新查询。"
          : "已定位到原文段落，核对模型结构和上下文。",
      startedAt: "2026-10-23T00:00:02Z",
      finishedAt: state === "running" ? undefined : "2026-10-23T00:00:04Z",
    },
  ];
  const sources: WebSource[] =
    state === "completed"
      ? [
          {
            id: "W1",
            url: "https://example.com/docs",
            title: "示例文档页面",
            text: "这是一段用于人工检查布局的来源快照，未访问真实搜索服务。",
            kind: "page",
            retrievedAt: "2026-10-23T00:00:02Z",
          },
        ]
      : [];
  return (
    <main
      className={dark ? "dark" : ""}
      style={{
        height: "100vh",
        background: "var(--background)",
        color: "var(--foreground)",
        padding: 24,
        overflow: "auto",
      }}
    >
      <div className="flex flex-wrap gap-2 mb-4">
        <Button variant="outline" onClick={() => setDark((v) => !v)}>
          切换明暗
        </Button>
        {(Object.keys(states) as (keyof typeof states)[]).map((s) => (
          <Button
            key={s}
            variant={state === s ? "secondary" : "outline"}
            aria-pressed={state === s}
            onClick={() => setState(s)}
          >
            {states[s]}
          </Button>
        ))}
      </div>
      <p className="text-sm text-muted-foreground mb-4">
        Work 过程区预览 · 工作区文件、PDF 和网页工具的示例数据
      </p>
      <section
        style={{
          maxWidth: 460,
          minWidth: 240,
          resize: "horizontal",
          overflow: "auto",
          padding: 16,
          border: "1px solid var(--border)",
          borderRadius: 8,
        }}
      >
        <ToolActivities
          tools={tools}
          sources={sources}
          thinking={{
            text: "先查看工作区里的阅读笔记，再核对 PDF 原文和网页来源。",
            active: state === "running",
            incomplete: state === "cancelled" || state === "failed",
          }}
        />
        {state === "completed" && (
          <MessageMarkdown content="根据当前文档原文和[公开网页资料](https://example.com/docs)，可以分别核对两类依据。" />
        )}
        <p className="mt-5 text-xs text-muted-foreground">
          设置表单仅供预览，不会写入 NeoRead。实际设置请在桌面「设置 →
          Agent」中修改。
        </p>
        <WebSearchSettings
          value={searchConfig}
          disabled={false}
          onSave={async ({ key, ...saved }) => {
            setSearchConfig({ ...saved, hasKey: !!key || saved.hasKey });
            return true;
          }}
        />
      </section>
    </main>
  );
}
