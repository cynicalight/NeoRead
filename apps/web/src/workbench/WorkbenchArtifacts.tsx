import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  ArrowUpRight,
  Copy,
  Download,
  File,
  FileText,
  Pencil,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { api, RequestError } from "@neoread/api";
import type { WorkbenchArtifact, WorkbenchArtifactDetail } from "@neoread/core";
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
import { Badge } from "@neoread/ui/components/badge";
import { Button } from "@neoread/ui/components/button";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { LibraryResourceScope } from "../chat/LibraryResourceLinks";
import { downloadBlob, downloadText } from "../download";
import { SearchInput } from "../SearchInput";
import { t } from "../i18n";
import { StatusAction } from "../StatusAction";
import { WorkbenchWorkspaceMenu } from "./WorkbenchHome";
import {
  artifactSourceLabel,
  deliveryTime,
  useWorkbenchFeed,
  type WorkbenchThreadTarget,
} from "./workbench-delivery";

const MessageMarkdown = lazy(() =>
  import("../chat/MessageMarkdown").then(({ MessageMarkdown }) => ({
    default: MessageMarkdown,
  })),
);
export function WorkbenchMarkdownPreview({ content }: { content: string }) {
  return (
    <Suspense fallback={<p role="status">{t("正在加载…")}</p>}>
      <MessageMarkdown content={content} literalHtml />
    </Suspense>
  );
}
const NoteEditor = lazy(() =>
  import("../NoteEditor").then(({ NoteEditor }) => ({
    default: NoteEditor,
  })),
);
const WorkbenchPDFPreview = lazy(() => import("./WorkbenchPDFPreview"));
const artifactKindLabel = () => ({ markdown: t("报告"), file: t("文件") });
const artifactKinds = () =>
  [
    ["all", t("全部")],
    ["markdown", artifactKindLabel().markdown],
    ["file", artifactKindLabel().file],
  ] as const;
const unassignedWorkspace = "unassigned";
const allWorkspaces = "all";
const loadArtifact = (id: string, signal: AbortSignal) =>
  api.workbenchArtifact(id, signal);

export function ArtifactLink({
  item,
  onOpen,
}: {
  item: WorkbenchArtifact;
  onOpen: (id: string) => void;
}) {
  const sourceLabel = artifactSourceLabel()[item.source];
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-auto min-h-8 w-full min-w-0 justify-start text-left"
      onClick={() => onOpen(item.id)}
    >
      <FileText />
      <span className="min-w-0 flex-1 truncate" title={item.title}>
        {item.title}
      </span>
      {sourceLabel && (
        <span className="shrink-0 text-xs text-muted-foreground">
          {sourceLabel}
        </span>
      )}
    </Button>
  );
}

function reportWorkspace(item: WorkbenchArtifact) {
  return (
    item.workspaceName?.trim() ||
    (item.workspaceId ? t("未命名工作区") : t("未关联工作区"))
  );
}

function ReportSource({ item }: { item: WorkbenchArtifact }) {
  const workspace = reportWorkspace(item);
  const session = item.sessionTitle?.trim() || t("来源对话不可用");
  return (
    <>
      <span
        className="flex min-w-0 max-w-full items-center gap-1"
        title={`${workspace} / ${session}`}
      >
        <span className="truncate">{workspace}</span>
        {" / "}
        <span className="truncate">{session}</span>
      </span>
      {(item.source === "automation" ||
        item.automationId ||
        item.automationRunId) && (
        <Badge
          variant="secondary"
          className="h-4 rounded px-1 text-[10px] font-normal"
        >
          {t("自动任务")}
        </Badge>
      )}
    </>
  );
}

export function WorkbenchArtifacts({
  items,
  error,
  retry,
  selectedId,
  onSelect,
  onDeleted,
  onOpenThread,
  defaultWorkspace,
}: {
  items?: WorkbenchArtifact[];
  error?: string;
  retry: () => void;
  selectedId?: string;
  onSelect: (id?: string) => void;
  onDeleted: (item: WorkbenchArtifact) => void;
  onOpenThread: (target: WorkbenchThreadTarget) => void;
  /** Shown first; the page opens on it unless it was opened on one output. */
  defaultWorkspace?: { id: string; name: string };
}) {
  const [workspace, setWorkspace] = useState(() =>
    selectedId || !defaultWorkspace ? allWorkspaces : defaultWorkspace.id,
  );
  // The default workspace can load after the page opens; it applies then
  // unless the page opened on one output or the user already picked.
  const [settled, setSettled] = useState(!!selectedId || !!defaultWorkspace);
  if (!settled && defaultWorkspace) {
    setSettled(true);
    setWorkspace(defaultWorkspace.id);
  }
  const pickWorkspace = (key: string) => {
    setSettled(true);
    setWorkspace(key);
  };
  const [kind, setKind] = useState<"all" | "markdown" | "file">("all");
  const [search, setSearch] = useState("");
  const [removing, setRemoving] = useState<WorkbenchArtifact>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const summaryId = useId();
  const previewId = useId();
  const workspaces = useMemo(() => {
    const names = new Map<string, string>();
    if (defaultWorkspace) names.set(defaultWorkspace.id, defaultWorkspace.name);
    for (const item of items ?? []) {
      const key = item.workspaceId ?? unassignedWorkspace;
      if (!names.has(key)) names.set(key, reportWorkspace(item));
    }
    return [...names].map(([key, name]) => ({ key, name }));
  }, [items, defaultWorkspace]);
  const query = search.trim().toLowerCase();
  const filtered = items?.filter(
    (item) =>
      (workspace === allWorkspaces ||
        workspace === (item.workspaceId ?? unassignedWorkspace)) &&
      (kind === "all" || kind === item.kind) &&
      (!query ||
        item.title.toLowerCase().includes(query) ||
        item.filename?.toLowerCase().includes(query)),
  );
  const deleteReport = async () => {
    if (!removing || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await api.deleteWorkbenchReport(removing.id);
      onDeleted(removing);
      setRemoving(undefined);
      if (
        workspace !== allWorkspaces &&
        workspace !== defaultWorkspace?.id &&
        !items?.some(
          (item) =>
            item.id !== removing.id &&
            (item.workspaceId ?? unassignedWorkspace) === workspace,
        )
      )
        setWorkspace(allWorkspaces);
      requestAnimationFrame(() => searchInput.current?.focus());
    } catch {
      setDeleteError(t("无法删除报告，请重试。"));
    } finally {
      setDeleting(false);
    }
  };
  const closePreview = () => {
    const row = selectedRow.current;
    onSelect();
    requestAnimationFrame(() => {
      (row?.isConnected ? row : searchInput.current)?.focus();
    });
  };
  return (
    <section
      className="workbench-island workbench-catalog-layout workbench-artifacts-page"
      aria-label={t("产出中心")}
    >
      <div className="workbench-catalog-list">
        <div className="workbench-catalog-content">
          <header className="workbench-catalog-heading">
            <h1>{t("产出")}</h1>
            <div className="workbench-catalog-actions">
              <SearchInput
                ref={searchInput}
                aria-label={t("搜索产出")}
                placeholder={t("搜索产出")}
                icon
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onClear={() => setSearch("")}
              />
            </div>
          </header>
          <div className="workbench-artifact-filters">
            <Tabs
              className="workbench-catalog-tabs"
              value={kind}
              onValueChange={(value: typeof kind) => setKind(value)}
            >
              <TabsList aria-label={t("筛选产出类型")}>
                {artifactKinds().map(([id, label]) => (
                  <TabsTrigger key={id} value={id}>
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <div className="workbench-catalog-filters">
              <WorkbenchWorkspaceMenu
                groups={workspaces}
                value={workspace}
                onChange={pickWorkspace}
                all={{ key: allWorkspaces, name: t("全部工作区") }}
              />
            </div>
          </div>
          {error && <DeliveryError error={error} retry={retry} />}
          {!items && !error && <p role="status">{t("正在加载产出…")}</p>}
          {filtered?.length === 0 && (
            <div className="workbench-catalog-empty">
              <FileText aria-hidden="true" />
              <p role="status">
                {!items?.length
                  ? t("暂无产出")
                  : query
                    ? t("没有找到匹配的产出")
                    : t("没有符合筛选条件的产出")}
              </p>
            </div>
          )}
          <ul aria-label={t("产出列表")} className="workbench-catalog-rows">
            {filtered?.map((item) => {
              const selected = selectedId === item.id;
              const descriptionId = `${summaryId}-${item.id}`;
              const report = item.kind === "markdown";
              const Icon = report ? FileText : File;
              return (
                <li
                  key={item.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center"
                >
                  <Button
                    ref={selected ? selectedRow : undefined}
                    variant={selected ? "secondary" : "ghost"}
                    className="workbench-catalog-row"
                    aria-label={item.title}
                    aria-describedby={descriptionId}
                    aria-expanded={selected}
                    aria-controls={selected ? previewId : undefined}
                    onClick={() => onSelect(item.id)}
                  >
                    <Icon
                      className="text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="workbench-catalog-row-copy grid-cols-1">
                      <span className="truncate" title={item.title}>
                        {item.title}
                      </span>
                      <span
                        className="workbench-catalog-row-summary"
                        id={descriptionId}
                      >
                        {report ? (
                          <ReportSource item={item} />
                        ) : (
                          <>
                            <span>{artifactSourceLabel()[item.source]}</span>
                            {item.workspaceName && (
                              <span>{item.workspaceName}</span>
                            )}
                          </>
                        )}
                        <time dateTime={item.createdAt}>
                          {deliveryTime(item.createdAt)}
                        </time>
                      </span>
                    </span>
                  </Button>
                  {report && (
                    <Button
                      variant="destructive-ghost"
                      size="icon-sm"
                      aria-label={t("删除报告「{{title}}」", {
                        title: item.title,
                      })}
                      title={t("删除报告")}
                      onClick={() => setRemoving(item)}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setRemoving(undefined);
            setDeleteError("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("删除报告？")}</AlertDialogTitle>
            <AlertDialogDescription className="[overflow-wrap:anywhere]">
              {t(
                "将永久删除「{{title}}」。来源对话、工作区和自动任务会保留。",
                {
                  title: removing?.title ?? "",
                },
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && <DeliveryError error={deleteError} />}
          <AlertDialogFooter variant="action">
            <AlertDialogCancel disabled={deleting}>
              {t("取消")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void deleteReport();
              }}
            >
              {t("删除报告")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {selectedId && (
        <ArtifactPreview
          key={selectedId}
          id={selectedId}
          previewId={previewId}
          title={items?.find((item) => item.id === selectedId)?.title}
          onClose={closePreview}
          onOpenThread={onOpenThread}
        />
      )}
    </section>
  );
}

export function DeliveryError({
  error,
  retry,
}: {
  error: string;
  retry?: () => void;
}) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {error}
      {retry && <StatusAction label={t("重试")} onClick={retry} />}
    </p>
  );
}

function ArtifactPreview({
  id,
  previewId,
  title,
  onClose,
  onOpenThread,
}: {
  id: string;
  previewId: string;
  title?: string;
  onClose: () => void;
  onOpenThread: (target: WorkbenchThreadTarget) => void;
}) {
  const feed = useWorkbenchFeed(id, loadArtifact);
  const [updatedDetail, setUpdatedDetail] = useState<WorkbenchArtifactDetail>();
  const [operation, setOperation] = useState<"copy" | "download">();
  const [actionError, setActionError] = useState("");
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => closeButton.current?.focus(), []);
  const detail = updatedDetail ?? feed.data;
  const sourceLabel = detail && artifactSourceLabel()[detail.source];
  const heading = detail?.title ?? title ?? t("产出预览");
  const file = detail?.kind === "file";
  const tooLarge = (detail?.size ?? 0) > 16 * 1024 * 1024;
  const filename = detail?.filename || (file ? t("产出文件") : `${heading}.md`);
  const act = async (kind: "copy" | "download") => {
    if (!detail || operation) return;
    setOperation(kind);
    setActionError("");
    try {
      if (kind === "copy")
        setUpdatedDetail(await api.copyWorkbenchArtifact(id));
      else if (file)
        downloadBlob(await api.workbenchArtifactFile(id), filename);
      else if (detail.content !== undefined)
        downloadText(detail.content, filename, "text/markdown;charset=utf-8");
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : t("无法完成产出操作。"),
      );
      feed.refresh();
    } finally {
      setOperation(undefined);
    }
  };
  return (
    <article
      id={previewId}
      className="workbench-catalog-detail"
      aria-label={t("产出预览")}
    >
      <header className="workbench-catalog-detail-bar">
        <h2 className="truncate font-semibold" title={heading}>
          {heading}
        </h2>
        <div className="workbench-catalog-detail-actions">
          <TooltipProvider delay={500} closeDelay={0} timeout={0}>
            {detail && (
              <ArtifactAction
                label={t("来源对话")}
                icon={ArrowUpRight}
                onClick={() =>
                  onOpenThread({
                    sessionId: detail.sessionId,
                    messageId: detail.messageId,
                    chatRunId: detail.chatRunId,
                  })
                }
              />
            )}
            {detail?.kind === "markdown" &&
              detail.available &&
              detail.revision &&
              detail.content !== undefined && (
                <ArtifactReportEditor
                  id={id}
                  title={heading}
                  content={detail.content}
                  revision={detail.revision}
                  disabled={!!operation}
                  onUpdate={setUpdatedDetail}
                />
              )}
            {file && detail.available && !detail.savedCopy && !tooLarge && (
              <ArtifactAction
                label={t("保存文件副本")}
                icon={Copy}
                disabled={!!operation}
                onClick={() => void act("copy")}
              />
            )}
            {detail?.available && (
              <ArtifactAction
                label={t("导出")}
                icon={Download}
                disabled={!!operation}
                onClick={() => void act("download")}
              />
            )}
            <ArtifactAction
              ref={closeButton}
              label={t("关闭产出预览")}
              icon={X}
              onClick={onClose}
            />
          </TooltipProvider>
        </div>
      </header>
      <div className="workbench-catalog-detail-scroll">
        {!detail ? (
          feed.error ? (
            <DeliveryError error={feed.error} retry={feed.refresh} />
          ) : (
            <p role="status">{t("正在读取产出…")}</p>
          )
        ) : (
          <div className="workbench-artifact-body">
            <div className="workbench-catalog-row-summary">
              <span>{artifactKindLabel()[detail.kind]}</span>
              {sourceLabel && <span>{sourceLabel}</span>}
              {detail.workspaceName && <span>{detail.workspaceName}</span>}
              <time dateTime={detail.createdAt}>
                {deliveryTime(detail.createdAt)}
              </time>
              {detail.savedCopy && <span>{t("已保存副本")}</span>}
            </div>
            {file && detail.filename && detail.filename !== detail.title && (
              <p className="text-xs text-muted-foreground">{detail.filename}</p>
            )}
            {actionError && <DeliveryError error={actionError} />}
            {detail.changed && (
              <p role="status" className="text-muted-foreground">
                {detail.savedCopy
                  ? t("原文件已变更。下方显示已保存的副本。")
                  : t("原文件已变更。不会将当前文件作为原产出显示。")}
              </p>
            )}
            {!detail.available ? (
              !detail.changed && (
                <p role="status" className="text-muted-foreground">
                  {file ? t("原文件已移除或不可访问。") : t("报告内容不可用。")}
                </p>
              )
            ) : file ? (
              tooLarge ? (
                <p className="text-muted-foreground">
                  {t("文件超过 16 MiB，不能预览或保存副本，仍可导出。")}
                </p>
              ) : (
                <ArtifactFile
                  key={detail.savedCopy ? "copy" : "source"}
                  id={id}
                  mediaType={detail.mediaType}
                  filename={filename}
                  onUnavailable={feed.refresh}
                />
              )
            ) : detail.content !== undefined ? (
              <LibraryResourceScope resources={detail.resources}>
                <WorkbenchMarkdownPreview content={detail.content} />
              </LibraryResourceScope>
            ) : null}
          </div>
        )}
      </div>
    </article>
  );
}

function ArtifactReportEditor({
  id,
  title,
  content,
  revision,
  disabled,
  onUpdate,
}: {
  id: string;
  title: string;
  content: string;
  revision: string;
  disabled: boolean;
  onUpdate: (detail: WorkbenchArtifactDetail) => void;
}) {
  const [draft, setDraft] = useState<{
    content: string;
    baseline: string;
    revision: string;
  }>();
  const [operation, setOperation] = useState<"save" | "reload">();
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<"discard" | "reload">();
  const action = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const dirty = !!draft && draft.content !== draft.baseline;
  const canSave = dirty && /\S/.test(draft.content) && !operation && !conflict;

  const open = () => {
    setError("");
    setConflict(false);
    setDraft({ content, baseline: content, revision });
  };
  const save = async () => {
    if (!draft || !canSave) return;
    setOperation("save");
    setError("");
    try {
      const updated = await api.updateWorkbenchArtifact(id, {
        content: draft.content,
        revision: draft.revision,
      });
      onUpdate(updated);
      setDraft(undefined);
    } catch (error) {
      if (error instanceof RequestError && error.status === 409) {
        setConflict(true);
      } else {
        setError(error instanceof Error ? error.message : t("无法保存报告。"));
      }
    } finally {
      setOperation(undefined);
    }
  };
  const reload = async () => {
    setOperation("reload");
    setError("");
    try {
      const latest = await loadArtifact(id, AbortSignal.timeout(15_000));
      if (
        latest.kind !== "markdown" ||
        !latest.available ||
        !latest.revision ||
        latest.content === undefined
      ) {
        setError(t("暂时无法读取可编辑的报告，当前修改仍保留。"));
        return;
      }
      onUpdate(latest);
      setDraft({
        content: latest.content,
        baseline: latest.content,
        revision: latest.revision,
      });
      setConflict(false);
    } catch (error) {
      setError(
        error instanceof Error ? error.message : t("无法重新载入报告。"),
      );
    } finally {
      setOperation(undefined);
    }
  };

  return (
    <>
      <ArtifactAction
        ref={action}
        label={t("编辑报告")}
        icon={Pencil}
        onClick={open}
        disabled={disabled}
      />
      <Dialog
        open={!!draft}
        disablePointerDismissal={dirty || !!operation}
        onOpenChange={(open, details) => {
          if (open) return;
          if (dirty || operation) details.cancel();
          else setDraft(undefined);
        }}
      >
        <DialogContent
          showCloseButton={false}
          initialFocus={cancelButton}
          finalFocus={action}
          className="h-[min(46rem,calc(100dvh-2rem))] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-4xl"
        >
          <DialogHeader>
            <DialogTitle>{t("编辑报告")}</DialogTitle>
            <DialogDescription className="truncate" title={title}>
              {title}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 min-w-0" inert={!!operation}>
            {draft && (
              <Suspense fallback={<p role="status">{t("正在加载编辑器…")}</p>}>
                <NoteEditor
                  body={draft.content}
                  disabled={false}
                  ariaLabel={t("编辑报告正文")}
                  placeholder={t("使用 Markdown 编辑报告…")}
                  diagnosticScope="workbench_report"
                  onChange={(content) =>
                    setDraft((current) => current && { ...current, content })
                  }
                />
              </Suspense>
            )}
          </div>
          <div className="grid gap-3">
            {conflict && (
              <p role="alert" className="text-destructive">
                {t(
                  "保存失败：报告版本已变更。请先复制要保留的修改，再重新载入最新版本。",
                )}
              </p>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                ref={cancelButton}
                variant="outline"
                disabled={!!operation}
                onClick={() =>
                  dirty ? setConfirmation("discard") : setDraft(undefined)
                }
              >
                {t("取消")}
              </Button>
              {conflict ? (
                <Button
                  disabled={!!operation}
                  onClick={() => setConfirmation("reload")}
                >
                  {operation === "reload"
                    ? t("正在载入…")
                    : t("重新载入最新版本")}
                </Button>
              ) : (
                <Button disabled={!canSave} onClick={() => void save()}>
                  {operation === "save" ? t("正在保存…") : t("保存")}
                </Button>
              )}
            </DialogFooter>
          </div>
          <AlertDialog
            open={!!confirmation}
            onOpenChange={(open) => {
              if (!open) setConfirmation(undefined);
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {confirmation === "reload"
                    ? t("重新载入最新版本？")
                    : t("放弃修改？")}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {confirmation === "reload"
                    ? t("最新版本载入后，未保存的修改将被替换。")
                    : t("未保存的修改将被丢弃，已保存的报告不会变化。")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("继续编辑")}</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    setConfirmation(undefined);
                    if (confirmation === "reload") void reload();
                    else setDraft(undefined);
                  }}
                >
                  {confirmation === "reload" ? t("重新载入") : t("放弃修改")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ArtifactAction({
  ref,
  label,
  icon: Icon,
  onClick,
  disabled,
}: {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Tooltip disableHoverablePopup>
      <TooltipTrigger
        render={<Button variant="ghost" size="icon-sm" />}
        ref={ref}
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="end"
        sideOffset={8}
        className="pointer-events-none data-closed:animate-none motion-reduce:animate-none"
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

const previewImages: Record<string, true> = {
  "image/png": true,
  "image/jpeg": true,
  "image/gif": true,
  "image/webp": true,
  "image/bmp": true,
  "image/avif": true,
};
const previewText: Record<string, true> = {
  "text/plain": true,
  "text/markdown": true,
  "text/csv": true,
  "text/tab-separated-values": true,
  "application/json": true,
};
function ArtifactFile({
  id,
  mediaType,
  filename,
  onUnavailable,
}: {
  id: string;
  mediaType?: string;
  filename: string;
  onUnavailable: () => void;
}) {
  const type = mediaType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const kind = Object.hasOwn(previewImages, type)
    ? "image"
    : type === "application/pdf"
      ? "pdf"
      : Object.hasOwn(previewText, type)
        ? "text"
        : undefined;
  const [file, setFile] = useState<{
    url?: string;
    blob?: Blob;
    text?: string;
  }>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!kind) return;
    const controller = new AbortController();
    let url: string | undefined;
    void api
      .workbenchArtifactFile(id, controller.signal)
      .then(async (blob) => {
        if (controller.signal.aborted) return;
        if (kind === "image") {
          url = URL.createObjectURL(
            blob.type === type ? blob : new Blob([blob], { type }),
          );
          setFile({ url });
        } else if (kind === "pdf") setFile({ blob });
        else {
          const limit = 256 * 1024;
          const text = await blob.slice(0, limit).text();
          controller.signal.throwIfAborted();
          setFile({
            text:
              blob.size > limit
                ? `${text}\n\n${t("…（预览已截断，可导出完整文件）")}`
                : text,
          });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setError(
            error instanceof Error ? error.message : t("无法读取文件。"),
          );
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, type, kind, attempt]);
  if (!kind)
    return (
      <p className="text-muted-foreground">
        {t("此格式不支持预览，可以导出文件。")}
      </p>
    );
  if (error)
    return (
      <DeliveryError
        error={error}
        retry={() => {
          setFile(undefined);
          setError("");
          setAttempt((value) => value + 1);
          onUnavailable();
        }}
      />
    );
  if (!file) return <p role="status">{t("正在读取文件…")}</p>;
  if (file.url)
    return (
      <img
        src={file.url}
        alt={filename}
        className="max-h-[65vh] max-w-full object-contain"
        onError={() => setError(t("无法预览图片，可以导出文件。"))}
      />
    );
  if (file.blob)
    return (
      <Suspense fallback={<p role="status">{t("正在加载 PDF…")}</p>}>
        <WorkbenchPDFPreview blob={file.blob} />
      </Suspense>
    );
  return (
    <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">
      {file.text}
    </pre>
  );
}
