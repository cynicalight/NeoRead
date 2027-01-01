import { useEffect, useId, useRef, useState } from "react";
import { api, type ChatSessionPatch, type ChatWorkspace } from "@neoread/api";
import { SearchInput } from "../SearchInput";
import { notifyChatSessionsChanged } from "./session-registry";
import { clearNextPermission, selectNextPermission, useNextPermission } from "./next-permission";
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
import { Check, Folder, FolderPlus, ShieldAlert, ShieldCheck, ShieldHalf } from "lucide-react";
import type { DocumentChatSession, WorkPermission } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { Popover, PopoverContent, PopoverTitle } from "@neoread/ui/components/popover";
import { toast } from "sonner";
import { t } from "../i18n";

type ManualPermission = Extract<WorkPermission, "default" | "full-access">;
type TrustRequest = ManualPermission | "extensions";

function permissionLabel(value: WorkPermission) {
  switch (value) {
    case "read-only": return t("仅可查看");
    case "workspace-write": return t("受限文件编辑");
    case "default": return t("默认权限");
    case "full-access": return t("完全权限");
  }
}

const manualPermissions = ["default", "full-access"] as const;

export function WorkspacePermissionPicker({
  session,
  draft = false,
  disabled,
  onChange,
}: {
  session: Pick<DocumentChatSession, "workPermission" | "workDirectory" | "workExtensions">;
  draft?: boolean;
  disabled: boolean;
  onChange: (patch: ChatSessionPatch) => void;
}) {
  const [pending, setPending] = useState<TrustRequest>();
  const [defaultDirectory, setDefaultDirectory] = useState("");
  const [resolving, setResolving] = useState(false);
  const requestTrust = async (permission: ManualPermission) => {
    if (permission === "full-access" && !session.workDirectory) {
      setResolving(true);
      try {
        setDefaultDirectory((await api.defaultChatWorkDirectory()).directory);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("无法更新工作区。"));
        return;
      } finally {
        setResolving(false);
      }
    }
    setPending(permission);
  };
  const current = session.workPermission ?? "read-only";
  const legacy = current === "read-only" || current === "workspace-write";
  const PermissionIcon = current === "full-access" ? ShieldAlert : legacy ? ShieldHalf : ShieldCheck;
  const label = permissionLabel(current);
  const description = t("{{prefix}}，当前为{{permission}}", {
    prefix: t("工作区权限"),
    permission: label,
  });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size={draft ? "sm" : "icon-xs"}
              className={
                draft
                  ? "h-7 max-w-[calc(100cqw-7rem)] px-1.5 text-muted-foreground hover:text-foreground"
                  : "size-7 shrink-0 text-muted-foreground hover:text-foreground"
              }
              aria-label={description}
              title={label}
              disabled={disabled || resolving}
            />
          }
        >
          <PermissionIcon className="size-4" />
          {draft && <span className="truncate">{label}</span>}
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="w-72 max-w-[calc(100vw-2rem)]">
          {legacy && (
            <p className="px-2 py-1 text-xs text-muted-foreground">{description}</p>
          )}
          <DropdownMenuRadioGroup
            value={current}
            onValueChange={(next) => {
              const selected = manualPermissions.find((value) => value === next);
              if (!selected || disabled || selected === current) return;
              if (!draft && (legacy || selected === "full-access")) void requestTrust(selected);
              else onChange({ workPermission: selected });
            }}
          >
            {manualPermissions.map((value) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                aria-label={permissionLabel(value)}
                closeOnClick
                disabled={disabled}
              >
                {value === "default" ? <ShieldCheck /> : <ShieldAlert />}
                <span className="min-w-0 whitespace-normal">
                  {permissionLabel(value)}
                  <span className="block text-xs text-muted-foreground">
                    {value === "default"
                      ? t("敏感操作前询问。")
                      : t("读写文件、运行命令和联网时不询问。")}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {!draft && current === "full-access" && session.workDirectory && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                closeOnClick
                checked={!!session.workExtensions}
                disabled={disabled}
                onCheckedChange={(checked) => {
                  if (disabled) return;
                  if (checked) setPending("extensions");
                  else onChange({ workExtensions: false });
                }}
              >
                {t("信任项目扩展和 MCP")}
              </DropdownMenuCheckboxItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {pending && (
        <WorkspaceTrustDialog
          permission={pending}
          directory={session.workDirectory ?? defaultDirectory}
          disabled={disabled}
          onCancel={() => setPending(undefined)}
          onConfirm={(workExtensions) => {
            if (disabled) return;
            setPending(undefined);
            if (pending === "default") onChange({ workPermission: pending });
            else onChange({
              ...(pending === "full-access" && { workPermission: pending }),
              workExtensions,
              ...(!session.workDirectory && { workDirectory: defaultDirectory }),
              trustedDirectory: session.workDirectory ?? defaultDirectory,
            });
          }}
        />
      )}
    </>
  );
}

export function WorkspaceTrustDialog({
  permission,
  directory,
  disabled,
  sending,
  onCancel,
  onConfirm,
}: {
  permission: TrustRequest;
  directory: string;
  disabled: boolean;
  sending?: boolean;
  onCancel: () => void;
  onConfirm: (workExtensions: boolean) => void;
}) {
  const [extensions, setExtensions] = useState(permission === "extensions");
  const extensionId = useId();
  const extensionLabel = t("信任项目扩展和 MCP");
  const extensionWarning = t("项目配置可在当前系统账号下运行代码。仅在了解并信任此目录时启用。");
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("允许「{{permission}}」？", {
              permission: permission === "extensions" ? extensionLabel : permissionLabel(permission),
            })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {permission === "extensions"
              ? extensionWarning
              : permission === "default"
                ? t("将解除原有文件限制。获准的命令可访问工作区外的文件和网络。")
                : t("Agent 可用当前系统账号读写工作区外的文件、运行本机命令和联网，后续不会逐条确认。")}
            <span className="mt-2 block max-h-28 overflow-auto break-all [scrollbar-width:none]">
              {directory || t("默认工作区")}
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {permission === "full-access" && directory && (
          <div className="flex items-start gap-2 text-sm">
            <Checkbox
              id={extensionId}
              className="mt-0.5"
              aria-label={extensionLabel}
              checked={extensions}
              onCheckedChange={setExtensions}
              disabled={disabled}
            />
            <label htmlFor={extensionId}>
              {extensionLabel}
              <span className="mt-1 block text-xs text-muted-foreground">{extensionWarning}</span>
            </label>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
          <AlertDialogAction disabled={disabled} onClick={() => onConfirm(extensions)}>
            {sending ? t("信任并发送") : t("信任并允许")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function WorkspacePicker({
  session,
  disabled,
  editingNextTurn = false,
  onRefresh,
  onPrepare,
  onSaving,
}: {
  disabled: boolean;
  onRefresh: () => Promise<void>;
  onSaving?: (saving: boolean) => void;
  editingNextTurn?: boolean;
} & (
  | { session: DocumentChatSession; onPrepare?: never }
  | { session?: undefined; onPrepare: () => Promise<DocumentChatSession> }
)) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [workspaces, setWorkspaces] = useState<ChatWorkspace[]>([]);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const compositionEndedAt = useRef<number>(-Infinity);
  const directory = session?.workDirectory;
  // Unassigned sessions receive the default workspace on their next run.
  const workspaceName = directory
    ? (workspaces.find((item) => item.directory === directory)?.name ??
      directory.split(/[/\\]/).filter(Boolean).at(-1) ??
      directory)
    : t("默认工作区");
  const chooseDirectory =
    window.neoreadDesktop?.chooseChatWorkDirectory ??
    (async () => (await api.chooseChatWorkDirectory()).directory);
  const locked = disabled || busy;
  const next = useNextPermission((choices) => session && choices[session.id]);
  const permission = next ?? session ?? { workPermission: "default" as const };

  useEffect(() => {
    if (!directory) return;
    const controller = new AbortController();
    void api.chatWorkspaces(controller.signal).then(
      (entries) => {
        if (!controller.signal.aborted) setWorkspaces(entries);
      },
      () => {},
    );
    return () => controller.abort();
  }, [directory]);

  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t("无法更新工作区。"),
      );
    } finally {
      setBusy(false);
    }
  };
  const save = async (patch: ChatSessionPatch) => {
    onSaving?.(true);
    try {
      const record = session ?? await onPrepare();
      if (patch.trustedDirectory && record.workDirectory &&
          record.workDirectory !== patch.trustedDirectory)
        throw new Error(t("工作区或权限已变化，请重新确认。"));
      await api.updateChatSession("", record.id, patch);
      clearNextPermission(record.id);
      setOpen(false);
      notifyChatSessionsChanged();
      await onRefresh();
    } finally {
      onSaving?.(false);
    }
  };
  const openChooser = (control: HTMLButtonElement) => {
    if (open && control === anchor) {
      setOpen(false);
      return;
    }
    setAnchor(control);
    setQuery("");
    void perform(async () => {
      setWorkspaces(await api.chatWorkspaces());
      setOpen(true);
    });
  };
  const activate = (workspace: ChatWorkspace) =>
    void perform(() => save({ workspaceId: workspace.id }));
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visible = !terms.length ? workspaces : workspaces.filter((workspace) =>
    terms.every((term) =>
      `${workspace.name} ${workspace.directory}`
        .toLocaleLowerCase()
        .includes(term),
    ),
  );

  return (
    <>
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
            directory
              ? `${workspaceName}\n${directory}`
              : t("发送时使用默认工作区")
          }
          disabled={locked}
          onClick={(event) => openChooser(event.currentTarget)}
        >
          <Folder className="size-3.5" />
        </Button>
        <WorkspacePermissionPicker
          key={`${session?.id ?? ""}:${directory ?? ""}:${permission.workPermission ?? ""}`}
          session={permission}
          disabled={busy || (disabled && !editingNextTurn)}
          onChange={(patch) => {
            if (session && (editingNextTurn || next)) selectNextPermission(session, patch);
            else void perform(() => save(patch));
          }}
        />
      </div>
      <Popover open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <PopoverContent
          anchor={anchor}
          align="start"
          side="top"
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
                const first = visible[0];
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229 &&
                  // Safari can deliver the IME confirmation Enter just after compositionend.
                  event.timeStamp - compositionEndedAt.current >= 16 &&
                  first &&
                  !disabled &&
                  !busy
                ) {
                  event.preventDefault();
                  activate(first);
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
                if (selected) await save({ workDirectory: selected });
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
