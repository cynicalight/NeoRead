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
const fullAccess = () =>
  ({
    value: "full-access",
    label: t("完全权限"),
    icon: ShieldAlert,
  }) satisfies PermissionOption;
const workPermissions = () =>
  [
    { value: "read-only", label: t("仅可查看"), icon: ShieldCheck },
    { value: "workspace-write", label: t("工作区内修改"), icon: ShieldHalf },
    fullAccess(),
  ] satisfies PermissionOption[];

export function WorkspacePermissionPicker({
  value,
  disabled,
  ariaPrefix,
  onChange,
}: {
  value?: WorkPermission;
  disabled: boolean;
  ariaPrefix?: string;
  onChange: (value: WorkPermission) => void;
}) {
  const options = workPermissions();
  const permission =
    options.find((option) => option.value === value) ?? fullAccess();
  const PermissionIcon = permission.icon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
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
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-64">
        <DropdownMenuRadioGroup
          value={permission.value}
          onValueChange={(next) => {
            const selected = options.find((option) => option.value === next);
            if (selected && selected.value !== permission.value && !disabled)
              onChange(selected.value);
          }}
        >
          {options.map(({ value, label, icon: Icon }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <Icon />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <p className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">
          {t("三档命令均可联网。仅可查看限制文件写入，但仍可能发送数据或更改远端内容。")}
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
