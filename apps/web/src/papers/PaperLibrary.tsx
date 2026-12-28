import { usePaperColumns } from "./PaperColumns";
import { PaperWindow } from "./PaperWindow";
import { setPaperDragImage } from "./paper-drag-image";
import { showColumn, tableColumnLabel, type TableColumn } from "./columns";
import { PaperTagFilterButton } from "./PaperTagFilter";
import { Badge } from "@neoread/ui/components/badge";
import {
  Fragment,
  Suspense,
  lazy,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  X,
  ChevronRight,
  Paperclip,
  ArrowDown,
  ArrowUp,
  LayoutGrid,
  Table2,
  Network,
  Loader2,
  Languages,
  Merge,
  MoreHorizontal,
  Search,
  Star,
  StickyNote,
  Highlighter,
  CircleHelp,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { api } from "@neoread/api";
import { DocumentBatchBar } from "../DocumentBatchBar";
import type {
  Document,
  JournalRankConfig,
  PaperColumn,
  PaperSort,
  Processing,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Checkbox } from "@neoread/ui/components/checkbox";
import { Progress } from "@neoread/ui/components/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@neoread/ui/components/table";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoread/ui/components/select";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@neoread/ui/components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { useReaderStore } from "../store";
import { TrashView } from "../TrashView";
import { BookCoverImage } from "../book-cover";
import { CoverProcessing } from "../ProcessingStatus";
import { useDocumentLanguageState } from "../translation/useDocumentLanguage";
import { useCardZoom } from "../useCardZoom";
import { trashWithUndo } from "../library-actions";
import { displayTitleTranslation } from "../library";
import { toast } from "sonner";
import {
  createCategory,
  importReference,
  looksLikeReference,
  addTags,
  savePaperPreferences,
  toggleCategoryFor,
} from "./actions";
import {
  authorsShort,
  paperYear,
  publicationDate,
  paperProgress,
  fileSize,
  relativeTime,
  wasOpened,
} from "./format";
import { PaperByline, PaperVenue } from "./PaperVenue";
import {
  columnLabels,
  columnSort,
  defaultColumnWidths,
  descendingSorts,
  duplicateGroups,
  filterPapers,
  hasTag,
  pairKey,
  paperCategories,
  paperTags,
  tagKey,
  saveSmartCategory,
  paperColors,
  sortLabels,
  statusLabels,
  viewLabels,
  type BuiltinView,
} from "./model";
import { usePaperUI } from "./state";
import { PaperDetail } from "./PaperDetail";
import { DetailSheet, useClickIntent } from "../DetailSheet";
import { ExportDocumentDialog } from "../ExportDocumentDialog";
import { PaperMenuItems, type PaperMenuActions } from "./PaperMenu";
import { CategoryDialog } from "./CategoryDialog";
import { CitationDialog } from "./CitationDialog";
import { MergeDialog } from "./MergeDialog";
import { SmartCategoryDialog } from "./SmartCategoryDialog";
import { copyCitations, exportCitations } from "./CitationMenu";
import { DOCUMENT_DRAG_TYPE } from "../LibrarySidebar";
import { JournalRankBadges } from "./JournalRankBadges";
import {
  dragHorizontally,
  fitColumnWidths,
  resizeBoundary,
  columnMinimums,
  resizeStep,
} from "./resize";

import { AttachmentRows, AttachmentDetail } from "./AttachmentRows";
import { useAttachmentDrop } from "./attachment-drop";
import {
  toggleAttachments,
  useAttachments,
  uploadAttachments,
} from "./attachments";
import { LibraryBatchButton } from "../LibraryBatchButton";
import { LibraryWorkbenchButton } from "../LibraryWorkbenchButton";
import { SearchInput } from "../SearchInput";
import { locale, t } from "../i18n";
import { useScrollMemoryOn } from "../panel-memory";
import { RelatedNavigationContext } from "../related-navigation";
const AttachmentPreview = lazy(() => import("./AttachmentPreview"));
const PaperGraph = lazy(() => import("./PaperGraph"));

export interface PaperLibraryProps {
  documents: Document[];
  trash: Document[];
  jobs: Map<string, Processing>;
  loading: boolean;
  openDocument: (doc: Document) => void;
  openDocuments?: (docs: Document[]) => void;
  moveToBooks: (doc: Document) => void;
  onSettings?: () => void;
}

const busy = (job?: Processing) =>
  !!job && !["complete", "failed"].includes(job.status);

function PaperTableHeader({
  order,
  visible,
  children,
}: {
  order: TableColumn[];
  visible: TableColumn[];
  children: React.ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<TableHeader />}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={t("表格显示列")}>
        {order.map((column) => (
          <ContextMenuCheckboxItem
            key={column}
            className="pr-2 [&>span]:static [&>span]:w-4"
            checked={visible.includes(column)}
            closeOnClick={false}
            onCheckedChange={(checked) =>
              void savePaperPreferences((prefs) =>
                showColumn(prefs, column, checked),
              )
            }
          >
            {tableColumnLabel(column)}
          </ContextMenuCheckboxItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function PaperLibrary({
  documents,
  trash,
  jobs,
  loading,
  openDocument,
  openDocuments,
  moveToBooks,
  onSettings,
}: PaperLibraryProps) {
  const prefs = useReaderStore((s) => s.libraryPreferences.papers) || {};
  // Default to recent activity, newest first; an import counts as the first open.
  const sort: PaperSort = prefs.sort || "opened";
  const reverse = !!prefs.sortReverse;
  const columnControls = usePaperColumns(prefs);
  const ui = usePaperUI();
  const {
    view,
    query,
    tagFilter,
    selectedId,
    picking,
    picked,
    naming,
    exporting,
  } = ui;
  const listRef = useRef<HTMLDivElement>(null);
  const [tableRoot, setTableRoot] = useState<HTMLDivElement | null>(null);
  const setTableRef = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    setTableRoot(node);
  }, []);
  const attachmentPicker = useRef<HTMLInputElement>(null);
  const attachmentTarget = useRef<Document | null>(null);
  const expandedAttachments = useAttachments((s) => s.expanded);
  const selectedAttachment = useAttachments((s) => s.selected);
  const preview = useAttachments((s) => s.preview);
  useEffect(() => {
    if (selectedAttachment && selectedAttachment.documentId !== selectedId)
      useAttachments.setState({ selected: null });
  }, [selectedId, selectedAttachment]);
  const visible = useMemo(
    () =>
      view === "trash"
        ? []
        : filterPapers(documents, view, query, sort, jobs, {
            subcategories: prefs.subcategoryItems !== false,
            smart: prefs.smartCategories,
            notDuplicates: prefs.notDuplicates,
            tagFilter,
            reverse,
          }),
    [
      documents,
      view,
      query,
      tagFilter,
      sort,
      jobs,
      prefs.subcategoryItems,
      prefs.smartCategories,
      prefs.notDuplicates,
      reverse,
    ],
  );
  const [exportDocuments, setExportDocuments] = useState<Document[] | null>(
    null,
  );
  const [merging, setMerging] = useState<Document[] | null>(null);
  const [tagging, setTagging] = useState<string[] | null>(null);
  const [journalRankConfig, setJournalRankConfig] =
    useState<JournalRankConfig | null>(null);
  useEffect(() => {
    let mounted = true;
    const load = () =>
      void api
        .journalRankConfig()
        .then((value) => {
          if (mounted) setJournalRankConfig(value);
        })
        .catch(() => {});
    load();
    window.addEventListener("neoread:journal-rank-config", load);
    return () => {
      mounted = false;
      window.removeEventListener("neoread:journal-rank-config", load);
    };
  }, []);
  const tags = paperTags(documents);
  const layout = prefs.layout ?? "table";
  const table = layout === "table" && view !== "duplicates";
  const graph = layout === "graph" && view !== "duplicates";
  const showAuthors = prefs.showAuthors !== false;
  const showBilingualTitles = useReaderStore(
    (state) => state.libraryPreferences.showBilingualTitles === true,
  );
  const cardScale = prefs.cardScale || 1;
  const [listPane, setListPane] = useState<HTMLElement | null>(null);
  const navigation = use(RelatedNavigationContext);
  const depth = navigation?.depth ?? 0;
  const memoryKey = `library:papers:${view}:${layout}:${depth}`;
  const order = JSON.stringify([sort, reverse, query, tagFilter]);
  useScrollMemoryOn(
    listPane,
    memoryKey,
    graph || view === "duplicates" || view === "trash",
  );
  useCardZoom(
    listPane,
    !table && !graph && view !== "duplicates" && view !== "trash",
    cardScale,
    (next) => void savePaperPreferences((p) => ({ ...p, cardScale: next })),
  );
  const sortBy = (next: PaperSort) =>
    void savePaperPreferences((p) => ({
      ...p,
      sort: next,
      sortReverse: (p.sort || "opened") === next ? !p.sortReverse : false,
    }));
  const groups = useMemo(() => {
    if (view !== "duplicates") return [];
    const shown = new Set(visible.map((d) => d.id));
    return duplicateGroups(documents, prefs.notDuplicates)
      .map((group) => group.filter((d) => shown.has(d.id)))
      .filter((group) => group.length > 0);
  }, [view, visible, documents, prefs.notDuplicates]);
  const visibleIds = useMemo(() => visible.map((d) => d.id), [visible]);
  // Include offscreen children in the table's logical row order. AttachmentRows
  // renders a primary row, the loaded items and sometimes a status row.
  const expanded = useAttachments((s) =>
    table && !picking && s.expanded.size ? s : null,
  );
  const childRows = useMemo(() => {
    const offsets = new Map<number, number>();
    let count = 0;
    if (expanded)
      visibleIds.forEach((id, index) => {
        if (!expanded.expanded.has(id)) return;
        const items = expanded.items[id];
        const status = !items || expanded.errors[id] || expanded.uploads[id];
        if (!items?.length && !status) return;
        count += 1 + (items?.length ?? 0) + (status ? 1 : 0);
        offsets.set(index, count);
      });
    return { count, offsets };
  }, [expanded, visibleIds]);
  const selected = documents.find((d) => d.id === selectedId);
  const pickedDocs = documents.filter((d) => picked.has(d.id));
  const pickedById = new Map(pickedDocs.map((doc) => [doc.id, doc]));
  const categories = paperCategories(prefs, documents);
  const category = view.startsWith("folder:") ? view.slice(7) : "";
  const smart = prefs.smartCategories || [];
  const title =
    view === "trash"
      ? t("回收站")
      : view.startsWith("tag:")
        ? `#${view.slice(4)}`
        : view.startsWith("smart:")
          ? smart.find((s) => `smart:${s.id}` === view)?.name ||
            t("智能标签分类")
          : category.replaceAll("/", " / ") ||
            viewLabels[view as BuiltinView] ||
            t("全部论文");
  useEffect(() => {
    // Pasting an arXiv ID, DOI or link anywhere outside a field imports it.
    const paste = (e: ClipboardEvent) => {
      const target = e.target as Element | null;
      if (
        target?.closest?.(
          'input, textarea, [contenteditable="true"], [role="dialog"]',
        )
      )
        return;
      const text = e.clipboardData?.getData("text/plain")?.trim() || "";
      if (!looksLikeReference(text)) return;
      e.preventDefault();
      const id = toast.loading(t("正在查找并下载论文…"));
      void importReference(text)
        .then((doc) =>
          toast.success(
            doc.library === "papers"
              ? t("已导入《{{title}}》", { title: doc.title })
              : t("这篇论文已在图书库中，可在那里移动"),
            { id },
          ),
        )
        .catch((error) => toast.error((error as Error).message, { id }));
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, []);
  useEffect(() => {
    // ⌘⇧C copies the selected papers in the last used citation format.
    const key = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        !e.shiftKey ||
        e.key.toLowerCase() !== "c" ||
        (e.target as Element | null)?.closest?.("input, textarea")
      )
        return;
      const state = usePaperUI.getState();
      const all = useReaderStore.getState().documents;
      const targets = state.picking
        ? all.filter((d) => state.picked.has(d.id))
        : all.filter((d) => d.id === state.selectedId);
      if (!targets.length) return;
      e.preventDefault();
      void copyCitations(
        targets,
        useReaderStore.getState().libraryPreferences.papers?.citationStyle ||
          "gb7714",
      );
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    // A paper that left the library (trash, move) cannot stay selected.
    if (
      selectedId &&
      !selected &&
      !(view === "trash" && trash.some((doc) => doc.id === selectedId))
    )
      ui.select(null);
  }, [selectedId, selected, view, trash, ui]);
  const mainRef = useRef<HTMLElement>(null);
  const [libraryBody, setLibraryBody] = useState<HTMLDivElement | null>(null);
  const clickIntent = useClickIntent(selectedId);
  useEffect(() => {
    // Nested menus/dialogs portal into the library too; only empty library
    // space should close the detail panel.
    const main = mainRef.current;
    if (!main || !selectedId) return;
    const away = (e: PointerEvent) => {
      if (
        e.button === 0 &&
        !(e.target as Element).closest(
          '[data-base-ui-portal], [data-paper-id], [data-attachment-row], .detail-sheet, button, a, input, textarea, select, label, [role="button"], [role="separator"], [role="tab"], [contenteditable="true"]',
        )
      )
        ui.select(null);
    };
    main.addEventListener("pointerdown", away);
    return () => main.removeEventListener("pointerdown", away);
  }, [selectedId, ui]);
  // Widths follow the pointer locally and are saved once the drag ends.
  const [draftWidths, setDraftWidths] =
    useState<Partial<Record<TableColumn, number>>>();
  const [minimumWidths, setMinimumWidths] = useState<
    Partial<Record<TableColumn, number>>
  >({});
  const [tableSpace, setTableSpace] = useState(0);
  const visibleColumnKey = columnControls.visible.join(",");
  // A gap dragged out at the last boundary belongs to this layout only.
  const [manualGap, setManualGap] = useState(false);
  useLayoutEffect(() => {
    if (!tableRoot) return;
    let lastWidth = 0;
    const measure = () => {
      const measured = columnMinimums(tableRoot);
      setMinimumWidths((previous) =>
        JSON.stringify(previous) === JSON.stringify(measured)
          ? previous
          : measured,
      );
      const width = tableRoot.clientWidth;
      if (width > 0 && width !== lastWidth) {
        lastWidth = width;
        setManualGap(false);
        setTableSpace(width);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(tableRoot);
    tableRoot
      .querySelectorAll(".paper-column-heading")
      .forEach((heading) => observer.observe(heading));
    return () => observer.disconnect();
  }, [tableRoot, visibleColumnKey]);
  const savedWidths: Partial<Record<TableColumn, number>> = {
    ...defaultColumnWidths,
    ...prefs.columnWidths,
    ...draftWidths,
  };
  for (const column of columnControls.visible) {
    const width = savedWidths[column];
    if (width !== undefined)
      savedWidths[column] = Math.max(width, minimumWidths[column] ?? 0);
  }
  // The table never exceeds the pane: adding columns or a narrower window
  // squeezes saved widths instead of scrolling horizontally. The trailing
  // menu column and the batch checkbox column are 32px each.
  const columnWidths = fitColumnWidths(
    savedWidths,
    columnControls.visible,
    tableSpace - 32 - (picking ? 32 : 0),
    minimumWidths,
    manualGap,
  );
  // Columns squeezed by fitting are saved at their displayed width alongside a
  // resize, so releasing the drag does not refit the columns that just moved.
  const fittedWidths = Object.fromEntries(
    columnControls.visible
      .filter((c) => (columnWidths[c] ?? 0) < (savedWidths[c] ?? 0))
      .map((c) => [c, columnWidths[c]]),
  );
  // With all widths fixed, a filler catches rounding and manual spare space.
  const fillTableSpace =
    columnWidths.title !== undefined ||
    !columnControls.visible.includes("title");
  const saveColumnWidths = (next: Partial<Record<TableColumn, number>>) =>
    void savePaperPreferences((p) => ({
      ...p,
      columnWidths: { ...p.columnWidths, ...next },
    }));
  const headerWidths = (cell: Element) =>
    Object.fromEntries(
      Array.from(
        cell.closest("tr")?.querySelectorAll<HTMLElement>("th[data-column]") ??
          [],
      ).map((th) => [th.dataset.column, th.getBoundingClientRect().width]),
    );
  const spareTableWidth = (cell: Element) =>
    cell
      .closest("tr")
      ?.querySelector<HTMLElement>('th[aria-hidden="true"]')
      ?.getBoundingClientRect().width ?? 0;
  const resizeColumn = (
    e: ReactPointerEvent<HTMLElement>,
    left: TableColumn[],
    right: TableColumn[],
  ) => {
    const minimums = columnMinimums(e.currentTarget.closest("tr")!);
    let current = headerWidths(e.currentTarget);
    let spareWidth = spareTableWidth(e.currentTarget);
    let previous = 0;
    let changedWidths: Partial<Record<TableColumn, number>> = {};
    dragHorizontally(
      e,
      (dx) => {
        // Reverse from the current layout instead of replaying the drag from
        // pointerdown, so columns already pushed aside do not snap back.
        const position = Math.round(dx);
        const result = resizeBoundary(
          current,
          left,
          right,
          position - previous,
          minimums,
          spareWidth,
        );
        previous = position;
        spareWidth = result.spareWidth;
        current = { ...current, ...result.widths };
        changedWidths = { ...changedWidths, ...result.widths };
        if (!right.length) setManualGap(true);
        setDraftWidths({ ...fittedWidths, ...changedWidths });
      },
      () => {
        if (Object.keys(changedWidths).length)
          saveColumnWidths({ ...fittedWidths, ...changedWidths });
        setDraftWidths(undefined);
      },
    );
  };
  const nudgeColumn = (
    e: ReactKeyboardEvent<HTMLElement>,
    left: TableColumn[],
    right: TableColumn[],
  ) => {
    const dx = { ArrowLeft: -resizeStep, ArrowRight: resizeStep }[e.key];
    if (!dx) return;
    e.preventDefault();
    const current = headerWidths(e.currentTarget);
    if (!right.length) setManualGap(true);
    saveColumnWidths({
      ...fittedWidths,
      ...resizeBoundary(
        current,
        left,
        right,
        dx,
        columnMinimums(e.currentTarget.closest("tr")!),
        spareTableWidth(e.currentTarget),
      ).widths,
    });
  };
  const saveDetailWidth = (width: number) =>
    void savePaperPreferences((p) => ({ ...p, detailWidth: width }));
  const trashPapers = async (docs: Document[], exitPicking: boolean) => {
    const result = await trashWithUndo(docs.map((d) => d.id));
    const state = usePaperUI.getState();
    if (exitPicking && !result.failed.length) state.stopPicking();
    else
      state.setPicked(
        [...state.picked].filter((id) => !result.deleted.includes(id)),
      );
    return result;
  };
  const actions: PaperMenuActions = {
    export: (doc) => setExportDocuments([doc]),
    open: openDocument,
    addAttachment: (doc, kind) => {
      useAttachments.setState({ selected: null });
      ui.select(doc.id);
      if (kind === "file") {
        attachmentTarget.current = doc;
        attachmentPicker.current?.click();
      } else useAttachments.setState({ adding: { doc, kind } });
    },
    move: moveToBooks,
    trash: (docs) => {
      const state = usePaperUI.getState();
      const selectedBatch =
        state.picking &&
        docs.length > 0 &&
        docs.length === state.picked.size &&
        docs.every((doc) => state.picked.has(doc.id));
      void trashPapers(docs, selectedBatch);
    },
    newCategory: (docs) => ui.setNaming(docs.map((d) => d.id)),
    newTag: (docs) => setTagging(docs.map((d) => d.id)),
  };
  const menuDocs = (doc: Document) =>
    picking && picked.has(doc.id) ? pickedDocs : [doc];
  const allPicked =
    visible.length > 0 && visible.every((d) => picked.has(d.id));
  const focusRow = (id: string) =>
    requestAnimationFrame(() =>
      listRef.current
        ?.querySelector<HTMLElement>(`[data-paper-id="${id}"]`)
        ?.focus(),
    );
  const onListKey = (e: React.KeyboardEvent) => {
    // The graph owns its node navigation and viewport keyboard shortcuts.
    if (graph) return;
    if (
      (e.target as Element).closest(
        "input, textarea, [role=menu], [role=dialog]",
      )
    )
      return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      ui.startPicking(visibleIds);
      return;
    }
    if (e.key === "Escape") {
      if (picking) ui.stopPicking();
      else ui.select(null);
      return;
    }
    // Number keys toggle the colored category in that position.
    const colored = prefs.colorCategories?.[Number(e.key) - 1];
    if (
      /^[1-9]$/.test(e.key) &&
      colored &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      const targets = picking ? pickedDocs : selected ? [selected] : [];
      if (!targets.length) return;
      e.preventDefault();
      void toggleCategoryFor(targets, colored.name);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!picking) {
        const rows = Array.from(
          listRef.current?.querySelectorAll<HTMLElement>(
            "[data-paper-id], [data-attachment-row]",
          ) || [],
        );
        const current = (
          document.activeElement as Element
        )?.closest<HTMLElement>("[data-paper-id], [data-attachment-row]");
        const index = current
          ? rows.indexOf(current)
          : rows.findIndex((row) => row.dataset.paperId === selectedId);
        const next =
          rows[
            Math.max(
              0,
              Math.min(
                rows.length - 1,
                index + (e.key === "ArrowDown" ? 1 : -1),
              ),
            )
          ];
        if (next) {
          next.focus();
          if (next.dataset.paperId) {
            useAttachments.setState({ selected: null });
            ui.select(next.dataset.paperId);
          } else next.click();
        }
        return;
      }
      const index = visibleIds.indexOf(
        (document.activeElement as HTMLElement)?.dataset.paperId ||
          selectedId ||
          "",
      );
      const next =
        visibleIds[
          Math.max(
            0,
            Math.min(
              visibleIds.length - 1,
              index + (e.key === "ArrowDown" ? 1 : -1),
            ),
          )
        ];
      if (next) {
        if (!picking) ui.select(next);
        focusRow(next);
      }
    }
  };
  const emptyState = (
    <div className="empty-state">
      <h2>{documents.length ? t("没有符合条件的论文") : t("暂无论文")}</h2>
      {documents.length > 0 &&
        (query || view !== "all" || tagFilter.tags.length > 0) && (
          <Button
            variant="outline"
            onClick={() => {
              ui.setQuery("");
              ui.setView("all");
              ui.setTagFilter({ ...tagFilter, tags: [] });
            }}
          >
            {t("显示全部论文")}
          </Button>
        )}
    </div>
  );
  const tableRowIndex = (index: number) => {
    let row = index + 2;
    for (const [parent, extra] of childRows.offsets) {
      if (parent >= index) break;
      row = index + 2 + extra;
    }
    return row;
  };
  const renderRow = (
    doc: Document,
    tableColumns?: TableColumn[],
    card = false,
    index?: number,
    onMenuChange?: (open: boolean) => void,
    rowIndex?: number,
  ) => (
    <Fragment key={doc.id}>
      <PaperRow
        columns={tableColumns}
        rowIndex={rowIndex}
        index={index}
        count={visible.length}
        onMenuChange={onMenuChange}
        card={card}
        showAuthors={showAuthors}
        showBilingualTitles={showBilingualTitles}
        fillTableSpace={fillTableSpace}
        expanded={expandedAttachments.has(doc.id)}
        onToggleAttachments={() => toggleAttachments(doc.id)}
        doc={doc}
        job={jobs.get(doc.id)}
        onSettings={onSettings}
        selected={
          !picking && (selectedId === doc.id || clickIntent.pending === doc.id)
        }
        picking={picking}
        picked={picked.has(doc.id)}
        colors={paperColors(doc, prefs.colorCategories)}
        journalRankConfig={journalRankConfig}
        dragIds={() => (picked.has(doc.id) ? [...picked] : [doc.id])}
        onActivate={(e) => {
          if (picking || e.metaKey || e.ctrlKey || e.shiftKey)
            ui.togglePick(doc.id, e.shiftKey, visibleIds);
          else {
            // Warm only the activated paper, using the double-click window.
            if (selectedId !== doc.id) BookCoverImage.preload(doc);
            // A click waits out the double-click window; an open sheet
            // switches to the paper at once, as a double click opens it anyway.
            const select = () => {
              useAttachments.setState({ selected: null });
              ui.select(selectedId === doc.id ? null : doc.id);
            };
            if (!e.detail || (selectedId && selectedId !== doc.id)) select();
            else clickIntent.defer(doc.id, select);
          }
        }}
        onOpen={() => {
          clickIntent.cancel();
          openDocument(doc);
        }}
        onFilterTag={(tag) =>
          ui.setTagFilter({
            match: "all",
            tags: tagFilter.tags.some((item) => tagKey(item) === tagKey(tag))
              ? tagFilter.tags
              : [...tagFilter.tags, tag],
          })
        }
        menu={
          <PaperMenuItems
            kind="context"
            docs={menuDocs(doc)}
            actions={actions}
          />
        }
        moreMenu={
          <PaperMenuItems
            kind="dropdown"
            docs={menuDocs(doc)}
            actions={actions}
          />
        }
      />
      {!picking && !card && expandedAttachments.has(doc.id) && (
        <AttachmentRows
          doc={doc}
          parentIndex={rowIndex}
          onMenuChange={onMenuChange}
          colSpan={
            tableColumns
              ? tableColumns.length + 1 + (fillTableSpace ? 1 : 0)
              : undefined
          }
          openDocument={openDocument}
        />
      )}
    </Fragment>
  );
  return (
    <main className="library-main paper-library" ref={mainRef}>
      <header className="library-topbar">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="library-title truncate">{title}</h1>
          {view !== "trash" && tagFilter.tags.length > 0 && (
            <div
              className="paper-tag-summary"
              role="region"
              aria-label={t("当前标签条件")}
            >
              <span>
                {tagFilter.match === "all" ? t("全部 AND") : t("任一 OR")}
              </span>
              {tagFilter.tags.map((tag) => (
                <Button
                  key={tagKey(tag)}
                  variant="secondary"
                  size="xs"
                  title={tag}
                  aria-label={t("取消标签筛选 {{tag}}", { tag })}
                  onClick={() =>
                    ui.setTagFilter({
                      ...tagFilter,
                      tags: tagFilter.tags.filter((item) => item !== tag),
                    })
                  }
                >
                  <span className="max-w-40 truncate">{tag}</span>
                  <X className="size-3" />
                </Button>
              ))}
              <span className="tabular-nums">
                {t("{{count}} 篇", { count: visible.length })}
              </span>
              <Button
                variant="destructive-ghost"
                size="icon-xs"
                aria-label={t("清除当前标签条件")}
                title={t("清除当前标签条件")}
                onClick={() => ui.setTagFilter({ ...tagFilter, tags: [] })}
              >
                <Trash2 />
              </Button>
            </div>
          )}
          {view !== "trash" && tagFilter.tags.length === 0 && (
            <span className="text-xs text-muted-foreground">
              {visible.length}
            </span>
          )}
        </div>
        {view !== "trash" && (
          <div className="flex items-center gap-2">
            <div className="search-field paper-search">
              <Search className="size-4" />
              <SearchInput
                aria-label={t("搜索论文")}
                placeholder={t("标题、作者、出处、DOI、摘要、标签…")}
                title={t(
                  "空格分隔的词需全部命中，不支持 AND/OR 表达式；标签组合可点击表格标签列筛选",
                )}
                value={query}
                onChange={(e) => ui.setQuery(e.target.value)}
                onClear={() => ui.setQuery("")}
              />
            </div>
            {/* Table column headers sort the table themselves. */}
            {!table && !graph && (
              <Select
                value={sort}
                onValueChange={(value) => {
                  if (value)
                    void savePaperPreferences((p) => ({
                      ...p,
                      sort: value as PaperSort,
                      sortReverse: false,
                    }));
                }}
              >
                <SelectTrigger size="sm" aria-label={t("排序")}>
                  <SelectValue>{sortLabels[sort]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(sortLabels) as PaperSort[]).map((key) => (
                    <SelectItem key={key} value={key}>
                      {sortLabels[key]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Tabs
              value={layout}
              onValueChange={(value) => {
                if (value === "graph") ui.stopPicking();
                void savePaperPreferences((p) => ({
                  ...p,
                  layout: value as "card" | "table" | "graph",
                }));
              }}
            >
              <TabsList aria-label={t("显示方式")}>
                <TabsTrigger
                  value="table"
                  aria-label={t("表格")}
                  title={t("表格")}
                >
                  <Table2 />
                </TabsTrigger>
                <TabsTrigger
                  value="card"
                  aria-label={t("卡片")}
                  title={t("卡片")}
                >
                  <LayoutGrid />
                </TabsTrigger>
                <TabsTrigger
                  value="graph"
                  aria-label={t("图谱")}
                  title={t("图谱")}
                >
                  <Network />
                </TabsTrigger>
              </TabsList>
            </Tabs>
            {!graph && (
              <LibraryBatchButton
                active={picking}
                disabled={!visible.length && !picking}
                onToggle={() =>
                  picking ? ui.stopPicking() : ui.startPicking()
                }
              />
            )}
          </div>
        )}
      </header>
      {view === "trash" ? (
        <div className="library-content">
          <TrashView documents={trash} focusedId={selectedId} />
        </div>
      ) : (
        <div className="paper-library-body" ref={setLibraryBody}>
          <section
            className="paper-list-pane"
            ref={setListPane}
            style={
              {
                "--card-scale": cardScale,
                overflowAnchor: table || layout === "card" ? "none" : undefined,
              } as React.CSSProperties
            }
            aria-label={graph ? t("论文图谱") : t("论文列表")}
            onKeyDown={onListKey}
          >
            {loading ? (
              <div className="empty-state">
                <Loader2 className="animate-spin text-muted-foreground" />
              </div>
            ) : graph ? (
              <Suspense
                fallback={
                  <div className="empty-state">{t("正在加载图谱…")}</div>
                }
              >
                <PaperGraph
                  key={navigation?.graphKey}
                  documents={visible}
                  selectedId={selectedId}
                  showBilingualTitles={showBilingualTitles}
                  onSelect={(doc) => {
                    useAttachments.setState({ selected: null });
                    ui.select(doc.id);
                  }}
                  onOpen={openDocument}
                />
              </Suspense>
            ) : visible.length || table ? (
              view === "duplicates" ? (
                <div className="paper-list" ref={listRef}>
                  {groups.map((group) => (
                    <section
                      key={group[0].id}
                      className="paper-duplicate-group"
                      aria-label={t("{{count}} 个版本", {
                        count: group.length,
                      })}
                    >
                      <header className="paper-duplicate-head">
                        <span>
                          {t("{{count}} 个版本", { count: group.length })}
                        </span>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            void savePaperPreferences((p) => ({
                              ...p,
                              notDuplicates: [
                                ...new Set([
                                  ...(p.notDuplicates || []),
                                  ...group.flatMap((a, x) =>
                                    group
                                      .slice(x + 1)
                                      .map((b) => pairKey(a.id, b.id)),
                                  ),
                                ]),
                              ],
                            }))
                          }
                        >
                          {t("不是重复")}
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={group.length < 2}
                          onClick={() => setMerging(group)}
                        >
                          <Merge />
                          {t("合并…")}
                        </Button>
                      </header>
                      <div role="list">
                        {group.map((doc) => renderRow(doc))}
                      </div>
                    </section>
                  ))}
                </div>
              ) : table ? (
                <div className="paper-list paper-table" ref={setTableRef}>
                  <Table
                    {...columnControls.target()}
                    aria-rowcount={
                      visible.length
                        ? visible.length + childRows.count + 1
                        : undefined
                    }
                    style={{ width: "100%" }}
                  >
                    <caption className="sr-only">{t("论文库")}</caption>
                    <PaperTableHeader
                      order={columnControls.order}
                      visible={columnControls.visible}
                    >
                      <TableRow>
                        {picking && <TableHead className="w-8" />}
                        {columnControls.visible.map((c, i, order) => {
                          const left = order.slice(0, i + 1);
                          const right = order.slice(i + 1);
                          const sortKey = columnSort[c];
                          const active = sort === sortKey;
                          const descending =
                            descendingSorts.has(sort) !== reverse;
                          const Arrow = descending ? ArrowDown : ArrowUp;
                          return (
                            <TableHead
                              key={c}
                              scope="col"
                              data-column={c}
                              style={{ width: columnWidths[c] }}
                              aria-sort={
                                active
                                  ? descending
                                    ? "descending"
                                    : "ascending"
                                  : undefined
                              }
                            >
                              <div className="paper-column-heading">
                                {c === "tags" ? (
                                  <PaperTagFilterButton
                                    documents={documents}
                                    jobs={jobs}
                                    trash={trash}
                                    onLocate={(doc, trashed) => {
                                      ui.stopPicking();
                                      useAttachments.setState({
                                        selected: null,
                                      });
                                      if (trashed) ui.setView("trash");
                                      else if (!visibleIds.includes(doc.id)) {
                                        ui.setView("all");
                                        ui.setQuery("");
                                        ui.setTagFilter({
                                          ...tagFilter,
                                          tags: [],
                                        });
                                      }
                                      ui.select(doc.id);
                                      if (!trashed) focusRow(doc.id);
                                    }}
                                    trigger={columnControls.handle(c)}
                                  />
                                ) : (
                                  columnControls.handle(
                                    c,
                                    <>
                                      <span className="shrink-0 whitespace-nowrap">
                                        {c === "title"
                                          ? t("标题")
                                          : columnLabels[c]}
                                      </span>
                                      {sortKey && (
                                        <Arrow
                                          className={
                                            active ? undefined : "invisible"
                                          }
                                          aria-hidden="true"
                                        />
                                      )}
                                    </>,
                                    sortKey ? () => sortBy(sortKey) : undefined,
                                  )
                                )}
                              </div>
                              <span
                                role="separator"
                                aria-orientation="vertical"
                                aria-label={t("调整{{column}}列宽度", {
                                  column:
                                    c === "title" ? t("标题") : columnLabels[c],
                                })}
                                tabIndex={0}
                                className="paper-column-resizer"
                                onPointerDown={(e) =>
                                  resizeColumn(e, left, right)
                                }
                                onKeyDown={(e) => nudgeColumn(e, left, right)}
                              />
                            </TableHead>
                          );
                        })}
                        {fillTableSpace && (
                          <TableHead
                            aria-hidden="true"
                            style={{ padding: 0 }}
                          />
                        )}
                        <TableHead className="w-8" />
                      </TableRow>
                    </PaperTableHeader>
                    <TableBody>
                      <PaperWindow
                        documents={visible}
                        list={listRef}
                        memoryKey={memoryKey}
                        order={order}
                        childRowCount={childRows.count}
                        visibleColumns={columnControls.visible.join(",")}
                        showAuthors={showAuthors}
                        showBilingualTitles={showBilingualTitles}
                        table
                        selectedId={selectedId}
                      >
                        {(doc, index, menu) =>
                          renderRow(
                            doc,
                            columnControls.visible,
                            false,
                            index,
                            menu,
                            tableRowIndex(index),
                          )
                        }
                      </PaperWindow>
                      {!visible.length && (
                        <TableRow>
                          <TableCell
                            colSpan={
                              columnControls.visible.length +
                              1 +
                              (fillTableSpace ? 1 : 0) +
                              (picking ? 1 : 0)
                            }
                          >
                            {emptyState}
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div
                  className="paper-grid"
                  data-bilingual-titles={showBilingualTitles || undefined}
                  ref={listRef}
                  role="list"
                >
                  <PaperWindow
                    documents={visible}
                    list={listRef}
                    memoryKey={memoryKey}
                    order={order}
                    showAuthors={showAuthors}
                    showBilingualTitles={showBilingualTitles}
                    selectedId={selectedId}
                  >
                    {(doc, index, menu) =>
                      renderRow(doc, undefined, true, index, menu)
                    }
                  </PaperWindow>
                </div>
              )
            ) : (
              emptyState
            )}
          </section>
          <LibraryWorkbenchButton />
          {picking && (
            <DocumentBatchBar
              className="paper-batch-bar"
              docs={pickedDocs}
              allChecked={allPicked}
              onToggleAll={() => {
                if (!allPicked) return ui.setPicked([...picked, ...visibleIds]);
                const remaining = new Set(picked);
                for (const id of visibleIds) remaining.delete(id);
                ui.setPicked(remaining);
              }}
              countLabel={t("已选 {{count}} 篇", { count: picked.size })}
              categories={categories}
              tags={tags}
              category={category}
              onOpen={
                openDocuments &&
                ((docs) => {
                  openDocuments(docs);
                  ui.stopPicking();
                })
              }
              onExport={() =>
                setExportDocuments(
                  [...picked].flatMap((id) => {
                    const doc = pickedById.get(id);
                    return doc ? [doc] : [];
                  }),
                )
              }
              onExportCitations={(docs) =>
                exportCitations(
                  docs,
                  t("{{count}} 篇论文", { count: docs.length }),
                )
              }
              onNewCategory={actions.newCategory}
              onNewTag={actions.newTag}
              onTrash={(docs) => void trashPapers(docs, true)}
            />
          )}
          <DetailSheet
            open={!!selected && !picking}
            onClose={() => ui.select(null)}
            container={libraryBody}
            label={t("论文详情")}
            width={prefs.detailWidth}
            saveWidth={saveDetailWidth}
          >
            {selected &&
              (selectedAttachment?.documentId === selected.id ? (
                <AttachmentDetail
                  key={selectedAttachment.id}
                  doc={selected}
                  item={selectedAttachment}
                />
              ) : (
                <PaperDetail
                  key={selected.id}
                  doc={selected}
                  actions={actions}
                />
              ))}
          </DetailSheet>
        </div>
      )}
      {exportDocuments && (
        <ExportDocumentDialog
          key={exportDocuments.map((doc) => doc.id).join()}
          documents={exportDocuments}
          onClose={() => setExportDocuments(null)}
        />
      )}
      {exporting && (
        <CitationDialog
          docs={documents.filter((d) => exporting.ids.includes(d.id))}
          title={exporting.title}
          onClose={() => ui.setExporting(null)}
          onEdit={(doc) => {
            ui.setExporting(null);
            ui.stopPicking();
            ui.setView("all");
            ui.setQuery("");
            ui.setTagFilter({ ...tagFilter, tags: [] });
            ui.select(doc.id);
          }}
        />
      )}
      {tagging && (
        <CategoryDialog
          kind="tag"
          count={tagging.length}
          suggestions={tags.filter((tag) =>
            documents.some(
              (doc) => tagging.includes(doc.id) && !hasTag(doc, tag),
            ),
          )}
          onClose={() => setTagging(null)}
          onSave={async (names) => {
            await addTags(
              documents.filter((d) => tagging.includes(d.id)),
              names,
            );
            return true;
          }}
        />
      )}
      {ui.smartEditing && (
        <SmartCategoryDialog
          smart={ui.smartEditing}
          isNew={!smart.some((s) => s.id === ui.smartEditing!.id)}
          tags={tags}
          onClose={() => ui.setSmartEditing(null)}
          onSave={(next) => {
            void savePaperPreferences((p) => saveSmartCategory(p, next));
            ui.setView(`smart:${next.id}`);
          }}
        />
      )}
      {merging && (
        <MergeDialog group={merging} onClose={() => setMerging(null)} />
      )}
      {naming && (
        <CategoryDialog
          count={naming.length}
          parent={ui.namingParent}
          onClose={() => ui.setNaming(null)}
          onSave={([name]) =>
            createCategory(
              "papers",
              name,
              documents.filter((d) => naming.includes(d.id)),
              ui.namingParent,
            )
          }
        />
      )}
      <input
        hidden
        type="file"
        multiple
        ref={attachmentPicker}
        aria-label={t("为论文选择附件")}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files || []);
          event.currentTarget.value = "";
          if (attachmentTarget.current)
            void uploadAttachments(attachmentTarget.current, files);
        }}
      />
      {preview && (
        <Suspense
          fallback={
            <span role="status" className="sr-only">
              {t("正在打开附件预览…")}
            </span>
          }
        >
          <AttachmentPreview />
        </Suspense>
      )}
    </main>
  );
}

// A paper already in the reader's first language offers no translate action.
// It appears only once the server confirms a different or unknown language.
function ManualTranslationButton({
  doc,
  job,
  disabled,
  onStart,
}: {
  doc: Document;
  job: Processing;
  disabled: boolean;
  onStart: () => void;
}) {
  const sameLanguage = useDocumentLanguageState(doc, job);
  if (sameLanguage !== false) return null;
  return (
    <Button
      size="xs"
      variant="ghost"
      data-row-action
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onStart();
      }}
    >
      <Languages className="size-3" />
      {t("翻译", { context: "action" })}
    </Button>
  );
}

function PaperProcessing({ doc, job }: { doc: Document; job?: Processing }) {
  const [retrying, setRetrying] = useState(false);
  const retryLock = useRef(false);
  useEffect(() => {
    retryLock.current = false;
    setRetrying(false);
  }, [job?.updatedAt]);
  // Never rejects: a failure unlocks the button and shows a toast.
  const startTranslation = async (documentId: string) => {
    if (retryLock.current) return;
    retryLock.current = true;
    setRetrying(true);
    try {
      await api.setAssistance(documentId, "start");
    } catch (error) {
      retryLock.current = false;
      setRetrying(false);
      toast.error((error as Error).message);
    }
  };
  if (job?.manualTranslation && !job.enabled && job.phase === "translating") {
    return (
      <ManualTranslationButton
        doc={doc}
        job={job}
        disabled={retrying}
        onStart={() => void startTranslation(job.documentId)}
      />
    );
  }
  if (
    !job ||
    job.enabled === false ||
    job.status === "paused" ||
    job.phase === "ready" ||
    job.status === "complete"
  )
    return null;
  const parsing = job.phase === "learning" || !!job.reparsing;
  const status = job.reparsing
    ? (job.translating?.status ?? job.status)
    : parsing
      ? job.status
      : (job.translating?.status ?? job.status);
  const label =
    status === "queued"
      ? parsing
        ? t("等待解析")
        : t("等待翻译")
      : status === "waiting"
        ? t("等待 AI 配置")
        : status === "failed"
          ? parsing
            ? t("解析失败")
            : t("翻译中断")
          : parsing
            ? t("解析中")
            : t("翻译中");
  const done = parsing ? job.pagesDone : job.translationsDone;
  const total = parsing ? job.pagesTotal : job.translationsTotal;
  const value =
    total > 0 ? Math.max(0, Math.min(100, (done / total) * 100)) : null;
  const retry = async () => {
    if (retryLock.current) return;
    retryLock.current = true;
    setRetrying(true);
    try {
      await api.process(job.documentId);
      // Keep disabled until polling receives the updated task.
    } catch (error) {
      retryLock.current = false;
      setRetrying(false);
      toast.error((error as Error).message);
    }
  };
  return (
    <span className="paper-title-processing" role="status">
      <span>{label}</span>
      <Progress
        aria-label={parsing ? t("解析进度") : t("翻译进度")}
        value={value}
        className="processing-progress"
      />
      {status === "failed" && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={parsing ? t("重试解析") : t("重试翻译")}
          data-row-action
          disabled={retrying}
          onClick={(event) => {
            event.stopPropagation();
            void retry();
          }}
        >
          <RefreshCw className="size-3" />
        </Button>
      )}
    </span>
  );
}

/** One of the four drawn cover colours, stable for a paper. */
const coverTone = (id: string) =>
  [...id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 4;

function PaperRow({
  doc,
  index,
  rowIndex,
  count,
  onMenuChange,
  job,
  selected,
  picking,
  picked,
  colors,
  journalRankConfig,
  columns,
  card,
  showAuthors,
  showBilingualTitles,
  fillTableSpace,
  dragIds,
  onActivate,
  onOpen,
  onFilterTag,
  menu,
  moreMenu,
  expanded,
  onToggleAttachments,
  onSettings,
}: {
  doc: Document;
  job?: Processing;
  selected: boolean;
  index?: number;
  count: number;
  rowIndex?: number;
  onMenuChange?: (open: boolean) => void;
  picking: boolean;
  picked: boolean;
  colors: { name: string; color: string }[];
  journalRankConfig: JournalRankConfig | null;
  /** Table columns; the row renders as a list row without them. */
  columns?: TableColumn[];
  /** Render as a cover card in the paper grid. */
  card: boolean;
  showAuthors: boolean;
  showBilingualTitles: boolean;
  fillTableSpace: boolean;
  dragIds: () => string[];
  onActivate: (e: React.MouseEvent | React.KeyboardEvent) => void;
  onOpen: () => void;
  onFilterTag: (tag: string) => void;
  menu: React.ReactNode;
  moreMenu: React.ReactNode;
  expanded: boolean;
  onToggleAttachments: () => void;
  onSettings?: () => void;
}) {
  const upload = useAttachments((s) => s.uploads[doc.id]);
  const cached = useAttachments((s) => s.items[doc.id]);
  const hasAttachments =
    (doc.attachmentCount || 0) > 0 || !!cached?.length || !!upload;
  const drop = useAttachmentDrop(doc, expanded && !picking && hasAttachments);
  const disclosure = !picking && !card && hasAttachments && (
    <Button
      size="icon-xs"
      variant="ghost"
      className="paper-attachment-toggle"
      data-row-action
      aria-label={
        expanded
          ? t("收起 {{title}} 的附件", { title: doc.title })
          : t("展开 {{title}} 的附件", { title: doc.title })
      }
      aria-expanded={expanded}
      onClick={(event) => {
        event.stopPropagation();
        onToggleAttachments();
      }}
    >
      <ChevronRight className={expanded ? "rotate-90" : undefined} />
    </Button>
  );
  const authors = showAuthors ? authorsShort(doc) : "";
  const authorLine = authors && (
    <p className="paper-row-byline" title={authors}>
      {authors}
    </p>
  );
  const dragImage = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => dragImage.current?.(), []);
  const percent = paperProgress(doc.percentage);
  const check = picking && (
    <span className="paper-row-check" data-row-action>
      <Checkbox
        checked={picked}
        aria-label={t("选择 {{title}}", { title: doc.title })}
        onCheckedChange={() => onActivate({} as React.MouseEvent)}
      />
    </span>
  );
  const title = (
    <p className="paper-row-title" title={doc.title}>
      <span className="paper-row-title-text">
        {colors.length > 0 && (
          <span
            className="paper-row-colors"
            role="img"
            aria-label={colors.map((c) => c.name).join("、")}
            title={colors.map((c) => c.name).join("、")}
          >
            {colors.map((c) => (
              <span
                key={c.name}
                className="color-dot"
                style={{ background: c.color }}
              />
            ))}
          </span>
        )}
        {doc.favorite && (
          <Star className="mr-1 inline size-3 fill-current text-amber-500" />
        )}
        {doc.title}
      </span>
      {disclosure}
    </p>
  );
  const translated =
    showBilingualTitles && (!columns || columns.includes("title"))
      ? displayTitleTranslation(doc)
      : undefined;
  const translationLine = translated && (
    <p className="library-title-translation truncate" title={translated}>
      {translated}
    </p>
  );
  const dropHint = drop.armed && (
    <span className="paper-attachment-drop-hint" role="status">
      <Paperclip />
      {t("松开以添加为论文附件")}
    </span>
  );
  const status = (
    <span className="paper-row-status" data-status={doc.readingStatus}>
      {doc.readingStatus === "reading" && percent > 0
        ? `${percent}%`
        : statusLabels[doc.readingStatus]}
    </span>
  );
  const counts = (
    <>
      {!columns && <PaperProcessing doc={doc} job={job} />}
      {doc.noteCount > 0 && (
        <span title={t("{{count}} 条批注", { count: doc.noteCount })}>
          <StickyNote className="size-3" />
          {doc.noteCount}
        </span>
      )}
      {doc.openQuestionCount > 0 && (
        <span
          title={t("{{count}} 个问题待回答", {
            count: doc.openQuestionCount,
          })}
        >
          <CircleHelp className="size-3" />
          {doc.openQuestionCount}
        </span>
      )}
      {doc.highlightCount > 0 && (
        <span title={t("{{count}} 处划线", { count: doc.highlightCount })}>
          <Highlighter className="size-3" />
          {doc.highlightCount}
        </span>
      )}
    </>
  );
  const more = (
    <span data-row-action>
      <DropdownMenu onOpenChange={onMenuChange}>
        <DropdownMenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              className="paper-row-more"
              aria-label={t("{{title}} 的更多操作", { title: doc.title })}
            />
          }
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {moreMenu}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
  const cell = (column: PaperColumn) => {
    switch (column) {
      case "authors":
        return authorsShort(doc, 2);
      case "year":
        return paperYear(doc.metadata);
      case "published":
        return (
          publicationDate(doc.metadata.date)?.label || doc.metadata.date || "—"
        );
      case "progress":
        return `${percent}%`;
      case "size":
        return fileSize(doc.size);
      case "doi":
        return doc.metadata.doi || "—";
      case "arxiv":
        return doc.metadata.arxiv || "—";
      case "tags":
        return doc.tags.length ? (
          <div className="paper-table-tags" title={doc.tags.join("、")}>
            {doc.tags.map((tag) => (
              <Badge
                key={tag}
                variant="secondary"
                render={<button type="button" />}
                data-row-action
                className="max-w-28 shrink-0 cursor-pointer hover:bg-secondary/80 motion-safe:active:scale-95"
                aria-label={t("按 AND 筛选标签 {{tag}}", { tag })}
                title={t("加入 AND 筛选：{{tag}}", { tag })}
                onClick={(event) => {
                  event.stopPropagation();
                  onFilterTag(tag);
                }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <span className="truncate">#{tag}</span>
              </Badge>
            ))}
          </div>
        ) : (
          "—"
        );
      case "venue":
        return <PaperVenue metadata={doc.metadata} />;
      case "added":
        return new Date(doc.createdAt).toLocaleDateString(locale());
      case "opened":
        return wasOpened(doc) ? relativeTime(doc.lastOpenedAt) : t("未打开");
      case "notes":
        return <span className="paper-row-meta">{counts}</span>;
      case "remark":
        return (
          <span title={doc.metadata.remark}>{doc.metadata.remark || "—"}</span>
        );
      case "status":
        return status;
    }
  };
  return (
    <ContextMenu onOpenChange={onMenuChange}>
      <ContextMenuTrigger
        render={columns ? <tr /> : <article />}
        data-paper-index={index}
        aria-rowindex={rowIndex}
        aria-posinset={card && index !== undefined ? index + 1 : undefined}
        aria-setsize={card && index !== undefined ? count : undefined}
        role={columns ? undefined : "listitem"}
        className={
          columns ? "paper-table-row" : card ? "paper-card" : "paper-row"
        }
        data-paper-id={doc.id}
        data-attachment-drop={drop.armed || undefined}
        onDragEnter={drop.onDragEnter}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
        data-selected={selected || undefined}
        data-picked={picked || undefined}
        tabIndex={0}
        draggable
        aria-label={
          translated
            ? t("{{title}}，译名：{{translated}}", {
                title: doc.title,
                translated,
              })
            : doc.title
        }
        onDragStart={(e) => {
          const ids = dragIds();
          e.dataTransfer.setData(DOCUMENT_DRAG_TYPE, JSON.stringify(ids));
          e.dataTransfer.effectAllowed = "copy";
          dragImage.current?.();
          dragImage.current = setPaperDragImage(
            e.dataTransfer,
            doc.title,
            ids.length,
          );
        }}
        onDragEnd={() => {
          dragImage.current?.();
          dragImage.current = undefined;
        }}
        onClick={(e) => {
          // The second click of a double click opens instead.
          if (
            e.detail > 1 ||
            (e.target as Element).closest("[data-row-action]")
          )
            return;
          onActivate(e);
        }}
        onDoubleClick={(e) => {
          if ((e.target as Element).closest("[data-row-action]")) return;
          if (!picking) onOpen();
        }}
        onKeyDown={(e) => {
          if (
            e.target !== e.currentTarget &&
            !(e.target as Element).closest("[data-paper-venue]")
          )
            return;
          if (
            !picking &&
            !card &&
            hasAttachments &&
            (e.key === "ArrowRight" || e.key === "ArrowLeft")
          ) {
            e.preventDefault();
            e.stopPropagation();
            toggleAttachments(doc.id, e.key === "ArrowRight");
          }
          if (e.key === "Enter") {
            e.preventDefault();
            if (picking) onActivate(e);
            else onOpen();
          }
          if (e.key === " ") {
            e.preventDefault();
            onActivate(e);
          }
        }}
      >
        {columns ? (
          <>
            {picking && <TableCell className="w-8">{check}</TableCell>}
            {columns.map((column) =>
              column === "title" ? (
                <TableCell
                  key="title"
                  data-column="title"
                  className="paper-table-title"
                >
                  <div className="paper-table-title-stack">
                    <div className="paper-table-title-content">
                      {title}
                      <PaperProcessing doc={doc} job={job} />
                    </div>
                    {translationLine}
                    {authorLine}
                    <JournalRankBadges
                      id={doc.id}
                      venue={doc.metadata.venue || ""}
                      venueShort={doc.metadata.venueShort}
                      config={journalRankConfig}
                    />
                  </div>
                </TableCell>
              ) : (
                <TableCell
                  key={column}
                  data-column={column}
                  title={
                    column === "doi"
                      ? doc.metadata.doi
                      : column === "arxiv"
                        ? doc.metadata.arxiv
                        : column === "added"
                          ? new Date(doc.createdAt).toLocaleString(locale())
                          : column === "opened" && wasOpened(doc)
                            ? new Date(doc.lastOpenedAt).toLocaleString(
                                locale(),
                              )
                            : undefined
                  }
                >
                  {column === columns[0] && !columns.includes("title") && (
                    <>{disclosure}</>
                  )}
                  {cell(column)}
                </TableCell>
              ),
            )}
            {fillTableSpace && (
              <TableCell aria-hidden="true" style={{ padding: 0 }} />
            )}
            <TableCell className="w-8">
              {dropHint}
              {more}
            </TableCell>
          </>
        ) : card ? (
          <>
            {dropHint}
            {check}
            <div className="book-cover-frame paper-cover-frame">
              <div
                className={`book-cover paper-card-cover cover-${coverTone(doc.id)}`}
              >
                <BookCoverImage doc={doc} />
                <div className="cover-title">{doc.title}</div>
              </div>
              {job && (
                <div data-row-action>
                  {job.manualTranslation &&
                  !job.enabled &&
                  job.phase !== "learning" ? (
                    <span className="cover-analyze">
                      <PaperProcessing doc={doc} job={job} />
                    </span>
                  ) : (
                    <CoverProcessing
                      job={job}
                      learningName="解析"
                      onSettings={onSettings ?? (() => {})}
                    />
                  )}
                </div>
              )}
            </div>
            <div className="paper-card-titles">
              {title}
              {translationLine}
            </div>
            {authorLine}
            <div
              className="book-progress"
              role="progressbar"
              aria-label={t("阅读进度")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div style={{ width: `${percent}%` }} />
            </div>
            <p className="book-status">
              {statusLabels[doc.readingStatus]} · {percent}%
              <span>{(doc.size / 1024 / 1024).toFixed(1)} MB</span>
            </p>
          </>
        ) : (
          <>
            {dropHint}
            {check}
            <div className="paper-row-main">
              {title}
              {translationLine}
              <PaperByline doc={doc} showAuthors={showAuthors} />
              <JournalRankBadges
                id={doc.id}
                venue={doc.metadata.venue || ""}
                venueShort={doc.metadata.venueShort}
                config={journalRankConfig}
              />
            </div>
            <div className="paper-row-meta">
              {counts}
              {status}
            </div>
            {more}
          </>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">{menu}</ContextMenuContent>
    </ContextMenu>
  );
}
