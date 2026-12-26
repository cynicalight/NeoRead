import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Archive, Check, ChevronDown, LoaderCircle, MoreHorizontal, Pin, Plus } from "lucide-react";
import { api, type ChatWorkspace } from "@neoread/api";
import type { DocumentChatSession } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@neoread/ui/components/alert-dialog";
import { Input } from "@neoread/ui/components/input";
import { toast } from "sonner";
import { t } from "../i18n";
import {
  WorkbenchSessionMenuItems,
  type WorkbenchSessionActions,
} from "../workbench/WorkbenchSessionMenu";
import { createDocumentChatSession } from "./create-session";
import { notifyChatSessionsChanged } from "./session-registry";

const statusLabel = (
  status: NonNullable<DocumentChatSession["latestRun"]>["status"],
) =>
  ({
    running: "",
    completed: "",
    failed: t("未完成"),
    cancelled: t("已停止"),
    interrupted: t("已中断"),
  })[status];

export function SessionPicker({
  children,
  documentId,
  sessions,
  current,
  provider,
  running = false,
  showAll,
  onShowAllChange,
  onChange,
  onRefresh,
}: {
  children?: ReactNode;
  documentId: string;
  sessions: DocumentChatSession[];
  current?: DocumentChatSession;
  provider: string;
  running?: boolean;
  showAll: boolean;
  onShowAllChange: (all: boolean) => void;
  onChange: (id: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [renaming, setRenaming] = useState<DocumentChatSession>();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<DocumentChatSession>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [workspaces, setWorkspaces] = useState<ChatWorkspace[]>([]);
  const visible = useMemo(() => open
    ? [...sessions].sort((a, b) =>
        Number(!!a.archived) - Number(!!b.archived) ||
        Number(!!b.pinned) - Number(!!a.pinned) ||
        b.updatedAt.localeCompare(a.updatedAt),
      )
    : [], [open, sessions]);
  useEffect(() => {
    if (!menuOpen) return;
    const controller = new AbortController();
    void api.chatWorkspaces(controller.signal).then(
      (list) => {
        if (!controller.signal.aborted) setWorkspaces(list);
      },
      () => {
        if (!controller.signal.aborted) toast.error(t("无法更新工作区。"));
      },
    );
    return () => controller.abort();
  }, [menuOpen]);

  const perform = async (action: () => Promise<void>) => {
    if (saving) return;
    setSaving(true);
    try {
      await action();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const refresh = async () => {
    notifyChatSessionsChanged();
    await onRefresh();
  };
  const update = (
    session: DocumentChatSession,
    patch: Parameters<typeof api.updateChatSession>[2],
  ) => void perform(async () => {
    await api.updateChatSession("", session.id, patch);
    setRenaming(undefined);
    await refresh();
  });
  const remove = (session: DocumentChatSession) => void perform(async () => {
    await api.deleteChatSession("", session.id);
    setDeleting(undefined);
    await refresh();
    if (session.id === current?.id)
      onChange(sessions.find((s) => s.id !== session.id && !s.archived)?.id ?? "");
  });
  const actions: WorkbenchSessionActions = {
    onRename: (session) => {
      setOpen(false);
      setName(session.title);
      setRenaming(session);
    },
    onFork: (session) => void perform(async () => {
      const fork = await api.forkChatSession(session.id);
      setOpen(false);
      // A fork ends at the last saved answer. The current document may
      // appear only in an unfinished turn that wasn't copied.
      if (!showAll && fork.documentId !== documentId &&
          !fork.relatedDocumentIds?.includes(documentId)) {
        onShowAllChange(true);
        notifyChatSessionsChanged();
      } else await refresh();
      onChange(fork.id);
    }),
    onPin: (session) => update(session, { pinned: !session.pinned }),
    onArchive: (session) => update(session, { archived: !session.archived }),
    onMove: (session, workspaceId) => update(session, { workspaceId }),
    onDelete: (session) => {
      setOpen(false);
      setDeleting(session);
    },
  };
  const defaultDirectory = workspaces.find((workspace) => workspace.isDefault)?.directory;
  const busy = (session: DocumentChatSession) =>
    (session.id === current?.id && running) || session.latestRun?.status === "running";
  const menu = (session: DocumentChatSession, label: string) => (
    <DropdownMenu onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-xs" disabled={saving} aria-label={label} />}
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="workbench-action-menu">
        <WorkbenchSessionMenuItems
          kind="dropdown"
          session={session}
          actions={actions}
          moveChoices={workspaces.filter(
            ({ directory }) => directory !== (session.workDirectory ?? defaultDirectory),
          )}
          busy={busy(session)}
          forking={saving}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <div className="pointer-events-none absolute inset-x-3 top-2 z-10 min-w-0">
      <div className="flex min-w-0 items-center gap-1 [&>button]:pointer-events-auto">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button
                variant="outline"
                className="h-8 min-w-0 flex-1 justify-between bg-background dark:bg-background dark:hover:bg-muted"
                aria-label={t("选择会话")}
              />
            }
          >
            <span className="truncate">{current?.title ?? t("新会话")}</span>
            <ChevronDown className="text-muted-foreground" />
          </PopoverTrigger>
          <PopoverContent align="start" className="max-h-[min(26rem,var(--available-height))] max-w-[calc(100vw-1.5rem)] gap-1 p-1.5">
            <PopoverTitle className="sr-only">{t("选择会话")}</PopoverTitle>
            <div className="flex gap-1">
              {[false, true].map((all) => (
                <Button
                  key={String(all)}
                  size="sm"
                  variant={showAll === all ? "secondary" : "ghost"}
                  className="flex-1"
                  aria-pressed={showAll === all}
                  onClick={() => onShowAllChange(all)}
                >
                  {all ? t("全部") : t("当前文档")}
                </Button>
              ))}
            </div>
            <div className="min-h-0 overflow-y-auto">
              {open && !visible.length && (
                <p className="px-2 py-1 text-sm text-muted-foreground">{t("暂无对话")}</p>
              )}
              {visible.map((session) => (
                <div key={session.id} className="flex min-w-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    className="min-w-0 flex-1 justify-start gap-1.5"
                    title={session.title}
                    aria-current={session.id === current?.id || undefined}
                    onClick={() => {
                      setOpen(false);
                      onChange(session.id);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate text-left">{session.title}</span>
                    {session.archived && <Archive aria-label={t("已归档")} />}
                    {session.pinned && <Pin aria-label={t("已置顶")} />}
                    {busy(session) ? (
                      <LoaderCircle
                        className="animate-spin motion-reduce:animate-none"
                        aria-label={t("运行中")}
                      />
                    ) : session.latestRun ? (
                      <span className="text-xs text-muted-foreground">
                        {statusLabel(session.latestRun.status)}
                      </span>
                    ) : null}
                    {session.id === current?.id && (
                      <Check className="text-picked!" aria-label={t("当前会话")} />
                    )}
                  </Button>
                  {menu(session, t("会话操作：{{title}}", { title: session.title }))}
                </div>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        {children}
        {current && menu(current, t("更多会话操作"))}
        <Button
          variant="ghost"
          size="icon-xs"
          className="bg-background dark:hover:bg-muted disabled:text-muted-foreground disabled:opacity-100"
          aria-label={t("新建会话")}
          disabled={saving}
          onClick={() => void perform(() =>
            createDocumentChatSession(documentId, provider, onRefresh, onChange),
          )}
        >
          <Plus />
        </Button>
      </div>
      <Dialog
        open={!!renaming}
        onOpenChange={(next) => {
          if (!next && !saving) setRenaming(undefined);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("重命名会话")}</DialogTitle>
          </DialogHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (renaming && name.trim()) update(renaming, { title: name.trim() });
            }}
          >
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              aria-label={t("会话名称")}
              autoFocus
            />
            <Button type="submit" disabled={saving || !name.trim()}>
              {t("保存")}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={!!deleting}
        onOpenChange={(next) => {
          if (!next && !saving) setDeleting(undefined);
        }}
      >
        <AlertDialogContent showCloseButton={!saving}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("删除会话？")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("“{{title}}”中的所有对话将被删除，且无法恢复。", {
                title: deleting?.title,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="action">
            <AlertDialogAction
              variant="destructive"
              disabled={saving || (deleting && busy(sessions.find((s) => s.id === deleting.id) ?? deleting))}
              onClick={(event) => {
                event.preventDefault();
                if (deleting) remove(deleting);
              }}
            >
              {t("删除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
