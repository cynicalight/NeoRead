import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  CalendarClock,
  Edit,
  Ellipsis,
  Pause,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@neoread/api";
import type {
  AIConfig,
  Document,
  DocumentChatSession,
  WorkbenchArtifact,
  WorkbenchAutomation,
  WorkbenchAutomationRun,
} from "@neoread/core";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@neoread/ui/components/alert-dialog";
import { Button } from "@neoread/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@neoread/ui/components/tabs";
import { libraryModes } from "../LibraryModeSwitcher";
import { providerLabel } from "../ProviderIdentity";
import { SearchInput } from "../SearchInput";
import { ArtifactLink, DeliveryError } from "./WorkbenchArtifacts";
import { t, locale } from "../i18n";
import { WorkbenchAutomationEditor } from "./WorkbenchAutomationEditor";
import {
  ruleKinds,
  weekdays,
  type AutomationWorkspace,
} from "./workbench-automation-config";
import {
  automationRunStatus,
  automationRunTrigger,
  deliveryTime,
  joinList,
  useWorkbenchFeed,
  type WorkbenchThreadTarget,
} from "./workbench-delivery";

const automationStatus = () =>
  ({
    enabled: t("已启用"),
    paused: t("已暂停"),
    ended: t("已结束"),
    deleted: t("已移除"),
  }) satisfies Record<WorkbenchAutomation["status"], string>;
const filters = () =>
  [
    ["enabled", t("已启用")],
    ["paused", t("已暂停")],
    ["history", t("历史任务")],
    ["all", t("全部任务")],
  ] as const;
const loadAutomationRuns = (id: string, signal: AbortSignal) =>
  api.workbenchAutomationRuns(id, signal);

function ruleSummary({ rule }: WorkbenchAutomation) {
  const kind = ruleKinds()[rule.kind];
  const { timeZone, time } = rule;
  switch (rule.kind) {
    case "once":
      return t("{{kind}} {{at}}（{{timeZone}}）", {
        kind,
        at: rule.at?.replace("T", " "),
        timeZone,
      });
    case "daily":
      return t("{{kind}} {{time}}（{{timeZone}}）", { kind, time, timeZone });
    case "weekly":
      return t("{{kind}} {{days}} {{time}}（{{timeZone}}）", {
        kind,
        days: joinList(
          rule.weekdays?.map((day) => weekdays()[day - 1] ?? "") ?? [],
        ),
        time,
        timeZone,
      });
    case "monthly":
      return t("{{kind}} {{day}} 日 {{time}}（{{timeZone}}）", {
        kind,
        day: rule.dayOfMonth,
        time,
        timeZone,
      });
    case "paper-import":
      return kind;
  }
}

function nextRunSummary(item: WorkbenchAutomation) {
  if (item.nextAt) return deliveryTime(item.nextAt);
  return item.status === "enabled" && item.rule.kind === "paper-import"
    ? t("等待导入论文")
    : t("未安排");
}

export function WorkbenchAutomations({
  items,
  error,
  refresh,
  selectedId,
  runId,
  workspaces,
  sessions,
  documents,
  config,
  artifacts,
  onSelect,
  onCreate,
  createPanel,
  onOpenThread,
  onOpenArtifact,
}: {
  items?: WorkbenchAutomation[];
  error?: string;
  refresh: () => void;
  selectedId?: string;
  runId?: string;
  workspaces: AutomationWorkspace[];
  sessions?: DocumentChatSession[];
  documents: Document[];
  config?: AIConfig;
  artifacts?: WorkbenchArtifact[];
  onSelect: (id?: string, runId?: string) => void;
  onCreate: () => void;
  createPanel?: ReactNode;
  onOpenThread: (target: WorkbenchThreadTarget) => void;
  onOpenArtifact: (id: string) => void;
}) {
  const [filter, setFilter] = useState<
    "enabled" | "paused" | "history" | "all"
  >(() => (selectedId ? "all" : "enabled"));
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const catalogId = useId();
  const query = search.trim().toLowerCase();
  const visible = items?.filter(
    (item) =>
      (filter === "all" ||
        (filter === "history"
          ? item.status === "ended" || item.status === "deleted"
          : item.status === filter)) &&
      (!query || item.name.toLowerCase().includes(query)),
  );
  const selected = items?.find((item) => item.id === selectedId);
  const closeDetail = () => {
    const row = selectedRow.current;
    onSelect();
    requestAnimationFrame(() => {
      (row?.isConnected ? row : searchInput.current)?.focus();
    });
  };
  return (
    <section
      className="workbench-island workbench-catalog-layout"
      aria-label={t("自动化任务管理")}
    >
      <div className="workbench-catalog-list">
        <div className="workbench-catalog-content">
          <header className="workbench-catalog-heading">
            <h1>{t("自动化任务")}</h1>
            <Button size="sm" onClick={onCreate}>
              <Plus />
              {t("新建任务")}
            </Button>
          </header>
          <div
            className="workbench-catalog-filters"
            role="group"
            aria-label={t("筛选自动化任务")}
          >
            {filters().map(([id, label]) => (
              <Button
                key={id}
                size="sm"
                variant={filter === id ? "secondary" : "ghost"}
                className="rounded-full"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                {label}
              </Button>
            ))}
          </div>
          <SearchInput
            ref={searchInput}
            aria-label={t("搜索任务")}
            placeholder={t("搜索任务")}
            icon
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch("")}
          />
          {error && <DeliveryError error={error} retry={refresh} />}
          {!items && !error && <p role="status">{t("正在加载自动化任务…")}</p>}
          {items && !selected && selectedId && !createPanel && (
            <p role="status" className="text-muted-foreground">
              {t("未找到此任务")}
            </p>
          )}
          {visible?.length === 0 && (
            <div className="workbench-catalog-empty">
              <CalendarClock aria-hidden="true" />
              <p role="status">
                {!items?.length
                  ? t("暂无自动化任务")
                  : query
                    ? t("没有找到匹配的任务")
                    : t("没有符合筛选条件的任务")}
              </p>
              {!items?.length && (
                <Button size="sm" variant="outline" onClick={onCreate}>
                  <Plus />
                  {t("创建第一个任务")}
                </Button>
              )}
            </div>
          )}
          <ul className="workbench-catalog-rows" aria-label={t("任务列表")}>
            {visible?.map((item) => {
              const active = !createPanel && selected?.id === item.id;
              const summaryId = `${catalogId}-${item.id}`;
              return (
                <li key={item.id}>
                  <Button
                    ref={active ? selectedRow : undefined}
                    variant={active ? "secondary" : "ghost"}
                    className="workbench-catalog-row"
                    aria-label={item.name}
                    aria-describedby={summaryId}
                    aria-expanded={active}
                    onClick={() => onSelect(item.id)}
                  >
                    <CalendarClock
                      className="text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="workbench-catalog-row-copy">
                      <span className="truncate" title={item.name}>
                        {item.name}
                      </span>
                      <span
                        className="workbench-catalog-row-summary"
                        id={summaryId}
                      >
                        {item.status !== "enabled" && (
                          <span>{automationStatus()[item.status]}</span>
                        )}
                        <span>{ruleSummary(item)}</span>
                        {item.status === "enabled" && (
                          <span>
                            {t("下次运行：{{time}}", {
                              time: nextRunSummary(item),
                            })}
                          </span>
                        )}
                      </span>
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      {createPanel ? (
        <aside className="workbench-catalog-detail">{createPanel}</aside>
      ) : selected ? (
        <AutomationDetail
          key={selected.id}
          item={selected}
          runId={runId}
          workspaces={workspaces}
          sessions={sessions}
          documents={documents}
          config={config}
          artifacts={artifacts}
          onClose={closeDetail}
          onChange={refresh}
          onSelectRun={(id) => onSelect(selected.id, id)}
          onOpenThread={onOpenThread}
          onOpenArtifact={onOpenArtifact}
        />
      ) : null}
    </section>
  );
}

function AutomationDetail({
  item,
  runId,
  workspaces,
  sessions,
  documents,
  config,
  artifacts,
  onClose,
  onChange,
  onSelectRun,
  onOpenThread,
  onOpenArtifact,
}: {
  item: WorkbenchAutomation;
  runId?: string;
  workspaces: AutomationWorkspace[];
  sessions?: DocumentChatSession[];
  documents: Document[];
  config?: AIConfig;
  artifacts?: WorkbenchArtifact[];
  onClose: () => void;
  onChange: () => void;
  onSelectRun: (id: string) => void;
  onOpenThread: (target: WorkbenchThreadTarget) => void;
  onOpenArtifact: (id: string) => void;
}) {
  const runs = useWorkbenchFeed(item.id, loadAutomationRuns, true);
  const [edit, setEdit] = useState(false);
  const [remove, setRemove] = useState(false);
  const [pending, setPending] = useState<"run" | "toggle" | "delete">();
  const [actionError, setActionError] = useState("");
  const [newRun, setNewRun] = useState<WorkbenchAutomationRun>();
  const [tab, setTab] = useState(runId ? "history" : "rule");
  const [seenRunId, setSeenRunId] = useState(runId);
  if (seenRunId !== runId) {
    setSeenRunId(runId);
    if (runId) setTab("history");
  }
  const pendingRun =
    newRun && !runs.data?.some((run) => run.id === newRun.id)
      ? newRun
      : undefined;
  const last = pendingRun ?? runs.data?.[0] ?? item.lastRun;
  const history = pendingRun ? [pendingRun, ...(runs.data ?? [])] : runs.data;
  const workspace = item.workspaceId
    ? workspaces.find((value) => value.id === item.workspaceId)
    : undefined;
  const workspaceAvailable = !!workspace || !item.workspaceId;
  const boundSessionId = item.target === "reuse" ? item.sessionId : undefined;
  const boundSession = boundSessionId
    ? sessions?.find((session) => session.id === boundSessionId)
    : undefined;
  const sessionUnavailable =
    boundSessionId &&
    sessions &&
    (boundSession?.archived
      ? t("专用会话已归档，请先取消归档。")
      : !boundSession
        ? t("专用会话已不存在，任务不会改用其他会话。")
        : undefined);
  const activeRun = last?.status === "queued" || last?.status === "running";
  const runArtifacts = useMemo(() => {
    const byRun = new Map<string, WorkbenchArtifact[]>();
    for (const artifact of artifacts ?? []) {
      if (!artifact.automationRunId) continue;
      const group = byRun.get(artifact.automationRunId);
      if (group) group.push(artifact);
      else byRun.set(artifact.automationRunId, [artifact]);
    }
    return byRun;
  }, [artifacts]);
  const focusedRun = useRef<HTMLDivElement>(null);
  const runPresent = !!history?.some((run) => run.id === runId);
  useEffect(() => {
    if (tab === "history" && !edit && runPresent) {
      focusedRun.current?.scrollIntoView({ block: "nearest" });
    }
  }, [edit, tab, runId, runPresent]);
  const operate = async (action: NonNullable<typeof pending>) => {
    if (pending) return;
    setPending(action);
    setActionError("");
    try {
      if (action === "run") {
        const run = await api.runWorkbenchAutomation(item.id);
        setNewRun(run);
        setTab("history");
        onSelectRun(run.id);
      } else if (action === "toggle") {
        await api.updateWorkbenchAutomation(item.id, {
          enabled: item.status !== "enabled",
        });
      } else {
        await api.deleteWorkbenchAutomation(item.id);
        setRemove(false);
      }
      onChange();
      runs.refresh();
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : t("无法完成任务操作。"),
      );
    } finally {
      setPending(undefined);
    }
  };
  return (
    <article
      className="workbench-catalog-detail"
      aria-label={t("自动化任务详情")}
    >
      {edit ? (
        <WorkbenchAutomationEditor
          initial={item}
          editing
          workspaces={workspaces}
          documents={documents}
          config={config}
          onClose={() => setEdit(false)}
          onSave={async (input) => {
            await api.updateWorkbenchAutomation(item.id, input);
            setEdit(false);
            onChange();
          }}
        />
      ) : (
        <>
          <header className="workbench-catalog-detail-bar">
            <div className="min-w-0">
              <h2 className="truncate font-semibold" title={item.name}>
                {item.name}
              </h2>
              <p className="text-xs text-muted-foreground">
                {automationStatus()[item.status]}
              </p>
            </div>
            <div className="workbench-catalog-detail-actions">
              {item.status !== "deleted" && (
                <>
                  {item.status !== "ended" && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={
                        item.status === "enabled" ? t("暂停") : t("恢复")
                      }
                      title={item.status === "enabled" ? t("暂停") : t("恢复")}
                      disabled={
                        !!pending ||
                        (item.status === "paused" &&
                          (!workspaceAvailable || !!sessionUnavailable))
                      }
                      onClick={() => void operate("toggle")}
                    >
                      {item.status === "enabled" ? <Pause /> : <Play />}
                    </Button>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={t("更多任务操作")}
                      title={t("更多任务操作")}
                      render={<Button variant="ghost" size="icon-sm" />}
                    >
                      <Ellipsis />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        disabled={
                          !!pending ||
                          activeRun ||
                          !workspaceAvailable ||
                          !!sessionUnavailable
                        }
                        onClick={() => void operate("run")}
                      >
                        <Play />
                        {t("立即运行")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={!!pending}
                        onClick={() => {
                          setActionError("");
                          setRemove(true);
                        }}
                      >
                        <Trash2 />
                        {t("删除任务")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("关闭任务详情")}
                title={t("关闭任务详情")}
                onClick={onClose}
              >
                <X />
              </Button>
            </div>
          </header>
          <Tabs
            className="flex-1 overflow-hidden"
            value={tab}
            onValueChange={setTab}
          >
            <TabsList variant="line" className="mx-4 shrink-0">
              <TabsTrigger value="rule">{t("规则")}</TabsTrigger>
              <TabsTrigger value="history">{t("运行记录")}</TabsTrigger>
            </TabsList>
            <div className="workbench-catalog-detail-scroll">
              {actionError && !remove && <DeliveryError error={actionError} />}
              {!workspaceAvailable && (
                <p role="status" className="text-muted-foreground">
                  {t("原工作区已不可用；任务不会转到其他工作区运行。")}
                </p>
              )}
              {sessionUnavailable && (
                <p role="status" className="text-muted-foreground">
                  {sessionUnavailable}
                </p>
              )}
              {item.status === "deleted" && (
                <p className="text-muted-foreground">
                  {t("任务已移除，以下规则、运行记录和产出仍可查看。")}
                </p>
              )}
              <TabsContent value="rule">
                <section
                  className="workbench-automation-rule"
                  aria-label={t("规则")}
                >
                  {item.status !== "deleted" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="justify-self-start"
                      disabled={!!pending}
                      onClick={() => setEdit(true)}
                    >
                      <Edit />
                      {t("编辑规则")}
                    </Button>
                  )}
                  <p className="workbench-automation-prompt">{item.prompt}</p>
                  <dl className="workbench-automation-facts">
                    <dt>{t("触发")}</dt>
                    <dd>{ruleSummary(item)}</dd>
                    <dt>{t("工作区")}</dt>
                    <dd>
                      {workspace?.name ??
                        (workspaceAvailable ? t("不访问工作区") : t("不可用"))}
                    </dd>
                    <dt>{t("提供方与模型")}</dt>
                    <dd>
                      {providerLabel(item.provider)} ·{" "}
                      {item.model || t("默认模型")}
                    </dd>
                    <dt>{t("资料库范围")}</dt>
                    <dd>
                      {joinList(
                        item.libraries.map(
                          (library) => libraryModes[library].short,
                        ),
                      )}
                    </dd>
                    <dt>{t("文档范围")}</dt>
                    <dd>
                      {item.documentIds?.length
                        ? joinList(
                            item.documentIds.map(
                              (id) =>
                                documents.find(
                                  (doc) => doc.id === id && !doc.deletedAt,
                                )?.title ?? t("已移除文档"),
                            ),
                          )
                        : t("所选资料库中的全部文档")}
                    </dd>
                    <dt>{t("对话")}</dt>
                    <dd>
                      {item.target === "reuse"
                        ? t("复用任务专用会话")
                        : t("每次新建会话")}{" "}
                      · {t("只读")}
                    </dd>
                    <dt>{t("上次运行")}</dt>
                    <dd>
                      {last
                        ? `${deliveryTime(last.startedAt ?? last.scheduledAt)} · ${automationRunStatus()[last.status]}`
                        : t("暂无")}
                    </dd>
                    <dt>{t("下次运行")}</dt>
                    <dd>{nextRunSummary(item)}</dd>
                  </dl>
                </section>
              </TabsContent>
              <TabsContent value="history">
                <section className="grid" aria-label={t("运行记录")}>
                  {runs.error && (
                    <DeliveryError error={runs.error} retry={runs.refresh} />
                  )}
                  {!history && !runs.error && (
                    <p role="status">{t("正在加载运行记录…")}</p>
                  )}
                  {history?.length === 0 && (
                    <p className="text-muted-foreground">{t("暂无运行记录")}</p>
                  )}
                  {history?.map((run) => {
                    const { sessionId } = run;
                    return (
                      <div
                        key={run.id}
                        ref={run.id === runId ? focusedRun : undefined}
                        aria-current={run.id === runId ? "true" : undefined}
                        className="workbench-automation-history-row"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            {deliveryTime(run.startedAt ?? run.scheduledAt)} ·{" "}
                            {automationRunTrigger()[run.trigger]}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {automationRunStatus()[run.status]}
                          </span>
                        </div>
                        {run.error && (
                          <p className="break-words text-destructive">
                            {run.error}
                          </p>
                        )}
                        {sessionId && (
                          <Button
                            size="xs"
                            variant="outline"
                            className="justify-self-start"
                            onClick={() =>
                              onOpenThread({
                                sessionId,
                                messageId: run.userMessageId,
                                chatRunId: run.chatRunId,
                              })
                            }
                          >
                            <ArrowUpRight />
                            {t("查看本次对话")}
                          </Button>
                        )}
                        {runArtifacts.get(run.id)?.map((artifact) => (
                          <ArtifactLink
                            item={artifact}
                            key={artifact.id}
                            onOpen={onOpenArtifact}
                          />
                        ))}
                      </div>
                    );
                  })}
                </section>
              </TabsContent>
            </div>
          </Tabs>
        </>
      )}
      <AlertDialog
        open={remove}
        onOpenChange={(open) => {
          if (!pending) {
            setRemove(open);
            setActionError("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("删除自动化任务？")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "删除「{{name}}」后将不再触发。过去的对话、运行记录和产出会保留。",
                { name: item.name },
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {actionError && remove && <DeliveryError error={actionError} />}
          <AlertDialogFooter variant="action">
            <AlertDialogCancel disabled={!!pending}>
              {t("取消")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!!pending}
              onClick={(event) => {
                event.preventDefault();
                void operate("delete");
              }}
            >
              {t("删除任务")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}
