import { useEffect, useId, useState, type ReactNode } from "react";
import {
  Archive,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  MessageCirclePlus,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  SquarePen,
  Trash2,
} from "lucide-react";
import type { DocumentChatSession } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@neoread/ui/components/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@neoread/ui/components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { WorkbenchLogo } from "../LibraryWorkbenchButton";
import { SidebarQuickFindButton } from "../SidebarQuickFindButton";
import { SidebarToggleButton } from "../SidebarToggleButton";
import { libraryModes } from "../LibraryModeSwitcher";
import { libraryMode, useReaderStore } from "../store";
import { t, locale } from "../i18n";
import { relativeTime } from "../papers/format";
import {
  WorkbenchSessionMenuItems,
  type WorkbenchSessionActions,
  type WorkbenchSessionWorkspaceChoice,
} from "./WorkbenchSessionMenu";

const actionTooltip = {
  side: "bottom",
  align: "end",
  sideOffset: 8,
  role: "tooltip",
  className:
    "pointer-events-none data-closed:animate-none motion-reduce:animate-none",
} as const;

export type WorkbenchWorkspaceGroup = {
  key: string;
  name: string;
  id?: string;
  isDefault?: boolean;
  directory?: string;
  sessions: DocumentChatSession[];
};

type WorkbenchSidebarProps = {
  active: boolean;
  groups: WorkbenchWorkspaceGroup[];
  workspaceKey: string;
  activeSessionId?: string;
  draftActive: boolean;
  loading: boolean;
  adding: boolean;
  workspaceChoices: WorkbenchSessionWorkspaceChoice[];
  sessionActions: WorkbenchSessionActions;
  busySessionId?: string;
  forking: boolean;
  onAddWorkspace: () => void;
  onRenameWorkspace: (group: WorkbenchWorkspaceGroup) => void;
  onDeleteWorkspaceSessions?: (group: WorkbenchWorkspaceGroup) => void;
  onRemoveWorkspace: (group: WorkbenchWorkspaceGroup) => void;
  onNew: (key: string) => void;
  onOpen: (session: DocumentChatSession) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onQuickFind: () => void;
  onLibrary?: () => void;
  children?: ReactNode;
  footer: ReactNode;
};

function isPinned(session: DocumentChatSession) {
  return !!session.pinned;
}

function canDeleteWorkspaceSessions(sessions: DocumentChatSession[]) {
  return (
    sessions.length > 0 &&
    !sessions.some((session) => session.latestRun?.status === "running")
  );
}

type SessionRowProps = {
  onOpen: WorkbenchSidebarProps["onOpen"];
  actions: WorkbenchSessionActions;
  session: DocumentChatSession;
  selected: boolean;
  moveChoices: WorkbenchSidebarProps["workspaceChoices"];
  busy: boolean;
  forking: boolean;
  now: number;
};

function SessionRow({
  session,
  selected,
  moveChoices,
  now,
  onOpen,
  actions,
  busy,
  forking,
}: SessionRowProps) {
  const running = session.latestRun?.status === "running";
  const pinLabel = session.pinned ? t("取消置顶") : t("置顶");
  const PinIcon = session.pinned ? PinOff : Pin;
  const age = relativeTime(session.updatedAt, now);
  const pinned = isPinned(session);

  return (
    <li className="workbench-session-row" data-selected={selected || undefined}>
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              className="workbench-session-open"
              aria-label={session.title}
              aria-description={
                [
                  session.automation && t("自动化任务会话"),
                  session.archived && t("已归档"),
                  [running && t("运行中"), pinned && t("已置顶"), age]
                    .filter(Boolean)
                    .join(" "),
                ]
                  .filter(Boolean)
                  .join(locale() === "en-US" ? ", " : "，") || undefined
              }
              aria-current={selected ? "page" : undefined}
              title={session.title}
              onClick={() => onOpen(session)}
            />
          }
        >
          {session.archived && <Archive className="size-3.5 shrink-0 text-muted-foreground" aria-label={t("已归档")} />}
          <span className="workbench-session-title min-w-0 truncate">
            {session.title}
          </span>
          <span className="workbench-session-status" aria-hidden="true">
            {running ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" />
            ) : pinned ? (
              <Pin />
            ) : session.automation ? (
              <CalendarClock />
            ) : null}
          </span>
          {session.automation && <span className="sr-only">{t("自动化")}</span>}
        </ContextMenuTrigger>
        <ContextMenuContent className="workbench-action-menu">
          <WorkbenchSessionMenuItems
            kind="context"
            session={session}
            actions={actions}
            moveChoices={moveChoices}
            busy={busy}
            forking={forking}
          />
        </ContextMenuContent>
      </ContextMenu>
      <div className="workbench-session-actions">
        <DropdownMenu>
          <Tooltip disableHoverablePopup>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("会话操作：{{title}}", {
                        title: session.title,
                      })}
                    />
                  }
                />
              }
            >
              <MoreHorizontal aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent {...actionTooltip}>{t("更多操作")}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="workbench-action-menu">
            <WorkbenchSessionMenuItems
              kind="dropdown"
              session={session}
              actions={actions}
              moveChoices={moveChoices}
              busy={busy}
              forking={forking}
            />
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip disableHoverablePopup>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("{{action}}：{{title}}", {
                  action: t("删除"),
                  title: session.title,
                })}
                disabled={busy}
                onClick={() => actions.onDelete(session)}
              />
            }
          >
            <Trash2 aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent {...actionTooltip}>{t("删除")}</TooltipContent>
        </Tooltip>
        <Tooltip disableHoverablePopup>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("{{action}}：{{title}}", {
                  action: pinLabel,
                  title: session.title,
                })}
                onClick={() => actions.onPin(session)}
              />
            }
          >
            <PinIcon aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent {...actionTooltip}>{pinLabel}</TooltipContent>
        </Tooltip>
      </div>
    </li>
  );
}

export function WorkbenchSidebar({
  active,
  groups,
  workspaceKey,
  activeSessionId,
  draftActive,
  loading,
  adding,
  workspaceChoices,
  sessionActions,
  busySessionId,
  forking,
  onAddWorkspace,
  onRenameWorkspace,
  onDeleteWorkspaceSessions,
  onRemoveWorkspace,
  onNew,
  onOpen,
  collapsed,
  onToggleCollapsed,
  onQuickFind,
  onLibrary,
  children,
  footer,
}: WorkbenchSidebarProps) {
  const headingId = useId();
  // The library the user was last in: papers or books.
  const mode = useReaderStore((s) => libraryMode(s.libraryPreferences));
  const { short: libraryName, icon: LibraryIcon } = libraryModes[mode];
  const [listOpen, setListOpen] = useState(true);
  const [collapsedGroups, setCollapsedGroups] = useState(
    () => new Set<string>(),
  );
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    let timer = window.setTimeout(function tick() {
      setNow(Date.now());
      timer = window.setTimeout(tick, 30_000);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [active]);
  const visibleGroups = groups.flatMap((group) => {
    const selected = group.key === workspaceKey;
    const sessions = [...group.sessions];
    const expanded = !collapsedGroups.has(group.key);
    if (expanded)
      sessions.sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)));
    const moveChoices =
      expanded && sessions.length
        ? workspaceChoices.filter(
            ({ directory }) => directory !== group.directory,
          )
        : [];
    return [{ group, selected, expanded, sessions, moveChoices }];
  });

  function setGroupExpanded(key: string, expanded: boolean) {
    setCollapsedGroups((previous) => {
      if (previous.has(key) === !expanded) return previous;
      const next = new Set(previous);
      if (expanded) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function startInGroup(key: string) {
    setGroupExpanded(key, true);
    onNew(key);
  }

  const sidebar = (
    <aside
      className="library-sidebar workbench-sidebar"
      data-collapsed={collapsed || undefined}
      aria-labelledby={headingId}
    >
      <div className="library-sidebar-header workbench-brand">
        <span className="workbench-brand-title">
          <WorkbenchLogo className="workbench-brand-logo" />
          <span className="nav-label workbench-brand-name">{t("工作台")}</span>
        </span>
        <div className="library-sidebar-actions">
          <SidebarQuickFindButton onClick={onQuickFind} />
          <SidebarToggleButton open={!collapsed} onToggle={onToggleCollapsed} />
        </div>
      </div>
      <nav className="global-workbench-nav" aria-label={t("工作台页面")}>
        {children}
      </nav>
      <header className="workbench-workspace-header rail-hidden">
        <h2 id={headingId}>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="workbench-section-toggle"
            aria-expanded={listOpen}
            onClick={() => setListOpen(!listOpen)}
          >
            {t("工作区")}
            <ChevronDown
              aria-hidden="true"
              className={listOpen ? "" : "-rotate-90"}
            />
          </Button>
        </h2>
        <div className="library-sidebar-actions">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("添加工作区")}
            title={t("添加工作区")}
            disabled={adding}
            onClick={onAddWorkspace}
          >
            {adding ? (
              <LoaderCircle
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <FolderPlus aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>
      <nav
        className="workbench-workspace-list rail-hidden"
        aria-label={t("工作区会话")}
        aria-busy={loading}
        hidden={!listOpen}
      >
        <ul>
          {visibleGroups.map(
            ({ group, selected, expanded, sessions, moveChoices }) => {
              const FolderIcon = expanded ? FolderOpen : Folder;
              return (
                <Collapsible
                  key={group.key}
                  render={<li className="workbench-workspace-group" />}
                  open={expanded}
                  onOpenChange={(open) => setGroupExpanded(group.key, open)}
                >
                  <div className="workbench-workspace-group-header">
                    <CollapsibleTrigger
                      render={<Button type="button" variant="ghost" />}
                      className="workbench-workspace-folder"
                      aria-current={selected ? "location" : undefined}
                      title={group.directory ?? group.name}
                    >
                      <FolderIcon
                        aria-hidden="true"
                        className={
                          selected
                            ? "workbench-folder-icon text-blue-600 dark:text-blue-400"
                            : "workbench-folder-icon text-muted-foreground"
                        }
                      />
                      <ChevronRight
                        aria-hidden="true"
                        className={`workbench-folder-chevron text-muted-foreground motion-safe:transition-transform ${expanded ? "rotate-90" : ""}`}
                      />
                      <span className="min-w-0 truncate">{group.name}</span>
                    </CollapsibleTrigger>
                    {group.id && (
                      <DropdownMenu>
                        <Tooltip disableHoverablePopup>
                          <TooltipTrigger
                            render={
                              <DropdownMenuTrigger
                                render={
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    className="workbench-workspace-more"
                                    aria-label={t("工作区操作：{{name}}", {
                                      name: group.name,
                                    })}
                                  />
                                }
                              />
                            }
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </TooltipTrigger>
                          <TooltipContent {...actionTooltip}>
                            {t("更多操作")}
                          </TooltipContent>
                        </Tooltip>
                        <DropdownMenuContent
                          align="end"
                          className="workbench-action-menu"
                        >
                          <DropdownMenuItem
                            onClick={() => onRenameWorkspace(group)}
                          >
                            <Pencil />
                            {t("重命名工作区")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={
                              !onDeleteWorkspaceSessions || !canDeleteWorkspaceSessions(group.sessions)
                            }
                            onClick={() => onDeleteWorkspaceSessions?.(group)}
                          >
                            <Trash2 />
                            {t("删除全部会话")}
                          </DropdownMenuItem>
                          {!group.isDefault && (
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() => onRemoveWorkspace(group)}
                            >
                              <FolderMinus />
                              {t("移除工作区")}
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                    <Tooltip disableHoverablePopup>
                      <TooltipTrigger
                        render={
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t("在{{name}}新建会话", {
                              name: group.name,
                            })}
                            className="workbench-workspace-new"
                            onClick={() => startInGroup(group.key)}
                          />
                        }
                      >
                        <MessageCirclePlus aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent {...actionTooltip}>
                        {t("新建会话")}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                  <CollapsibleContent
                    render={<ul className="workbench-workspace-sessions" />}
                  >
                    {expanded && selected && draftActive && (
                      <li
                        className="workbench-session-row"
                        data-selected="true"
                      >
                        <span
                          className="workbench-session-open flex items-center"
                          aria-current="page"
                        >
                          {t("新会话")}
                        </span>
                      </li>
                    )}
                    {expanded &&
                      sessions.map((session) => (
                        <SessionRow
                          key={session.id}
                          onOpen={onOpen}
                          actions={sessionActions}
                          busy={
                            session.latestRun?.status === "running" ||
                            session.id === busySessionId
                          }
                          forking={forking}
                          session={session}
                          selected={session.id === activeSessionId}
                          moveChoices={moveChoices}
                          now={now}
                        />
                      ))}
                  </CollapsibleContent>
                </Collapsible>
              );
            },
          )}
        </ul>
        {loading && (
          <p className="workbench-sidebar-message">{t("正在加载会话…")}</p>
        )}
      </nav>
      <footer className="sidebar-bottom workbench-sidebar-footer">
        {onLibrary && (
          <Button
            className="sidebar-rail-button mb-2 h-10 w-full gap-2 rounded-full"
            title={collapsed ? libraryName : undefined}
            onClick={onLibrary}
          >
            <LibraryIcon className="size-4" aria-hidden="true" />
            <span className="nav-label">{libraryName}</span>
          </Button>
        )}
        <Button
          className="sidebar-rail-button mb-2 h-10 w-full gap-2 rounded-full"
          title={collapsed ? t("新会话") : undefined}
          onClick={() => startInGroup(workspaceKey)}
        >
          <SquarePen className="size-4" aria-hidden="true" />
          <span className="nav-label">{t("新会话")}</span>
        </Button>
        {footer}
      </footer>
    </aside>
  );
  return (
    <TooltipProvider delay={500} closeDelay={0} timeout={0}>
      {sidebar}
    </TooltipProvider>
  );
}
