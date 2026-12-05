import { lazy, Suspense, useState, type ComponentProps } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  CircleSlash,
  CircleX,
  FileText,
  FolderTree,
  Globe,
  Highlighter,
  Link2,
  ListChecks,
  ListFilter,
  NotebookPen,
  Folder,
  Plug,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import type { ToolActivity, WebSource, WorkTimelinePart } from "@neoread/core";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@neoread/ui/components/trace";
import { openExternalLink } from "../reading-links";
import { Thinking } from "./Thinking";
import { WorkToolCard } from "./WorkToolCard";

const TimelineMarkdown = lazy(() =>
  import("./MessageMarkdown").then(({ MessageMarkdown }) => ({
    default: MessageMarkdown,
  })),
);

const states: Record<ToolActivity["status"], string | undefined> = {
  running: "执行中",
  completed: undefined,
  failed: "失败",
  cancelled: "已取消",
  unavailable: "此网址无法读取",
  deferred: "暂未取得结果",
};
const readingTool = { title: "读取文档", Icon: BookOpen };
const documentTools = new Map([
  ["get_outline", readingTool],
  ["search_document", readingTool],
  ["read_passage", readingTool],
  ["read_pdf_pages", readingTool],
  ["list_library_taxonomy", { title: "查看书库分类与标签", Icon: FolderTree }],
  ["filter_papers", { title: "按条件筛选论文", Icon: ListFilter }],
  ["get_paper_metadata", { title: "查看论文信息", Icon: FileText }],
  ["get_paper_note", { title: "读取论文笔记", Icon: NotebookPen }],
  ["list_annotations", { title: "查看论文批注", Icon: Highlighter }],
  ["propose_paper_edits", { title: "生成论文修改提案", Icon: FileText }],
  ["propose_note_update", { title: "生成笔记更新提案", Icon: NotebookPen }],
  ["propose_annotation", { title: "生成批注提案", Icon: Highlighter }],
  ["list_related_papers", { title: "查看关联论文", Icon: Link2 }],
]);
function documentTool(tool: ToolActivity) {
  if (tool.kind === "tool")
    return documentTools.get(tool.tool.replace(/^neoread_document\//, ""));
}
function displayTarget(tool: ToolActivity) {
  if (!documentTool(tool)) {
    if (tool.target) return tool.target;
    if (tool.kind === "web" && tool.url && /^https?:\/\//i.test(tool.url)) {
      try {
        const url = new URL(tool.url);
        return `${url.host}${url.pathname === "/" ? "" : url.pathname}${url.search}`;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  if (
    !tool.target ||
    documentTools.has(tool.target.replace(/^neoread_document\//, ""))
  )
    return undefined;
  return tool.target
    .split(" · ")[0]
    .replace(/第\s*(\d+)\s*[-–—]\s*(\d+)\s*页/g, (match, first, last) =>
      first === last ? `第 ${first} 页` : match,
    );
}
const workToolLabels = new Map([
  ["bash", "运行命令"],
  ["powershell", "运行 PowerShell"],
  ["read", "读取文件"],
  ["write", "写入文件"],
  ["edit", "编辑文件"],
  ["find", "查找文件"],
  ["grep", "搜索文件内容"],
  ["ls", "列出目录"],
  ["tool_search", "查找工具"],
  ["codemode", "调用组合工具"],
  ["workspace_list", "列出目录"],
  ["workspace_find", "查找文件"],
  ["workspace_read", "读取文件"],
  ["workspace_write", "写入文件"],
  ["workspace_edit", "编辑文件"],
]);
const fileTools: Record<string, true> = {
  read: true,
  write: true,
  edit: true,
  workspace_read: true,
  workspace_write: true,
  workspace_edit: true,
};

function workspaceToolTitle(tool: ToolActivity) {
  if (tool.kind !== "tool" || tool.title !== tool.tool) return undefined;
  if (tool.tool.startsWith("mcp__")) {
    return `调用 MCP · ${tool.tool.split("__").at(-1)}`;
  }
  return workToolLabels.get(tool.tool);
}

const action = (tool: ToolActivity) =>
  documentTool(tool)?.title ?? workspaceToolTitle(tool) ?? tool.title;

function toolLabel(tool: ToolActivity, target: string | undefined) {
  return [states[tool.status], action(tool), target]
    .filter(Boolean)
    .join(" · ");
}

function targetName(tool: ToolActivity, target: string | undefined) {
  if (!target || !Object.hasOwn(fileTools, tool.tool)) return target;
  const separator = Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\"));
  return separator < target.length - 1 ? target.slice(separator + 1) : target;
}
const traceStatus = (status: ToolActivity["status"]) =>
  status === "running" ? "running" : status === "failed" ? "error" : undefined;
function ToolIcon({ tool }: { tool: ToolActivity }) {
  if (!tool.work) {
    if (tool.status === "failed") return <CircleX />;
    if (
      tool.status === "cancelled" ||
      tool.status === "unavailable" ||
      tool.status === "deferred"
    )
      return <CircleSlash />;
    if (tool.status === "completed") return <Check />;
  }
  if (tool.kind === "search") return <Search />;
  if (tool.kind === "web") return <Globe />;
  const Icon = documentTool(tool)?.Icon;
  if (Icon) return <Icon />;
  if (workspaceToolTitle(tool)) {
    if (tool.tool === "bash" || tool.tool === "powershell") return <Terminal />;
    if (tool.tool.startsWith("mcp__")) return <Plug />;
    if (tool.tool === "ls" || tool.tool === "workspace_list") return <Folder />;
    if (Object.hasOwn(fileTools, tool.tool)) return <FileText />;
    if (["find", "grep"].includes(tool.tool)) return <Search />;
  }
  return /read|search|page|passage|pdf/i.test(tool.tool) ? (
    <BookOpen />
  ) : (
    <Wrench />
  );
}
function duration(tool: ToolActivity) {
  if (!tool.finishedAt) return undefined;
  const ms = Date.parse(tool.finishedAt) - Date.parse(tool.startedAt);
  return Number.isFinite(ms) && ms >= 0
    ? `${(ms / 1000).toFixed(1)} 秒`
    : undefined;
}

export function ToolActivities({
  tools = [],
  sources = [],
  thinking,
  timeline,
}: {
  tools?: ToolActivity[];
  sources?: WebSource[];
  thinking?: ComponentProps<typeof Thinking>;
  timeline?: readonly WorkTimelinePart[];
}) {
  const [open, setOpen] = useState<boolean>();
  if (timeline || tools.some((tool) => tool.work)) {
    const steps = new Map(tools.map((tool) => [tool.id, tool]));
    const blocks = timeline?.map((part, index) => {
      if (part.kind === "tool") {
        const tool = steps.get(part.toolId);
        steps.delete(part.toolId);
        return tool && <ToolStep key={tool.id} tool={tool} />;
      }
      if (!part.text.trim()) return null;
      return (
        <div
          key={index}
          data-work-kind={part.kind}
          className={`min-w-0 text-sm ${part.kind === "reasoning" ? "italic text-muted-foreground" : ""}`}
        >
          <Suspense
            fallback={
              <div className="whitespace-pre-wrap wrap-anywhere">
                {part.text}
              </div>
            }
          >
            <TimelineMarkdown content={part.text} />
          </Suspense>
        </div>
      );
    });
    return (
      <Trace className="mb-3">
        {!timeline && thinking && <Thinking {...thinking} />}
        {blocks}
        {Array.from(steps.values(), (tool) => (
          <ToolStep key={tool.id} tool={tool} />
        ))}
        {sources.map((source) => (
          <WebLink
            key={source.id}
            url={source.url}
            title={source.title || source.url}
          />
        ))}
      </Trace>
    );
  }
  const counts = new Map<string, number>();
  const finished = new Map<ToolActivity["status"], number>();
  let current: ToolActivity | undefined;
  let running = 0;
  for (const tool of tools) {
    if (tool.status === "running") {
      current = tool;
      running++;
    } else if (tool.status === "completed") {
      const label = action(tool);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    } else {
      finished.set(tool.status, (finished.get(tool.status) ?? 0) + 1);
    }
  }
  const hasThinking = !!thinking?.text.trim();
  if (!tools.length && !sources.length && !hasThinking) return null;
  const active = !!current || (hasThinking && !!thinking?.active);
  const failed = finished.get("failed") ?? 0;
  const cancelled = finished.get("cancelled") ?? 0;
  const unavailable = finished.get("unavailable") ?? 0;
  const deferred = finished.get("deferred") ?? 0;
  const stats = [
    failed && `${failed} 项失败`,
    cancelled && `${cancelled} 项已取消`,
    unavailable && `${unavailable} 项无法读取`,
    deferred && `${deferred} 项待重试`,
    ...Array.from(counts, ([label, count]) => `${label} ${count} 次`),
    sources.length && `${sources.length} 个网页来源`,
  ].filter(Boolean);
  const summary = current
    ? [`正在${action(current)}`, targetName(current, displayTarget(current))]
        .filter(Boolean)
        .join(" · ")
    : active
      ? "正在思考…"
      : stats.join(" · ") || (thinking?.incomplete ? "思考未完成" : "思考过程");
  return (
    <Trace className="mb-2">
      <TraceCollapsible open={open ?? active} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger title={summary}>
          <TraceLine status={active ? "running" : failed ? "error" : undefined}>
            <TraceIcon>
              {current ? <ToolIcon tool={current} /> : <ListChecks />}
            </TraceIcon>
            <TraceTitle>{summary}</TraceTitle>
            {running > 1 && (
              <TraceDescription>{running} 项进行中</TraceDescription>
            )}
            {active && failed > 0 && (
              <TraceDescription>{failed} 项失败</TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent
          keepMounted
          className="max-h-80 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <Trace>
            {thinking && <Thinking {...thinking} nested />}
            {tools.map((tool) => (
              <ToolStep key={tool.id} tool={tool} />
            ))}
            {sources.map((source) => (
              <div key={source.id} className="min-w-0">
                <WebLink url={source.url} title={source.title || source.url} />
                <p className="mt-1 text-xs text-muted-foreground">
                  {source.kind === "page"
                    ? source.text
                      ? "网页正文"
                      : "网页读取记录"
                    : "搜索摘要"}{" "}
                  · {new Date(source.retrievedAt).toLocaleString()}
                  {source.truncated ? " · 已截短" : ""}
                </p>
                {source.text && (
                  <p className="mt-1 max-h-32 overflow-y-auto text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {source.text}
                  </p>
                )}
              </div>
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function ToolStep({ tool }: { tool: ToolActivity }) {
  if (tool.work) {
    return (
      <WorkToolCard
        tool={tool}
        work={tool.work}
        title={action(tool)}
        target={displayTarget(tool)}
        icon={<ToolIcon tool={tool} />}
        elapsed={duration(tool)}
      />
    );
  }
  const target = displayTarget(tool);
  const name = targetName(tool, target);
  const elapsed = duration(tool);
  const detail =
    tool.detail &&
    tool.detail !== tool.target &&
    tool.detail !== states[tool.status]
      ? tool.detail
      : undefined;
  const url =
    tool.kind === "web" && tool.url && /^https?:\/\//i.test(tool.url)
      ? tool.url
      : undefined;
  const line = (
    <TraceLine status={traceStatus(tool.status)}>
      <TraceIcon>
        <ToolIcon tool={tool} />
      </TraceIcon>
      <TraceTitle title={toolLabel(tool, target)}>
        {toolLabel(tool, name)}
      </TraceTitle>
      {elapsed && <TraceDescription>{elapsed}</TraceDescription>}
    </TraceLine>
  );
  const output = detail && (
    <p className="max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
      {detail}
    </p>
  );
  const collapsible = output && tool.status !== "failed";
  if (collapsible && !url) {
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="text-xs">
          {output}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }
  return (
    <div className="min-w-0">
      {url ? (
        <a
          className="inline-flex max-w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          href={url}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            event.preventDefault();
            void openExternalLink(url);
          }}
        >
          {line}
          <span className="sr-only">（在浏览器中打开）</span>
        </a>
      ) : (
        line
      )}
      {output &&
        (collapsible ? (
          <TraceCollapsible className="mt-1 ml-6">
            <TraceCollapsibleTrigger className="text-xs">
              查看详情
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent className="text-xs">
              {output}
            </TraceCollapsibleContent>
          </TraceCollapsible>
        ) : (
          <div className="mt-1 ml-6 text-xs text-muted-foreground">
            {output}
          </div>
        ))}
    </div>
  );
}
function WebLink({ url, title }: { url: string; title: string }) {
  if (!/^https?:\/\//i.test(url)) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="block max-w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={(event) => {
        event.preventDefault();
        void openExternalLink(url);
      }}
    >
      <TraceLine>
        <TraceIcon>
          <Globe />
        </TraceIcon>
        <TraceTitle>
          {title}
          <span className="sr-only">（在浏览器中打开）</span>
        </TraceTitle>
        <TraceIcon>
          <ArrowUpRight />
        </TraceIcon>
      </TraceLine>
    </a>
  );
}
