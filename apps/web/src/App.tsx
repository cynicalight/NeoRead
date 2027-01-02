import { useShortcut, loadBindings, isMac } from "./shortcuts/shortcuts";
import { refreshSavedPaperNotes } from "./paper-note-state";
import {
  choosePrimaryLanguage,
  useSaveReaderSettings,
} from "./neoread-settings";
import { Activity, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Search,
  Settings2,
  ArrowUpRight,
  FileText,
  Loader2,
  Command,
  X,
  CirclePlus,
  Hammer,
} from "lucide-react";
import { version } from "../../desktop/package.json";
import { api, RequestError } from "@neoread/api";
import {
  LargePaperConfirmation,
  LargePaperDialog,
  type LargePaper,
} from "./LargePaperDialog";
import type { Document, LibraryMode } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { TooltipProvider } from "@neoread/ui/components/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@neoread/ui/components/dialog";
import { toast } from "sonner";
import { useAgentWaitNotice } from "./agent-wait-notice";
import { Toaster } from "@neoread/ui/components/sonner";
import { CiteHost } from "./cite/CiteHost";
import { NoteImagePreviewHost } from "./NoteImage";
import {
  useReaderStore,
  refreshLibrary,
  libraryMode,
  primaryLibraryMode,
  loadLibraryPreferences,
  updateLibraryPreferences,
  refreshTrash,
  openLinkTarget,
  openWhenParsed,
  openLibraryDocument,
  documentTabsShown,
} from "./store";
import { TrashView } from "./TrashView";
import { SidebarQuickFindButton } from "./SidebarQuickFindButton";
import { SidebarToggleButton } from "./SidebarToggleButton";
import { useCardZoom } from "./useCardZoom";
import { PaperLibrary } from "./papers/PaperLibrary";
import { LibrarySidebar } from "./LibrarySidebar";
import { SidebarAppActions } from "./SidebarAppActions";
import { LibrarySidebarResizer } from "./LibrarySidebarResizer";
import { LibraryBatchButton } from "./LibraryBatchButton";
import { LibraryWorkbenchButton } from "./LibraryWorkbenchButton";
import { useBookUI, usePaperUI } from "./papers/state";
import { CategoryDialog } from "./papers/CategoryDialog";
import { createCategory } from "./papers/actions";
import {
  categoryLeaf,
  matchesView,
  relocateDocumentPins,
  viewLabel,
  type BuiltinView,
} from "./papers/model";
import { ImportPaperDialog } from "./papers/ImportPaperDialog";
import { LibraryModeSwitcher, libraryModes } from "./LibraryModeSwitcher";
import { Settings } from "./Settings";
import { PrimaryLanguageDialog } from "./PrimaryLanguageDialog";
import {
  sectionTarget,
  searchSettingsDestinations,
  settingsTabLabels,
  type SettingsTarget,
} from "./settings-destinations";
import { DocumentTabs, ReadingWorkspaces } from "./DocumentTabs";
import { WorkbenchActivityProvider } from "./workbench/WorkbenchActivity";
import { WorkbenchSessionResults } from "./workbench/WorkbenchQuickFind";
import { WorkbenchQuickChat } from "./workbench/WorkbenchQuickChat";
import { createWorkbenchComposerStore } from "./workbench/composer-store";
import { flushProgress } from "./progress";
import { refreshGPU, useGPUStore } from "./gpu";
import { useProcessing } from "./ProcessingStatus";
import { observeReparsedLayouts } from "./reparse-document";
import { OCRHost } from "./OCRHost";
import { refreshOCR, useOCRStore } from "./ocr";
import { useUpdateProgress } from "./update-progress";
import { applyDocumentTheme, useResolvedTheme } from "./appearance";
import { LibraryFilterBar, LibraryTagFilters } from "./DocumentManagement";
import { TagBoards } from "./TagBoards";
import { LibraryDocuments } from "./LibraryDocuments";
import { useScrollMemoryOn } from "./panel-memory";
import { BookDetail, saveBookDetailWidth } from "./BookDetail";
import { DetailSheet } from "./DetailSheet";
import { RelatedNavigationContext, useRelatedNavigation } from "./related-navigation";
import type { BookMenuActions } from "./BookMenu";
import { DocumentOverviewDialog } from "./DocumentOverview";
import { ProcessingUsageDialog } from "./ProcessingUsage";
import { trashWithUndo } from "./library-actions";
import { filterDocuments, initialFilters, tagKey } from "./library";
import { GuideHost } from "./guide/GuideHost";
import { SearchInput } from "./SearchInput";
import { openExternalLink } from "./reading-links";
import { t } from "./i18n";
import { isExternalFileDrag } from "./external-file-drop";
// Scan detection and GPU fallback may finish without changing processing
// rows, so every poll re-reads their notices; both refreshes coalesce.
const pollNotices = () => {
  void refreshOCR();
  void refreshGPU();
};
const currentMode = () =>
  libraryMode(useReaderStore.getState().libraryPreferences);
/** Whether a press landed on library space rather than a book or control. */
const onEmptyLibrary = (target: EventTarget) =>
  !(target as Element).closest(
    '.book-card, .detail-sheet, button, a, input, textarea, select, label, [role="button"], [role="separator"], [role="menu"], [role="dialog"]',
  );
export function App() {
  const {
    documents: allDocuments,
    active,
    tabIds,
    closedTabGroups,
    workbench,
    theme,
    setTheme,
    open,
    openWorkbench,
    libraryPreferences,
    trash,
  } = useReaderStore();
  const libraryActive = !active && !workbench?.active;
  const mode = libraryMode(libraryPreferences);
  const papers = mode === "papers";
  const documents = allDocuments.filter((d) => d.library === mode);
  const resolvedTheme = useResolvedTheme(theme);
  const { jobs, error: processingError } = useProcessing(pollNotices);
  useEffect(() => observeReparsedLayouts(jobs), [jobs]);
  useUpdateProgress();
  const jobsById = useMemo(
    () => new Map(jobs.map((job) => [job.documentId, job])),
    [jobs],
  );
  const [settings, setSettings] = useState(false);
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget>();
  const openSettings = (target?: SettingsTarget) => {
    setSettingsTarget(target);
    setSettings(true);
  };
  useAgentWaitNotice(jobs, () => setSettings(true));
  const ocrSettingsRequest = useOCRStore((s) => s.settingsRequest);
  useEffect(() => {
    if (ocrSettingsRequest) openSettings(sectionTarget("ocr"));
  }, [ocrSettingsRequest]);
  // A subscription, not an effect on the counter: opening settings sets state.
  useEffect(
    () =>
      useGPUStore.subscribe((state, previous) => {
        if (state.settingsRequest !== previous.settingsRequest)
          openSettings(sectionTarget("gpu"));
      }),
    [],
  );
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [about, setAbout] = useState(false);
  const [guide, setGuide] = useState(false);
  const {
    view: bookView,
    setView: setBookView,
    selectedId: detailId,
    select: setDetailId,
    naming: bookNaming,
    namingParent: bookNamingParent,
    setNaming: setBookNaming,
  } = useBookUI();
  const [filters, setFilters] = useState(initialFilters);
  const [libraryView, setLibraryView] = useState<"grid" | "list">("grid");
  const [editingLibrary, setEditingLibrary] = useState(false);
  const [query, setQuery] = useState("");
  const navigation = useRelatedNavigation(mode, filters, setFilters, query, setQuery, setEditingLibrary);
  const bookPrefs = libraryPreferences.books;
  const [libraryBody, setLibraryBody] = useState<HTMLDivElement | null>(null);
  const [bookPane, setBookPane] = useState<HTMLDivElement | null>(null);
  const bookScale = bookPrefs?.cardScale || 1;
  // The hook sits outside the library's <Activity>: restore when it reappears.
  useScrollMemoryOn(
    bookPane,
    `library:books:${bookView}:${libraryView}:${navigation.depth}`,
    libraryActive,
  );
  useCardZoom(
    bookPane,
    libraryActive && !papers && libraryView === "grid" && bookView !== "trash",
    bookScale,
    (cardScale) =>
      void updateLibraryPreferences({
        books: {
          ...useReaderStore.getState().libraryPreferences.books,
          cardScale,
        },
      }).catch((e) => toast.error(e.message)),
  );
  // Batch selection belongs to one view.
  useEffect(() => setEditingLibrary(false), [bookView]);
  const pressedEmpty = useRef(false);
  const [overviewDocument, setOverviewDocument] = useState<Document | null>(
    null,
  );
  const [usageDocument, setUsageDocument] = useState<Document | null>(null);
  const [commandQuery, setCommandQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [largePapers, setLargePapers] = useState<LargePaper[]>([]);
  const [largePaperFolder, setLargePaperFolder] = useState("");
  // Long PDFs from Open With open once the reader chooses their library.
  const openLargeAfterImport = useRef(false);
  const [loading, setLoading] = useState(true);
  const [settingsHydrated, setSettingsHydrated] = useState(false);
  const [error, setError] = useState("");
  const [command, setCommand] = useState(false);
  // Closing the workbench unmounts its panel, not its unsent drafts.
  const [composerStore] = useState(createWorkbenchComposerStore);
  const [importingPaper, setImportingPaper] = useState(false);
  const [nav, setNav] = useState(true);
  useShortcut("libraryLeft", () => setNav((value) => !value), libraryActive);
  useShortcut("search", () => setCommand(true), libraryActive);
  useShortcut("settings", () => setSettings(true), !settings);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileFolderRef = useRef("");
  useEffect(() => {
    Promise.all([
      refreshLibrary(),
      loadLibraryPreferences(),
      loadBindings().catch(() =>
        toast.error(t("快捷键设置读取失败，暂时使用默认快捷键。")),
      ),
      api.settings().then((value) => {
        setTheme(value);
        setSettingsHydrated(true);
      }),
    ])
      .then(() => useReaderStore.getState().restoreSession())
      .catch((e) => setError(e.message))
      .finally(() => {
        setLoading(false);
      });
  }, [setTheme]);
  useEffect(() => {
    if (loading) return;
    void refreshTrash().catch((e) => toast.error(e.message));
  }, [mode, loading]);
  // Pins follow their documents into the library that holds them.
  useEffect(() => {
    if (loading || error) return;
    const next = relocateDocumentPins(libraryPreferences, allDocuments);
    if (next) void updateLibraryPreferences(next).catch(() => {});
  }, [loading, error, libraryPreferences, allDocuments]);
  useSaveReaderSettings(theme, settingsHydrated);
  const {
    mode: themeMode,
    pdfDarkContrast: themeContrast,
    brandColors,
    hoverColors,
  } = resolvedTheme;
  useEffect(() => {
    applyDocumentTheme({
      mode: themeMode,
      pdfDarkContrast: themeContrast,
      brandColors,
      hoverColors,
    });
  }, [themeMode, themeContrast, brandColors, hoverColors]);
  useEffect(() => {
    void window.neoreadDesktop
      ?.setAppearance(theme.appearance ?? "system", {
        pdfDarkContrast: theme.pdfDarkContrast,
        systemLightMode: theme.systemLightMode,
        systemDarkContrast: theme.systemDarkContrast,
      })
      .catch((e) => toast.error(e.message));
  }, [
    resolvedTheme.mode,
    resolvedTheme.pdfDarkContrast,
    theme.appearance,
    theme.pdfDarkContrast,
    theme.systemLightMode,
    theme.systemDarkContrast,
  ]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommand((v) => !v);
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "o") {
        e.preventDefault();
        chooseFiles();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const currentFolder = () => {
    const view = (
      currentMode() === "papers" ? usePaperUI : useBookUI
    ).getState().view;
    return view.startsWith("folder:") || view.startsWith("smart:") ? view : "";
  };
  const chooseFiles = (folder = currentFolder()) => {
    if (window.neoreadDesktop) {
      setBusy(true);
      void window.neoreadDesktop
        .importFiles(currentMode(), folder)
        .then((large) => {
          setLargePapers(large);
          setLargePaperFolder(folder);
        })
        .catch((e) => toast.error(e.message))
        .finally(() => setBusy(false));
    } else {
      fileFolderRef.current = folder;
      fileRef.current?.click();
    }
  };
  // Long papers are confirmed together: keep them as papers or switch to books.
  const importLargePapers = async (library: LibraryMode) => {
    const papers = largePapers;
    setBusy(true);
    try {
      if (library === "books") switchMode("books");
      const desktop = papers.flatMap((p) => (p.id ? [p.id] : []));
      const imported = desktop.length
        ? await window.neoreadDesktop?.importLargePapers(
            desktop,
            library,
            library === "papers" ? largePaperFolder : "",
          )
        : [];
      if (openLargeAfterImport.current && imported?.[0])
        void openOpened(imported[0]);
      for (const paper of papers)
        if (paper.file)
          await api.import(
            paper.file,
            library,
            true,
            library === "papers" ? largePaperFolder : "",
          );
      await refreshLibrary();
      toast.success(
        t("已导入 {{count}} 个文件到{{library}}", {
          count: papers.length,
          library: libraryModes[library].label,
        }),
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      openLargeAfterImport.current = false;
      setLargePapers([]);
      setLargePaperFolder("");
      setBusy(false);
    }
  };
  const openOpened = (id: string) =>
    openWhenParsed(id, () => toast.info(t("论文正在处理，好了会自动打开")))
      .then((found) => {
        if (!found) toast.error(t("找不到这份文档，可能已经被删除了"));
      })
      .catch((e) => toast.error((e as Error).message));
  useEffect(() => {
    if (loading) return;
    return window.neoreadDesktop?.onOpenFiles?.(({ documents, large }) => {
      if (large.length) {
        // Long PDFs need the same confirmation as files imported in the app.
        openLargeAfterImport.current = !documents.length;
        setLargePapers(large);
        setLargePaperFolder("");
      }
      if (documents[0]) void openOpened(documents[0]);
    });
  }, [loading]);
  useEffect(() => {
    if (loading) return;
    return window.neoreadDesktop?.onOpenLink?.((target) => {
      void openLinkTarget(target)
        .then((found) => {
          if (!found) toast.error(t("找不到这份文档，可能已经被删除了"));
        })
        .catch((e) => toast.error((e as Error).message));
    });
  }, [loading]);
  useEffect(
    () =>
      window.neoreadDesktop?.onLibraryChanged(() => {
        void refreshLibrary().catch((e) => toast.error(e.message));
      }),
    [],
  );
  useEffect(() => {
    let active = true;
    let revision: number | null = null;
    const check = async () => {
      try {
        const latest = (await api.connectorRevision()).revision;
        if (!active) return;
        if (revision !== null && latest !== revision)
          await Promise.all([refreshLibrary(), refreshSavedPaperNotes()]);
        revision = latest;
      } catch {
        /* NeoRead shutdown is handled by the desktop shell. */
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  const importFiles = async (files: File[], folder = currentFolder()) => {
    const target = currentMode();
    const accepted = files.filter((file) =>
      target === "papers"
        ? /\.pdf$/i.test(file.name)
        : /\.(epub|pdf)$/i.test(file.name),
    );
    if (accepted.length < files.length)
      toast.info(
        target === "papers"
          ? t("论文库只支持 PDF，已跳过其他文件")
          : t("仅支持 EPUB 和 PDF，已跳过其他文件"),
      );
    if (!accepted.length) return;
    setBusy(true);
    try {
      const elsewhere: Document[] = [];
      const large: LargePaper[] = [];
      for (const file of accepted) {
        try {
          const document = await api.import(
            file,
            target,
            false,
            target === "papers" ? folder : "",
          );
          if (document.library !== target) elsewhere.push(document);
        } catch (e) {
          if (!(e instanceof RequestError) || e.code !== "large-paper") throw e;
          large.push({ name: file.name, pages: e.pages ?? 0, file });
        }
      }
      await refreshLibrary();
      setLargePapers(large);
      setLargePaperFolder(folder);
      if (elsewhere.length)
        toast.info(
          t("这 {{count}} 个文件已在{{library}}里了", {
            count: elsewhere.length,
            library: libraryModes[elsewhere[0].library].label,
          }),
        );
      const imported = accepted.length - elsewhere.length - large.length;
      if (imported > 0)
        toast.success(t("已导入 {{count}} 个文件", { count: imported }));
      setError("");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const sample = async () => {
    setBusy(true);
    try {
      for (const name of ["the-art-of-reading.epub", "reading-notes.pdf"]) {
        const response = await fetch(`/samples/${name}`);
        if (!response.ok) throw new Error(t("示例文件不可用"));
        await api.import(new File([await response.blob()], name));
      }
      await refreshLibrary();
      toast.success(t("已添加两份示例"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const switchMode = (next: LibraryMode) => {
    if (next === mode) return;
    setBookView("all");
    setFilters(initialFilters);
    setQuery("");
    setEditingLibrary(false);
    void updateLibraryPreferences({ mode: next }).catch((e) =>
      toast.error(e.message),
    );
  };
  const openLibrary = (next: LibraryMode) => {
    open(null);
    switchMode(next);
  };
  const primaryMode = primaryLibraryMode(libraryPreferences);
  useShortcut("primaryLibrary", () => openLibrary(primaryMode), !loading);
  useShortcut(
    "secondaryLibrary",
    () => openLibrary(primaryMode === "papers" ? "books" : "papers"),
    !loading,
  );
  const moveDocument = async (doc: Document, library: LibraryMode) => {
    try {
      await api.update(doc.id, { library });
      await refreshLibrary();
      toast.success(
        t("已移到{{library}}", { library: libraryModes[library].label }),
      );
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const openDocument = (doc: Document) => {
    void openLibraryDocument(doc)
      .then(async (opened) => {
        if (!opened) return;
        setEditingLibrary(false);
        await api.update(doc.id, {});
      })
      .catch((e) => toast.error(e.message));
  };
  const showLibrary = () => {
    open(null);
    void flushProgress()
      .then(refreshLibrary)
      .catch((e) => toast.error(e.message));
  };
  const tabsShown = documentTabsShown({ tabIds, closedTabGroups, workbench });
  const openDocuments = (docs: Document[]) => {
    if (!docs.length) return;
    useReaderStore.getState().openMany(docs);
    setEditingLibrary(false);
    void api.update(docs[0].id, {}).catch((e) => toast.error(e.message));
  };
  const bookContext = { subcategories: bookPrefs?.subcategoryItems !== false };
  const filtered =
    bookView === "tags" || bookView === "trash"
      ? []
      : filterDocuments(
          documents.filter((d) =>
            matchesView(d, bookView, jobsById, bookContext),
          ),
          bookView === "all" ? "" : query,
          filters,
        );
  const searchResults = filterDocuments(
    documents,
    commandQuery,
    initialFilters,
  );
  const settingsResults = useMemo(
    () => searchSettingsDestinations(commandQuery),
    [commandQuery],
  );
  const bookTitle =
    bookView === "tags"
      ? t("标签看板")
      : bookView === "trash"
        ? t("回收站")
        : bookView.startsWith("folder:")
          ? categoryLeaf(bookView.slice(7))
          : viewLabel("books", bookView as BuiltinView);
  const awaitingClassification = documents.some(
    (d) =>
      d.classificationStatus === "pending" ||
      d.classificationStatus === "running",
  );
  useEffect(() => {
    if (!awaitingClassification) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        await refreshLibrary();
      } catch {
        /* Keep the last available library during a transient disconnect. */
      }
      if (!stopped) timer = setTimeout(poll, 2500);
    };
    timer = setTimeout(poll, 2500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [awaitingClassification]);
  const favorite = async (doc: Document) => {
    try {
      await api.update(doc.id, { favorite: !doc.favorite });
      await refreshLibrary();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  // A book that left the library (trash, move) cannot stay in the panel.
  const detail =
    bookView === "trash" || editingLibrary
      ? undefined
      : documents.find((d) => d.id === detailId);
  const bookActions: Omit<BookMenuActions, "export"> = {
    overview: setOverviewDocument,
    usage: setUsageDocument,
    move: (doc, library) => void moveDocument(doc, library),
    trash: (doc) => void trashWithUndo([doc.id]),
  };
  return (
    <TooltipProvider>
      <div
        className="app"
        data-platform={window.neoreadDesktop?.platform}
        data-has-tabs={tabsShown || undefined}
        onDragOver={(e) => {
          e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (!isExternalFileDrag(e)) return;
          void importFiles(Array.from(e.dataTransfer.files));
        }}
      >
        <input
          type="file"
          ref={fileRef}
          hidden
          multiple
          accept={papers ? ".pdf" : ".pdf,.epub"}
          onChange={(e) => {
            void importFiles(
              Array.from(e.target.files || []),
              fileFolderRef.current,
            );
            e.target.value = "";
          }}
        />
        <DocumentTabs
          onSelect={openDocument}
          onLibrary={showLibrary}
          onNew={() => {
            showLibrary();
            setCommand(true);
          }}
        />
        <WorkbenchActivityProvider enabled={!loading}>
          <ReadingWorkspaces
            theme={resolvedTheme}
            jobs={jobs}
            onLibrary={showLibrary}
            onSettings={() => setSettings(true)}
            onAbout={() => setAbout(true)}
            onQuickFind={() => setCommand(true)}
            composerStore={composerStore}
          />
          <WorkbenchQuickChat
            visible={libraryActive}
            composerStore={composerStore}
            onSettings={() => setSettings(true)}
            onAbout={() => setAbout(true)}
            onQuickFind={() => setCommand(true)}
          />
          <Dialog open={command} onOpenChange={setCommand}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Command size={18} />
                  {t("快速查找")}
                  <kbd className="rounded border border-border bg-muted px-1.5 font-sans text-xs font-normal text-muted-foreground">
                    {isMac() ? "⌘ K" : "Ctrl K"}
                  </kbd>
                </DialogTitle>
                <DialogDescription>
                  {t("搜索书库、会话与设置，或打开常用操作。")}
                </DialogDescription>
              </DialogHeader>
              <SearchInput
                autoFocus
                aria-label={t("快速查找")}
                placeholder={t("搜索标题、作者、标签、设置…")}
                value={commandQuery}
                onChange={(e) => setCommandQuery(e.target.value)}
                onClear={() => setCommandQuery("")}
              />
              <div className="min-w-0 max-h-72 space-y-1 overflow-auto">
                {searchResults.map((d) => (
                  <Button
                    key={d.id}
                    variant="ghost"
                    className="min-w-0 w-full justify-start"
                    title={d.title}
                    onClick={() => {
                      openDocument(d);
                      setCommand(false);
                    }}
                  >
                    <BookOpen />
                    <span className="min-w-0 flex-1 truncate text-left">
                      {d.title}
                    </span>
                  </Button>
                ))}
                <WorkbenchSessionResults
                  open={command}
                  query={commandQuery}
                  onOpen={() => setCommand(false)}
                />
                {settingsResults.length > 0 && (
                  <p className="pt-2 text-xs text-muted-foreground">
                    {t("设置")}
                  </p>
                )}
                {settingsResults.map((destination) => (
                  <Button
                    key={destination.id}
                    variant="ghost"
                    className="min-w-0 w-full justify-start"
                    title={`${settingsTabLabels[destination.tab]} › ${destination.title}`}
                    onClick={() => {
                      setCommand(false);
                      openSettings({
                        tab: destination.tab,
                        anchor: destination.id,
                      });
                    }}
                  >
                    <Settings2 />
                    <span className="min-w-0 flex-1 truncate text-left">
                      {destination.title}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {settingsTabLabels[destination.tab]}
                    </span>
                  </Button>
                ))}
                {!settingsResults.length && (
                  <Button
                    variant="ghost"
                    className="w-full justify-start"
                    onClick={() => {
                      setCommand(false);
                      openSettings();
                    }}
                  >
                    <Settings2 />
                    {t("打开设置")}
                  </Button>
                )}
              </div>
            </DialogContent>
          </Dialog>
        </WorkbenchActivityProvider>
        {/* Keep the library mounted like a background tab, with its effects
            paused while the reader or workbench is visible. */}
        <RelatedNavigationContext value={navigation}>
        <Activity mode={libraryActive ? "visible" : "hidden"}>
          <div
            id="reader-library-panel"
            className="library-tab-panel"
            role="tabpanel"
            aria-labelledby={tabsShown ? "reader-library-tab" : undefined}
            tabIndex={-1}
          >
            {/* Outside the sidebar, which is transformed while collapsed. */}
            <div className="window-top-drag" aria-hidden="true" />
            <aside
              className="library-sidebar"
              data-collapsed={nav ? undefined : true}
            >
              <div className="window-drag-handle" aria-hidden="true" />
              <div className="library-sidebar-header">
                <LibraryModeSwitcher mode={mode} onChange={switchMode} />
                <div className="library-sidebar-actions">
                  <SidebarQuickFindButton onClick={() => setCommand(true)} />
                  <SidebarToggleButton
                    open={nav}
                    onToggle={() => setNav(!nav)}
                    tour
                  />
                </div>
              </div>
              <LibrarySidebar
                key={mode}
                library={mode}
                documents={documents}
                jobs={jobsById}
                trashCount={trash.length}
                openDocument={openDocument}
                onNewCategory={() =>
                  (papers ? usePaperUI : useBookUI).getState().setNaming([])
                }
              />
              <div className="sidebar-bottom">
                <Button
                  className="sidebar-rail-button mb-2 h-10 w-full gap-2 rounded-full"
                  title={nav ? undefined : t("工作台")}
                  onClick={() => openWorkbench()}
                >
                  <Hammer className="size-4" />
                  <span className="nav-label">{t("工作台")}</span>
                </Button>
                <Button
                  data-tour="import"
                  className="sidebar-rail-button mb-2 h-10 w-full gap-2 rounded-full"
                  title={
                    nav ? undefined : papers ? t("导入论文") : t("导入文档")
                  }
                  onClick={
                    papers ? () => setImportingPaper(true) : () => chooseFiles()
                  }
                  disabled={busy}
                >
                  {busy ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <CirclePlus className="size-4" />
                  )}
                  <span className="nav-label">
                    {busy
                      ? t("导入中…")
                      : papers
                        ? t("导入论文")
                        : t("导入文档")}
                  </span>
                </Button>
                <SidebarAppActions
                  onSettings={() => setSettings(true)}
                  onAbout={() => setAbout(true)}
                  onGuide={() => setGuide(true)}
                />
              </div>
            </aside>
            {nav && <LibrarySidebarResizer />}
            <div className="library-trays">
              {papers ? (
                <PaperLibrary
                  openDocuments={openDocuments}
                  documents={documents}
                  trash={trash}
                  jobs={jobsById}
                  loading={loading}
                  openDocument={openDocument}
                  moveToBooks={(doc) => void moveDocument(doc, "books")}
                  onSettings={() => setSettings(true)}
                />
              ) : (
                <main
                  className="library-main book-library"
                  onPointerDown={(e) => {
                    pressedEmpty.current =
                      e.button === 0 && onEmptyLibrary(e.target);
                  }}
                  onClick={(e) => {
                    // Clicking empty library space closes the detail panel. It
                    // waits for the click so a field being edited saves on blur
                    // first, and ignores drags that began inside the panel.
                    if (
                      detailId &&
                      pressedEmpty.current &&
                      onEmptyLibrary(e.target)
                    )
                      setDetailId(null);
                    pressedEmpty.current = false;
                  }}
                >
                  <header className="library-topbar">
                    <h1 className="library-title">{bookTitle}</h1>
                    {bookView === "tags" ? (
                      <div className="search-field">
                        <Search className="size-4" />
                        <SearchInput
                          aria-label={t("搜索书库")}
                          placeholder={t("搜索标题、作者、标签…")}
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                          onClear={() => setQuery("")}
                        />
                      </div>
                    ) : bookView === "trash" ? null : (
                      <div className="library-topbar-actions">
                        <LibraryFilterBar
                          documents={documents}
                          filters={filters}
                          onChange={setFilters}
                          view={libraryView}
                          onViewChange={setLibraryView}
                          count={filtered.length}
                        />
                        <LibraryBatchButton
                          active={editingLibrary}
                          disabled={!filtered.length && !editingLibrary}
                          onToggle={() => setEditingLibrary(!editingLibrary)}
                        />
                      </div>
                    )}
                  </header>
                  <div className="book-library-body" ref={setLibraryBody}>
                    <div
                      className="book-list-pane"
                      ref={setBookPane}
                      style={
                        { "--card-scale": bookScale } as React.CSSProperties
                      }
                    >
                      <div className="library-content">
                        {bookView !== "all" &&
                          bookView !== "tags" &&
                          bookView !== "trash" && (
                            <div className="library-controls">
                              <div className="search-field">
                                <Search className="size-4" />
                                <SearchInput
                                  aria-label={t("搜索书库")}
                                  placeholder={t("搜索标题、作者、标签…")}
                                  value={query}
                                  onChange={(e) => setQuery(e.target.value)}
                                  onClear={() => setQuery("")}
                                />
                              </div>
                            </div>
                          )}
                        {bookView !== "tags" && bookView !== "trash" && (
                          <LibraryTagFilters
                            documents={documents}
                            filters={filters}
                            onChange={setFilters}
                          />
                        )}
                        {processingError && (
                          <p className="processing-warning" role="status">
                            {t("处理进度暂时不可用：{{error}}", {
                              error: processingError,
                            })}
                          </p>
                        )}
                        {error ? (
                          <div className="empty-state">
                            <h2>{t("书库加载失败")}</h2>
                            <p>{error}</p>
                            <Button
                              variant="outline"
                              onClick={() => location.reload()}
                            >
                              {t("重新加载")}
                            </Button>
                          </div>
                        ) : loading ? (
                          <div className="empty-state">
                            <Loader2 className="animate-spin text-muted-foreground" />
                            <p>{t("正在打开书库…")}</p>
                          </div>
                        ) : bookView === "trash" ? (
                          <TrashView documents={trash} />
                        ) : bookView === "tags" ? (
                          <TagBoards
                            documents={documents}
                            query={query}
                            jobs={jobs}
                            processingError={processingError}
                            openDocument={openDocument}
                            favorite={favorite}
                            onSettings={() => setSettings(true)}
                            onOverview={setOverviewDocument}
                            onUsage={setUsageDocument}
                            detailId={detail?.id}
                            onDetail={setDetailId}
                          />
                        ) : filtered.length ? (
                          <LibraryDocuments
                            openDocuments={openDocuments}
                            key={JSON.stringify([bookView, query, filters])}
                            documents={filtered}
                            libraryView={libraryView}
                            editing={editingLibrary}
                            onEditingChange={setEditingLibrary}
                            jobs={jobs}
                            processingError={processingError}
                            openDocument={openDocument}
                            favorite={favorite}
                            onMove={moveDocument}
                            onSettings={() => setSettings(true)}
                            onOverview={setOverviewDocument}
                            onUsage={setUsageDocument}
                            activeId={detail?.id}
                            onActivate={setDetailId}
                            batchContainer={libraryBody}
                          />
                        ) : (
                          <div className="empty-state">
                            <div className="empty-books">
                              <span>
                                <FileText />
                              </span>
                              <span>
                                <BookOpen />
                              </span>
                            </div>
                            <h2>
                              {documents.length
                                ? t("没有符合筛选条件的文档")
                                : t("暂无文档")}
                            </h2>
                            {!!documents.length && (
                              <Button
                                variant="outline"
                                onClick={() => {
                                  setFilters(initialFilters);
                                  setQuery("");
                                  setBookView("all");
                                }}
                              >
                                {t("显示全部图书")}
                              </Button>
                            )}
                            {!documents.length && !papers && (
                              <Button
                                variant="link"
                                onClick={() => void sample()}
                                disabled={busy}
                              >
                                {t("看看示例文档")}{" "}
                                <ArrowUpRight className="size-3" />
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    {bookView !== "trash" && <LibraryWorkbenchButton />}
                    <DetailSheet
                      open={!!detail}
                      onClose={() => setDetailId(null)}
                      container={libraryBody}
                      label={t("图书详情")}
                      width={bookPrefs?.detailWidth}
                      saveWidth={saveBookDetailWidth}
                    >
                      {detail && (
                        <BookDetail
                          key={detail.id}
                          doc={detail}
                          actions={bookActions}
                          onSelectTag={(tag) => {
                            setBookView("all");
                            setFilters({
                              ...initialFilters,
                              tags: [tagKey(tag)],
                            });
                          }}
                          pages={
                            jobsById.get(detail.id)?.bookLayout?.pagesTotal ||
                            jobsById.get(detail.id)?.pagesTotal
                          }
                          open={openDocument}
                          favorite={(doc) => void favorite(doc)}
                        />
                      )}
                    </DetailSheet>
                  </div>
                  {bookNaming && (
                    <CategoryDialog
                      count={bookNaming.length}
                      itemLabel={t("本图书")}
                      parent={bookNamingParent}
                      onClose={() => setBookNaming(null)}
                      onSave={([name]) =>
                        createCategory(
                          "books",
                          name,
                          documents.filter((d) => bookNaming.includes(d.id)),
                          bookNamingParent,
                        )
                      }
                    />
                  )}
                </main>
              )}
            </div>
          </div>
        </Activity>
        </RelatedNavigationContext>
        <DocumentOverviewDialog
          key={overviewDocument?.id}
          document={overviewDocument}
          onClose={() => setOverviewDocument(null)}
        />
        <ProcessingUsageDialog
          document={usageDocument}
          job={jobs.find((job) => job.documentId === usageDocument?.id)}
          onClose={() => setUsageDocument(null)}
        />
        <Settings
          open={settings}
          target={settingsTarget}
          onOpenChange={(open) => {
            setSettings(open);
            if (!open) setSettingsTarget(undefined);
          }}
        />
        <OCRHost />
        <ImportPaperDialog
          open={importingPaper}
          onOpenChange={setImportingPaper}
          onChooseFiles={(folder) => chooseFiles(folder)}
          onSearch={(prompt) => {
            composerStore.getState().requestDraft(prompt);
            openWorkbench();
          }}
        />
        <GuideHost
          ready={
            !loading && !error && settingsHydrated && !!theme.primaryLanguage
          }
          version={version}
          hasDocuments={allDocuments.length > 0}
          open={guide}
          onOpenChange={setGuide}
          onAction={(action) => {
            if (action === "settings") setSettings(true);
            else if (currentMode() === "papers") setImportingPaper(true);
            else chooseFiles();
          }}
        />
        <Dialog open={about} onOpenChange={setAbout}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>{t("关于 NeoRead")}</DialogTitle>
              <DialogDescription>
                {t("本地优先的论文与电子书阅读器")}
              </DialogDescription>
            </DialogHeader>
            <dl className="space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">{t("版本")}</dt>
                <dd>{version}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">{t("官网")}</dt>
                <dd>
                  <a
                    href="https://neoread.app"
                    className="underline-offset-4 hover:underline"
                    onClick={(e) => {
                      e.preventDefault();
                      openExternalLink("https://neoread.app");
                    }}
                  >
                    neoread.app
                  </a>
                </dd>
              </div>
            </dl>
            {window.neoreadDesktop?.checkForUpdates && (
              <Button
                variant="outline"
                disabled={checkingUpdates}
                onClick={() => {
                  setCheckingUpdates(true);
                  void window
                    .neoreadDesktop!.checkForUpdates()
                    .catch((error) => toast.error(String(error)))
                    .finally(() => setCheckingUpdates(false));
                }}
              >
                {checkingUpdates ? t("正在检查更新…") : t("检查更新")}
              </Button>
            )}
          </DialogContent>
        </Dialog>
        <LargePaperConfirmation />
        <LargePaperDialog
          papers={largePapers}
          busy={busy}
          onChoose={(library) => void importLargePapers(library)}
          onCancel={() => {
            openLargeAfterImport.current = false;
            setLargePapers([]);
          }}
        />
        <PrimaryLanguageDialog
          open={settingsHydrated && !theme.primaryLanguage}
          onChoose={choosePrimaryLanguage}
        />
        {!window.neoreadDesktop?.setCitationVisible && <CiteHost />}
        <NoteImagePreviewHost />
        <Toaster
          richColors
          position="bottom-right"
          theme={resolvedTheme.mode === "dark" ? "dark" : "light"}
        />
      </div>
    </TooltipProvider>
  );
}
