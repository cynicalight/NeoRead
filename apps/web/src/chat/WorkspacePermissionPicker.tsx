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

type PermissionOption = {
  value: WorkPermission;
  label: string;
  icon: typeof ShieldCheck;
};
const fullAccess = {
  value: "full-access",
  label: "完全权限",
  icon: ShieldAlert,
} satisfies PermissionOption;
const workPermissions = [
  { value: "read-only", label: "仅可查看", icon: ShieldCheck },
  { value: "workspace-write", label: "工作区内修改", icon: ShieldHalf },
  fullAccess,
] satisfies PermissionOption[];

export function WorkspacePermissionPicker({
  value,
  disabled,
  ariaPrefix = "工作区权限",
  onChange,
}: {
  value?: WorkPermission;
  disabled: boolean;
  ariaPrefix?: string;
  onChange: (value: WorkPermission) => void;
}) {
  const permission =
    workPermissions.find((option) => option.value === value) ??
    fullAccess;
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
            aria-label={`${ariaPrefix}，当前为${permission.label}`}
            title={permission.label}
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
            const selected = workPermissions.find(
              (option) => option.value === next,
            );
            if (selected && selected.value !== permission.value && !disabled)
              onChange(selected.value);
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
  );
}
