import { CustomPrompts } from "./chat/CustomPrompts";
import { useAnnotationUpdates } from "./useAnnotationUpdates";
import { prepareEPUBImage } from "./readers/epub-image-raster";
import {
  clearSentInstruction,
  clearSentText,
  sendChatInstruction,
  startChatTurn,
} from "./chat/send-turn";
import {
  formatInstructionWithQuotes,
  mergeLiveReaderQuote,
  sameReaderQuote,
} from "./chat/answer-selection";
import { NavigationTree } from "./NavigationTree";
import { isOutlineBookmark } from "./navigation-model";
import { loadNavigation, useDocumentNavigation } from "./navigation-state";
import { annotationCitation, citationPlace } from "./paper-note-citations";
import { insertIntoPaperNote } from "./paper-note-insert";
import { label, useBindings, useShortcut } from "./shortcuts/shortcuts";
import { registerTabCloseGuard } from "./document-tab-guards";
import { useDocumentTheme } from "./useDocumentTheme";
import {
  readerLayout,
  sidebarLayout,
  updateReaderLayout,
} from "./neoread-layout";
import { SelectionTranslation } from "./SelectionTranslation";
import { SearchResultText } from "./SearchResultText";
import { LinkPreviewPanel } from "./LinkPreviewPanel";
import { AnnotationHoverCard } from "./AnnotationHoverCard";
import { useStableHandlers } from "./translation/useStableHandlers";
import {
  use,
  useCallback,
  useEffect,
  startTransition,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useEffectEvent,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  Languages,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  PanelLeft,
  PanelRight,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ListTree,
  Search,
  BookmarkPlus,
  Sparkles,
  Settings2,
  Underline,
  MessageSquare,
  X,
  StickyNote,
  SquareArrowOutUpRight,
  Quote,
  TextQuote,
  Type,
  Sun,
  Moon,
  CircleHelp,
} from "lucide-react";
import { api, blockImageURL, RequestError } from "@neoread/api";
import {
  type DocumentChatSession,
  type Annotation,
  type Document as ReaderDocument,
  type DocumentLocation,
  type ReaderAdapter,
  type ReaderSelection,
  type AnnotationCard,
  type ReaderAnnotationTarget,
  type SelectionAnchor,
  type TOCItem,
  type SearchResult,
  type ReaderTheme,
  type Processing,
  type PDFBlock,
  type PDFBlockAction,
  type EPUBReadingBlock,
  type ImageAttachment,
  type LinkPreview,
  type Message,
  neoreadLink,
} from "@neoread/core";
import { locationText } from "./location-label";
import { Button } from "@neoread/ui/components/button";
import { Badge } from "@neoread/ui/components/badge";
import { Input } from "@neoread/ui/components/input";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@neoread/ui/components/tabs";
import { ScrollArea } from "@neoread/ui/components/scroll-area";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@neoread/ui/components/popover";
import {
  ResizablePanelGroup,
  ResizablePanel,
  usePanelRef,
  ResizableHandle,
} from "@neoread/ui/components/resizable";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@neoread/ui/components/tooltip";
import { toast } from "sonner";
import { DocumentOverviewDialog } from "./DocumentOverview";
import { ChatSession } from "./chat/chat-session";
import { getChatSession, notifyChatSessionsChanged, subscribeChatSessions } from "./chat/session-registry";
import { SessionPicker } from "./chat/SessionPicker";
import { chatFileInput } from "./chat/chat-files";
import { createDocumentChatSession } from "./chat/create-session";
import { ChatFigures, ChatView } from "./chat/ChatView";
import { ChatContext } from "./chat/ChatContext";
import { ChatComposer } from "./chat/ChatComposer";
import type { ChatDraft } from "./chat/chat-draft";
import { ActivityContext, useViewedTask } from "./workbench/workbench-activity";
import { useWorkbenchArtifacts, useWorkbenchSessionRuns, type WorkbenchThreadTarget } from "./workbench/workbench-delivery";
import { ImagePreview, imageLabel } from "./ImagePreview";
import { setNotedFigure, takeBlockActionAnchor } from "./BlockActions";
import {
  figureBlock,
  figureImages,
  figureSelection,
} from "./readers/figure-notes";
import { readingContext } from "./chat/reading-context";
import {
  ReferenceNavigation,
  watchReferenceScroll,
} from "./reference-navigation";
import { SelectionToolbar } from "./SelectionToolbar";
import { shownSelectionTools } from "./selection-tools";
import { AnnotationToolbar, annotationLabels } from "./AnnotationToolbar";
import { useAnnotationUndo } from "./useAnnotationUndo";
import { useAnnotationDeletion } from "./useAnnotationDeletion";
import {
  activeAnnotation,
  annotationRequests,
  applySavedAnnotation,
  chatAnswerNote,
  quotedSelection,
  takesAnswerNote,
  saveAnnotationParts,
  highlightColors,
  highlightPalette,
} from "./annotations";
import { ColorSwatches } from "./ColorSwatches";
import { AnnotationToolDock } from "./AnnotationToolDock";
import {
  annotationToolKey,
  annotationToolbarPosition,
  repeatedSelections,
  trackSelectionInput,
  useAnnotationTool,
} from "./annotation-tool";
import { useSelectionClipboard } from "./useSelectionClipboard";
import { copyImage, copyText } from "./chat/clipboard";
import { NotesPanel } from "./NotesPanel";
import { PaperNote } from "./PaperNote";
import { ExportDocumentDialog } from "./ExportDocumentDialog";
import { EPUBReadingView } from "./translation/EPUBReadingView";
import { PDFReadingView } from "./translation/PDFReadingView";
import { clampReadingMode, type ReadingMode } from "./translation/reading-mode";
import { useDocumentLanguage } from "./translation/useDocumentLanguage";
import { documentTabsShown, useReaderStore } from "./store";
import { scheduleProgress, flushProgress } from "./progress";
import { pdfModeLocation, savePDFProgress } from "./pdf-progress";
import { ReadingTextControls } from "./ReadingTextControls";
import { translationFont } from "./appearance";
import { AppearancePicker } from "./AppearancePicker";
import { SearchInput } from "./SearchInput";
import { t } from "./i18n";
import { StatusAction } from "./StatusAction";
import { panelKey, useScrollMemory } from "./panel-memory";
function IconButton({
  label,
  children,
  onClick,
  active = false,
  expanded,
}: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  expanded?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            aria-expanded={expanded}
            size="icon-sm"
            variant={active ? "secondary" : "ghost"}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
interface ReaderDraft extends ChatDraft {
  quotes: ReaderSelection[];
  images: ImageAttachment[];
}

const initialDraft: ReaderDraft = { prompt: "", quotes: [], images: [] };

export function Workspace({
  document: doc,
  active = true,
  theme: sharedTheme,
  processing,
  onBack,
  onSettings,
}: {
  document: ReaderDocument;
  active?: boolean;
  theme: ReaderTheme;
  processing?: Processing;
  onBack: () => void;
  onSettings: () => void;
}) {
  const { aiConfig, setAIConfig, aiModelSaving } = useReaderStore();
  const storedReadingMode = useReaderStore(
    (state) => state.theme.documentReadingModes?.[doc.id] ?? "source",
  );
  const setReadingMode = (mode: ReadingMode) => {
    const state = useReaderStore.getState();
    state.setTheme({
      documentReadingModes: {
        ...state.theme.documentReadingModes,
        [doc.id]: mode,
      },
    });
  };
  const {
    theme: documentTheme,
    setTheme,
    onZoom,
  } = useDocumentTheme(sharedTheme, doc, active);
  const [blocks, setBlocks] = useState<PDFBlock[]>([]);
  // A document in the reader's first language has nothing to compare with a
  // translation, so its translation-only modes stay out of reach.
  const nativeLanguage = useDocumentLanguage(doc, processing);
  const readingMode = clampReadingMode(
    storedReadingMode,
    doc.type,
    nativeLanguage,
  );
  const sourceReflow =
    doc.type === "pdf" &&
    readingMode === "source" &&
    documentTheme.sourceReflow === true;
  const reflow = readingMode === "reflow" || sourceReflow;
  const theme = useMemo(
    () => ({ ...documentTheme, textReflow: reflow }),
    [documentTheme, reflow],
  );
  const assistantSize = theme.assistantFontScale ?? 1;
  const assistantFamily = theme.assistantFontFamily ?? "sans-serif";
  const linkTarget = useReaderStore((s) => s.linkTarget);
  const [annotationsLoaded, setAnnotationsLoaded] = useState(false);
  const [adapter, setAdapter] = useState<ReaderAdapter>();
  const [readingToolbar, setReadingToolbar] = useState<HTMLDivElement | null>(
    null,
  );
  const [sourceAutoCenterToolbar, setSourceAutoCenterToolbar] =
    useState<HTMLDivElement | null>(null);
  const renderBlockImage = useMemo(
    () => adapter?.renderBlockImage?.bind(adapter),
    [adapter],
  );
  const referenceNavigation = useMemo(
    () => (adapter ? new ReferenceNavigation(adapter) : undefined),
    [adapter],
  );
  const [referenceVisit, setReferenceVisit] = useState(0);
  const showReferenceButtons = () => setReferenceVisit((visit) => visit + 1);
  const [linkPreview, setLinkPreview] = useState<LinkPreview | null>(null);
  const navigationRef = useRef(referenceNavigation);
  navigationRef.current = referenceNavigation;
  const [referenceBusy, setReferenceBusy] = useState(false);
  const visitReference = async (target: DocumentLocation, text: string) => {
    if (!adapter || !referenceNavigation || referenceNavigation.busy) return;
    setReferenceBusy(true);
    try {
      await referenceNavigation.visit(target, async (location) => {
        if (!(await adapter.focusReference?.(location, text)))
          await adapter.goTo(location);
      });
      showReferenceButtons();
    } finally {
      setReferenceBusy(false);
    }
  };
  const moveReference = async (direction: "back" | "forward") => {
    if (!referenceNavigation || referenceNavigation.busy) return;
    setReferenceBusy(true);
    try {
      await referenceNavigation.move(direction);
      showReferenceButtons();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setReferenceBusy(false);
    }
  };
  const [toc, setTOC] = useState<TOCItem[]>([]);
  const [location, setLocation] = useState<DocumentLocation | undefined>(
    doc.progress?.type === "pdf"
      ? pdfModeLocation(doc.progress, theme.textReflow === true)
      : doc.progress,
  );
  const pdfProgress = useRef(
    doc.progress?.type === "pdf" ? doc.progress : undefined,
  );
  // Background tabs keep their scroll position; only a PDF reflow switch made
  // in another tab moves this reader to the other view's saved position.
  const hiddenReflow = useRef<boolean | null>(null);
  useEffect(() => {
    const reflow = theme.textReflow === true;
    if (!active) {
      hiddenReflow.current ??= reflow;
      return;
    }
    const changed =
      hiddenReflow.current !== null && hiddenReflow.current !== reflow;
    hiddenReflow.current = null;
    if (!changed || doc.type !== "pdf" || !adapter) return;
    const position = pdfModeLocation(pdfProgress.current, reflow);
    if (position)
      void adapter.goTo(position).catch((e) => toast.error(e.message));
  }, [active, adapter, doc.type, theme.textReflow]);
  const [translationSelection, setTranslationSelection] =
    useState<ReaderSelection | null>(null);
  const [selection, setSelection] = useState<ReaderSelection | null>(null);
  const [liveQuote, setLiveQuote] = useState<ReaderSelection | null>(null);
  const pointerInChat = useRef(false);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const navigation = useDocumentNavigation(doc.id);
  useEffect(() => loadNavigation(doc.id), [doc.id]);
  // A bookmark turned into an outline entry is listed in the outline only.
  const listedAnnotations = useMemo(
    () =>
      annotations.filter(
        (a) => a.kind !== "ink" && !isOutlineBookmark(a, navigation.state),
      ),
    [annotations, navigation.state],
  );
  const notedFigures = useMemo(
    () => figureImages(annotations, blocks),
    [annotations, blocks],
  );
  const annotationSaving = useRef(false);
  const [noteSaving, setNoteSaving] = useState(false);
  const selectionClipboard = useSelectionClipboard(theme.autoCopySelection);
  const [annotationTarget, setAnnotationTarget] =
    useState<ReaderAnnotationTarget | null>(null);
  const { deleting, remove: removeAnnotation } = useAnnotationDeletion(
    doc.id,
    (id) => {
      setAnnotations((items) => items.filter((item) => item.id !== id));
      setAnnotationTarget((target) => {
        if (!target) return null;
        const ids = target.ids.filter((item) => item !== id);
        return ids.length ? { ...target, ids } : null;
      });
    },
  );
  const layout = readerLayout(theme.readerLayout);
  const left = layout.navigationOpen;
  const right = layout.assistantOpen;
  const setLeft = (navigationOpen: boolean) => {
    adapter?.cancelBlockFocus?.();
    updateReaderLayout({ navigationOpen });
  };
  const setRight = (assistantOpen: boolean) => {
    adapter?.cancelBlockFocus?.();
    updateReaderLayout({ assistantOpen });
  };
  const initialLayout = useRef(sidebarLayout(layout));
  const leftPanel = usePanelRef();
  const rightPanel = usePanelRef();
  const panelGroup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const group = panelGroup.current;
    const changes = [
      [leftPanel.current, left, layout.navigationWidth],
      [rightPanel.current, right, layout.assistantWidth],
    ] as const;
    if (
      !group ||
      !changes.some(([panel, open]) => panel && panel.isCollapsed() === open)
    )
      return;
    group.setAttribute("data-toggling", "");
    for (const [panel, open, width] of changes) {
      if (panel && panel.isCollapsed() === open) {
        if (open) panel.resize(`${width}%`);
        else panel.collapse();
      }
    }
    const timer = setTimeout(() => group.removeAttribute("data-toggling"), 240);
    return () => {
      clearTimeout(timer);
      group.removeAttribute("data-toggling");
    };
  }, [
    left,
    right,
    layout.navigationWidth,
    layout.assistantWidth,
    leftPanel,
    rightPanel,
  ]);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [rightTab, setRightTab] = useState("ai");
  const [leftTab, setLeftTab] = useState("toc");
  const searchScroller = useScrollMemory<HTMLDivElement>(
    panelKey(doc.id, "search"),
  );
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searchedQuery, setSearchedQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [searching, setSearching] = useState(false);
  const [note, setNote] = useState("");
  const [noteAnchor, setNoteAnchor] = useState<SelectionAnchor | null>(null);
  const noteOpen = !!noteAnchor;
  const [noteKind, setNoteKind] = useState<"note" | "question">("note");
  const palette = highlightPalette(useReaderStore((s) => s.theme));
  const [savedColor, setMarkColor] = useState<string>(() => {
    try {
      return localStorage.getItem("neoread.mark-color") || "";
    } catch {
      return "";
    }
  });
  // The last color used, while it is still in the palette.
  const markColor = palette.some((c) => c.value === savedColor)
    ? savedColor
    : palette[0].value;
  const chooseColor = (color: string) => {
    setMarkColor(color);
    try {
      localStorage.setItem("neoread.mark-color", color);
    } catch {
      /* the color only lasts for this session */
    }
  };
  const [answering, setAnswering] = useState<Set<string>>(new Set());
  const [annotatingAnswers, setAnnotatingAnswers] = useState<Set<string>>(
    new Set(),
  );
  const [exportingNotes, setExportingNotes] = useState(false);
  const [editingAnnotation, setEditingAnnotation] = useState<Annotation | null>(
    null,
  );
  const [noteSelection, setNoteSelection] = useState<ReaderSelection | null>(
    null,
  );
  const readingPane = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!referenceVisit || !readingPane.current) return;
    return watchReferenceScroll(readingPane.current, () =>
      setReferenceVisit(0),
    );
  }, [referenceVisit, referenceNavigation]);
  const activity = use(ActivityContext);
  const [contextOpen, setContextOpen] = useState(false);
  const openWorkbench = (target: WorkbenchThreadTarget) => {
    setContextOpen(false);
    activity?.setTarget(target);
    useReaderStore.getState().openWorkbench();
  };
  const documents = useReaderStore((state) => state.documents);
  const availableDocuments = useMemo(() => documents.some((item) => item.id === doc.id)
    ? documents : [doc, ...documents], [doc, documents]);
  const [showAll, setShowAll] = useState(false);
  const [sessionCatalog, setSessionCatalog] = useState<DocumentChatSession[]>();
  const [selectedId, setSelectedId] = useState<string>();
  const [sessionError, setSessionError] = useState("");
  const currentDocument = useRef(doc.id);
  currentDocument.current = doc.id;
  const currentSession = sessionCatalog?.find((item) => item.id === selectedId);
  // Filtering the picker must not replace an open conversation (or its draft).
  // A source link can also open a session before this document was a focus.
  const related = useCallback((item: DocumentChatSession) =>
    item.documentId === doc.id || !!item.relatedDocumentIds?.includes(doc.id), [doc.id]);
  const loadAll = showAll || (!!currentSession && !related(currentSession));
  const sessions = useMemo(() => {
    if (!sessionCatalog) return [];
    return loadAll && !showAll ? sessionCatalog.filter(related) : sessionCatalog;
  }, [sessionCatalog, loadAll, showAll, related]);
  const provider = aiConfig?.primary ?? "";
  const sessionListSerial = useRef(0);
  const refreshSessions = useCallback(async () => {
    const serial = ++sessionListSerial.current;
    const items = await api.chatSessions(loadAll ? "" : doc.id, AbortSignal.timeout(15_000));
    if (currentDocument.current !== doc.id || serial !== sessionListSerial.current) return;
    setSessionCatalog(items);
    setSelectedId((previous) => {
      if (previous !== undefined && (!previous || items.some((item) => item.id === previous))) return previous;
      let preferred = "";
      try {
        preferred = localStorage.getItem(`neoread.chat-session.${doc.id}`) || "";
      } catch {}
      return items.find((item) => item.id === preferred)?.id ??
        items.find(related)?.id ?? "";
    });
    setSessionError("");
  }, [doc.id, loadAll, related]);
  const selectSession = (id: string) => {
    setSelectedId(id);
    try {
      localStorage.setItem(`neoread.chat-session.${doc.id}`, id);
    } catch {}
  };
  const emptySession = useMemo(() => new ChatSession(), []);
  const session = currentSession ? getChatSession(currentSession.id) : emptySession;
  const chat = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const chatVisible = active && right && rightTab === "ai";
  const chatHost = useRef<HTMLDivElement>(null);
  useViewedTask(chatHost, chatVisible ? session.sessionId : undefined, chat.messages);
  const artifacts = useWorkbenchArtifacts(chatVisible && !!currentSession);
  const sessionRuns = useWorkbenchSessionRuns(chatVisible ? session.sessionId : undefined);
  const scheduledRun = !!chat.pending?.run && sessionRuns.data?.some((item) => item.chatRunId === chat.pending?.run?.id);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => refreshSessions().catch((error: unknown) => {
      if (alive) setSessionError(error instanceof Error ? error.message : String(error));
    });
    const poll = async () => {
      await refresh();
      if (alive) timer = setTimeout(() => void poll(), 3000);
    };
    void poll();
    const unsubscribe = subscribeChatSessions(() => void refresh());
    return () => {
      unsubscribe();
      alive = false;
      sessionListSerial.current++;
      clearTimeout(timer);
    };
  }, [active, refreshSessions]);
  const composerKey = currentSession?.id ?? "";
  const [drafts, setDrafts] = useState<Record<string, ReaderDraft>>({});
  const draft = drafts[composerKey] ?? initialDraft;
  const { prompt, quotes, images } = draft;
  const files = draft.files ?? [];
  const changeDraft = (patch: Partial<ReaderDraft>) => setDrafts((previous) => ({
    ...previous, [composerKey]: { ...(previous[composerKey] ?? initialDraft), ...patch },
  }));
  const instructionRequests = useRef(new Set<string>());
  const [pendingInstructions, setPendingInstructions] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const instructionPending = pendingInstructions.has(composerKey);
  const canSteer =
    !scheduledRun && !instructionPending &&
    chat.pending?.phase === "generating" &&
    chat.pending.run?.status === "running";
  const [previewImage, setPreviewImage] = useState<ImageAttachment>();
  const renderPreviewImage = useMemo(
    () =>
      previewImage && renderBlockImage
        ? (signal: AbortSignal) => renderBlockImage(previewImage.id, signal)
        : undefined,
    [previewImage, renderBlockImage],
  );
  const composeInput = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let alive = true;
    void api
      .aiConfig()
      .then((config) => {
        if (alive) setAIConfig(config);
      })
      .catch((error) => {
        if (alive) toast.error(error.message);
      });
    return () => {
      alive = false;
    };
  }, [setAIConfig]);
  const creatingSession = useRef(false);
  const newChatSession = async () => {
    if (creatingSession.current) return;
    creatingSession.current = true;
    try {
      await createDocumentChatSession(
        doc.id,
        provider,
        refreshSessions,
        (id) => {
          if (currentDocument.current === doc.id) selectSession(id);
        },
        { current: currentSession, chat: session.getSnapshot() },
      );
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      creatingSession.current = false;
    }
  };
  const sendSerial = useRef(0);
  const [preparing, setPreparing] = useState(false);
  const sending = preparing || chat.busy || currentSession?.latestRun?.status === "running";
  const fileInput = chatFileInput(files, (files) => changeDraft({ files }), sending, images.length);
  const creating = useRef<Promise<DocumentChatSession> | null>(null);
  const prepareReaderSession = async () => {
    if (currentSession) return currentSession;
    if (!sessionCatalog || selectedId || sessionError) throw new Error(t("对话还没加载好，请重试。"));
    if (creating.current) return creating.current;
    creating.current = api.createChatSession(doc.id, provider || "api").then((created) => {
      ++sessionListSerial.current;
      setSessionCatalog((previous) => [created, ...(previous ?? []).filter((item) => item.id !== created.id)]);
      // A draft created before the first send belongs to this new session,
      // including any text added while creation was in flight.
      setDrafts((previous) => {
        const { "": local, ...others } = previous;
        return local ? { ...others, [created.id]: local } : previous;
      });
      setSelectedId((id) => id || created.id);
      notifyChatSessionsChanged();
      return created;
    }).finally(() => { creating.current = null; });
    return creating.current;
  };
  const [pageInput, setPageInput] = useState("");
  useEffect(() => {
    if (doc.type !== "pdf") return;
    const position = pdfModeLocation(
      pdfProgress.current,
      theme.textReflow === true,
    );
    setLocation(position);
    setPageInput(String(position?.page ?? 1));
  }, [doc.id, doc.type, theme.textReflow]);
  const abort = useRef<AbortController | null>(null);
  const searchSerial = useRef(0);
  useEffect(() => {
    searchSerial.current++;
    setQuery("");
    setResults([]);
    setSearchedQuery("");
    setSearching(false);
  }, [doc.id]);
  useAnnotationUpdates(
    doc.id,
    (items) => {
      setAnnotations(items);
      setAnnotationsLoaded(true);
    },
    () => {
      setAnnotations([]);
      setAnnotationsLoaded(false);
    },
    active,
  );
  useShortcut("readerLeft", () => setLeft(!left), active);
  useShortcut("readerRight", () => setRight(!right), active);
  const bindings = useBindings();
  useShortcut(
    "returnLocation",
    () => void moveReference("back"),
    active && !!referenceNavigation?.canBack,
  );
  useShortcut(
    "forwardLocation",
    () => void moveReference("forward"),
    active && !!referenceNavigation?.canForward,
  );
  useShortcut(
    "search",
    () => {
      setLeft(true);
      setLeftTab("search");
      requestAnimationFrame(() => searchInput.current?.focus());
    },
    active,
  );
  useEffect(() => {
    if (!active || !session.sessionId) return;
    session.activate();
    void session.load();
  }, [active, session, currentSession?.latestRun?.id, currentSession?.latestRun?.status]);
  useEffect(() => () => {
    sendSerial.current++;
    abort.current?.abort();
    void flushProgress().catch((e) => toast.error(e.message));
  }, [doc.id]);
  useEffect(() => {
    if (doc.type !== "pdf" || processing?.phase === "learning") return;
    let alive = true;
    void api
      .blocks(doc.id)
      .then((value) => {
        if (alive) setBlocks(value);
      })
      .catch((e) => toast.error(e.message));
    return () => {
      alive = false;
    };
  }, [
    doc.id,
    doc.type,
    processing?.phase,
    processing?.status,
    processing?.layoutRevision,
    // Book pages parsed in the background add blocks as they arrive.
    processing?.bookLayout?.pagesDone,
  ]);
  const move = (next: DocumentLocation) => {
    void adapter?.goTo(next).catch((e) => toast.error(e.message));
  };
  const focusAnnotation = (annotation: Annotation) => {
    // Like Zotero: jump straight there, without gliding or focusing a block.
    const go = adapter?.jumpToAnnotation
      ? adapter.jumpToAnnotation(annotation.location)
      : adapter?.goTo(annotation.location);
    void go?.catch((e) => toast.error(e.message));
  };
  useEffect(() => {
    // Follow a neoread:// link once the reader and annotations are ready.
    if (
      !active ||
      linkTarget?.id !== doc.id ||
      !adapter ||
      (linkTarget.annotation && !annotationsLoaded)
    )
      return;
    useReaderStore.getState().setLinkTarget(null);
    if (linkTarget.chatSessionId) {
      setShowAll(true);
      selectSession(linkTarget.chatSessionId);
      setRight(true);
      setRightTab("ai");
    }
    if (linkTarget.annotation) {
      const target = annotations.find((a) => a.id === linkTarget.annotation);
      if (target) {
        focusAnnotation(target);
        if (!linkTarget.fromNote && !linkTarget.chatSessionId) {
          setRight(true);
          setRightTab("notes");
        }
      } else if (linkTarget.page && doc.type === "pdf") {
        // A citation keeps its page, so it still opens after the mark is gone.
        toast.info(t("这条批注已不存在，已打开所在页"));
        void adapter
          .goTo({ type: "pdf", page: linkTarget.page })
          .catch((e: unknown) =>
            toast.error(e instanceof Error ? e.message : String(e)),
          );
      } else toast.info(t("这条批注已不存在，已打开文档"));
    } else if (linkTarget.location?.type === doc.type) {
      const position = linkTarget.location;
      if (linkTarget.referenceText) {
        const text = linkTarget.referenceText;
        void visitReference(position, text)
          .then(() => adapter.flashReference?.(position, text))
          .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)));
        return;
      }
      void (
        adapter.focusLocation
          ? adapter.focusLocation(position)
          : adapter.goTo(position)
      ).catch(() => toast.info(t("已打开文档，但没找到对应的原文位置")));
    } else if (linkTarget.page && doc.type === "pdf")
      void adapter
        .goTo({ type: "pdf", page: linkTarget.page })
        .catch((e) => toast.error(e.message));
  }, [
    active,
    linkTarget,
    adapter,
    annotationsLoaded,
    annotations,
    doc.id,
    doc.type,
  ]);
  const saveLocation = (next: DocumentLocation, percent: number) => {
    if (!active) return;
    setTranslationSelection((prev) => (prev ? null : prev));
    // The outline, tabs and panels follow the reader; keep their re-render
    // interruptible so it never delays the reader's own paint.
    if (next.type === "pdf") {
      pdfProgress.current = savePDFProgress(next);
      const nextPageStr = String(next.page);
      setPageInput((prev) => (prev === nextPageStr ? prev : nextPageStr));
      startTransition(() =>
        setLocation((prev) =>
          prev?.type === "pdf" &&
          prev.page === next.page &&
          prev.x === next.x &&
          prev.y === next.y
            ? prev
            : next,
        ),
      );
    } else {
      startTransition(() => setLocation(next));
    }
    scheduleProgress(
      doc.id,
      {
        progress: next.type === "pdf" ? pdfProgress.current! : next,
        percentage: percent,
      },
      (e) => toast.error(e.message),
    );
  };
  const annotate = async (
    kind: Exclude<Annotation["kind"], "ink">,
    noteText = "",
    color = markColor,
    // A selection an annotation tool marks as soon as it is made; the reader
    // has already cleared it, and a failed save reports without restoring it.
    marked?: ReaderSelection,
  ) => {
    const written = kind === "note" || kind === "question";
    const source = marked ?? (written ? noteSelection : selection);
    const target =
      kind === "bookmark"
        ? (adapter?.getLocation() ?? location)
        : source?.location;
    if (!target || annotationSaving.current) return;
    annotationSaving.current = true;
    setNoteSaving(written);
    let savedCount = 0;
    // The parts of a tool selection not yet saved, kept for a retry on failure.
    let unsaved: ReaderSelection | undefined;
    try {
      const prepared =
        source && kind !== "bookmark" && !editingAnnotation
          ? ((await adapter?.prepareAnnotation?.(source)) ?? source)
          : source;
      // PDF notes keep their single positioned side; highlights and EPUB
      // mixed selections retain independent parts with partial-save recovery.
      const selected =
        doc.type === "pdf" && written && prepared
          ? { ...prepared, parts: undefined }
          : prepared;
      const a =
        written && editingAnnotation
          ? await api.updateAnnotationNote(
              doc.id,
              editingAnnotation.id,
              noteText,
            )
          : await saveAnnotationParts(
              kind === "bookmark"
                ? { text: "", location: target }
                : (selected ?? { text: "", location: target }),
              (part) =>
                api.annotate(
                  doc.id,
                  annotationRequests(kind, part, target, noteText, color)[0],
                ),
              (saved) => {
                setAnnotations((items) => applySavedAnnotation(items, saved));
                savedCount++;
              },
              (pending) => {
                if (marked) {
                  unsaved = pending;
                  return;
                }
                if (written) setNoteSelection(pending);
                else setSelection(pending);
              },
            );
      if (written && editingAnnotation)
        setAnnotations((items) => applySavedAnnotation(items, a));
      if (marked) return a;
      adapter?.clearSelection();
      if (kind === "bookmark")
        toast.success(t("已添加书签"), { id: "neoread-annotation-save" });
      setNoteAnchor(null);
      setNoteSelection(null);
      setEditingAnnotation(null);
      setNote("");
      return a;
    } catch (e) {
      // Without the toolbar, Enter retries the failed parts with the tool.
      if (marked && unsaved) setSelection(unsaved);
      toast.error(
        savedCount
          ? t("部分高亮已保存，其余保存失败：{{message}}", {
              message: (e as Error).message,
            })
          : (e as Error).message,
      );
    } finally {
      annotationSaving.current = false;
      setNoteSaving(false);
    }
  };
  // Tool annotations save one after another, so quick successive selections
  // all land instead of being dropped while an earlier one is saving.
  const markQueue = useRef<Promise<unknown>>(Promise.resolve());
  const markSelection = (
    kind: "highlight" | "underline",
    value: ReaderSelection,
  ) => {
    const color = markColor;
    markQueue.current = markQueue.current.then(async () => {
      while (annotationSaving.current)
        await new Promise((resolve) => setTimeout(resolve, 50));
      await annotate(kind, "", color, value);
    });
  };
  /**
   * Quotes the selection in the document note: the quote becomes a visible
   * yellow highlight, which the citation links to.
   */
  const citeToNote = async () => {
    const quote = selection?.text ?? "";
    const a = await annotate("highlight", "", highlightColors[0]?.value);
    if (!a) return;
    const markdown = annotationCitation(
      doc,
      { ...a, quote: quote.trim() ? quote : a.quote },
      citationPlace(a, toc, navigation.state),
    );
    try {
      const where = await insertIntoPaperNote(doc.id, markdown);
      toast.success(
        where === "caret" ? t("已引用到笔记") : t("已引用到笔记末尾"),
        { id: "neoread-note-cite" },
      );
    } catch (error) {
      toast.error(t("引用到笔记失败"), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };
  const annotationToolbarShown = theme.annotationToolbarShown !== false;
  const chosenTool = useAnnotationTool((s) => s.tool);
  const canDraw =
    !!adapter?.setInkTool && !reflow && readingMode !== "translation";
  const annotationTool =
    annotationToolbarShown && (chosenTool !== "ink" || canDraw)
      ? chosenTool
      : "select";
  const [inkWidth, setInkWidth] = useState(2);
  useEffect(() => {
    if (
      !active ||
      !annotationsLoaded ||
      annotationTool !== "ink" ||
      !adapter?.setInkTool
    )
      return;
    adapter.clearSelection();
    adapter.setInkTool({
      color: markColor,
      width: inkWidth,
      save: async (location) => {
        try {
          const saved = await api.annotate(doc.id, {
            kind: "ink",
            location,
            color: markColor,
            quote: "",
            note: "",
          });
          setAnnotations((items) => applySavedAnnotation(items, saved));
        } catch (error) {
          toast.error(error instanceof Error ? error.message : String(error));
        }
      },
    });
    return () => adapter.setInkTool?.();
  }, [
    active,
    adapter,
    annotationsLoaded,
    annotationTool,
    doc.id,
    inkWidth,
    markColor,
  ]);
  const undoAnnotation = useAnnotationUndo(
    doc.id,
    (items) => {
      setAnnotations(items);
      setAnnotationTarget(null);
      adapter?.clearSelection();
      setSelection(null);
    },
    () => !active || !annotationsLoaded || annotationSaving.current || noteOpen,
    annotationTool === "ink",
  );

  const [hoveredAnnotation, setHoveredAnnotation] =
    useState<ReaderAnnotationTarget | null>(null);
  const selectedAnnotation = annotationTarget
    ? activeAnnotation(annotations, annotationTarget.ids)
    : undefined;
  const selectAnnotation = (target: ReaderAnnotationTarget | null) => {
    if (target) setTranslationSelection(null);
    setHoveredAnnotation(null);
    setAnnotationTarget(target);
    const annotation = target
      ? activeAnnotation(annotations, target.ids)
      : undefined;
    selectionClipboard.annotation(annotation);
  };
  // Hiding the tool bar leaves the annotation tools; selecting is all there is.
  const setAnnotationTool = useAnnotationTool((s) => s.setTool);
  useEffect(() => {
    if (!annotationToolbarShown) setAnnotationTool("select");
  }, [annotationToolbarShown, setAnnotationTool]);
  const selectionInput = useRef<ReturnType<typeof trackSelectionInput>>(null);
  const repeatedSelection = useMemo(() => repeatedSelections(), []);
  const pendingToolSelection = useRef<ReaderSelection | null>(null);
  useEffect(() => {
    if (!active) return;
    const input = trackSelectionInput();
    selectionInput.current = input;
    return () => {
      input.dispose();
      selectionInput.current = null;
    };
  }, [active]);
  /** Annotates a selection with the current tool instead of offering tools. */
  const applyTool = (value: ReaderSelection) => {
    if (annotationTool === "select" || annotationTool === "ink") return;
    setHoveredAnnotation(null);
    setTranslationSelection(null);
    setAnnotationTarget(null);
    adapter?.clearSelection();
    setSelection(null);
    if (annotationTool === "note") {
      // Keep a note being written; finish or close it before the next one.
      if (noteOpen) return;
      const bounds = readingPane.current?.getBoundingClientRect();
      setNoteKind("note");
      setEditingAnnotation(null);
      setNoteSelection(value);
      setNote("");
      setNoteAnchor(
        value.anchor ??
          (bounds
            ? {
                x: bounds.left + bounds.width / 2,
                top: bounds.top + bounds.height / 3,
                bottom: bounds.top + bounds.height / 3,
              }
            : { x: 0, top: 0, bottom: 0 }),
      );
      return;
    }
    markSelection(annotationTool, value);
  };
  const toolKey = useEffectEvent((event: KeyboardEvent) => {
    const command = annotationToolKey(event);
    if (!command) return;
    if (command === "select") {
      setAnnotationTool("select");
      return;
    }
    if (!selection || noteOpen) return;
    event.preventDefault();
    applyTool(selection);
  });
  useEffect(() => {
    if (!active || annotationTool === "select") return;
    // Capture: focused controls such as the tool group may stop Escape.
    window.addEventListener("keydown", toolKey, true);
    return () => window.removeEventListener("keydown", toolKey, true);
  }, [active, annotationTool]);
  useEffect(() => {
    const mark = (event: Event) => {
      const target = event.target instanceof Node ? event.target : null;
      const inChat = Boolean(
        target &&
          (chatHost.current?.contains(target) ||
            (target instanceof Element &&
              target.closest(
                '[data-slot="popover-content"], [data-slot="dialog-content"]',
              ))),
      );
      pointerInChat.current = inChat;
      // Returning to the reading pane to click blank space may not re-emit
      // onSelection(null) if the adapter already cleared its selection when
      // focusing the chat panel (e.g. native PDF). Clear stale liveQuote on
      // primary clicks inside readingPane outside floating toolbars/controls.
      const primary =
        !(event instanceof MouseEvent) || event.button === 0;
      if (
        primary &&
        !inChat &&
        target &&
        readingPane.current?.contains(target) &&
        !(
          target instanceof Element &&
          target.closest(
            '.selection-bar, .annotation-toolbar, .annotation-dock, .note-popover, [role="toolbar"], button',
          )
        )
      ) {
        setLiveQuote(null);
      }
    };
    document.addEventListener("pointerdown", mark, true);
    document.addEventListener("mousedown", mark, true);
    return () => {
      document.removeEventListener("pointerdown", mark, true);
      document.removeEventListener("mousedown", mark, true);
    };
  }, []);
  const selectText = (next: ReaderSelection | null) => {
    if (
      next &&
      annotationTool !== "select" &&
      annotationTool !== "ink" &&
      selectionInput.current?.pointer
    ) {
      if (repeatedSelection(next, selectionInput.current.gesture)) return;
      // Apply once the release has been handled: a double click in EPUB
      // widens the word to its sentence in the dblclick that follows.
      pendingToolSelection.current = next;
      window.setTimeout(() => {
        const value = pendingToolSelection.current;
        pendingToolSelection.current = null;
        if (!value) return;
        selectionClipboard.selection(value);
        applyTool(value);
      });
      return;
    }
    if (next) {
      setHoveredAnnotation(null);
      setTranslationSelection(null);
      setLiveQuote(next);
    } else if (
      !pointerInChat.current &&
      !chatHost.current?.contains(document.activeElement)
    ) {
      setLiveQuote(null);
    }
    setSelection(next);
    if (!next) setContextAnchor(null);
    selectionClipboard.selection(next);
  };
  // Optionally the selection toolbar waits for a right click on the selection;
  // a right click recaptures the selection, so match it by text, not identity.
  const contextToolbar = theme.selectionToolbarOnContextMenu === true;
  const selectionToolsShown = shownSelectionTools(theme);
  const selectionTranslateShown =
    selectionToolsShown.has("translate") && !sourceReflow && !nativeLanguage;
  const selectionToolCount =
    selectionToolsShown.size -
    (selectionToolsShown.has("translate") && !selectionTranslateShown ? 1 : 0);
  const [contextAnchor, setContextAnchor] = useState<{
    text: string;
    anchor: SelectionAnchor;
  } | null>(null);
  // An annotation tool marks selections instead of offering the toolbar.
  const toolbarAnchor =
    annotationTool !== "select"
      ? undefined
      : contextToolbar
        ? contextAnchor &&
          selection?.text.replace(/\s+/g, "") === contextAnchor.text
          ? contextAnchor.anchor
          : undefined
        : selection?.anchor;
  const editAnnotationNote = (
    annotation: Annotation,
    anchor: SelectionAnchor,
  ) => {
    setHoveredAnnotation(null);
    setNoteKind(annotation.kind === "question" ? "question" : "note");
    setEditingAnnotation(annotation);
    setNoteSelection({ text: annotation.quote, location: annotation.location });
    setNote(annotation.note);
    setNoteAnchor(anchor);
    adapter?.clearSelection();
  };
  const annotationQuote = (annotation: Annotation) => ({
    text: annotation.quote,
    location: annotation.location,
    annotationId: annotation.id,
  });
  const askAnnotationAI = (annotation: Annotation) =>
    askAboutText(annotationQuote(annotation));
  const quoteAnnotation = (annotation: Annotation) => {
    // A saved annotation replaces an earlier quote of the same passage.
    addQuoteItem(annotationQuote(annotation), true);
    requestAnimationFrame(() => composeInput.current?.focus());
  };
  const saveAnnotationText = async (
    annotation: Annotation,
    patch: { note: string; tags: string[] },
  ) => {
    try {
      const saved = await api.updateAnnotation(doc.id, annotation.id, patch);
      setAnnotations((items) => applySavedAnnotation(items, saved));
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };
  // A card shows where it was dropped at once. Only the latest move of each
  // card is sent; a failed save puts back the card it replaced.
  const cardSaves = useRef(new Map<string, AbortController>());
  const saveAnnotationCard = async (id: string, card: AnnotationCard) => {
    const previous = annotations.find((item) => item.id === id)?.card;
    setAnnotations((items) =>
      items.map((item) => (item.id === id ? { ...item, card } : item)),
    );
    cardSaves.current.get(id)?.abort();
    const controller = new AbortController();
    cardSaves.current.set(id, controller);
    try {
      const saved = await api.updateAnnotationCard(
        doc.id,
        id,
        card,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setAnnotations((items) => applySavedAnnotation(items, saved));
    } catch (e) {
      if (controller.signal.aborted) return;
      setAnnotations((items) =>
        items.map((item) =>
          item.id === id && item.card === card
            ? { ...item, card: previous }
            : item,
        ),
      );
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      if (cardSaves.current.get(id) === controller)
        cardSaves.current.delete(id);
    }
  };
  const recolor = async (annotation: Annotation, color: string) => {
    chooseColor(color);
    try {
      const saved = await api.updateAnnotation(doc.id, annotation.id, {
        color,
      });
      setAnnotations((items) => applySavedAnnotation(items, saved));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const resolveQuestion = async (annotation: Annotation, resolved: boolean) => {
    try {
      const saved = await api.updateAnnotation(doc.id, annotation.id, {
        resolved,
      });
      setAnnotations((items) => applySavedAnnotation(items, saved));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  /** Ask the AI and keep its saved answer linked to the question. */
  const answerQuestion = async (annotation: Annotation) => {
    if (answering.has(annotation.id)) return;
    setAnswering((ids) => new Set(ids).add(annotation.id));
    try {
      const answerId = await send(
        t("回答一下我阅读时的这个问题：{{note}}", { note: annotation.note }),
        annotation.quote ? [annotationQuote(annotation)] : [],
        !annotation.quote,
      );
      if (!answerId) return;
      const saved = await api.updateAnnotation(doc.id, annotation.id, {
        answerId,
      });
      setAnnotations((items) => applySavedAnnotation(items, saved));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAnswering((ids) => {
        const next = new Set(ids);
        next.delete(annotation.id);
        return next;
      });
    }
  };
  /** The annotation a quoted question's answer is appended to, if any. */
  const answerTarget = (question: Message) => {
    const id = quotedSelection(question)?.annotationId;
    const target = id && annotations.find((item) => item.id === id);
    return target && takesAnswerNote(target) ? target : undefined;
  };
  /**
   * Save a quoted question and its answer: appended to the annotation it
   * quoted, otherwise as a new note on the quoted text.
   */
  const annotateAnswer = async (
    question: Message,
    answer: { id: string; content: string },
  ) => {
    const quoted = quotedSelection(question);
    if (!quoted || annotatingAnswers.has(answer.id)) return;
    setAnnotatingAnswers((ids) => new Set(ids).add(answer.id));
    const text = chatAnswerNote(question.content, answer.content);
    try {
      const target = answerTarget(question);
      if (target) {
        try {
          // The server appends each answer once, even from another window.
          const updated = await api.updateAnnotation(doc.id, target.id, {
            appendAnswer: { id: answer.id, text },
          });
          setAnnotations((items) => applySavedAnnotation(items, updated));
          return;
        } catch (e) {
          if (!(e instanceof RequestError && e.status === 404)) throw e;
          // Deleted elsewhere: keep the answer as a new note on its text.
          setAnnotations((items) =>
            items.filter((item) => item.id !== target.id),
          );
          toast.info(t("原批注已删除，回答已另存为新批注"));
        }
      }
      const created = await api.annotate(doc.id, {
        kind: "note",
        location: quoted.location,
        quote: quoted.text,
        note: text,
        color: markColor,
        // The link marks the answer as saved, so it is not saved twice.
        answerId: answer.id,
      });
      setAnnotations((items) => applySavedAnnotation(items, created));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setAnnotatingAnswers((ids) => {
        const next = new Set(ids);
        next.delete(answer.id);
        return next;
      });
    }
  };
  const answerAnnotation = (
    question: Message,
    answer: { id: string; content: string },
  ) => {
    // An answer to a reading question already belongs to that question.
    if (
      question.documentId !== doc.id ||
      !quotedSelection(question) ||
      annotations.some(
        (item) => item.kind === "question" && item.answerId === answer.id,
      )
    )
      return undefined;
    const text = chatAnswerNote(question.content, answer.content);
    const saved = annotations.find(
      (item) =>
        (item.kind === "note" && item.answerId === answer.id) ||
        // An edit or sync may have replaced the appended text; then it can
        // be appended again.
        (item.answerIds?.includes(answer.id) && item.note.includes(text)),
    );
    return {
      saved: !!saved,
      // Until the saved notes load, a linked note cannot be found yet.
      busy: !annotationsLoaded || annotatingAnswers.has(answer.id),
      onClick: () =>
        saved ? focusAnnotation(saved) : void annotateAnswer(question, answer),
    };
  };
  const showAnswer = (messageId: string) => {
    setRight(true);
    setRightTab("ai");
    requestAnimationFrame(() =>
      chatHost.current
        ?.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
        ?.scrollIntoView({ block: "start" }),
    );
  };
  const updateSearchQuery = (value: string) => {
    searchSerial.current++;
    setQuery(value);
    setResults([]);
    setSearchedQuery("");
    setSearching(false);
  };
  const search = async () => {
    if (!adapter) return;
    const serial = ++searchSerial.current;
    setSearching(true);
    try {
      const found = await adapter.search(query.trim());
      if (serial === searchSerial.current) {
        setResults(found);
        setSearchedQuery(query.trim());
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      if (serial === searchSerial.current) setSearching(false);
    }
  };
  const openSearchResult = (result: SearchResult) => {
    const go = adapter?.focusLocation
      ? adapter.focusLocation(result.location)
      : adapter?.goTo(result.location);
    void go?.catch((error) => toast.error(error.message));
  };
  const addQuoteItem = (quote: ReaderSelection, replaceSameLocation = false) => {
    const location = JSON.stringify(quote.location);
    changeDraft({
      quotes: [
        ...(replaceSameLocation
          ? quotes.filter((item) => JSON.stringify(item.location) !== location)
          : quotes),
        quote,
      ].slice(-6),
    });
    setRight(true);
    setRightTab("ai");
    adapter?.clearSelection();
  };
  const addQuote = () => {
    if (selection) {
      addQuoteItem(selection);
      setSelection(null);
      setLiveQuote(null);
      requestAnimationFrame(() => composeInput.current?.focus());
    }
  };
  const send = async (
    explicitQuestion?: string,
    selected = quotes,
    useSection = false,
    attachments = explicitQuestion === undefined ? images : [],
  ) => {
    if (abort.current || session.getSnapshot().busy || aiModelSaving) return;
    if (!provider) {
      toast.info(t("请先在设置中配置 AI"));
      onSettings();
      return;
    }
    const fromComposer = explicitQuestion === undefined;
    const activeLiveQuote = fromComposer && !useSection ? liveQuote : null;
    const effectiveSelected = activeLiveQuote
      ? mergeLiveReaderQuote(selected, activeLiveQuote)
      : selected;
    setPreparing(true);
    setRight(true);
    setRightTab("ai");
    const controller = new AbortController();
    abort.current = controller;
    const serial = ++sendSerial.current;
    try {
      const captured = await readingContext(adapter, effectiveSelected, useSection, attachments.length > 0);
      const turn = await startChatTurn({
        draft: fromComposer ? draft : { prompt: explicitQuestion },
        provider,
        webSearch: aiConfig?.webSearch,
        reading: { documentId: doc.id, images: attachments, ...captured },
        prepareSession: prepareReaderSession,
        signal: controller.signal,
      });
      if (!turn) return;
      const { id, session: target, done } = turn;
      abort.current = null;
      setPreparing(false);
      if (fromComposer) {
        if (activeLiveQuote) {
          setLiveQuote((current) => (current === activeLiveQuote ? null : current));
        }
        setDrafts((previous) => ({
          ...previous,
          [id]: clearSentText(previous[id] ?? initialDraft, draft),
        }));
      }
      await done;
      const answer = target.getSnapshot().pending;
      if (fromComposer && (answer?.phase === "saved" || answer?.phase === "syncing")) {
        setDrafts((previous) => {
          const value = previous[id];
          if (!value) return previous;
          return { ...previous, [id]: {
            ...value,
            files: value.files?.filter((item) => !files.includes(item)),
            quotes: value.quotes.filter((quote) => !selected.includes(quote)),
            images: value.images.filter((item) => !attachments.includes(item)),
          } };
        });
      }
      return answer?.phase === "saved" ? answer.savedId : undefined;
    } catch (e) {
      if (!controller.signal.aborted && (e as Error).name !== "AbortError") toast.error((e as Error).message);
    } finally {
      if (serial === sendSerial.current && abort.current === controller) {
        setPreparing(false);
        abort.current = null;
      }
    }
  };
  /** The reader's one-click "问 AI": asks about one passage, ignoring the draft. */
  const askAboutText = (quote: ReaderSelection) => {
    setLiveQuote((current) =>
      current && sameReaderQuote(current, quote) ? null : current,
    );
    void send(t("解释一下这段内容。"), [quote]);
  };
  const sendInstruction = async () => {
    const requests = instructionRequests.current;
    if (!canSteer || requests.has(composerKey)) return;
    const sentDraft = { prompt, answerQuote: draft.answerQuote };
    const sentLiveQuote =
      liveQuote && !quotes.some((item) => sameReaderQuote(item, liveQuote))
        ? liveQuote
        : null;
    const instruction = formatInstructionWithQuotes(
      prompt,
      sentLiveQuote?.text,
      draft.answerQuote,
    );
    const sent = await sendChatInstruction(session, instruction, (pending) => {
      if (pending) requests.add(composerKey);
      else requests.delete(composerKey);
      setPendingInstructions(new Set(requests));
    });
    if (!sent) return;
    if (sentLiveQuote) {
      setLiveQuote((current) => (current === sentLiveQuote ? null : current));
    }
    setDrafts((previous) => {
      const value = previous[composerKey];
      if (!value) return previous;
      const next = clearSentInstruction(value, sentDraft);
      return next === value ? previous : { ...previous, [composerKey]: next };
    });
  };
  const regenerate = async () => {
    const current = useReaderStore.getState();
    if (abort.current || session.getSnapshot().busy || current.aiModelSaving)
      return;
    if (!provider) {
      onSettings();
      return;
    }
    try {
      await session.regenerate(provider);
    } catch (error) {
      toast.error((error as Error).message);
    }
  };
  // Requests from the translation pane quote the translation after its source.
  const explainBlock = (
    source: ReaderSelection,
    translation?: ReaderSelection,
  ) =>
    void send(
      t("解释一下这段内容。"),
      translation ? [source, translation] : [source],
    );
  // A figure has one note: its badge's note opens for editing instead. The
  // anchor is the clicked button, readable only during the click.
  const noteFigure = (
    block: PDFBlock | EPUBReadingBlock,
    anchor = takeBlockActionAnchor(),
  ) => {
    if (!anchor) return;
    const existing = annotations.find((a) => figureBlock(a, [block]));
    if (existing) {
      editAnnotationNote(existing, anchor);
      return;
    }
    setHoveredAnnotation(null);
    setNoteKind("note");
    setEditingAnnotation(null);
    setNoteSelection(figureSelection(block));
    setNote("");
    setNoteAnchor(anchor);
    adapter?.clearSelection();
  };
  // Toolbars of noted image blocks offer to delete the note.
  useEffect(() => {
    if (!active) return;
    return setNotedFigure((block) =>
      annotations.some(
        (a) =>
          a.note.trim() &&
          figureBlock(a, [block as PDFBlock | EPUBReadingBlock]),
      ),
    );
  }, [active, annotations]);
  const removeFigureNote = (block: PDFBlock | EPUBReadingBlock) => {
    // The noted match is what showed the button; never a plain highlight.
    const existing = annotations.find(
      (a) => a.note.trim() && figureBlock(a, [block]),
    );
    if (existing) void removeAnnotation(existing.id);
  };
  const blockAction = (
    block: PDFBlock,
    action: PDFBlockAction,
    translation?: ReaderSelection,
  ) => {
    if (action === "copy") {
      if (block.image)
        void copyImage(
          blockImageURL(doc.id, block.id, block.image),
          block.label === "display_formula" || block.label === "inline_formula"
            ? ""
            : (block.caption || block.text).trim(),
        );
      else void copyText(block.text.trim());
      return;
    }
    if (!block.image) {
      if (action === "explain")
        explainBlock(
          {
            text: block.text,
            location: {
              type: "pdf",
              page: block.page,
              quote: block.text,
              rects: [block.bounds],
            },
          },
          translation,
        );
      return;
    }
    if (action === "removeNote") {
      removeFigureNote(block);
      return;
    }
    if (action === "note") {
      noteFigure(block);
      return;
    }
    const image: ImageAttachment = {
      id: block.id,
      page: block.page,
      label: block.label,
      caption: block.caption,
    };
    if (action === "preview") {
      setPreviewImage(image);
      return;
    }
    if (sending) {
      toast.info(t("请等待当前回答完成"));
      return;
    }
    setRight(true);
    setRightTab("ai");
    if (action === "explain") {
      void send(
        t("解释一下这张图和里面的符号在文中的意思。"),
        [],
        false,
        [image],
      );
      return;
    }
    if (images.some((item) => item.id === image.id)) {
      composeInput.current?.focus();
      return;
    }
    if (images.length + files.length >= 4) {
      toast.info(t("每次最多添加 4 个附件。"));
      return;
    }
    changeDraft({ images: [...images, image] });
    requestAnimationFrame(() => composeInput.current?.focus());
  };
  // EPUB paragraphs offer the PDF block actions; image blocks are served as
  // PNG under the same block image path. SVG images get that PNG from the
  // renderer first.
  const epubBlockAction = (
    block: EPUBReadingBlock,
    action: PDFBlockAction,
    translation?: ReaderSelection,
  ) => {
    if (!block.image) {
      if (action === "copy") void copyText(block.text.trim());
      else if (action === "explain")
        explainBlock(
          {
            text: block.text,
            location: { ...block.location, quote: block.text },
          },
          translation,
        );
      return;
    }
    if (action === "removeNote") {
      removeFigureNote(block);
      return;
    }
    // Copy starts here so the clipboard write stays inside the click.
    if (action === "copy") {
      void copyImage(
        blockImageURL(doc.id, block.id),
        block.text.trim(),
        prepareEPUBImage(doc.id, block),
      );
      return;
    }
    // The note editor's anchor is gone once the SVG has been converted.
    const anchor = action === "note" ? takeBlockActionAnchor() : undefined;
    void prepareEPUBImage(doc.id, block).then(
      () => epubImageAction(block, action, anchor),
      () => toast.error(t("无法转换这张矢量图")),
    );
  };
  const epubImageAction = (
    block: EPUBReadingBlock,
    action: PDFBlockAction,
    anchor?: SelectionAnchor,
  ) => {
    if (action === "note") {
      noteFigure(block, anchor);
      return;
    }
    const image: ImageAttachment = {
      id: block.id,
      page: 0,
      label: block.label,
      caption: block.text || undefined,
    };
    if (action === "preview") {
      setPreviewImage(image);
      return;
    }
    if (action !== "explain") return;
    if (sending) {
      toast.info(t("请等待当前回答完成"));
      return;
    }
    setRight(true);
    setRightTab("ai");
    void send(t("解释一下这张图。"), [], false, [image]);
  };

  const pageCount = doc.type === "pdf" ? (adapter?.getPageCount?.() ?? 0) : 0;
  const pageNumberStyle: CSSProperties & { "--page-digits": number } = {
    "--page-digits": Math.min(
      Math.max(String(pageCount).length, pageInput.length),
      6,
    ),
  };
  const pageNavigation = (
    <div className="page-navigation">
      <IconButton
        label={t("上一页")}
        onClick={() =>
          void adapter?.previous().catch((e) => toast.error(e.message))
        }
      >
        <ChevronLeft />
      </IconButton>
      {doc.type === "pdf" ? (
        <form
          className="page-number"
          style={pageNumberStyle}
          onSubmit={(e) => {
            e.preventDefault();
            const page = Number(pageInput);
            if (Number.isInteger(page) && page > 0) move({ type: "pdf", page });
          }}
        >
          <Input
            aria-label={t("跳转 PDF 页码")}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            className="text-center"
          />
          {pageCount > 0 && <span className="page-total">/ {pageCount}</span>}
        </form>
      ) : null}
      <IconButton
        label={t("下一页")}
        onClick={() =>
          void adapter?.next().catch((e) => toast.error(e.message))
        }
      >
        <ChevronRight />
      </IconButton>
    </div>
  );
  const closeState = useRef({ busy: false, draft: false, saving: false });
  closeState.current = {
    busy: chat.busy || sending,
    draft: Object.values(drafts).some((value) => !!value.prompt.trim() || !!value.skill ||
      !!value.answerQuote?.trim() ||
      value.quotes.length > 0 || value.images.length > 0 || !!value.files?.length) ||
      (noteOpen && !!note.trim()),
    saving: noteSaving || annotationSaving.current,
  };
  useEffect(
    () =>
      registerTabCloseGuard(doc.id, () => {
        if (closeState.current.saving)
          return {
            blocked: true,
            message: t("批注正在保存，请保存完成后再关闭。"),
          };
        if (closeState.current.busy || closeState.current.draft)
          return {
            message: t(
              "关闭会丢弃未发送的内容和未保存的批注，已保存的记录不会受影响。",
            ),
          };
        return null;
      }),
    [doc.id],
  );
  useEffect(() => {
    if (active) return;
    adapter?.clearSelection();
    setSelection(null);
    setLiveQuote(null);
    setTranslationSelection(null);
    setLinkPreview(null);
    setAnnotationTarget(null);
    void flushProgress().catch((e) => toast.error(e.message));
  }, [active, adapter]);
  const tabsShown = useReaderStore(documentTabsShown);
  // With document tabs, the active reader's controls live in the tab bar.
  const [tabHosts, setTabHosts] = useState<{
    actions: HTMLElement;
    nav: HTMLElement;
    tab: HTMLElement;
  } | null>(null);
  useLayoutEffect(() => {
    const actions =
      active && tabsShown
        ? document.getElementById("document-tabbar-actions")
        : null;
    const nav = actions && document.getElementById("document-tabbar-nav");
    const tab = actions
      ? document.getElementById(`document-tab-tools-${doc.id}`)
      : null;
    setTabHosts(actions && nav && tab ? { actions, nav, tab } : null);
  }, [active, tabsShown, doc.id]);
  const back = () => {
    void flushProgress()
      .then(onBack)
      .catch((e) => toast.error(e.message));
  };
  const overviewLabel = t("文档概要");
  const actions = (
    <div className="toolbar-actions">
      {referenceVisit > 0 && referenceNavigation?.canBack && (
        <Button
          variant="outline"
          size="sm"
          disabled={referenceBusy}
          title={t("上一处（{{shortcut}}）", {
            shortcut: label(bindings.returnLocation),
          })}
          onClick={() => void moveReference("back")}
        >
          <ArrowLeft className="size-3" />
          {t("上一处")}
        </Button>
      )}
      {referenceVisit > 0 && referenceNavigation?.canForward && (
        <Button
          variant="outline"
          size="sm"
          disabled={referenceBusy}
          title={t("下一处（{{shortcut}}）", {
            shortcut: label(bindings.forwardLocation),
          })}
          onClick={() => void moveReference("forward")}
        >
          {t("下一处")}
          <ArrowRight className="size-3" />
        </Button>
      )}
      <div ref={setReadingToolbar} data-tour="reading-modes" />
      <IconButton
        label={t("添加书签")}
        onClick={() => void annotate("bookmark")}
      >
        <BookmarkPlus />
      </IconButton>
      <Popover>
        <PopoverTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label={t("阅读外观")} />
          }
        >
          <Type />
        </PopoverTrigger>
        <PopoverContent className="w-80">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{t("阅读外观")}</h3>
            <div ref={setSourceAutoCenterToolbar} />
          </div>
          <div className="space-y-4">
            <AppearancePicker theme={theme} setTheme={setTheme} />
            <ReadingTextControls
              theme={theme}
              setTheme={setTheme}
              docType={doc.type}
              readingMode={readingMode}
            />
          </div>
        </PopoverContent>
      </Popover>
      <span className="toolbar-divider" />
      <IconButton
        label={t("Agent 与批注")}
        active={right}
        expanded={right}
        onClick={() => setRight(!right)}
      >
        <Sparkles />
      </IconButton>
      <IconButton label={t("设置")} onClick={onSettings}>
        <Settings2 />
      </IconButton>
    </div>
  );
  const assistantStyle = {
    "--assistant-font-scale": assistantSize,
    ...(assistantFamily !== "sans-serif" && {
      "--assistant-font-family": translationFont(assistantFamily),
    }),
    ...(theme.assistantFontWeight === "bold" && {
      "--assistant-font-weight": 600,
    }),
  } as CSSProperties;
  const conversation = (
    <>
      <SessionPicker
        documentId={doc.id}
        sessions={sessions}
        current={currentSession}
        provider={provider}
        running={sending}
        showAll={showAll}
        onShowAllChange={setShowAll}
        onChange={selectSession}
        onRefresh={refreshSessions}
      >
        {currentSession && (
          <Popover open={contextOpen && chatVisible} onOpenChange={setContextOpen}>
            <PopoverTrigger render={<Button variant="ghost" size="icon-xs" title={t("上下文")} aria-label={t("上下文")} />}>
              <PanelRight />
            </PopoverTrigger>
            <PopoverContent align="end" className="max-h-[min(26rem,var(--available-height))] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto">
              <ChatContext
                compact
                sessionId={currentSession.id}
                chat={chat}
                artifacts={artifacts.data?.filter((item) => item.sessionId === currentSession.id)}
                artifactError={artifacts.error}
                retryArtifacts={artifacts.refresh}
                runs={sessionRuns.data}
                runsError={sessionRuns.error}
                retryRuns={sessionRuns.refresh}
                onOpenArtifact={(artifactId) => openWorkbench({ sessionId: currentSession.id, artifactId })}
                onOpenRun={(automationRun) => openWorkbench({ sessionId: currentSession.id, automationRun })}
              />
            </PopoverContent>
          </Popover>
        )}
        {currentSession && (
          <Button variant="ghost" size="icon-xs" title={t("在工作台打开")} aria-label={t("在工作台打开")}
            onClick={() => openWorkbench({ sessionId: currentSession.id })}>
            <SquareArrowOutUpRight />
          </Button>
        )}
      </SessionPicker>
      {sessionError && (
        <div className="px-3 py-2 text-sm text-destructive" role="alert">
          {sessionError}
          <StatusAction
            label={t("重试")}
            onClick={() =>
              void refreshSessions().catch((error) =>
                toast.error(error.message),
              )
            }
          />
        </div>
      )}
      <ChatView
        key={currentSession?.id ?? doc.id}
        session={session}
        chat={chat}
        busy={sending}
        reader={{ documentId: doc.id, adapter, toc, onNavigate: visitReference }}
        artifacts={artifacts}
        sessionRuns={sessionRuns}
        onOpenArtifact={(artifactId) => currentSession && openWorkbench({ sessionId: currentSession.id, artifactId })}
        onOpenRun={(automationRun) => currentSession && openWorkbench({ sessionId: currentSession.id, automationRun })}
        onRegenerate={() => void regenerate()}
        regenerateDisabled={aiModelSaving || sending || scheduledRun}
        answerAnnotation={answerAnnotation}
        onSelectAnswer={(answerQuote, focus) => {
          const next = answerQuote ?? undefined;
          setDrafts((previous) => {
            const current = previous[composerKey];
            if ((current?.answerQuote ?? undefined) === next) return previous;
            return {
              ...previous,
              [composerKey]: {
                ...(current ?? initialDraft),
                answerQuote: next,
              },
            };
          });
          if (focus) requestAnimationFrame(() => composeInput.current?.focus());
        }}
        empty={
          <div className="chat-empty">
            <Button
              variant="outline"
              className="suggestion"
              disabled={!adapter}
              onClick={() =>
                void send(
                  doc.type === "epub"
                    ? t("总结一下这一章讲了什么。")
                    : t("总结一下这一页讲了什么。"),
                  [],
                  true,
                )
              }
            >
              <BookOpen />
              {doc.type === "epub" ? t("总结当前章节") : t("总结当前页面")}
              <ArrowLeft className="ml-auto rotate-180" />
            </Button>
            <Button
              variant="outline"
              className="suggestion"
              disabled={!adapter}
              onClick={() =>
                void send(t("这一段有哪些关键概念？帮我解释一下。"), [], true)
              }
            >
              <MessageSquare />
              {t("解释核心概念")}
              <ArrowLeft className="ml-auto rotate-180" />
            </Button>
            <CustomPrompts
              disabled={!adapter || sending || aiModelSaving}
              onSend={(prompt) => void send(prompt, [], true)}
            />
          </div>
        }
      />
      <ChatComposer
        documents={availableDocuments}
        draft={draft}
        onChange={changeDraft}
        session={currentSession}
        canSend={!!sessionCatalog && (!selectedId || !!currentSession) && !instructionPending && !aiModelSaving && !!provider && !!adapter}
        busy={sending}
        onSend={() => void send()}
        onSendInstruction={canSteer ? () => void sendInstruction() : undefined}
        onCancel={() => {
          abort.current?.abort();
          session.cancel();
        }}
        onSettings={onSettings}
        onPrepare={prepareReaderSession}
        onRefresh={refreshSessions}
        onNew={() => void newChatSession()}
        onExit={() => setRight(false)}
        reader={{
          documentId: doc.id,
          inputRef: composeInput,
          figureCount: images.length,
          selections: (
            <>
              {!!quotes.length && (
                <div className="quote-chips">
                  {quotes.map((quote, index) => (
                    <div key={index}>
                      <Quote size={12} />
                      <span>{quote.text}</span>
                      <Button size="icon-xs" variant="ghost" aria-label={t("移除引用")}
                        onClick={() => changeDraft({ quotes: quotes.filter((item) => item !== quote) })}>
                        <X />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              {liveQuote &&
                !quotes.some((item) => sameReaderQuote(item, liveQuote)) && (
                  <div className="quote-chips">
                    <div className="live-quote-chip" data-live-quote="reader">
                      <Quote size={13} aria-hidden="true" />
                      <em className="quote-chip-label">{t("当前选区")}</em>
                      <span className="live-quote-text" title={liveQuote.text}>
                        {liveQuote.text}
                      </span>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="size-5 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                        aria-label={t("移除当前选区")}
                        onClick={() => setLiveQuote(null)}
                      >
                        <X />
                      </Button>
                    </div>
                  </div>
                )}
              {!!images.length && (
                <ChatFigures documentId={doc.id} items={images} onPreview={setPreviewImage}
                  onRemove={(id) => changeDraft({ images: images.filter((item) => item.id !== id) })} />
              )}
            </>
          ),
        }}
      />
    </>
  );
  const sidebarsOpen = useMemo(() => ({ left, right }), [left, right]);
  const handleReadingReady = useCallback(
    (engine: ReaderAdapter, items: TOCItem[]) => {
      setAdapter(engine);
      setTOC(items);
    },
    [],
  );
  const readingEvents = useStableHandlers({
    zoom: onZoom,
    location: saveLocation,
    selection: selectText,
    annotation: selectAnnotation,
    annotationHover: (target: ReaderAnnotationTarget | null) =>
      setHoveredAnnotation((current) =>
        current && target && current.ids.join(",") === target.ids.join(",")
          ? current
          : target,
      ),
    linkPreview: setLinkPreview,
    internalLink: (origin: DocumentLocation) => {
      if (!navigationRef.current || navigationRef.current.busy) return;
      navigationRef.current.remember(origin);
      showReferenceButtons();
    },
    blockAction,
    epubBlockAction,
  });
  return (
    <div className="workspace">
      {tabsShown ? (
        <>
          {/* Background readers keep their controls mounted but out of layout,
              so the reading views keep a toolbar host. */}
          {tabHosts ? (
            createPortal(actions, tabHosts.actions)
          ) : (
            <div hidden>{actions}</div>
          )}
          {tabHosts &&
            createPortal(
              <Button
                className="document-tab-tool"
                variant="ghost"
                size="icon-xs"
                aria-label={overviewLabel}
                title={overviewLabel}
                onClick={() => setOverviewOpen(true)}
              >
                <BookOpen className="size-3" />
              </Button>,
              tabHosts.tab,
            )}
          {tabHosts &&
            createPortal(
              <IconButton
                label={t("目录与搜索")}
                active={left}
                expanded={left}
                onClick={() => setLeft(!left)}
              >
                <PanelLeft />
              </IconButton>,
              tabHosts.nav,
            )}
        </>
      ) : (
        <header className="neoread-toolbar">
          <div className="neoread-title-group">
            <IconButton label={t("返回书库")} onClick={back}>
              <ArrowLeft />
            </IconButton>
            <IconButton
              label={t("目录与搜索")}
              active={left}
              expanded={left}
              onClick={() => setLeft(!left)}
            >
              <PanelLeft />
            </IconButton>
            <IconButton
              label={overviewLabel}
              onClick={() => setOverviewOpen(true)}
            >
              <BookOpen />
            </IconButton>
            <span className="toolbar-divider" />
            <span className="neoread-title" title={doc.title}>
              {doc.title}
            </span>
            <Badge variant="secondary">{doc.type.toUpperCase()}</Badge>
          </div>
          {actions}
        </header>
      )}
      <ResizablePanelGroup
        orientation="horizontal"
        className="neoread-panels"
        // react-resizable-panels clips the group, cutting the tray shadows.
        style={{ overflow: "visible" }}
        elementRef={panelGroup}
        defaultLayout={initialLayout.current}
        onLayoutChanged={(sizes, { isUserInteraction }) => {
          if (isUserInteraction) {
            updateReaderLayout({
              navigationOpen: sizes.navigation > 0,
              assistantOpen: sizes.assistant > 0,
              ...(sizes.navigation > 0
                ? { navigationWidth: sizes.navigation }
                : {}),
              ...(sizes.assistant > 0
                ? { assistantWidth: sizes.assistant }
                : {}),
            });
          }
        }}
        onPointerDownCapture={(event) => {
          if (
            (event.target as Element).closest('[data-slot="resizable-handle"]')
          ) {
            adapter?.cancelBlockFocus?.();
            panelGroup.current?.removeAttribute("data-toggling");
          }
        }}
      >
        <ResizablePanel
          id="navigation"
          panelRef={leftPanel}
          collapsible
          collapsedSize={0}
          style={{ overflow: "hidden" }}
          defaultSize="15%"
          minSize="180px"
          maxSize="30%"
        >
          <aside className="neoread-sidebar" data-open={left} inert={!left}>
            <Tabs
              value={leftTab}
              onValueChange={(value) => setLeftTab(String(value))}
              className="h-full gap-0"
            >
              <TabsList className="panel-tabs">
                <TabsTrigger value="toc">
                  <ListTree className="size-3.5" />
                  {t("目录")}
                </TabsTrigger>
                <TabsTrigger value="search">
                  <Search className="size-3.5" />
                  {t("搜索")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="toc" className="min-h-0 flex-1">
                <NavigationTree
                  key={doc.id}
                  documentId={doc.id}
                  type={doc.type}
                  outline={toc}
                  blocks={blocks}
                  annotations={annotations}
                  deleting={deleting}
                  onDeleteBookmark={removeAnnotation}
                  location={location}
                  go={move}
                  visible={active && left && leftTab === "toc"}
                />
              </TabsContent>
              <TabsContent
                value="search"
                className="sidebar-search-panel relative flex min-h-0 flex-1 flex-col gap-3 p-3"
              >
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!searching) void search();
                  }}
                  className="shrink-0"
                >
                  <SearchInput
                    icon
                    aria-label={t("搜索文档")}
                    ref={searchInput}
                    placeholder={t("搜索文档内容")}
                    value={query}
                    onChange={(e) => updateSearchQuery(e.target.value)}
                    onClear={() => updateSearchQuery("")}
                  />
                </form>
                <ScrollArea
                  className="min-h-0 flex-1"
                  viewportRef={searchScroller}
                >
                  <div className="sidebar-search-results pb-12">
                    {results.map((result) => (
                      <Button
                        key={result.id}
                        variant="ghost"
                        className="search-result"
                        onClick={() => openSearchResult(result)}
                      >
                        <small>
                          {locationText(result.location)}
                          {result.side === "translation"
                            ? ` · ${t("译文")}`
                            : result.side === "source"
                              ? ` · ${t("原文")}`
                              : ""}
                        </small>
                        <span>
                          <SearchResultText
                            text={result.excerpt}
                            query={searchedQuery}
                          />
                        </span>
                      </Button>
                    ))}
                  </div>
                </ScrollArea>
                <p
                  role="status"
                  className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border bg-popover px-3 py-1 text-xs whitespace-nowrap text-muted-foreground shadow-sm"
                >
                  {searching
                    ? t("正在搜索…")
                    : t("{{count}} 个结果", { count: results.length })}
                </p>
              </TabsContent>
            </Tabs>
          </aside>
        </ResizablePanel>
        <ResizableHandle
          disabled={!left}
          className={left ? "" : "sidebar-handle-closed"}
        />
        <ResizablePanel id="reading" minSize="30%">
          <div
            className="reading-pane"
            // Figure note badges share the note cards' opacity.
            style={
              {
                "--annotation-card-opacity": theme.annotationCardOpacity ?? 0.8,
              } as CSSProperties
            }
            ref={readingPane}
            onContextMenu={(event) => {
              // Readers may rebuild the text (sides, parts), so keep their own.
              const text = selection?.text.replace(/\s+/g, "");
              if (!contextToolbar || !text) return;
              event.preventDefault();
              setContextAnchor({
                text,
                anchor: {
                  x: event.clientX,
                  top: event.clientY,
                  bottom: event.clientY,
                },
              });
            }}
          >
            {(() => {
              const ReadingView =
                doc.type === "pdf" ? PDFReadingView : EPUBReadingView;
              return (
                <ReadingView
                  active={active}
                  readingMode={readingMode}
                  nativeLanguage={nativeLanguage}
                  onReadingModeChange={setReadingMode}
                  sidebarsOpen={sidebarsOpen}
                  document={doc}
                  theme={theme}
                  annotations={annotations}
                  blocks={blocks}
                  processing={processing}
                  toolbarHost={readingToolbar}
                  autoCenterHost={sourceAutoCenterToolbar}
                  pageNavigation={pageNavigation}
                  searchResults={results}
                  searchQuery={searchedQuery}
                  onReady={handleReadingReady}
                  events={readingEvents}
                />
              );
            })()}
            {adapter && annotationToolbarShown && (
              <AnnotationToolDock
                pane={readingPane}
                position={annotationToolbarPosition(
                  theme.annotationToolbarPosition,
                )}
                tool={annotationTool}
                canDraw={canDraw}
                width={inkWidth}
                onWidth={setInkWidth}
                onUndo={undoAnnotation}
                color={markColor}
                onTool={(tool) => {
                  if (tool === "ink") {
                    setSelection(null);
                    setAnnotationTarget(null);
                  }
                  setAnnotationTool(tool);
                }}
                onColor={chooseColor}
              />
            )}
            {!selection && annotationTarget && selectedAnnotation && (
              <AnnotationToolbar
                annotation={selectedAnnotation}
                anchor={annotationTarget.anchor}
                pane={readingPane}
                deleting={deleting.has(selectedAnnotation.id)}
                onDelete={(id) => void removeAnnotation(id)}
                onNote={(annotation) =>
                  editAnnotationNote(annotation, annotationTarget.anchor)
                }
                onAskAI={askAnnotationAI}
                onQuote={quoteAnnotation}
                onAnswer={(annotation) => void answerQuestion(annotation)}
                onColor={(annotation, color) => void recolor(annotation, color)}
              />
            )}

            {toolbarAnchor && selection && selectionToolCount > 0 && (
              <SelectionToolbar anchor={toolbarAnchor} pane={readingPane}>
                {selectionToolsShown.has("highlight") && (
                  <ColorSwatches
                    action={t("高亮")}
                    onPick={(color) => {
                      chooseColor(color);
                      void annotate("highlight", "", color);
                    }}
                  />
                )}
                {selectionToolsShown.has("underline") && (
                  <IconButton
                    label={t("下划线")}
                    onClick={() => void annotate("underline")}
                  >
                    <Underline />
                  </IconButton>
                )}
                {selectionToolsShown.has("note") && (
                  <IconButton
                    label={t("添加批注")}
                    onClick={() => {
                      setNoteKind("note");
                      setEditingAnnotation(null);
                      setNoteSelection(selection);
                      setNote("");
                      setNoteAnchor(toolbarAnchor);
                      adapter?.clearSelection();
                    }}
                  >
                    <StickyNote />
                  </IconButton>
                )}
                {selectionToolsShown.has("question") && (
                  <IconButton
                    label={t("提问")}
                    onClick={() => {
                      setNoteKind("question");
                      setEditingAnnotation(null);
                      setNoteSelection(selection);
                      setNote("");
                      setNoteAnchor(toolbarAnchor);
                      adapter?.clearSelection();
                    }}
                  >
                    <CircleHelp />
                  </IconButton>
                )}
                {selectionToolsShown.has("askAI") && (
                  <IconButton
                    label={t("问 AI")}
                    onClick={() => askAboutText(selection)}
                  >
                    <Sparkles />
                  </IconButton>
                )}
                {selectionToolsShown.has("quote") && (
                  <IconButton label={t("加入对话")} onClick={addQuote}>
                    <Quote />
                  </IconButton>
                )}
                {selectionToolsShown.has("citeNote") && (
                  <IconButton
                    label={t("引用到笔记")}
                    onClick={() => void citeToNote()}
                  >
                    <TextQuote />
                  </IconButton>
                )}
                {selectionTranslateShown && (
                  <IconButton
                    label={t("划词翻译")}
                    onClick={() => {
                      setTranslationSelection(selection);
                      setSelection(null);
                      adapter?.clearSelection();
                    }}
                  >
                    <Languages />
                  </IconButton>
                )}
              </SelectionToolbar>
            )}
          </div>
        </ResizablePanel>
        <ResizableHandle
          disabled={!right}
          className={right ? "" : "sidebar-handle-closed"}
        />
        <ResizablePanel
          id="assistant"
          panelRef={rightPanel}
          collapsible
          collapsedSize={0}
          style={{ overflow: "hidden" }}
          defaultSize="25%"
          minSize="250px"
          maxSize="45%"
        >
          <aside
            className="assistant-sidebar"
            data-tour="assistant"
            data-open={right}
            inert={!right}
          >
            <Tabs
              value={rightTab}
              onValueChange={(value) => setRightTab(String(value))}
              className="h-full gap-0"
            >
              <TabsList className="panel-tabs">
                <TabsTrigger value="ai">
                  <Sparkles className="size-3.5" />
                  Agent
                </TabsTrigger>
                <TabsTrigger value="notes">
                  <StickyNote className="size-3.5" />
                  {t("批注")}
                  <small>{listedAnnotations.length || ""}</small>
                </TabsTrigger>
                <TabsTrigger value="paper-note">
                  <BookOpen className="size-3.5" />
                  {t("笔记")}
                </TabsTrigger>
              </TabsList>
              <TabsContent
                value="ai"
                keepMounted
                className="ai-panel"
                ref={chatHost}
                {...fileInput.drop}
                style={assistantStyle}
              >
                {conversation}
              </TabsContent>
              <TabsContent value="notes" className="notes-panel">
                <NotesPanel
                  document={doc}
                  annotations={listedAnnotations}
                  messages={chat.messages}
                  deleting={deleting}
                  answering={answering}
                  onGo={focusAnnotation}
                  onDelete={(id) => void removeAnnotation(id)}
                  onSave={saveAnnotationText}
                  onAnswer={(a) => void answerQuestion(a)}
                  onResolve={(a, resolved) => void resolveQuestion(a, resolved)}
                  onShowAnswer={showAnswer}
                  onExport={() => setExportingNotes(true)}
                  figures={notedFigures}
                  outline={toc}
                />
              </TabsContent>
              <TabsContent
                value="paper-note"
                keepMounted
                className="paper-note-panel"
              >
                <PaperNote
                  key={doc.id}
                  document={doc}
                  annotations={annotations}
                  annotationsLoaded={annotationsLoaded}
                  outline={toc}
                  active={active && rightTab === "paper-note"}
                />
              </TabsContent>
            </Tabs>
          </aside>
        </ResizablePanel>
      </ResizablePanelGroup>

      <SelectionTranslation
        key={`selection-${doc.id}`}
        selection={
          active && !sourceReflow && !nativeLanguage
            ? translationSelection
            : null
        }
        onClose={() => setTranslationSelection(null)}
      />
      <AnnotationHoverCard
        target={active && !selection && !noteOpen ? hoveredAnnotation : null}
        opened={active && !selection && !noteOpen ? annotationTarget : null}
        annotations={annotations}
        editor={
          active && noteAnchor
            ? {
                anchor: noteAnchor,
                documentId: doc.id,
                kind: noteKind,
                annotationId: editingAnnotation?.id,
                editing: !!editingAnnotation,
                initial: editingAnnotation?.note ?? "",
                value: note,
                saving: noteSaving,
                canAnswer: !!provider,
                onChange: setNote,
                onSave: () => void annotate(noteKind, note),
                onSaveAndAnswer: () =>
                  void annotate("question", note).then((saved) => {
                    if (saved) void answerQuestion(saved);
                  }),
                onClose: () => {
                  setNoteAnchor(null);
                  setNoteSelection(null);
                  setEditingAnnotation(null);
                },
              }
            : null
        }
        onEdit={editAnnotationNote}
        onDelete={(annotation) => void removeAnnotation(annotation.id)}
        alwaysShow={active && theme.alwaysShowAnnotationCards !== false}
        opacity={theme.annotationCardOpacity ?? 0.8}
        layouts={theme.annotationCardLayouts}
        onCard={(id, card) => void saveAnnotationCard(id, card)}
      />
      <LinkPreviewPanel
        key={`link-preview-${doc.id}`}
        preview={active ? linkPreview : null}
        onDismiss={() => setLinkPreview(null)}
        onNavigate={(location) =>
          void visitReference(location, "").catch((error) =>
            toast.error(String(error)),
          )
        }
        renderKey={`${theme.mode}:${theme.pdfDarkContrast}`}
      />
      {active && previewImage && (
        <ImagePreview
          key={previewImage.id}
          title={imageLabel(previewImage)}
          alt={previewImage.caption || imageLabel(previewImage)}
          src={blockImageURL(doc.id, previewImage.id)}
          render={renderPreviewImage}
          onClose={() => setPreviewImage(undefined)}
        />
      )}
      {active && exportingNotes && (
        <ExportDocumentDialog
          key={`export-${doc.id}`}
          documents={[doc]}
          annotations={annotations}
          link={(a) => neoreadLink({ id: doc.id, annotation: a.id })}
          onClose={() => setExportingNotes(false)}
        />
      )}
      <DocumentOverviewDialog
        key={`overview-${doc.id}`}
        document={active && overviewOpen ? doc : null}
        onClose={() => setOverviewOpen(false)}
        onNavigate={async (location) => {
          await adapter?.goTo(location);
        }}
      />
    </div>
  );
}
