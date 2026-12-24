import type { ReactNode } from "react";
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
import { t } from "../i18n";
import { openExternalLink } from "../reading-links";
import { LibraryResourceLinks } from "./LibraryResourceLinks";
import { ToolTraceContent } from "./ToolTraceContent";

const stateLabel = (status: ToolActivity["status"]) =>
  ({
    running: t("运行中"),
    completed: t("完成"),
    failed: t("失败"),
    cancelled: t("已取消"),
    unavailable: t("无法读取"),
    deferred: t("待重试"),
  })[status];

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
    if (Array.isArray(args.pages))
      return t("第 {{pages}} 页", { pages: args.pages.join(t("、")) });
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
    if (Array.isArray(value))
      return { facts: [t("{{count}} 项", { count: value.length })] };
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
          if (Array.isArray(field))
            return `${key} · ${t("{{count}} 项", { count: field.length })}`;
          if (typeof field === "number") return `${key} · ${field}`;
          if (typeof field === "boolean")
            return `${key} · ${field ? t("是") : t("否")}`;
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
        className={`px-2.5 py-0.5 font-mono leading-[1.45] whitespace-pre-wrap wrap-anywhere ${preview ? "max-h-[4.6em] overflow-hidden text-muted-foreground" : "text-foreground/85"}`}
      >
        {children}
      </pre>
    </section>
  );
}

export function WorkToolCard({
  tools,
  open,
  onOpenChange,
  title,
  icon,
  target,
}: {
  tools: [ToolActivity, ...ToolActivity[]];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  icon: ReactNode;
  target?: string;
}) {
  const grouped = tools.length > 1;
  const tool =
    tools.find((item) => item.status === "running") ??
    tools.find((item) => item.status === "failed") ??
    tools.find((item) => item.status !== "completed") ??
    tools[0];
  const work = grouped ? undefined : tool.work;
  // Library scope and paging stay in the request details; the links show the result.
  const primary =
    work &&
    (requestedTarget(work) ??
      (/(^|\/)library_/.test(tool.tool) ? undefined : target));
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
    !open && work && !work.output && !work.diff && work.result
      ? resultPreview(work.result)
      : undefined;
  const preview = work?.output ?? result?.text;
  const previewRows =
    !open && preview
      ? preview
          .trimEnd()
          .split("\n")
          .slice(shell ? -3 : -2)
      : [];
  const diffRows =
    !open && work?.diff
      ? work.diff
          .split("\n")
          .filter((line) => /^[+-](?![+-])/.test(line))
          .slice(0, 3)
      : [];
  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="my-1 min-w-0 rounded-sm border border-border/85 text-xs"
    >
      <CollapsibleTrigger
        aria-description={grouped ? stateLabel(tool.status) : undefined}
        className="group/work-call relative -mt-2.5 ml-2 flex h-5 w-fit max-w-[calc(100%_-_1rem)] items-center gap-1.5 rounded-sm bg-background px-1.5 text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span aria-hidden="true" className="shrink-0 [&_svg]:size-3">
          {grouped && (failed || running) ? statusIcon : icon}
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
        <ToolSection title={shell ? t("输出") : t("结果")} preview>
          {previewRows.join("\n")}
        </ToolSection>
      )}
      {diffRows.length > 0 && (
        <ToolSection title={t("改动")} preview>
          <DiffLines lines={diffRows} />
        </ToolSection>
      )}
      {!!result?.facts?.length && !tool.resources?.length && (
        <ToolSection title={t("结果")} preview>
          {result.facts.join(" · ")}
        </ToolSection>
      )}
      {!grouped && !open && !!tool.resources?.length && (
        <div className="px-1.5 pb-1">
          <LibraryResourceLinks resources={tool.resources} limit={2} />
        </div>
      )}
      {!grouped && failed && tool.detail && !open && (
        <p className="px-2.5 pb-1 wrap-anywhere text-destructive">
          {tool.detail}
        </p>
      )}
      <CollapsibleContent className="min-w-0">
        <ToolTraceContent>
          <ol className="divide-y divide-border/70">
            {tools.map((item) => (
              <li key={item.id} className="py-2 first:pt-0 last:pb-0">
                {grouped && (
                  <p
                    className={`px-2.5 pb-1 ${item.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    {stateLabel(item.status)}
                    {item.work?.exitCode !== undefined &&
                      ` · ${t("退出码 {{code}}", { code: item.work.exitCode })}`}
                  </p>
                )}
                <ToolDetails tool={item} grouped={grouped} />
              </li>
            ))}
          </ol>
        </ToolTraceContent>
      </CollapsibleContent>
      {!grouped && (
        <div
          className={`relative -mb-2 ml-2 flex w-fit max-w-[calc(100%_-_1rem)] flex-wrap items-center gap-x-1.5 bg-background px-1.5 text-[11px] leading-4 tabular-nums [&_svg]:size-3 ${failed ? "text-destructive" : "text-muted-foreground"}`}
        >
          <span aria-hidden="true">{statusIcon}</span>
          <span>{stateLabel(tool.status)}</span>
          {work?.exitCode !== undefined && (
            <span>· {t("退出码 {{code}}", { code: work.exitCode })}</span>
          )}
        </div>
      )}
    </Collapsible>
  );
}

function ToolDetails({
  tool,
  grouped,
}: {
  tool: ToolActivity;
  grouped: boolean;
}) {
  const { work } = tool;
  const running = tool.status === "running";
  return (
    <>
      {grouped && tool.target && (
        <p className="px-2.5 pb-1 wrap-anywhere">{tool.target}</p>
      )}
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
      {work?.output && (
        <ToolSection title={running ? t("实时输出") : t("输出")}>
          {work.output}
        </ToolSection>
      )}
      {work?.diff && (
        <ToolSection title={t("文件改动")}>
          <DiffLines lines={work.diff.split("\n")} />
        </ToolSection>
      )}
      {work?.result && (
        <ToolSection title={t("结果")}>{displayJSON(work.result)}</ToolSection>
      )}
      {work?.request && (
        <ToolSection title={t("参数")}>{displayJSON(work.request)}</ToolSection>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 pb-1 pt-0.5 text-[11px] text-muted-foreground">
        {work && (
          <span>
            {work.engine === "go" ? t("NeoRead 工具") : t("内置工具")}
          </span>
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
            {t("打开网页")}
          </a>
        )}
      </div>
    </>
  );
}
