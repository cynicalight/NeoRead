import { useId, useState } from "react";
import {
  Check,
  ChevronDown,
  File,
  FileImage,
  FileText,
  Folder,
  FolderPlus,
  Folders,
} from "lucide-react";
import type { WorkbenchArtifact } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { t } from "../i18n";
import { relativeTime } from "../papers/format";
import type { WorkbenchWorkspaceGroup } from "./WorkbenchSidebar";

/** The workspace picker below the home composer. The outputs page reuses it
 *  as a filter with an "all workspaces" entry instead of "add workspace". */
export function WorkbenchWorkspaceMenu({
  groups,
  value,
  adding = false,
  onChange,
  onAdd,
  all,
}: {
  groups: Pick<WorkbenchWorkspaceGroup, "key" | "name">[];
  value: string;
  adding?: boolean;
  onChange: (key: string) => void;
  onAdd?: () => void;
  /** Adds an entry that selects every workspace under this key and label. */
  all?: { key: string; name: string };
}) {
  const current =
    (all?.key === value ? all : undefined) ??
    groups.find((group) => group.key === value) ??
    groups[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="workbench-home-workspace"
            aria-label={t("选择工作区：{{name}}", {
              name: current?.name ?? "",
            })}
          />
        }
      >
        <Folder aria-hidden="true" />
        <span className="min-w-0 truncate">{current?.name}</span>
        <ChevronDown aria-hidden="true" className="opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="workbench-action-menu">
        {groups.map((group) => (
          <DropdownMenuItem key={group.key} onClick={() => onChange(group.key)}>
            <Folder aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{group.name}</span>
            {group.key === current?.key && <Check aria-hidden="true" />}
          </DropdownMenuItem>
        ))}
        {all && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onChange(all.key)}>
              <Folders aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{all.name}</span>
              {all.key === current?.key && <Check aria-hidden="true" />}
            </DropdownMenuItem>
          </>
        )}
        {onAdd && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={adding} onClick={onAdd}>
              <FolderPlus aria-hidden="true" />
              {t("添加工作区")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function artifactExtension(item: WorkbenchArtifact) {
  if (item.kind === "markdown") return "MD";
  const extension = /\.([a-z0-9]{1,5})$/i.exec(item.filename ?? "")?.[1];
  return extension?.toUpperCase() ?? "";
}

/** The three newest outputs; their content stays on the outputs page. */
export function WorkbenchRecentArtifacts({
  items,
  onOpen,
  onViewAll,
}: {
  items: WorkbenchArtifact[];
  onOpen: (id: string) => void;
  onViewAll: () => void;
}) {
  const recent = [...items]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);
  const headingId = useId();
  const [now] = useState(Date.now);
  if (!recent.length) return null;
  return (
    <section className="workbench-recent" aria-labelledby={headingId}>
      <header className="workbench-recent-header">
        <h2 id={headingId}>{t("最近产出")}</h2>
        <Button variant="ghost" size="xs" onClick={onViewAll}>
          {t("查看全部")}
        </Button>
      </header>
      <ul className="workbench-recent-grid">
        {recent.map((item) => {
          const Icon =
            item.kind === "markdown"
              ? FileText
              : item.mediaType?.startsWith("image/")
                ? FileImage
                : File;
          return (
            <li key={item.id}>
              <Button
                variant="ghost"
                className="workbench-recent-card"
                title={item.title}
                onClick={() => onOpen(item.id)}
              >
                <span className="workbench-recent-thumb" aria-hidden="true">
                  <Icon />
                  <span>{artifactExtension(item)}</span>
                </span>
                <span className="workbench-recent-title">{item.title}</span>
                <time
                  className="workbench-recent-time"
                  dateTime={item.createdAt}
                >
                  {relativeTime(item.createdAt, now)}
                </time>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
