import { useState } from "react";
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
import type { WorkPermission } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { t } from "../i18n";

type PermissionOption = {
  value: WorkPermission;
  label: string;
  icon: typeof ShieldCheck;
};

export function WorkspacePermissionPicker({
  value,
  directory,
  draft = false,
  disabled,
  ariaPrefix,
  onChange,
}: {
  value?: WorkPermission;
  directory: string;
  draft?: boolean;
  disabled: boolean;
  ariaPrefix?: string;
  onChange: (value: WorkPermission, trustedDirectory?: string) => void;
}) {
  const [approval, setApproval] = useState<PermissionOption | null>(null);
  const options = [
    { value: "read-only", label: t("仅可查看"), icon: ShieldCheck },
    {
      value: "workspace-write",
      label: t("仅编辑工作区文件"),
      icon: ShieldHalf,
    },
    {
      value: "workspace-native",
      label: t("工作区内修改（同完全权限）"),
      icon: ShieldAlert,
    },
    { value: "full-access", label: t("完全权限"), icon: ShieldAlert },
  ] as const satisfies readonly PermissionOption[];
  const permission =
    options.find((option) => option.value === value) ?? options[0];
  const PermissionIcon = permission.icon;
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
              aria-label={t("{{prefix}}，当前为{{permission}}", {
                prefix: ariaPrefix ?? t("工作区权限"),
                permission: permission.label,
              })}
              title={permission.label}
              disabled={disabled}
            />
          }
        >
          <PermissionIcon className="size-4" />
          {draft && <span className="truncate">{permission.label}</span>}
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="min-w-40">
          <DropdownMenuRadioGroup
            value={permission.value}
            onValueChange={(next) => {
              const selected = options.find((option) => option.value === next);
              if (!selected || disabled || next === permission.value) return;
              if (
                !draft &&
                (next === "workspace-native" || next === "full-access")
              )
                setApproval(selected);
              else onChange(selected.value);
            }}
          >
            {options.map(({ value, label, icon: Icon }) => (
              <DropdownMenuRadioItem closeOnClick key={value} value={value}>
                <Icon />
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <WorkspaceTrustDialog
        permission={approval?.value}
        directory={directory}
        disabled={disabled}
        onCancel={() => setApproval(null)}
        onConfirm={() => {
          if (approval && !disabled) onChange(approval.value, directory);
          setApproval(null);
        }}
      />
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
  permission?: WorkPermission;
  directory: string;
  disabled: boolean;
  sending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog
      open={!!permission}
      onOpenChange={(open) => !open && onCancel()}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("信任此工作区并授予完全权限？")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            <span className="mb-2 block max-h-28 overflow-auto break-all">
              {directory}
            </span>
            {permission === "workspace-native" && (
              <span className="mb-2 block">
                {t(
                  "「工作区内修改」和「完全权限」拥有相同能力。工作区只是默认操作目录，不提供隔离。",
                )}
              </span>
            )}
            {t(
              "Agent、扩展和 MCP 可使用当前系统用户的权限运行本机命令、联网、读写工作区外的文件。此会话不会逐次请求确认。",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("取消")}</AlertDialogCancel>
          <AlertDialogAction disabled={disabled} onClick={onConfirm}>
            {sending ? t("信任并发送") : t("信任此工作区")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
