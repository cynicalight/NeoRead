import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type RefObject,
} from "react";
import {
  Bookmark,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  SquareCheck,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@neoread/api";
import type {
  Annotation,
  DocumentLocation,
  DocumentNavigation,
  NavigationEdit,
  PDFBlock,
  TOCItem,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import { Input } from "@neoread/ui/components/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@neoread/ui/components/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@neoread/ui/components/context-menu";
import { toast } from "sonner";
import {
  buildNavigation,
  editNavigation,
  emptyNavigation,
  flattenTOC,
  moveNavigation,
  topmostNavigation,
  pdfOrder,
  compareOrder,
  type NavigationItem,
} from "./navigation-model";
import { epubNavigationOrders } from "./epub-navigation-order";
import { startNavigationStackDrag } from "./navigation-drag-image";

export function NavigationTree({
  documentId,
  type,
  outline,
  blocks,
  annotations,
  deleting,
  onDeleteBookmark,
  go,
  location,
  visible: panelVisible = true,
}: {
  documentId: string;
  type: "pdf" | "epub";
  outline: TOCItem[];
  blocks: PDFBlock[];
  annotations: Annotation[];
  deleting: ReadonlySet<string>;
  onDeleteBookmark: (id: string) => void;
  go: (location: DocumentLocation) => void;
  location?: DocumentLocation;
  visible?: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const followRow = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<DocumentNavigation>(emptyNavigation);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [allCollapsed, setAllCollapsed] = useState(false);
  const revision = useRef(0);
  const queued = useRef<DocumentNavigation | undefined>(undefined);
  const saving = useRef<Promise<boolean> | undefined>(undefined);
  const [savePending, setSavePending] = useState(false);
  const alive = useRef(true);
  const [orders, setOrders] = useState<Record<string, number[]>>({});
  const [resolving, setResolving] = useState(false);
  const [ordering, setOrdering] = useState(type === "epub");
  const orderAbort = useRef<AbortController | undefined>(undefined);
  const ordersExact = useRef(false);
  const [renaming, setRenaming] = useState<string>();
  const renameInput = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState("");
  // Entries that move on drop: the grabbed row, or every topmost checked row.
  const [dragging, setDragging] = useState<string[]>();
  // Dim sources only after the native drag snapshot is taken.
  const [lifted, setLifted] = useState(false);
  const liftFrame = useRef(0);
  const dragCleanup = useRef<() => void>(undefined);
  const [dropTarget, setDropTarget] = useState<string>();
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const selectionToggle = useRef<HTMLButtonElement>(null);
  const anchor = useRef<string | undefined>(undefined);
  const [selected, setSelected] = useState<string>();
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      cancelAnimationFrame(liftFrame.current);
      dragCleanup.current?.();
    };
  }, []);
  const load = () => {
    setError("");
    setLoaded(false);
    void api.navigation(documentId).then(
      (value) => {
        if (alive.current) {
          revision.current = value.revision;
          setState(value);
          setLoaded(true);
        }
      },
      (e) => {
        if (alive.current) setError(e.message);
      },
    );
  };
  useEffect(load, [documentId]);
  useEffect(() => {
    if (type !== "epub") return;
    const controller = new AbortController();
    orderAbort.current = controller;
    ordersExact.current = false;
    setOrdering(true);
    void epubNavigationOrders(
      documentId,
      outline,
      annotations,
      controller.signal,
      false,
    ).then(
      (value) => {
        if (!controller.signal.aborted && !ordersExact.current) {
          setOrders(value);
        }
      },
      (e) => {
        if (!controller.signal.aborted) setError(e.message);
      },
    ).finally(() => {
      if (!controller.signal.aborted) setOrdering(false);
    });
    return () => controller.abort();
  }, [documentId, type, outline, annotations, retry]);
  const tree = useMemo(
    () => buildNavigation(outline, blocks, annotations, state, orders),
    [outline, blocks, annotations, state, orders],
  );
  const flat = useMemo(() => flattenTOC(tree), [tree]);
  const byId = useMemo(
    () => new Map(flat.map((item) => [item.id, item])),
    [flat],
  );
  const sameSection = (item: NavigationItem) =>
    location?.type === "pdf" && item.location.type === "pdf"
      ? item.location.page === location.page
      : location?.type === "epub" &&
        item.location.type === "epub" &&
        item.location.href.split("#")[0] === location.href.split("#")[0];
  const clicked = selected ? byId.get(selected) : undefined;
  const currentOrder =
    location?.type === "pdf"
      ? pdfOrder(location, blocks, Number.MAX_SAFE_INTEGER)
      : undefined;
  const active =
    clicked && sameSection(clicked)
      ? clicked.id
      : location?.type === "pdf"
        ? flat
            .filter((item) => compareOrder(item.order, currentOrder!) <= 0)
            .at(-1)?.id
        : flat.find(sameSection)?.id;
  const disabled = !loaded || resolving;
  let followTarget = active;
  let parent = active ? byId.get(active)?.parentId : undefined;
  while (parent) {
    const item = byId.get(parent);
    if (item?.collapsed) followTarget = parent;
    parent = item?.parentId;
  }
  const followPaused =
    !panelVisible || disabled || selecting || !!renaming || !!dragging || savePending || ordering;
  useEffect(() => {
    const scroll = viewport.current;
    if (followPaused || !followTarget || !scroll) return;
    const reveal = () => {
      const row = followRow.current;
      const rows = row?.closest(".navigation-rows");
      if (!row || !rows) return;
      // The list padding reserves space for the overlaid tabs and toolbars.
      const padding = getComputedStyle(rows);
      const start = scroll.getBoundingClientRect().top + scroll.clientTop;
      const top = start + (parseFloat(padding.paddingTop) || 0);
      const bottom =
        start + scroll.clientHeight - (parseFloat(padding.paddingBottom) || 0);
      const item = row.getBoundingClientRect();
      if (item.top < top) scroll.scrollTop += item.top - top;
      else if (item.bottom > bottom) scroll.scrollTop += item.bottom - bottom;
    };
    reveal();
    function afterExpand(event: TransitionEvent) {
      if (
        event.propertyName === "height" &&
        event.target instanceof Element &&
        event.target.matches(".navigation-children") &&
        event.target.contains(followRow.current)
      ) reveal();
    }
    scroll.addEventListener("transitionend", afterExpand);
    return () => scroll.removeEventListener("transitionend", afterExpand);
  }, [active, followTarget, followPaused]);
  const branches = flat.filter((item) => item.children.length > 0);
  function toggleAllCollapsed() {
    const collapsed = !allCollapsed;
    const entries = { ...state.entries };
    for (const item of branches)
      entries[item.id] = { ...entries[item.id], collapsed };
    setAllCollapsed(collapsed);
    void save({ ...state, entries });
  }
  async function change(id: string, patch: NavigationEdit) {
    return save(editNavigation(state, id, patch));
  }
  /**
   * Edits show at once; saves run one at a time with the latest revision, so
   * a quick second click is neither dropped nor kept waiting on the first
   * round trip.
   */
  function save(next: DocumentNavigation) {
    if (!loaded) return Promise.resolve(false);
    setState(next);
    queued.current = next;
    setSavePending(true);
    saving.current ??= flush().finally(() => {
      saving.current = undefined;
      if (alive.current) setSavePending(false);
    });
    return saving.current;
  }
  async function flush() {
    try {
      while (queued.current) {
        const next = queued.current;
        queued.current = undefined;
        const saved = await api.saveNavigation(documentId, {
          ...next,
          revision: revision.current,
        });
        revision.current = saved.revision;
        // Newer edits already show; adopt the server copy once settled.
        if (!queued.current && alive.current) setState(saved);
      }
      return true;
    } catch (e) {
      queued.current = undefined;
      if (alive.current) {
        toast.error((e as Error).message);
        load();
      }
      return false;
    }
  }
  const visible: NavigationItem[] = [];
  function collect(items: NavigationItem[]) {
    for (const item of items) {
      if (!item.id.startsWith("page-")) visible.push(item);
      if (!item.collapsed) collect(item.children);
    }
  }
  collect(tree);
  const selectable = flat.filter((item) => !item.id.startsWith("page-"));
  const allSelected =
    selectable.length > 0 && selectable.every((item) => checked.has(item.id));
  const chosen = flat.filter((item) => checked.has(item.id));
  function selectItem(
    id: string,
    event: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean },
  ) {
    if (disabled || id.startsWith("page-")) return;
    setSelecting(true);
    const start = visible.findIndex((item) => item.id === anchor.current);
    const end = visible.findIndex((item) => item.id === id);
    setChecked((old) => {
      if (event.shiftKey && start >= 0 && end >= 0) {
        const next = new Set<string>(event.metaKey || event.ctrlKey ? old : []);
        visible
          .slice(Math.min(start, end), Math.max(start, end) + 1)
          .forEach((item) => next.add(item.id));
        return next;
      }
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (!event.shiftKey || start < 0) anchor.current = id;
  }
  function exitSelection() {
    selectionToggle.current?.focus();
    setSelecting(false);
    setChecked(new Set());
    anchor.current = undefined;
  }
  async function deleteSelected() {
    if (!chosen.length) return;
    const entries = { ...state.entries };
    for (const item of chosen)
      entries[item.id] = { ...entries[item.id], deleted: true };
    if (await save({ ...state, entries })) exitSelection();
  }
  function endDrag() {
    cancelAnimationFrame(liftFrame.current);
    dragCleanup.current?.();
    dragCleanup.current = undefined;
    setLifted(false);
    setDragging(undefined);
    setDropTarget(undefined);
  }
  async function move(ids: readonly string[], parentId: string | null) {
    if (resolving) return;
    setResolving(true);
    const signal = orderAbort.current?.signal;
    try {
      const exact =
        type === "epub"
          ? await epubNavigationOrders(documentId, outline, annotations, signal)
          : orders;
      if (signal?.aborted || !alive.current) return;
      const preciseTree = buildNavigation(
        outline,
        blocks,
        annotations,
        state,
        exact,
      );
      const error = moveNavigation(preciseTree, ids, parentId);
      if (error) {
        toast.error(error);
        return;
      }
      ordersExact.current = true;
      setOrders(exact);
      await save(
        ids.reduce(
          (next, id) => editNavigation(next, id, { parentId }),
          state,
        ),
      );
    } catch (e) {
      if (!signal?.aborted && alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setResolving(false);
    }
  }
  // Rows are memoized and call back through this ref, so a moved reading
  // position re-renders only the rows on the old and new active paths.
  const latest: NavigationActions = {
    change,
    move,
    selectItem,
    setLabel,
    setRenaming,
    setDropTarget,
    endDrag,
    onDeleteBookmark,
    open(item) {
      anchor.current = item.id;
      setSelected(item.id);
      go(item.location);
    },
    dragStart(event, item) {
      const ids =
        selecting && checked.has(item.id)
          ? topmostNavigation(tree, checked)
          : [item.id];
      setDragging(ids);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(
        "application/x-reader-navigation",
        ids.join("\n"),
      );
      if (ids.length > 1 && viewport.current) {
        const moving = new Set(ids);
        const grabbed = event.currentTarget;
        const others = [
          ...viewport.current.querySelectorAll<HTMLElement>(
            "[data-navigation-id]",
          ),
        ].filter(
          (row) => row !== grabbed && moving.has(row.dataset.navigationId!),
        );
        dragCleanup.current = startNavigationStackDrag(
          event.dataTransfer,
          { x: event.clientX, y: event.clientY },
          item.label,
          ids.length,
          [grabbed, ...others],
          viewport.current,
        );
      }
      liftFrame.current = requestAnimationFrame(() => setLifted(true));
    },
    moveIntoPrevious(item) {
      const previous = flat
        .slice(0, flat.indexOf(item))
        .reverse()
        .find(
          (n) =>
            n.id !== item.parentId && !moveNavigation(tree, [item.id], n.id),
        );
      if (previous) void move([item.id], previous.id);
      else toast.info("没有符合原文顺序的上级目录");
    },
  };
  const actions = useRef(latest);
  actions.current = latest;
  return (
    <nav
      className="navigation-tree"
      aria-label="目录与书签"
      aria-busy={resolving}
      onKeyDown={(event) => {
        if (event.key === "Escape" && selecting) {
          event.preventDefault();
          exitSelection();
        }
      }}
    >
      <ScrollArea className="h-full" viewportRef={viewport}>
        <div className="navigation-rows">
          {error && (
            <div role="alert" className="p-2 text-xs">
              {error}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  load();
                  setRetry((v) => v + 1);
                }}
              >
                重新加载
              </Button>
            </div>
          )}
          {tree.map((item) => (
            <NavigationNode
              key={item.id}
              item={item}
              depth={0}
              tree={tree}
              byId={byId}
              active={onPath(byId, item.id, active)}
              follow={onPath(byId, item.id, followTarget)}
              dropTarget={onPath(byId, item.id, dropTarget)}
              renaming={onPath(byId, item.id, renaming)}
              label={onPath(byId, item.id, renaming) ? label : ""}
              selecting={selecting}
              checked={checked}
              dragging={dragging}
              lifted={lifted}
              disabled={disabled}
              deleting={deleting}
              followRow={followRow}
              renameInput={renameInput}
              actions={actions}
            />
          ))}
          {!tree.length && (
            <p className="p-3 text-xs text-muted-foreground">
              {loaded ? "暂无目录" : "正在读取目录…"}
            </p>
          )}
        </div>
      </ScrollArea>
      {!selecting && (
        <div
          className="navigation-collapse-toolbar"
          role="group"
          aria-label="目录展开与折叠"
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={allCollapsed ? "全部展开" : "全部折叠"}
            title={allCollapsed ? "全部展开" : "全部折叠"}
            disabled={disabled || branches.length === 0}
            onClick={toggleAllCollapsed}
          >
            {allCollapsed ? (
              <ChevronsUpDown className="size-4" />
            ) : (
              <ChevronsDownUp className="size-4" />
            )}
          </Button>
        </div>
      )}
      <div
        className={`navigation-selection-toolbar ${selecting ? "is-selecting" : ""}`}
        role="group"
        aria-label="目录多选"
      >
        <Button
          variant="ghost"
          size="icon-sm"
          ref={selectionToggle}
          aria-expanded={selecting}
          aria-label={selecting ? "退出多选" : "多选目录"}
          title={selecting ? "退出多选" : "多选目录"}
          aria-pressed={selecting}
          disabled={disabled}
          onClick={() => (selecting ? exitSelection() : setSelecting(true))}
        >
          <SquareCheck className="size-4" />
        </Button>
        <div
          className="navigation-selection-actions"
          inert={!selecting}
          aria-hidden={!selecting}
        >
          <div className="navigation-selection-actions-inner">
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled || !selectable.length}
              onClick={() =>
                setChecked(
                  allSelected
                    ? new Set()
                    : new Set(selectable.map((item) => item.id)),
                )
              }
            >
              {allSelected ? "取消全选" : "全选"}
            </Button>
            <Button
              variant="destructive-ghost"
              size="icon-sm"
              aria-label="删除所选目录"
              title="删除所选目录"
              disabled={disabled || !chosen.length}
              onClick={() => void deleteSelected()}
            >
              <Trash2 className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="取消多选"
              onClick={exitSelection}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>
      </div>
    </nav>
  );
}

type NavigationActions = {
  change: (id: string, patch: NavigationEdit) => Promise<boolean>;
  move: (ids: readonly string[], parentId: string | null) => Promise<void>;
  selectItem: (
    id: string,
    event: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean },
  ) => void;
  setLabel: (label: string) => void;
  setRenaming: (id: string | undefined) => void;
  setDropTarget: (id: string | undefined) => void;
  endDrag: () => void;
  onDeleteBookmark: (id: string) => void;
  open: (item: NavigationItem) => void;
  dragStart: (event: DragEvent<HTMLDivElement>, item: NavigationItem) => void;
  moveIntoPrevious: (item: NavigationItem) => void;
};

/** `target` when it is `id` or lies below it; otherwise undefined. */
function onPath(
  byId: ReadonlyMap<string, NavigationItem>,
  id: string,
  target: string | undefined,
) {
  for (let at = target; at; at = byId.get(at)?.parentId ?? undefined)
    if (at === id) return target;
  return undefined;
}

type NavigationNodeProps = {
  item: NavigationItem;
  depth: number;
  tree: NavigationItem[];
  byId: ReadonlyMap<string, NavigationItem>;
  // Each ID reaches only the rows on its path (see onPath).
  active?: string;
  follow?: string;
  dropTarget?: string;
  renaming?: string;
  label: string;
  selecting: boolean;
  checked: ReadonlySet<string>;
  dragging?: string[];
  lifted: boolean;
  disabled: boolean;
  deleting: ReadonlySet<string>;
  followRow: RefObject<HTMLDivElement | null>;
  renameInput: RefObject<HTMLInputElement | null>;
  actions: RefObject<NavigationActions>;
};

const NavigationNode = memo(function NavigationNode(
  props: NavigationNodeProps,
) {
  const {
    item,
    depth,
    tree,
    byId,
    active,
    follow,
    dropTarget,
    renaming,
    label,
    selecting,
    checked,
    dragging,
    lifted,
    disabled,
    deleting,
    followRow,
    renameInput,
    actions,
  } = props;
  const { bookmarkId } = item;
  const hasChildren = !!item.children.length;
  const readOnly = disabled || item.id.startsWith("page-");
  const moveError =
    dragging && dropTarget === item.id
      ? moveNavigation(tree, dragging, item.id)
      : null;
  return (
    <Collapsible
      open={!item.collapsed}
      onOpenChange={(open) =>
        void actions.current.change(item.id, { collapsed: !open })
      }
    >
      <ContextMenu>
        <ContextMenuTrigger
          render={<div />}
          ref={item.id === follow ? followRow : undefined}
          data-navigation-id={item.id}
          className={`navigation-row ${selecting ? (checked.has(item.id) ? "multi-selected" : "") : active === item.id ? "selected" : ""} ${dropTarget === item.id ? (moveError ? "drop-invalid" : "drop-valid") : ""} ${lifted && dragging?.includes(item.id) ? "drag-source" : ""}`}
          style={{ paddingLeft: 8 + Math.min(depth, 12) * 14 }}
          tabIndex={0}
          aria-label={`${item.kind === "bookmark" ? "书签" : "目录"}：${item.label}`}
          onKeyDown={(event) => {
            if (event.key === "F2" && !readOnly) {
              event.preventDefault();
              actions.current.setLabel(item.label);
              actions.current.setRenaming(item.id);
            }
          }}
          draggable={!readOnly && renaming !== item.id}
          onDragStart={(event) => actions.current.dragStart(event, item)}
          onDragEnd={() => actions.current.endDrag()}
          onDragOver={(event) => {
            if (!dragging || disabled) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = moveNavigation(
              tree,
              dragging,
              item.id,
            )
              ? "none"
              : "move";
            actions.current.setDropTarget(item.id);
          }}
          onDragLeave={() => actions.current.setDropTarget(undefined)}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (dragging && !disabled)
              void actions.current.move(dragging, item.id);
            actions.current.endDrag();
          }}
        >
          {renaming === item.id ? (
            <Input
              ref={renameInput}
              className="navigation-rename"
              aria-label="目录名称"
              autoFocus
              value={label}
              maxLength={500}
              onChange={(e) => actions.current.setLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  actions.current.setRenaming(undefined);
                }
                if (e.key === "Enter" && label.trim()) {
                  e.preventDefault();
                  void actions.current.change(item.id, { label: label.trim() });
                  actions.current.setRenaming(undefined);
                }
              }}
            />
          ) : (
            <Button
              variant="ghost"
              className="navigation-link"
              title={item.label}
              aria-pressed={selecting ? checked.has(item.id) : undefined}
              onClick={(event) => {
                if (
                  selecting ||
                  event.shiftKey ||
                  event.metaKey ||
                  event.ctrlKey
                ) {
                  actions.current.selectItem(item.id, event);
                  return;
                }
                actions.current.open(item);
              }}
            >
              {item.kind === "bookmark" && (
                <Bookmark className="size-3 shrink-0" aria-label="书签" />
              )}
              <span className="navigation-label">{item.label}</span>
              {item.location.type === "pdf" && (
                <small className="navigation-page">{item.location.page}</small>
              )}
            </Button>
          )}
          {hasChildren && renaming !== item.id && (
            // Takes the page number's place on hover or keyboard focus.
            <CollapsibleTrigger
              disabled={disabled}
              render={<Button variant="ghost" size="icon-xs" />}
              className="navigation-toggle"
              aria-label={`${item.collapsed ? "展开" : "折叠"} ${item.label}`}
            >
              <ChevronRight className="navigation-chevron" />
            </CollapsibleTrigger>
          )}
        </ContextMenuTrigger>
        <ContextMenuContent finalFocus={() => renameInput.current ?? true}>
          <ContextMenuItem
            disabled={readOnly}
            onClick={() => {
              actions.current.setLabel(item.label);
              actions.current.setRenaming(item.id);
            }}
          >
            重命名
          </ContextMenuItem>
          <ContextMenuItem
            disabled={readOnly || item.label === item.originalLabel}
            onClick={() =>
              void actions.current.change(item.id, {
                label: item.originalLabel,
              })
            }
          >
            恢复原名
          </ContextMenuItem>
          <ContextMenuItem
            disabled={readOnly}
            onClick={() =>
              void actions.current.change(item.id, {
                kind: item.kind === "bookmark" ? "heading" : "bookmark",
              })
            }
          >
            {item.kind === "bookmark" ? "转为目录项" : "转为书签"}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={readOnly || !item.parentId}
            onClick={() =>
              void actions.current.move(
                [item.id],
                (item.parentId && byId.get(item.parentId)?.parentId) ?? null,
              )
            }
          >
            提升一级
          </ContextMenuItem>
          <ContextMenuItem
            disabled={readOnly || tree[0]?.id === item.id}
            onClick={() => actions.current.moveIntoPrevious(item)}
          >
            移入前一个可用目录
          </ContextMenuItem>
          {bookmarkId && (
            <ContextMenuItem
              variant="destructive"
              disabled={readOnly || deleting.has(bookmarkId)}
              onClick={() => actions.current.onDeleteBookmark(bookmarkId)}
            >
              删除书签
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
      {hasChildren && (
        <CollapsibleContent className="navigation-children">
          {item.children.map((child) => (
            <NavigationNode
              key={child.id}
              {...props}
              item={child}
              depth={depth + 1}
              active={onPath(byId, child.id, active)}
              follow={onPath(byId, child.id, follow)}
              dropTarget={onPath(byId, child.id, dropTarget)}
              renaming={onPath(byId, child.id, renaming)}
              label={onPath(byId, child.id, renaming) ? label : ""}
            />
          ))}
        </CollapsibleContent>
      )}
    </Collapsible>
  );
});
