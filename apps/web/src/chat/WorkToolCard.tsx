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
import { LibraryResourceLinks } from "./LibraryResourceLinks";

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
  add: "text-emerald-700 dark:text-emerald-300",
  remove: "text-destructive",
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
      <span key={index} className={`block min-h-4 ${tone}`}>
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
  preview = false,
}: {
  title: string;
  children: ReactNode;
  preview?: boolean;
}) {
  return (
    <section className="min-w-0">
      <h4 className="flex items-center gap-1.5 text-[11px] leading-4 text-muted-foreground before:w-2.5 before:border-t before:border-border/80 after:flex-1 after:border-t after:border-border/80">
        {title}
      </h4>
      <pre
        className={`px-2.5 py-0.5 font-mono leading-[1.45] whitespace-pre-wrap wrap-anywhere ${preview ? "max-h-[4.6em] overflow-hidden text-muted-foreground" : "max-h-52 overflow-auto text-foreground/85"}`}
      >
        {children}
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
    !open && preview
      ? preview
          .trimEnd()
          .split("\n")
          .slice(shell ? -3 : -2)
      : [];
  const diffRows =
    !open && work.diff
      ? work.diff
          .split("\n")
          .filter((line) => /^[+-](?![+-])/.test(line))
          .slice(0, 3)
      : [];
  const ms = work.durationMs;
  const time =
    ms === undefined
      ? elapsed
      : ms < 1000
        ? `${ms} ms`
        : `${(ms / 1000).toFixed(1)} 秒`;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="my-1 min-w-0 rounded-sm border border-border/85 text-xs"
    >
      <CollapsibleTrigger className="group/work-call relative -mt-2.5 ml-2 flex h-5 w-fit max-w-[calc(100%_-_1rem)] items-center gap-1.5 rounded-sm bg-background px-1.5 text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
        <span aria-hidden="true" className="shrink-0 [&_svg]:size-3">
          {icon}
        </span>
        <span className="truncate" title={mcpName ?? title}>
          {mcpName ?? title}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-3 shrink-0 motion-safe:transition-transform group-aria-expanded/work-call:rotate-90"
        />
      </CollapsibleTrigger>
      {primary && (
        <div
          className="flex min-w-0 items-start gap-1.5 px-2.5 pb-1 font-mono leading-[1.45] text-foreground/90"
          title={primary}
        >
          {shell && (
            <span
              aria-hidden="true"
              className="shrink-0 select-none text-muted-foreground"
            >
              {tool.tool === "powershell" ? "PS>" : "$"}
            </span>
          )}
          <code
            className={
              open && shell
                ? "max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere"
                : "line-clamp-2 min-w-0 wrap-anywhere"
            }
          >
            {primary}
          </code>
        </div>
      )}
      {previewRows.length > 0 && !tool.resources?.length && (
        <ToolSection title={shell ? "输出" : "结果"} preview>
          {previewRows.join("\n")}
        </ToolSection>
      )}
      {diffRows.length > 0 && (
        <ToolSection title="改动" preview>
          <DiffLines lines={diffRows} />
        </ToolSection>
      )}
      {!!result?.facts?.length && !tool.resources?.length && (
        <ToolSection title="结果" preview>
          {result.facts.join(" · ")}
        </ToolSection>
      )}
      {!open && !!tool.resources?.length && (
        <div className="px-1.5 pb-1">
          <LibraryResourceLinks resources={tool.resources} limit={2} />
        </div>
      )}
      {failed && tool.detail && !open && (
        <p className="px-2.5 pb-1 wrap-anywhere text-destructive">
          {tool.detail}
        </p>
      )}
      <CollapsibleContent className="min-w-0">
        {!!tool.resources?.length && (
          <div className="px-1.5 pb-1">
            <LibraryResourceLinks resources={tool.resources} />
          </div>
        )}
        {tool.detail && (
          <p className="px-2.5 pb-1 wrap-anywhere text-muted-foreground">
            {tool.detail}
          </p>
        )}
        {work.output && (
          <ToolSection title={running ? "实时输出" : "输出"}>
            {work.output}
          </ToolSection>
        )}
        {work.diff && (
          <ToolSection title="文件改动">
            <DiffLines lines={work.diff.split("\n")} />
          </ToolSection>
        )}
        {work.result && (
          <ToolSection title="结果">{displayJSON(work.result)}</ToolSection>
        )}
        {work.request && (
          <ToolSection title="请求参数">
            {displayJSON(work.request)}
          </ToolSection>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 pb-1 pt-0.5 text-[11px] text-muted-foreground">
          <span>{work.engine === "go" ? "NeoRead 工具" : "Pi 工具"}</span>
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
        </div>
      </CollapsibleContent>
      <div
        className={`relative -mb-2 ml-2 flex w-fit max-w-[calc(100%_-_1rem)] flex-wrap items-center gap-x-1.5 bg-background px-1.5 text-[11px] leading-4 tabular-nums [&_svg]:size-3 ${failed ? "text-destructive" : "text-muted-foreground"}`}
      >
        <span aria-hidden="true">{statusIcon}</span>
        <span>{states[tool.status]}</span>
        {time && <span>· {time}</span>}
        {work.exitCode !== undefined && <span>· 退出码 {work.exitCode}</span>}
        {work.truncated && <span>· 预览已截短</span>}
      </div>
    </Collapsible>
  );
}
