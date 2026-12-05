import { useState, type ReactNode } from "react";
import {
  ChevronRight,
  CircleCheck,
  CircleSlash,
  CircleX,
  LoaderCircle,
} from "lucide-react";
import type { ToolActivity, WorkToolTrace } from "@neoread/core";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@neoread/ui/components/collapsible";
import { openExternalLink } from "../reading-links";

const states = {
  running: "运行中",
  completed: "完成",
  failed: "失败",
  cancelled: "已取消",
  unavailable: "无法读取",
  deferred: "待重试",
} as const;

function displayJSON(value: string) {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

function requestedTarget(work: WorkToolTrace) {
  if (!work.request) return undefined;
  try {
    const args = JSON.parse(work.request);
    if (!args || typeof args !== "object") return undefined;
    for (const key of [
      "command",
      "path",
      "url",
      "query",
      "documentId",
      "href",
    ]) {
      if (typeof args[key] === "string" && args[key].trim())
        return args[key] as string;
    }
    if (Array.isArray(args.pages)) return `第 ${args.pages.join("、")} 页`;
  } catch {
    // The request preview can end before the JSON does.
  }
  return undefined;
}

const diffTone = {
  add: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  remove: "bg-destructive/10 text-destructive",
};

function DiffLines({ lines }: { lines: string[] }) {
  return lines.map((line, index) => {
    const tone =
      line.startsWith("+") && !line.startsWith("+++")
        ? diffTone.add
        : line.startsWith("-") && !line.startsWith("---")
          ? diffTone.remove
          : "";
    return (
      <span key={index} className={`block min-h-4 px-2.5 ${tone}`}>
        {line}
      </span>
    );
  });
}

function resultPreview(result: string): { text?: string; facts?: string[] } {
  try {
    const value: unknown = JSON.parse(result);
    if (Array.isArray(value)) return { facts: [`${value.length} 项`] };
    if (typeof value === "string") return { text: value };
    if (!value || typeof value !== "object") return { text: result };
    for (const key of ["content", "excerpt", "text"]) {
      const field = (value as Record<string, unknown>)[key];
      if (typeof field === "string" && field.trim()) return { text: field };
    }
    return {
      facts: Object.entries(value)
        .slice(0, 3)
        .map(([key, field]) => {
          if (Array.isArray(field)) return `${key} · ${field.length} 项`;
          if (typeof field === "number") return `${key} · ${field}`;
          if (typeof field === "boolean")
            return `${key} · ${field ? "是" : "否"}`;
          return key;
        }),
    };
  } catch {
    return { text: result };
  }
}

function ToolSection({
  title,
  children,
  diff = false,
}: {
  title: string;
  children: string;
  diff?: boolean;
}) {
  return (
    <section className="min-w-0 space-y-1.5">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      <pre
        className={`max-h-52 overflow-auto rounded-md border border-border/60 bg-muted/35 py-2 font-mono leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground/85 ${diff ? "" : "px-2.5"}`}
      >
        {diff ? <DiffLines lines={children.split("\n")} /> : children}
      </pre>
    </section>
  );
}

export function WorkToolCard({
  tool,
  work,
  title,
  icon,
  target,
  elapsed,
}: {
  tool: ToolActivity;
  work: WorkToolTrace;
  title: string;
  icon: ReactNode;
  target?: string;
  elapsed?: string;
}) {
  const [open, setOpen] = useState(false);
  const primary = requestedTarget(work) ?? target;
  const running = tool.status === "running";
  const failed = tool.status === "failed";
  const statusIcon = running ? (
    <LoaderCircle className="motion-safe:animate-spin" />
  ) : failed ? (
    <CircleX />
  ) : tool.status === "completed" ? (
    <CircleCheck />
  ) : (
    <CircleSlash />
  );
  const shell = tool.tool === "bash" || tool.tool === "powershell";
  const mcpName = tool.tool.startsWith("mcp__")
    ? tool.tool.slice(5).replace("__", " / ")
    : undefined;
  const result =
    !open && !work.output && !work.diff && work.result
      ? resultPreview(work.result)
      : undefined;
  const preview = work.output ?? result?.text;
  const previewRows =
    !open && preview ? preview.trimEnd().split("\n").slice(-3) : [];
  const diffRows =
    !open && work.diff
      ? work.diff.split("\n").filter((line) => /^[+-](?![+-])/.test(line))
      : [];
  const facts = result?.facts;
  const additions = diffRows.filter((line) => line.startsWith("+")).length;
  const removals = diffRows.length - additions;
  const time =
    work.durationMs !== undefined
      ? `${(work.durationMs / 1000).toFixed(1)} 秒`
      : elapsed;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={`min-w-0 overflow-hidden rounded-xl border text-xs ${failed ? "border-destructive/30 bg-destructive/3" : "border-border/75 bg-card/65"}`}
    >
      <CollapsibleTrigger className="group/work-call flex w-full min-w-0 items-center gap-2.5 px-3 py-2.5 text-left outline-none hover:bg-muted/45 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50">
        <span
          aria-hidden="true"
          className={`grid size-7 shrink-0 place-items-center rounded-md [&_svg]:size-3.5 ${shell ? "bg-foreground/8 text-foreground/80" : work.diff ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}
        >
          {icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium" title={mcpName ?? title}>
            {mcpName ?? title}
          </span>
          {primary && !shell && (
            <span className="truncate text-muted-foreground" title={primary}>
              {primary}
            </span>
          )}
        </span>
        {diffRows.length > 0 && (
          <span
            className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums"
            aria-label={`${work.truncated ? "预览中" : ""}新增 ${additions} 行，删除 ${removals} 行`}
          >
            {additions > 0 && (
              <span className="text-emerald-700 dark:text-emerald-300">
                +{additions}
              </span>
            )}
            {removals > 0 && (
              <span className="text-destructive">−{removals}</span>
            )}
          </span>
        )}
        <span
          className={`flex shrink-0 items-center gap-1.5 rounded-full px-1.5 py-0.5 [&_svg]:size-3 ${failed ? "bg-destructive/10 text-destructive" : running ? "bg-muted text-foreground/85" : "text-muted-foreground"}`}
        >
          <span aria-hidden="true">{statusIcon}</span>
          <span
            className={
              tool.status === "completed" && time ? "sr-only" : undefined
            }
          >
            {states[tool.status]}
          </span>
          {tool.status === "completed" && time && (
            <span className="tabular-nums">{time}</span>
          )}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground/75 motion-safe:transition-transform group-aria-expanded/work-call:rotate-90"
        />
      </CollapsibleTrigger>
      {shell && primary && (
        <div className="mx-3 mb-2.5 min-w-0 overflow-hidden rounded-md border border-border/60 bg-muted/40 font-mono">
          <div
            className="flex min-w-0 items-baseline gap-2 px-2.5 py-2"
            title={primary}
          >
            <span
              aria-hidden="true"
              className="shrink-0 select-none text-muted-foreground"
            >
              {tool.tool === "powershell" ? "PS>" : "$"}
            </span>
            <code className="min-w-0 truncate text-foreground/90">
              {primary}
            </code>
          </div>
          {previewRows.length > 0 && (
            <pre
              aria-label="输出预览"
              className="line-clamp-3 overflow-hidden border-t border-border/60 bg-background/65 px-2.5 py-2 leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground"
            >
              {previewRows.join("\n")}
            </pre>
          )}
        </div>
      )}
      {!shell && previewRows.length > 0 && (
        <pre
          aria-label="输出预览"
          className="mx-3 mb-2.5 line-clamp-2 overflow-hidden font-mono leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground"
        >
          {previewRows.slice(-2).join("\n")}
        </pre>
      )}
      {diffRows.length > 0 && (
        <pre
          aria-label="文件改动预览"
          className="mx-3 mb-2.5 overflow-hidden rounded-md border border-border/50 font-mono leading-relaxed whitespace-pre-wrap wrap-anywhere"
        >
          <DiffLines lines={diffRows.slice(0, 3)} />
        </pre>
      )}
      {!!facts?.length && (
        <div className="mx-3 mb-2.5 flex min-w-0 flex-wrap gap-1.5">
          {facts.map((fact, index) => (
            <span
              key={index}
              className="max-w-full truncate rounded bg-muted/65 px-1.5 py-0.5 font-mono text-muted-foreground"
            >
              {fact}
            </span>
          ))}
        </div>
      )}
      {failed && tool.detail && !open && (
        <p className="mx-3 mb-2.5 wrap-anywhere text-destructive">
          {tool.detail}
        </p>
      )}
      <CollapsibleContent className="space-y-3 border-t border-border/70 p-3">
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground tabular-nums">
          <span>{work.engine === "go" ? "NeoRead 工具" : "Pi 工具"}</span>
          {time && tool.status !== "completed" && <span>{time}</span>}
          {work.exitCode !== undefined && <span>退出码 {work.exitCode}</span>}
          {work.truncated && <span>预览已截短</span>}
        </div>
        {tool.detail && <p>{tool.detail}</p>}
        {work.request && (
          <ToolSection title="请求参数">
            {displayJSON(work.request)}
          </ToolSection>
        )}
        {work.output && (
          <ToolSection title={running ? "实时输出" : "输出"}>
            {work.output}
          </ToolSection>
        )}
        {work.diff && (
          <ToolSection title="文件改动" diff>
            {work.diff}
          </ToolSection>
        )}
        {work.result && (
          <ToolSection title="结果">{displayJSON(work.result)}</ToolSection>
        )}
        {tool.url && /^https?:\/\//i.test(tool.url) && (
          <a
            className="text-current underline underline-offset-2"
            href={tool.url}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => {
              event.preventDefault();
              void openExternalLink(event.currentTarget.href);
            }}
          >
            打开网页
          </a>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
