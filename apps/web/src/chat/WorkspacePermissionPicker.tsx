import { useId, useState } from "react";
import type { api } from "@neoread/api";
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
import { ShieldAlert, ShieldCheck, ShieldHalf } from "lucide-react";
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
import { t } from "../i18n";

export type WorkspacePermissionPatch = Pick<
  Parameters<typeof api.updateChatSession>[2],
  "workPermission" | "trustedDirectory" | "workExtensions"
>;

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
  ariaPrefix,
  disabled,
  onChange,
}: {
  session: Pick<DocumentChatSession, "workPermission" | "workDirectory" | "workExtensions">;
  draft?: boolean;
  ariaPrefix?: string;
  disabled: boolean;
  onChange: (patch: WorkspacePermissionPatch) => void;
}) {
  const [pending, setPending] = useState<TrustRequest>();
  const current = session.workPermission ?? "read-only";
  const legacy = current === "read-only" || current === "workspace-write";
  const PermissionIcon = current === "full-access" ? ShieldAlert : legacy ? ShieldHalf : ShieldCheck;
  const label = permissionLabel(current);
  const description = t("{{prefix}}，当前为{{permission}}", {
    prefix: ariaPrefix ?? t("工作区权限"),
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
              disabled={disabled}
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
              if (!draft && (legacy || selected === "full-access")) setPending(selected);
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
          directory={session.workDirectory ?? ""}
          disabled={disabled}
          onCancel={() => setPending(undefined)}
          onConfirm={(workExtensions) => {
            if (disabled) return;
            setPending(undefined);
            if (pending === "default") onChange({ workPermission: pending });
            else onChange({
              ...(pending === "full-access" && { workPermission: pending }),
              workExtensions,
              trustedDirectory: session.workDirectory,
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
