import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Folder, FolderPlus } from "lucide-react";
import { api } from "@neoread/api";
import type { DocumentChatSession } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { SearchInput } from "../SearchInput";
import { WorkspacePermissionPicker } from "./WorkspacePermissionPicker";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
} from "@neoread/ui/components/popover";
import { toast } from "sonner";
import { t } from "../i18n";

type Workspace = Awaited<ReturnType<typeof api.chatWorkspaces>>[number];
type ModePatch = Parameters<typeof api.updateChatSession>[2];

export function SessionModePicker({
  session,
  disabled,
  onRefresh,
  workContext,
}: {
  session: DocumentChatSession;
  disabled: boolean;
  onRefresh: () => Promise<void>;
  workContext?: HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const mode = session.mode ?? "chat";
  const compositionEndedAt = useRef(-Infinity);
  const directory = session.workDirectory;
  const workspaceName =
    workspaces.find((item) => item.directory === directory)?.name ??
    directory?.split(/[/\\]/).filter(Boolean).at(-1) ??
    t("工作区");
  const chooseDirectory =
    window.neoreadDesktop?.chooseChatWorkDirectory ??
    (async () => (await api.chooseChatWorkDirectory()).directory);

  useEffect(() => {
    if (mode !== "work" || !workContext) return;
    const controller = new AbortController();
    void api.chatWorkspaces(controller.signal).then(
      (entries) => {
        if (!controller.signal.aborted) setWorkspaces(entries);
      },
      () => {},
    );
    return () => controller.abort();
  }, [mode, directory, workContext]);

  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = async (patch: ModePatch) => {
    await api.updateChatSession(session.documentId, session.id, patch);
    setOpen(false);
    await onRefresh();
  };
  const openWork = (control: HTMLButtonElement) => {
    if (open && control === anchor) {
      setOpen(false);
      return;
    }
    setAnchor(control);
    setQuery("");
    void perform(async () => {
      const entries = await api.chatWorkspaces();
      setWorkspaces(entries);
      if (mode === "chat" && entries.length === 0) {
        try {
          await save({ mode: "work" });
        } catch (error) {
          setOpen(true);
          throw error;
        }
      } else {
        setOpen(true);
      }
    });
  };
  const activate = (workspace: Workspace) =>
    void perform(() => save({ mode: "work", workspaceId: workspace.id }));
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visible = workspaces.filter((workspace) =>
    terms.every((term) =>
      `${workspace.name} ${workspace.directory}`
        .toLocaleLowerCase()
        .includes(term),
    ),
  );

  return (
    <>
      <div
        className="pointer-events-auto inline-flex shrink-0 rounded-md border bg-background p-0.5"
        role="group"
        aria-label={t("会话模式")}
      >
        <Button
          type="button"
          size="xs"
          variant={mode === "chat" ? "secondary" : "ghost"}
          aria-pressed={mode === "chat"}
          disabled={disabled || busy}
          onClick={() => {
            if (mode !== "chat") void perform(() => save({ mode: "chat" }));
          }}
        >
          Chat
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === "work" ? "secondary" : "ghost"}
          aria-pressed={mode === "work"}
          aria-haspopup="dialog"
          title={directory}
          disabled={disabled || busy}
          onClick={(event) => openWork(event.currentTarget)}
        >
          Work
        </Button>
      </div>
      {mode === "work" &&
        workContext &&
        createPortal(
          <div className="flex min-w-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-foreground"
              aria-label={t("切换工作区，当前为{{workspace}}", {
                workspace: workspaceName,
              })}
              aria-haspopup="dialog"
              title={
                directory ? `${workspaceName}\n${directory}` : workspaceName
              }
              disabled={disabled || busy}
              onClick={(event) => openWork(event.currentTarget)}
            >
              <Folder className="size-3.5" />
            </Button>
            {directory && (
              <WorkspacePermissionPicker
                key={directory}
                directory={directory}
                value={session.workPermission}
                ariaPrefix={t("Work 权限")}
                disabled={disabled || busy}
                onChange={(workPermission, trustedDirectory) =>
                  void perform(() => save({ workPermission, trustedDirectory }))
                }
              />
            )}
          </div>,
          workContext,
        )}
      <Popover open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <PopoverContent
          anchor={anchor}
          align="start"
          side={workContext?.contains(anchor) ? "top" : "bottom"}
          sideOffset={7}
          className="w-64 max-w-[calc(100vw-1.5rem)] gap-1.5 p-1.5"
          initialFocus={workspaces.length > 1 ? search : undefined}
          finalFocus={() => anchor}
        >
          <PopoverTitle className="px-2 pt-1 text-xs text-muted-foreground">
            {t("选择工作区")}
          </PopoverTitle>
          {workspaces.length > 1 && (
            <SearchInput
              ref={search}
              icon
              aria-label={t("搜索工作区")}
              placeholder={t("搜索工作区")}
              value={query}
              onClear={() => setQuery("")}
              onChange={(event) => setQuery(event.target.value)}
              onCompositionEnd={(event) => {
                compositionEndedAt.current = event.timeStamp;
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229 &&
                  event.timeStamp - compositionEndedAt.current >= 16 &&
                  visible[0] &&
                  !disabled &&
                  !busy
                ) {
                  event.preventDefault();
                  activate(visible[0]);
                }
              }}
            />
          )}
          {visible.length > 0 ? (
            <div className="grid max-h-52 gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {visible.map((workspace) => {
                const selected = workspace.directory === directory;
                const sameName = workspaces.some(
                  (other) =>
                    other.id !== workspace.id && other.name === workspace.name,
                );
                return (
                  <Button
                    key={workspace.id}
                    variant={selected ? "secondary" : "ghost"}
                    className="h-auto min-w-0 justify-start px-2 py-1.5 text-left"
                    disabled={disabled || busy}
                    title={workspace.directory}
                    aria-pressed={selected}
                    onClick={() => activate(workspace)}
                  >
                    <Folder className="size-3.5 text-muted-foreground" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{workspace.name}</span>
                      {sameName && (
                        <span className="truncate text-xs text-muted-foreground">
                          {workspace.directory}
                        </span>
                      )}
                    </span>
                    {selected && <Check className="size-3.5 text-picked!" />}
                  </Button>
                );
              })}
            </div>
          ) : query.trim() ? (
            <p
              className="px-2 py-2 text-xs text-muted-foreground"
              role="status"
            >
              {t("没有匹配的工作区")}
            </p>
          ) : null}
          <Button
            variant="ghost"
            className="justify-start border-t border-border/70 px-2 font-normal text-muted-foreground"
            disabled={disabled || busy}
            onClick={() =>
              void perform(async () => {
                const selected = await chooseDirectory();
                if (selected)
                  await save({ mode: "work", workDirectory: selected });
              })
            }
          >
            <FolderPlus className="size-3.5" />
            {t("添加工作区")}
          </Button>
        </PopoverContent>
      </Popover>
    </>
  );
}
