import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  ArchiveX,
  ChevronRight,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  ListFilter,
  LoaderCircle,
  MessageCirclePlus,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Search,
} from "lucide-react";
import type { DocumentChatSession } from "@neoread/core";
import { Badge } from "@neoread/ui/components/badge";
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
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { SearchInput } from "../SearchInput";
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
  sessionFilter: SessionFilter;
  onSessionFilterChange: (filter: SessionFilter) => void;
  sessionActions: WorkbenchSessionActions;
  busySessionId?: string;
  forking: boolean;
  onAddWorkspace: () => void;
  onRenameWorkspace: (group: WorkbenchWorkspaceGroup) => void;
  onArchiveWorkspace: (group: WorkbenchWorkspaceGroup) => void;
  onRemoveWorkspace: (group: WorkbenchWorkspaceGroup) => void;
  onNew: (key: string) => void;
  onOpen: (session: DocumentChatSession) => void;
  children?: ReactNode;
  footer: ReactNode;
};

export type SessionFilter = "hide" | "all" | "archived";

const sessionFilters = (): Record<
  SessionFilter,
  { label: string; icon: typeof Archive }
> => ({
  hide: { label: t("隐藏已归档"), icon: ArchiveX },
  all: { label: t("全部对话（显示已归档）"), icon: MessagesSquare },
  archived: { label: t("仅显示已归档"), icon: Archive },
});

function isPinned(session: DocumentChatSession) {
  return !!session.pinned && !session.archived;
}

function canArchiveWorkspaceSessions(sessions: DocumentChatSession[]) {
  let hasUnarchived = false;
  for (const session of sessions) {
    if (session.archived) continue;
    if (session.latestRun?.status === "running") return false;
    hasUnarchived = true;
  }
  return hasUnarchived;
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
  const archiveLabel = session.archived ? t("取消归档") : t("归档");
  const pinLabel = session.pinned ? t("取消置顶") : t("置顶");
  const ArchiveIcon = session.archived ? ArchiveRestore : Archive;
  const PinIcon = session.pinned ? PinOff : Pin;
  const age = relativeTime(session.updatedAt, now);
  const pinned = isPinned(session);

  return (
    <li
      className="workbench-session-row"
      data-selected={selected || undefined}
      data-archived={session.archived || undefined}
    >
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
                  session.archived
                    ? t("已归档，取消归档后可打开")
                    : [running && t("运行中"), pinned && t("已置顶"), age]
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
          <span className="workbench-session-title min-w-0 truncate">
            {session.title}
          </span>
          {session.automation && (
            <Badge
              variant="secondary"
              className="h-4 shrink-0 rounded px-1 text-[10px] font-normal text-muted-foreground"
            >
              {t("自动化")}
            </Badge>
          )}
          {pinned && <Pin className="size-3 text-primary" aria-hidden="true" />}
          {!session.archived && running && (
            <LoaderCircle
              className="size-3.5 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          )}
          {age && (
            <time
              className="workbench-session-age"
              dateTime={session.updatedAt}
            >
              {age}
            </time>
          )}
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
                  action: archiveLabel,
                  title: session.title,
                })}
                onClick={() => actions.onArchive(session)}
              />
            }
          >
            <ArchiveIcon aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent {...actionTooltip}>{archiveLabel}</TooltipContent>
        </Tooltip>
        {!session.archived && (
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
        )}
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
  sessionFilter: filter,
  onSessionFilterChange: setFilter,
  sessionActions,
  busySessionId,
  forking,
  onAddWorkspace,
  onRenameWorkspace,
  onArchiveWorkspace,
  onRemoveWorkspace,
  onNew,
  onOpen,
  children,
  footer,
}: WorkbenchSidebarProps) {
  const headingId = useId();
  const searchId = useId();
  const searchToggle = useRef<HTMLButtonElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  const [searchCollapsed, setSearchCollapsed] = useState(
    () => new Set<string>(),
  );
  const needle = query.trim().toLocaleLowerCase();
  const collapsedGroups = needle ? searchCollapsed : collapsed;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    let timer = window.setTimeout(function tick() {
      setNow(Date.now());
      timer = window.setTimeout(tick, 30_000);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [active]);
  useEffect(() => {
    if (searching) searchField.current?.focus();
  }, [searching]);
  const visibleGroups = groups.flatMap((group) => {
    const selected = group.key === workspaceKey;
    const nameMatches =
      !needle || group.name.toLocaleLowerCase().includes(needle);
    const sessions = group.sessions.filter((session) => {
      if (filter === "hide" && session.archived) return false;
      if (filter === "archived" && !session.archived) return false;
      return nameMatches || session.title.toLocaleLowerCase().includes(needle);
    });
    const showGroup =
      filter === "archived"
        ? sessions.length > 0
        : nameMatches || sessions.length > 0;
    if (!showGroup) return [];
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
  const hasMatches = visibleGroups.some(({ sessions }) => sessions.length > 0);
  const emptyMessage =
    needle && !visibleGroups.length
      ? t("没有匹配的会话")
      : !needle && filter === "archived"
        ? t("没有已归档的会话")
        : undefined;

  function changeQuery(value: string) {
    setQuery(value);
    if (searchCollapsed.size) setSearchCollapsed(new Set());
  }

  function setGroupExpanded(key: string, expanded: boolean) {
    const update = needle ? setSearchCollapsed : setCollapsed;
    update((previous) => {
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

  function closeSearch() {
    setSearching(false);
    changeQuery("");
    searchToggle.current?.focus();
  }

  const sidebar = (
    <aside
      className="library-sidebar workbench-sidebar"
      aria-labelledby={headingId}
    >
      {children}
      <header className="workbench-workspace-header">
        <h2 id={headingId}>{t("工作区")}</h2>
        <div className="library-sidebar-actions">
          <Button
            ref={searchToggle}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("搜索会话")}
            aria-controls={searching ? searchId : undefined}
            aria-expanded={searching}
            title={t("搜索会话")}
            onClick={() => (searching ? closeSearch() : setSearching(true))}
          >
            <Search aria-hidden="true" />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("筛选会话")}
                  title={t("筛选会话：{{filter}}", {
                    filter: sessionFilters()[filter].label,
                  })}
                  data-filtered={filter !== "hide" || undefined}
                />
              }
            >
              <ListFilter aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="workbench-action-menu">
              <DropdownMenuRadioGroup
                value={filter}
                onValueChange={(value: unknown) => {
                  if (
                    value === "all" ||
                    value === "hide" ||
                    value === "archived"
                  ) {
                    setFilter(value);
                  }
                }}
              >
                <DropdownMenuLabel>{t("筛选会话")}</DropdownMenuLabel>
                {Object.entries(sessionFilters()).map(
                  ([value, { label, icon: Icon }]) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      <Icon aria-hidden="true" />
                      {label}
                    </DropdownMenuRadioItem>
                  ),
                )}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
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
      {searching && (
        <SearchInput
          id={searchId}
          icon
          ref={searchField}
          aria-label={t("搜索工作区或会话")}
          placeholder={t("搜索工作区或会话")}
          value={query}
          onChange={(event) => changeQuery(event.target.value)}
          onClear={() => changeQuery("")}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.stopPropagation();
              closeSearch();
            }
          }}
        />
      )}
      <nav
        className="workbench-workspace-list"
        aria-label={t("工作区会话")}
        aria-busy={loading}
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
                            disabled={
                              !canArchiveWorkspaceSessions(group.sessions)
                            }
                            onClick={() => onArchiveWorkspace(group)}
                          >
                            <Archive />
                            {t("归档所有会话")}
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
                    {expanded &&
                      selected &&
                      draftActive &&
                      filter !== "archived" && (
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
        {loading ? (
          <p className="workbench-sidebar-message">{t("正在加载会话…")}</p>
        ) : emptyMessage && !hasMatches ? (
          <div className="workbench-sidebar-message">
            <p role="status">{emptyMessage}</p>
            {!needle && filter === "archived" && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setFilter("hide")}
              >
                {t("返回未归档会话")}
              </Button>
            )}
          </div>
        ) : null}
      </nav>
      <footer className="sidebar-bottom workbench-sidebar-footer">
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
