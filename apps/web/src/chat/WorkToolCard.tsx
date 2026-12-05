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
      <h4 className="font-medium text-muted-foreground">{title}</h4>
      <pre className="max-h-52 overflow-auto rounded-md bg-muted/50 px-2.5 py-2 font-mono whitespace-pre-wrap wrap-anywhere text-foreground/85">
        {diff
          ? children.split("\n").map((line, index) => (
              <span
                key={index}
                className={
                  line.startsWith("+")
                    ? "text-primary"
                    : line.startsWith("-")
                      ? "text-destructive"
                      : undefined
                }
              >
                {index > 0 && "\n"}
                {line}
              </span>
            ))
          : children}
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
  const preview = work.output || work.diff || work.result;
  const tail = !open && preview?.trimEnd().split("\n").slice(-3).join("\n");
  const time =
    work.durationMs !== undefined
      ? `${(work.durationMs / 1000).toFixed(1)} 秒`
      : elapsed;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="min-w-0 rounded-lg border border-border bg-card/50 text-xs"
    >
      <CollapsibleTrigger className="group/work-call flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2.5 text-left outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50">
        <span
          aria-hidden="true"
          className="shrink-0 text-muted-foreground [&_svg]:size-4"
        >
          {icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium" title={title}>
            {title}
          </span>
          {primary && (
            <span
              className="truncate font-mono text-muted-foreground"
              title={primary}
            >
              {primary}
            </span>
          )}
        </span>
        <span
          aria-hidden="true"
          className={`shrink-0 [&_svg]:size-3.5 ${failed ? "text-destructive" : "text-muted-foreground"}`}
        >
          {statusIcon}
        </span>
        <span
          className={`shrink-0 ${failed ? "text-destructive" : "text-muted-foreground"}`}
        >
          {states[tool.status]}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform group-aria-expanded/work-call:rotate-90"
        />
      </CollapsibleTrigger>
      {tail && (
        <pre
          className="mx-2.5 mb-2 line-clamp-3 overflow-hidden rounded-md bg-muted/50 px-2 py-1.5 font-mono whitespace-pre-wrap wrap-anywhere text-muted-foreground"
          aria-label="输出预览"
        >
          {tail}
        </pre>
      )}
      {failed && tool.detail && !open && (
        <p className="mx-2.5 mb-2 text-muted-foreground">{tool.detail}</p>
      )}
      <CollapsibleContent className="space-y-2.5 border-t border-border p-2.5">
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground tabular-nums">
          <span>{work.engine === "go" ? "NeoRead 工具" : "Pi 工具"}</span>
          {time && <span>{time}</span>}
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
