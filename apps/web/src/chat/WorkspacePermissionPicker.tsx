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
const workPermissions = () =>
  [
    { value: "read-only", label: t("仅可查看"), icon: ShieldCheck },
    { value: "workspace-write", label: t("工作区内修改"), icon: ShieldHalf },
    { value: "full-access", label: t("完全权限"), icon: ShieldAlert },
  ] as const satisfies readonly PermissionOption[];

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
    options.find((option) => option.value === value) ?? options[0];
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
            title={permission.value === "workspace-write"
              ? t("可在工作区内编辑、受控下载公开文件并导入 PDF 或 EPUB，不能运行命令")
              : permission.label}
            disabled={disabled}
          />
        }
      >
        <PermissionIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="min-w-40">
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
