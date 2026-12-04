import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  Folder,
  FolderPlus,
  ShieldAlert,
  ShieldCheck,
  ShieldHalf,
} from "lucide-react";
import { api } from "@neoread/api";
import type { DocumentChatSession, WorkPermission } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
} from "@neoread/ui/components/popover";
import { toast } from "sonner";

type Workspace = Awaited<ReturnType<typeof api.chatWorkspaces>>[number];
type ModePatch = Parameters<typeof api.updateChatSession>[2];

const workPermissions = [
  { value: "read-only", label: "仅可查看", icon: ShieldCheck },
  { value: "workspace-write", label: "工作区内修改", icon: ShieldHalf },
  { value: "full-access", label: "完全权限", icon: ShieldAlert },
] satisfies {
  value: WorkPermission;
  label: string;
  icon: typeof ShieldCheck;
}[];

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
  const permission =
    workPermissions.find(({ value }) => value === session.workPermission) ??
    workPermissions[2];
  const PermissionIcon = permission.icon;
  const directory = session.workDirectory;
  const workspaceName =
    workspaces.find((item) => item.directory === directory)?.name ??
    directory?.split(/[/\\]/).filter(Boolean).at(-1) ??
    "工作区";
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
        aria-label="会话模式"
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
              size="xs"
              className="min-w-0 flex-1 justify-start gap-1.5 px-2 text-muted-foreground hover:text-foreground"
              aria-label={`切换工作区，当前为${workspaceName}`}
              aria-haspopup="dialog"
              title={directory}
              disabled={disabled || busy}
              onClick={(event) => openWork(event.currentTarget)}
            >
              <Folder className="size-3.5" />
              <span className="min-w-0 truncate">{workspaceName}</span>
              <ChevronDown className="size-3 opacity-70" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                    aria-label={`Work 权限，当前为${permission.label}`}
                    title={permission.label}
                    disabled={disabled || busy}
                  />
                }
              >
                <PermissionIcon className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end" className="min-w-40">
                <DropdownMenuRadioGroup
                  value={permission.value}
                  onValueChange={(value) => {
                    const selected = workPermissions.find(
                      (option) => option.value === value,
                    );
                    if (
                      selected &&
                      selected.value !== permission.value &&
                      !disabled &&
                      !busy
                    ) {
                      void perform(() =>
                        save({ workPermission: selected.value }),
                      );
                    }
                  }}
                >
                  {workPermissions.map(({ value, label, icon: Icon }) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      <Icon />
                      {label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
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
            选择工作区
          </PopoverTitle>
          {workspaces.length > 1 && (
            <Input
              ref={search}
              aria-label="搜索工作区"
              placeholder="搜索工作区"
              className="h-8"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229 &&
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
                    {selected && <Check className="size-3.5" />}
                  </Button>
                );
              })}
            </div>
          ) : query.trim() ? (
            <p
              className="px-2 py-2 text-xs text-muted-foreground"
              role="status"
            >
              没有匹配的工作区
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
            添加工作区
          </Button>
        </PopoverContent>
      </Popover>
    </>
  );
}
