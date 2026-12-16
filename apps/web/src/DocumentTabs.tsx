import { t } from "./i18n";
import { reducedMotion } from "./motion";
import { useEffect, useRef, useState } from "react";
import { Plus, RotateCcw, X, Check, ChevronDown, Hammer } from "lucide-react";
import { documentTabCommand, type Document } from "@neoread/core";
import type { Processing, ReaderTheme } from "@neoread/core";
import { Tabs, TabsList, TabsTrigger } from "@neoread/ui/components/tabs";
import { Button } from "@neoread/ui/components/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
} from "@neoread/ui/components/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@neoread/ui/components/dropdown-menu";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@neoread/ui/components/context-menu";
import { toast } from "sonner";
import {
  useReaderStore,
  refreshLibrary,
  documentTabsShown,
  libraryMode,
} from "./store";
import { flushProgress } from "./progress";
import { tabCloseWarning } from "./document-tab-guards";
import { Workspace } from "./Workspace";
import { useTabReorder } from "./useTabReorder";
import { LibraryIcon, libraryModes } from "./LibraryModeSwitcher";
import { LiveWorkbench } from "./workbench/LiveWorkbench";
import {
  createWorkbenchComposerStore,
  type WorkbenchComposerStore,
} from "./workbench/composer-store";
import { revealFile } from "./papers/actions";
import { ExportDocumentDialog } from "./ExportDocumentDialog";
import "./document-tabs.css";

const closeDuration = 150;
const animated = () => !reducedMotion();

export function DocumentTabs({
  onSelect,
  onLibrary,
  onNew,
}: {
  onSelect: (doc: Document) => void;
  onLibrary: () => void;
  onNew: () => void;
}) {
  const {
    documents,
    tabIds,
    active,
    workbench,
    openWorkbench,
    closeWorkbench,
    closeTabs,
    moveTab,
    closedTabGroups,
    libraryPreferences,
  } = useReaderStore();
  const mode = libraryMode(libraryPreferences);
  const library = libraryModes[mode];
  const hasWorkbench = workbench !== null;
  const workbenchActive = workbench?.active === true;
  const activeReader = workbenchActive ? null : active;
  const activeReaderId = activeReader?.id;
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const [closing, setClosing] = useState(false);
  const [leaving, setLeaving] = useState<string[]>([]);
  const [exporting, setExporting] = useState<Document | null>(null);
  // Tabs present at mount are restored, not opened, so only later ones animate in.
  const known = useRef<Set<string> | null>(null);
  known.current ??= new Set(tabIds);
  const pendingClose = useRef(false),
    restoreFocus = useRef(false);
  const strip = useRef<HTMLDivElement>(null);
  const reorder = useTabReorder(strip, moveTab);
  const tabs = tabIds.flatMap(
    (id) => documents.find((doc) => doc.id === id) ?? [],
  );
  const tabOrder = JSON.stringify(tabIds);
  const warningFor = (ids: string[]) => {
    const warnings = ids.flatMap((id) => tabCloseWarning(id) ?? []);
    return warnings.find((warning) => warning.blocked) ?? warnings[0] ?? null;
  };
  const finishClose = async (ids: string[], confirmed = false) => {
    if (pendingClose.current) return;
    pendingClose.current = true;
    setClosing(true);
    try {
      await flushProgress();
      const warning = warningFor(ids);
      if (warning?.blocked || (warning && !confirmed)) {
        setConfirming(ids);
        return;
      }
      const focused = document.activeElement;
      restoreFocus.current =
        confirmed ||
        !focused ||
        focused === document.body ||
        ids.includes(useReaderStore.getState().active?.id ?? "") ||
        ids.some((id) =>
          document
            .getElementById(`document-tab-${id}`)
            ?.parentElement?.contains(focused),
        );
      setConfirming(null);
      if (animated()) {
        setLeaving(ids);
        await new Promise((done) => setTimeout(done, closeDuration));
      }
      closeTabs(ids);
      void refreshLibrary().catch((e) => toast.error(e.message));
    } catch (error) {
      toast.error(
        t("阅读进度保存失败，暂未关闭标签页：{{message}}", {
          message: (error as Error).message,
        }),
      );
    } finally {
      pendingClose.current = false;
      setClosing(false);
      setLeaving([]);
    }
  };
  const requestClose = (requested: string[]) => {
    if (pendingClose.current) return;
    const ids = requested.filter((id) =>
      useReaderStore.getState().tabIds.includes(id),
    );
    if (!ids.length) return;
    if (warningFor(ids)) setConfirming(ids);
    else void finishClose(ids);
  };
  const reopen = () => {
    if (pendingClose.current) return;
    restoreFocus.current = true;
    const doc = useReaderStore.getState().reopenTabs();
    if (doc) onSelect(doc);
    else restoreFocus.current = false;
  };
  const dismissWorkbench = () => {
    restoreFocus.current = true;
    closeWorkbench();
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"]',
        )
      )
        return;
      const command = documentTabCommand(event);
      if (!command) return;
      if (command.type === "reopen") {
        if (closedTabGroups.length) {
          event.preventDefault();
          reopen();
        }
        return;
      }
      if (workbenchActive && command.type === "close") {
        event.preventDefault();
        dismissWorkbench();
        return;
      }
      if (!tabs.length) return;
      if (command.type === "close") {
        if (!activeReaderId) return;
        event.preventDefault();
        requestClose([activeReaderId]);
        return;
      }
      event.preventDefault();
      const index =
        command.type === "select"
          ? command.index < 0
            ? tabs.length - 1
            : command.index
          : activeReader
            ? (tabs.findIndex((doc) => doc.id === activeReader.id) +
                (command.type === "next" ? 1 : -1) +
                tabs.length) %
              tabs.length
            : command.type === "next"
              ? 0
              : tabs.length - 1;
      if (tabs[index]) onSelect(tabs[index]);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  useEffect(() => {
    const selected = workbenchActive
      ? document.getElementById("reader-workbench-tab")
      : activeReaderId
        ? document.getElementById(`document-tab-${activeReaderId}`)
        : document.getElementById("reader-library-tab");
    if (workbenchActive || activeReaderId)
      selected?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
        behavior: animated() ? "smooth" : "auto",
      });
    if (!restoreFocus.current) return;
    const frame = requestAnimationFrame(() => {
      restoreFocus.current = false;
      (selected ?? document.getElementById("reader-library-panel"))?.focus({
        preventScroll: true,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeReaderId, tabOrder, hasWorkbench, workbenchActive]);
  useEffect(() => {
    if (workbenchActive)
      document
        .getElementById("reader-workbench-tab")
        ?.focus({ preventScroll: true });
  }, [workbenchActive]);
  useEffect(() => {
    void window.neoreadDesktop
      ?.setDocumentTabActive?.(workbenchActive || !!activeReaderId)
      .catch((e: Error) => toast.error(e.message));
  }, [activeReaderId, workbenchActive]);
  useEffect(() => {
    for (const id of tabIds) known.current!.add(id);
  });
  // Fade the strip's start edge only where tabs are scrolled out of view.
  const hasTabs = documentTabsShown({ tabIds, closedTabGroups, workbench });
  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    const update = () =>
      element.toggleAttribute("data-overflow-start", element.scrollLeft > 1);
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element);
    for (const child of element.children) observer?.observe(child);
    return () => {
      element.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [hasTabs, tabOrder, hasWorkbench]);
  // Like Chrome, closing with the mouse keeps tab widths until the pointer
  // leaves the strip, so the next close button lands under the cursor.
  const freezeWidths = (tab: HTMLElement | null) => {
    if (!tab || !strip.current) return;
    strip.current.style.setProperty(
      "--document-tab-frozen",
      `${tab.offsetWidth}px`,
    );
    strip.current.dataset.frozen = "";
  };
  const thaw = () => {
    if (strip.current) delete strip.current.dataset.frozen;
  };
  useEffect(() => {
    if (!confirming) return;
    const ids = confirming.filter((id) => tabIds.includes(id));
    if (ids.length !== confirming.length)
      setConfirming(ids.length ? ids : null);
  }, [tabIds, confirming]);
  if (!hasTabs) return null;
  const warning = confirming ? warningFor(confirming) : null;
  const targets = tabs.filter((doc) => confirming?.includes(doc.id));
  return (
    <>
      <Tabs
        className="document-tabbar"
        value={workbenchActive ? "workbench" : (activeReader?.id ?? "library")}
        onValueChange={(value) => {
          if (value === "library") onLibrary();
          else if (value === "workbench" && workbench) openWorkbench();
          else {
            const doc = tabs.find((item) => item.id === value);
            if (doc) onSelect(doc);
          }
        }}
      >
        <TabsList
          variant="line"
          className="document-tabs-list"
          aria-label={t("标签页")}
        >
          <TabsTrigger
            id="reader-library-tab"
            value="library"
            aria-controls="reader-library-panel"
            className="document-library-tab"
            aria-label={t("返回{{name}}", { name: library.short })}
            title={t("返回{{name}}", { name: library.short })}
          >
            <LibraryIcon library={mode} className="size-3.5" />
          </TabsTrigger>
          {workbench && (
            // Pinned beside the library tab; it never scrolls with documents.
            <div className="document-workbench-tab">
              <TabsTrigger
                value="workbench"
                id="reader-workbench-tab"
                aria-controls="reader-workbench-panel"
                aria-label={t("工作台")}
                title={t("工作台")}
                className="document-library-tab"
              >
                <Hammer className="size-3.5" />
              </TabsTrigger>
              <Button
                className="document-workbench-close"
                variant="ghost"
                size="icon-xs"
                aria-label={t("关闭工作台")}
                title={t("关闭工作台")}
                onClick={dismissWorkbench}
              >
                <X />
              </Button>
            </div>
          )}
          {/* The active reader portals its contents toggle here. */}
          <div id="document-tabbar-nav" className="document-tabbar-nav" />
          <div
            className="document-tabs-scroll"
            ref={strip}
            onPointerLeave={thaw}
            onWheel={(event) => {
              if (Math.abs(event.deltaY) > Math.abs(event.deltaX))
                event.currentTarget.scrollLeft += event.deltaY;
            }}
          >
            {tabs.map((doc, index) => (
              <ContextMenu key={doc.id}>
                <ContextMenuTrigger
                  render={
                    <div
                      className="document-tab"
                      data-tab-id={doc.id}
                      data-active={activeReader?.id === doc.id || undefined}
                      data-new={!known.current!.has(doc.id) || undefined}
                      data-leaving={leaving.includes(doc.id) || undefined}
                      onPointerDown={reorder(doc.id)}
                      onAuxClick={(event) => {
                        if (event.button === 1) {
                          event.preventDefault();
                          freezeWidths(event.currentTarget);
                          requestClose([doc.id]);
                        }
                      }}
                    />
                  }
                >
                  <TabsTrigger
                    value={doc.id}
                    id={`document-tab-${doc.id}`}
                    aria-controls={`document-panel-${doc.id}`}
                    className="document-tab-trigger"
                    title={doc.title}
                  >
                    <LibraryIcon library={doc.library} />
                    <span>{doc.title}</span>
                  </TabsTrigger>
                  {activeReader?.id === doc.id && (
                    <span
                      id={`document-tab-tools-${doc.id}`}
                      className="document-tab-tools"
                    />
                  )}
                  <Button
                    className="document-tab-close"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("关闭标签页：{{title}}", {
                      title: doc.title,
                    })}
                    disabled={closing}
                    onClick={(event) => {
                      if (event.detail)
                        freezeWidths(event.currentTarget.parentElement);
                      requestClose([doc.id]);
                    }}
                  >
                    <X className="size-3" />
                  </Button>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem
                    disabled={closing}
                    onClick={() => requestClose([doc.id])}
                  >
                    {t("关闭标签页")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={closing || tabs.length < 2}
                    onClick={() =>
                      requestClose(tabIds.filter((id) => id !== doc.id))
                    }
                  >
                    {t("关闭其他标签页")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={closing || index === tabs.length - 1}
                    onClick={() => requestClose(tabIds.slice(index + 1))}
                  >
                    {t("关闭右侧标签页")}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  {window.neoreadDesktop?.showDocumentFile && (
                    <ContextMenuItem onClick={() => revealFile(doc)}>
                      {window.neoreadDesktop.platform === "darwin"
                        ? t("在 Finder 中显示")
                        : t("在文件夹中显示")}
                    </ContextMenuItem>
                  )}
                  <ContextMenuItem onClick={() => setExporting(doc)}>
                    {t("导出…")}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    disabled={closing || !closedTabGroups.length}
                    onClick={reopen}
                  >
                    {t("重新打开关闭的标签页")}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            ))}
            <div className="document-tab-new">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("打开其他文档")}
                title={t("打开其他文档")}
                onClick={onNew}
              >
                <Plus />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("标签页列表")}
                      title={t("已打开 {{count}} 份文档", {
                        count: tabs.length,
                      })}
                    />
                  }
                >
                  <ChevronDown />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-auto max-w-64 min-w-44"
                >
                  {tabs.map((doc) => (
                    <DropdownMenuItem
                      key={doc.id}
                      onClick={() => onSelect(doc)}
                      title={doc.title}
                      aria-current={
                        activeReader?.id === doc.id ? "page" : undefined
                      }
                    >
                      <LibraryIcon
                        library={doc.library}
                        className="size-3.5 text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {doc.title}
                      </span>
                      {activeReader?.id === doc.id && (
                        <Check className="size-3.5 text-picked!" />
                      )}
                    </DropdownMenuItem>
                  ))}
                  {workbench && (
                    <DropdownMenuItem
                      onClick={openWorkbench}
                      aria-current={workbenchActive ? "page" : undefined}
                    >
                      <Hammer className="size-4" />
                      <span className="flex-1">{t("工作台")}</span>
                      {workbenchActive && (
                        <Check className="size-3.5 text-picked!" />
                      )}
                    </DropdownMenuItem>
                  )}
                  {!!tabs.length && <DropdownMenuSeparator />}
                  <DropdownMenuItem
                    disabled={closing || !closedTabGroups.length}
                    onClick={reopen}
                  >
                    <RotateCcw className="size-3.5" />
                    {t("重新打开关闭的标签页")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={closing || !tabs.length}
                    onClick={() => requestClose(tabIds)}
                  >
                    <X className="size-3.5" />
                    {t("关闭所有标签页")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </TabsList>
        {/* The active reader portals its controls here. */}
        <div id="document-tabbar-actions" className="document-tabbar-actions" />
      </Tabs>
      <AlertDialog
        open={!!confirming}
        onOpenChange={(open) => {
          if (open || closing) return;
          setConfirming(null);
        }}
      >
        <AlertDialogContent showCloseButton={!closing}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {warning?.blocked
                ? t("暂时无法关闭标签页")
                : targets.length > 1
                  ? t("关闭这 {{count}} 个标签页？", { count: targets.length })
                  : t("关闭这个标签页？")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <span className="mb-2 block">
                {targets
                  .slice(0, 3)
                  .map((doc) => t("《{{title}}》", { title: doc.title }))
                  .join(t("、"))}
                {targets.length > 3
                  ? t("等 {{count}} 份文档", { count: targets.length })
                  : ""}
              </span>
              {warning?.message ?? t("阅读记录和对话不会丢失。")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {!warning?.blocked && (
            <AlertDialogFooter variant="action">
              <AlertDialogAction
                disabled={closing}
                onClick={(event) => {
                  event.preventDefault();
                  if (confirming) void finishClose(confirming, true);
                }}
              >
                {t("关闭标签页")}
              </AlertDialogAction>
            </AlertDialogFooter>
          )}
        </AlertDialogContent>
      </AlertDialog>
      {exporting && (
        <ExportDocumentDialog
          key={exporting.id}
          documents={[exporting]}
          onClose={() => setExporting(null)}
        />
      )}
    </>
  );
}

/** Only visited tabs create readers; switching keeps their drafts and streams alive. */
export function ReadingWorkspaces({
  theme,
  jobs,
  onLibrary,
  onSettings,
  onAbout,
  onQuickFind,
  composerStore: sharedComposerStore,
}: {
  theme: ReaderTheme;
  jobs: Processing[];
  onLibrary: () => void;
  onSettings: () => void;
  onAbout: () => void;
  onQuickFind: () => void;
  /** Unsent drafts, shared with the library's quick chat. */
  composerStore?: WorkbenchComposerStore;
}) {
  const { documents, tabIds, visitedTabs, active, workbench } =
    useReaderStore();
  // Closing the workbench unmounts its panel, not its unsent drafts.
  const [ownComposerStore] = useState(createWorkbenchComposerStore);
  const composerStore = sharedComposerStore ?? ownComposerStore;
  const workbenchActive = workbench?.active === true;
  const readers = tabIds.map((id) => {
    const doc = documents.find((item) => item.id === id);
    if (!doc) return null;
    const selected = !workbenchActive && active?.id === id;
    return (
      <div
        key={id}
        id={`document-panel-${id}`}
        role="tabpanel"
        aria-labelledby={`document-tab-${id}`}
        className="reader-tab-panel"
        // Not `hidden`/`inert`: toggling either restyles every node of a large
        // document (seconds for a parsed PDF). content-visibility:hidden on
        // [data-background] removes the panel from focus, hit testing and the
        // accessibility tree at the cost of one element's style.
        data-background={selected ? undefined : ""}
      >
        {visitedTabs.includes(id) && (
          <Workspace
            document={doc}
            active={selected}
            theme={theme}
            processing={jobs.find((job) => job.documentId === id)}
            onBack={onLibrary}
            onSettings={onSettings}
          />
        )}
      </div>
    );
  });
  return (
    <>
      {readers}
      {workbench && (
        <div
          id="reader-workbench-panel"
          className="library-tab-panel"
          role="tabpanel"
          aria-labelledby="reader-workbench-tab"
          style={workbenchActive ? undefined : { display: "none" }}
        >
          <LiveWorkbench
            composerStore={composerStore}
            onSettings={onSettings}
            onAbout={onAbout}
            onQuickFind={onQuickFind}
            onLibrary={onLibrary}
            active={workbenchActive}
          />
        </div>
      )}
    </>
  );
}
