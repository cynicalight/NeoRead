import {
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  BookOpen,
  Brain,
  Check,
  CircleSlash,
  CircleX,
  Globe,
  FileText,
  Folder,
  ListChecks,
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
import { locale, t } from "../i18n";
import { openExternalLink } from "../reading-links";
import { Thinking } from "./Thinking";
import { WorkToolCard } from "./WorkToolCard";
import { ToolTraceContent } from "./ToolTraceContent";
import { workToolLabel, workToolName } from "./tool-text";

const TimelineMarkdown = lazy(() =>
  import("./MessageMarkdown").then(({ MessageMarkdown }) => ({
    default: MessageMarkdown,
  })),
);

/** The Chinese status text the server also uses as a tool's detail. */
const stateSource: Record<ToolActivity["status"], string | undefined> = {
  running: "执行中",
  completed: undefined,
  failed: "失败",
  cancelled: "已取消",
  unavailable: "此网址无法读取",
  deferred: "暂未取得结果",
};
function stateLabel(status: ToolActivity["status"]) {
  switch (status) {
    case "running":
      return t("执行中");
    case "failed":
      return t("失败");
    case "cancelled":
      return t("已取消");
    case "unavailable":
      return t("此网址无法读取");
    case "deferred":
      return t("暂未取得结果");
    default:
      return undefined;
  }
}
const documentTools = new Set([
  "get_outline",
  "search_document",
  "read_passage",
  "read_pdf_pages",
]);
function isDocumentTool(tool: ToolActivity) {
  const parts = tool.tool.split("/");
  return (
    tool.kind === "tool" &&
    (parts.length === 1 ||
      (parts.length === 2 && parts[0] === "neoread_document")) &&
    documentTools.has(parts.at(-1)!)
  );
}
function displayTarget(tool: ToolActivity) {
  if (!isDocumentTool(tool)) {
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
  if (!tool.target || documentTools.has(tool.target)) return undefined;
  return tool.target
    .split(" · ")[0]
    .replace(/第\s*(\d+)\s*[-–—]\s*(\d+)\s*页/g, (match, first, last) =>
      first === last ? t("第 {{page}} 页", { page: first }) : match,
    );
}
const fileTools: Record<string, true> = {
  read: true,
  write: true,
  edit: true,
};

function workspaceToolTitle(tool: ToolActivity) {
  if (tool.kind !== "tool" || tool.title !== tool.tool) return undefined;
  if (tool.tool.startsWith("mcp__")) {
    return t("调用 MCP · {{name}}", { name: tool.tool.split("__").at(-1) });
  }
  return workToolLabel(tool.tool);
}

const action = (tool: ToolActivity) =>
  isDocumentTool(tool)
    ? t("读取文档")
    : (workspaceToolTitle(tool) ?? tool.title);

function toolLabel(tool: ToolActivity, target: string | undefined) {
  return [stateLabel(tool.status), action(tool), target]
    .filter(Boolean)
    .join(" · ");
}

function targetName(tool: ToolActivity, target: string | undefined) {
  if (!target || !Object.hasOwn(fileTools, workToolName(tool.tool))) return target;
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
  if (workspaceToolTitle(tool)) {
    const name = workToolName(tool.tool);
    if (name === "bash" || name === "powershell") return <Terminal />;
    if (name.startsWith("mcp__")) return <Plug />;
    if (name === "ls") return <Folder />;
    if (Object.hasOwn(fileTools, name)) return <FileText />;
    if (name === "find" || name === "grep") return <Search />;
  }
  return /read|search|page|passage|pdf/i.test(tool.tool) ? (
    <BookOpen />
  ) : (
    <Wrench />
  );
}

function reasoningPreview(text: string): string {
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine
      .replace(/^\s*(?:#{1,6}\s+|[-*+>]\s+|\d+\.\s+)/, "")
      .replace(/[*_`~]/g, "")
      .trim();
    if (cleaned) return cleaned;
  }
  return "";
}

function TimelineReasoning({
  text,
  active,
  open,
  onOpenChange,
  initialScrollTop = 0,
  onScrollTop,
}: {
  text: string;
  active: boolean;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  initialScrollTop?: number;
  onScrollTop?: (scrollTop: number) => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open && initialScrollTop > 0 && contentRef.current) {
      contentRef.current.scrollTop = initialScrollTop;
    }
  }, []);
  const preview = reasoningPreview(text);
  const title = active
    ? t("正在思考…")
    : preview
      ? `${t("思考过程")} · ${preview}`
      : t("思考过程");
  return (
    <div data-work-kind="reasoning" className="min-w-0">
      <TraceCollapsible open={open} onOpenChange={onOpenChange}>
        <TraceCollapsibleTrigger title={title}>
          <TraceLine status={active ? "running" : undefined}>
            <TraceIcon>
              <Brain />
            </TraceIcon>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent
          keepMounted
          className="text-sm italic text-muted-foreground"
        >
          <div
            ref={contentRef}
            onScroll={(event) => onScrollTop?.(event.currentTarget.scrollTop)}
            className="max-h-80 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <Suspense
              fallback={
                <div className="whitespace-pre-wrap wrap-anywhere">{text}</div>
              }
            >
              <TimelineMarkdown content={text} />
            </Suspense>
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </div>
  );
}

export type TraceUiState = {
  open: boolean;
  thinkingOpen: boolean;
  thinkingScroll: number;
  reasoningOpen: Record<number, boolean>;
  reasoningScroll: Record<number, number>;
};

export type TraceStateStore = Map<string, TraceUiState>;

function createTraceUiState(): TraceUiState {
  return {
    open: false,
    thinkingOpen: false,
    thinkingScroll: 0,
    reasoningOpen: {},
    reasoningScroll: {},
  };
}

export function ToolActivities({
  tools = [],
  sources = [],
  thinking,
  timeline,
  generating = false,
  stateStore,
  stateKey,
}: {
  tools?: ToolActivity[];
  sources?: WebSource[];
  thinking?: ComponentProps<typeof Thinking>;
  timeline?: readonly WorkTimelinePart[];
  generating?: boolean;
  stateStore?: TraceStateStore;
  stateKey?: string;
}) {
  const localState = useRef<TraceUiState>(createTraceUiState());
  const [, bump] = useState(0);
  const currentState =
    stateStore && stateKey
      ? (stateStore.get(stateKey) ?? createTraceUiState())
      : localState.current;
  const updateState = (updater: (previous: TraceUiState) => TraceUiState) => {
    if (stateStore && stateKey) {
      const prev = stateStore.get(stateKey) ?? createTraceUiState();
      stateStore.set(stateKey, updater(prev));
    } else {
      localState.current = updater(localState.current);
    }
    bump((n) => n + 1);
  };
  const writeScroll = (mutator: (state: TraceUiState) => void) => {
    if (stateStore && stateKey) {
      let existing = stateStore.get(stateKey);
      if (!existing) {
        existing = createTraceUiState();
        stateStore.set(stateKey, existing);
      }
      mutator(existing);
    } else {
      mutator(localState.current);
    }
  };
  const open = currentState.open;
  const setOpen = (next: boolean) =>
    updateState((previous) => ({ ...previous, open: next }));
  const keyPrefix = stateKey ?? "local";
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
  const failed = finished.get("failed") ?? 0;
  const cancelled = finished.get("cancelled") ?? 0;
  const unavailable = finished.get("unavailable") ?? 0;
  const deferred = finished.get("deferred") ?? 0;
  const stats = [
    failed && t("{{count}} 项失败", { count: failed }),
    cancelled && t("{{count}} 项已取消", { count: cancelled }),
    unavailable && t("{{count}} 项无法读取", { count: unavailable }),
    deferred && t("{{count}} 项待重试", { count: deferred }),
    ...Array.from(counts, ([label, count]) =>
      t("{{label}} {{count}} 次", { label, count }),
    ),
    sources.length && t("{{count}} 个网页来源", { count: sources.length }),
  ].filter(Boolean);

  if (timeline || tools.some((tool) => tool.work)) {
    const steps = new Map(tools.map((tool) => [tool.id, tool]));
    const blocks: ReactNode[] = [];
    let consecutive: ToolActivity[] = [];
    let lastReasoningIndex = -1;
    const reasoningIndices: number[] = [];
    let commentaryCount = 0;
    timeline?.forEach((part, index) => {
      if (part.kind === "reasoning" && part.text.trim()) {
        lastReasoningIndex = index;
        reasoningIndices.push(index);
      } else if (part.kind === "commentary" && part.text.trim()) {
        commentaryCount++;
      }
    });
    const reasoningCount = reasoningIndices.length;
    const hasThinking = !!thinking?.text.trim() && !timeline;
    const hasReasoning = reasoningCount > 0 || hasThinking;
    const reasoningOnly =
      hasReasoning && !tools.length && !sources.length && commentaryCount === 0;
    const active =
      !!current ||
      (generating && (hasReasoning || commentaryCount > 0 || tools.length > 0)) ||
      (hasThinking && !!thinking?.active);

    if (reasoningOnly && timeline) {
      const merged = timeline
        .flatMap((part) =>
          part.kind === "reasoning" && part.text.trim()
            ? [part.text.trim()]
            : [],
        )
        .join("\n\n");
      const primaryReasoningIndex = reasoningIndices[0] ?? 0;
      return (
        <Trace className="mb-2">
          <TimelineReasoning
            key={`${keyPrefix}-reasoning-${primaryReasoningIndex}`}
            text={merged}
            active={active}
            open={open}
            onOpenChange={(next) => {
              updateState((previous) => {
                const updated = { ...previous.reasoningOpen };
                for (const idx of reasoningIndices) updated[idx] = next;
                return { ...previous, open: next, reasoningOpen: updated };
              });
            }}
            initialScrollTop={
              currentState.reasoningScroll[primaryReasoningIndex] ?? 0
            }
            onScrollTop={(top) => {
              writeScroll((state) => {
                state.reasoningScroll[primaryReasoningIndex] = top;
              });
            }}
          />
        </Trace>
      );
    }

    timeline?.forEach((part, index) => {
      if (part.kind === "tool") {
        const tool = steps.get(part.toolId);
        steps.delete(part.toolId);
        if (tool) consecutive.push(tool);
        return;
      }
      if (!part.text.trim()) return;
      blocks.push(...renderSteps(consecutive));
      consecutive = [];
      if (part.kind === "reasoning") {
        blocks.push(
          <TimelineReasoning
            key={`${keyPrefix}-reasoning-${index}`}
            text={part.text}
            active={generating && !current && index === lastReasoningIndex}
            open={currentState.reasoningOpen[index] ?? false}
            onOpenChange={(next) =>
              updateState((previous) => ({
                ...previous,
                reasoningOpen: { ...previous.reasoningOpen, [index]: next },
              }))
            }
            initialScrollTop={currentState.reasoningScroll[index] ?? 0}
            onScrollTop={(top) => {
              writeScroll((state) => {
                state.reasoningScroll[index] = top;
              });
            }}
          />,
        );
      } else {
        blocks.push(
          <div
            key={`text-${index}`}
            data-work-kind={part.kind}
            className="min-w-0 text-sm"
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
          </div>,
        );
      }
    });
    for (const tool of steps.values()) consecutive.push(tool);
    blocks.push(...renderSteps(consecutive));
    if (!blocks.length && !sources.length && !hasThinking) return null;

    const summary = current
      ? [
          t("正在{{action}}", { action: action(current) }),
          targetName(current, displayTarget(current)),
        ]
          .filter(Boolean)
          .join(" · ")
      : active
        ? t("正在思考…")
        : [hasReasoning && t("思考过程"), ...stats]
            .filter(Boolean)
            .join(" · ") || t("执行过程");

    return (
      <Trace className="mb-3">
        <TraceCollapsible open={open} onOpenChange={setOpen}>
          <TraceCollapsibleTrigger title={summary}>
            <TraceLine
              status={active ? "running" : failed ? "error" : undefined}
            >
              <TraceIcon>
                {current ? (
                  <ToolIcon tool={current} />
                ) : hasReasoning && !tools.length && !sources.length ? (
                  <Brain />
                ) : (
                  <ListChecks />
                )}
              </TraceIcon>
              <TraceTitle>{summary}</TraceTitle>
              {running > 1 && (
                <TraceDescription>
                  {t("{{count}} 项进行中", { count: running })}
                </TraceDescription>
              )}
              {active && failed > 0 && (
                <TraceDescription>
                  {t("{{count}} 项失败", { count: failed })}
                </TraceDescription>
              )}
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent
            keepMounted
            className="max-h-96 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <Trace>
              {hasThinking && thinking && (
                <Thinking
                  key={`${keyPrefix}-thinking`}
                  {...thinking}
                  nested
                  open={currentState.thinkingOpen}
                  onOpenChange={(next) =>
                    updateState((previous) => ({
                      ...previous,
                      thinkingOpen: next,
                    }))
                  }
                  initialScrollTop={currentState.thinkingScroll}
                  onScrollTop={(top) =>
                    writeScroll((state) => {
                      state.thinkingScroll = top;
                    })
                  }
                />
              )}
              {blocks}
              {sources.map((source) => (
                <WebLink
                  key={source.id}
                  url={source.url}
                  title={source.title || source.url}
                />
              ))}
            </Trace>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    );
  }

  const hasThinking = !!thinking?.text.trim();
  if (!tools.length && !sources.length && !hasThinking) return null;
  if (!tools.length && !sources.length && thinking) {
    return (
      <Thinking
        key={`${keyPrefix}-thinking`}
        {...thinking}
        open={open}
        onOpenChange={(next) =>
          updateState((previous) => ({
            ...previous,
            open: next,
            thinkingOpen: next,
          }))
        }
        initialScrollTop={currentState.thinkingScroll}
        onScrollTop={(top) =>
          writeScroll((state) => {
            state.thinkingScroll = top;
          })
        }
      />
    );
  }
  const active = !!current || (hasThinking && !!thinking?.active);
  const summary = current
    ? [
        t("正在{{action}}", { action: action(current) }),
        targetName(current, displayTarget(current)),
      ]
        .filter(Boolean)
        .join(" · ")
    : active
      ? t("正在思考…")
      : stats.join(" · ") ||
        (thinking?.incomplete ? t("思考未完成") : t("思考过程"));
  return (
    <Trace className="mb-2">
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger title={summary}>
          <TraceLine status={active ? "running" : failed ? "error" : undefined}>
            <TraceIcon>
              {current ? <ToolIcon tool={current} /> : <ListChecks />}
            </TraceIcon>
            <TraceTitle>{summary}</TraceTitle>
            {running > 1 && (
              <TraceDescription>
                {t("{{count}} 项进行中", { count: running })}
              </TraceDescription>
            )}
            {active && failed > 0 && (
              <TraceDescription>
                {t("{{count}} 项失败", { count: failed })}
              </TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent
          keepMounted
          className="max-h-80 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <Trace>
            {thinking && (
              <Thinking
                key={`${keyPrefix}-thinking`}
                {...thinking}
                nested
                open={currentState.thinkingOpen}
                onOpenChange={(next) =>
                  updateState((previous) => ({
                    ...previous,
                    thinkingOpen: next,
                  }))
                }
                initialScrollTop={currentState.thinkingScroll}
                onScrollTop={(top) =>
                  writeScroll((state) => {
                    state.thinkingScroll = top;
                  })
                }
              />
            )}
            {renderSteps(tools)}
            {sources.map((source) => (
              <div key={source.id} className="min-w-0">
                <WebLink url={source.url} title={source.title || source.url} />
                <p className="mt-1 text-xs text-muted-foreground">
                  {source.kind === "page"
                    ? source.text
                      ? t("网页正文")
                      : t("网页读取记录")
                    : t("搜索摘要")}{" "}
                  · {new Date(source.retrievedAt).toLocaleString(locale())}
                  {source.truncated ? ` · ${t("已截短")}` : ""}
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

type ToolRun = [ToolActivity, ...ToolActivity[]];

function renderSteps(tools: ToolActivity[]) {
  const runs: ToolRun[] = [];
  for (const tool of tools) {
    const last = runs.at(-1);
    if (last && last[0].tool === tool.tool && last[0].kind === tool.kind)
      last.push(tool);
    else runs.push([tool]);
  }
  return runs.map((run) => <ToolStep key={run[0].id} run={run} />);
}

function ToolStep({ run }: { run: ToolRun }) {
  const [open, setOpen] = useState(false);
  const tool = run[0];
  if (tool.work || run.length > 1) {
    return (
      <WorkToolCard
        tools={run}
        open={open}
        onOpenChange={setOpen}
        title={action(tool)}
        target={displayTarget(tool)}
        icon={<ToolIcon tool={tool} />}
      />
    );
  }
  const target = displayTarget(tool);
  const name = targetName(tool, target);
  const detail =
    tool.detail &&
    tool.detail !== tool.target &&
    tool.detail !== stateSource[tool.status] &&
    tool.detail !== stateLabel(tool.status)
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
    </TraceLine>
  );
  const output = detail && (
    <ToolTraceContent>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{detail}</p>
    </ToolTraceContent>
  );
  const collapsible = output && tool.status !== "failed";
  if (collapsible && !url) {
    return (
      <TraceCollapsible open={open} onOpenChange={setOpen}>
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
          <span className="sr-only">{t("（在浏览器中打开）")}</span>
        </a>
      ) : (
        line
      )}
      {output &&
        (collapsible ? (
          <TraceCollapsible
            open={open}
            onOpenChange={setOpen}
            className="mt-1 ml-6"
          >
            <TraceCollapsibleTrigger className="text-xs">
              {t("查看详情")}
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
          <span className="sr-only">{t("（在浏览器中打开）")}</span>
        </TraceTitle>
        <TraceIcon>
          <ArrowUpRight />
        </TraceIcon>
      </TraceLine>
    </a>
  );
}
