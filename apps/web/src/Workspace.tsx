import { CustomPrompts } from "./chat/CustomPrompts";
import { useAnnotationUpdates } from "./useAnnotationUpdates";
import { prepareEPUBImage } from "./readers/epub-image-raster";
import { webSearchEnabled } from "./chat/web-search";
import { NavigationTree } from "./NavigationTree";
import { isOutlineBookmark } from "./navigation-model";
import { loadNavigation, useDocumentNavigation } from "./navigation-state";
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
import {
  useCallback,
  useEffect,
  startTransition,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  Languages,
  ArrowLeft,
  BookOpen,
  FolderOpen,
  PanelLeft,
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
  Send,
  Square,
  Quote,
  Type,
  Sun,
  Moon,
  CircleHelp,
} from "lucide-react";
import { api, blockImageURL } from "@neoread/api";
import {
  locationLabel,
  type DocumentChatSession,
  type Message,
  type Annotation,
  type Document as ReaderDocument,
  type DocumentLocation,
  type ReaderAdapter,
  type ReaderSelection,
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
  neoreadLink,
} from "@neoread/core";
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
import { ModelSelector } from "./ModelSelector";
import { LiveSourceReferences, SourceReferences } from "./SourceReferences";
import { ChatSession } from "./chat/chat-session";
import { getChatSession } from "./chat/session-registry";
import { SessionPicker } from "./chat/SessionPicker";
import { ChatCommandInput } from "./chat/ChatCommandInput";
import { useMentionPicker } from "./chat/MentionPicker";
import { launchLibraryAgent } from "./chat/useLibraryChat";
import {
  appendAnswerToPaperNote,
  downloadAnswerMarkdown,
  formatAnswerWithNeoReadLinks,
} from "./chat/answer-export";
import {
  contextWindowSummary,
  formatCompactTokens,
} from "./chat/context-meter";
import { createDocumentChatSession } from "./chat/create-session";
import { AssistantPanel } from "./chat/AssistantPanel";
import { ImagePreview, imageLabel } from "./ImagePreview";
import { setNotedFigure, takeBlockActionAnchor } from "./BlockActions";
import {
  figureBlock,
  figureImages,
  figureSelection,
} from "./readers/figure-notes";
import { readingContext } from "./chat/reading-context";
import { referenceLabel } from "./references";
import { ReferenceNavigation } from "./reference-navigation";
import { SelectionToolbar } from "./SelectionToolbar";
import { AnnotationToolbar, annotationLabels } from "./AnnotationToolbar";
import { useAnnotationUndo } from "./useAnnotationUndo";
import { useAnnotationDeletion } from "./useAnnotationDeletion";
import {
  activeAnnotation,
  annotationRequests,
  applySavedAnnotation,
  saveAnnotationParts,
  highlightPalette,
} from "./annotations";
import { ColorSwatches } from "./ColorSwatches";
import { useSelectionClipboard } from "./useSelectionClipboard";
import { copyImage, copyText } from "./chat/clipboard";
import { NotesPanel } from "./NotesPanel";
import { PaperNote } from "./PaperNote";
import { ExportDocumentDialog } from "./ExportDocumentDialog";
import { EPUBReadingView } from "./translation/EPUBReadingView";
import { PDFReadingView } from "./translation/PDFReadingView";
import { clampReadingMode, type ReadingMode } from "./translation/reading-mode";
import { useDocumentLanguage } from "./translation/useDocumentLanguage";
import {
  documentTabsShown,
  useReaderStore,
  updateLibraryPreferences,
} from "./store";
import { scheduleProgress, flushProgress } from "./progress";
import { pdfModeLocation, savePDFProgress } from "./pdf-progress";
import { ReadingTextControls } from "./ReadingTextControls";
import { translationFont } from "./appearance";
import { AppearancePicker } from "./AppearancePicker";
import { SearchInput } from "./SearchInput";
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
  const {
    aiConfig,
    setAIConfig,
    aiModelSaving,
    documents: libraryDocuments,
    libraryPreferences,
  } = useReaderStore();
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
  const [returnLocation, setReturnLocation] = useState<DocumentLocation>();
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
      setReturnLocation(referenceNavigation.origin);
    } finally {
      setReferenceBusy(false);
    }
  };
  const returnFromReference = async () => {
    if (!referenceNavigation) return;
    setReferenceBusy(true);
    try {
      await referenceNavigation.back();
      setReturnLocation(referenceNavigation.origin);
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
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const navigation = useDocumentNavigation(doc.id);
  useEffect(() => loadNavigation(doc.id), [doc.id]);
  // A bookmark turned into an outline entry is listed in the outline only.
  const listedAnnotations = useMemo(
    () => annotations.filter((a) => !isOutlineBookmark(a, navigation.state)),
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
  const [exportingNotes, setExportingNotes] = useState(false);
  const [editingAnnotation, setEditingAnnotation] = useState<Annotation | null>(
    null,
  );
  const [noteSelection, setNoteSelection] = useState<ReaderSelection | null>(
    null,
  );
  const readingPane = useRef<HTMLDivElement>(null);
  const [sessionCatalog, setSessionCatalog] = useState<{
    documentId: string;
    items: DocumentChatSession[];
  }>({ documentId: doc.id, items: [] });
  const [selectedSession, setSelectedSession] = useState<{
    documentId: string;
    id: string;
  }>({ documentId: doc.id, id: "" });
  const [sessionError, setSessionError] = useState("");
  const currentDocument = useRef(doc.id);
  currentDocument.current = doc.id;
  const sessions =
    sessionCatalog.documentId === doc.id ? sessionCatalog.items : [];
  let preferred =
    selectedSession.documentId === doc.id ? selectedSession.id : "";
  if (!preferred) {
    try {
      preferred = localStorage.getItem(`neoread.chat-session.${doc.id}`) || "";
    } catch {}
  }
  const currentSession =
    sessions.find((s) => s.id === preferred) ?? sessions[0];
  const workMode = currentSession?.mode === "work";
  const [workContext, setWorkContext] = useState<HTMLDivElement | null>(null);
  const provider = aiConfig?.primary ?? "";
  const webSearch = webSearchEnabled(provider, aiConfig?.webSearch);
  const sessionListSerial = useRef(0);
  const refreshSessions = useCallback(async () => {
    const serial = ++sessionListSerial.current;
    const items = await api.chatSessions(doc.id, AbortSignal.timeout(15_000));
    if (
      currentDocument.current === doc.id &&
      serial === sessionListSerial.current
    ) {
      setSessionCatalog({ documentId: doc.id, items });
      setSessionError("");
    }
  }, [doc.id]);
  const selectSession = useCallback(
    (id: string) => {
      setSelectedSession({ documentId: doc.id, id });
      try {
        localStorage.setItem(`neoread.chat-session.${doc.id}`, id);
      } catch {}
    },
    [doc.id],
  );
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        await refreshSessions();
      } catch (error) {
        if (alive) setSessionError((error as Error).message);
      } finally {
        if (alive) timer = setTimeout(poll, 3000);
      }
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [refreshSessions]);
  const [prompt, setPrompt] = useState("");
  const [skill, setSkill] = useState<string>();
  const [mentions, setMentions] = useState<
    import("@neoread/core").ChatMention[]
  >([]);
  const [quotes, setQuotes] = useState<ReaderSelection[]>([]);
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [previewImage, setPreviewImage] = useState<ImageAttachment>();
  const renderPreviewImage = useMemo(
    () =>
      previewImage && renderBlockImage
        ? (signal: AbortSignal) => renderBlockImage(previewImage.id, signal)
        : undefined,
    [previewImage, renderBlockImage],
  );
  const composeInput = useRef<HTMLTextAreaElement>(null);
  const mentionProps = useMentionPicker({
    inputRef: composeInput,
    value: prompt,
    onChange: setPrompt,
    mentions,
    onMentionsChange: setMentions,
    documents: libraryDocuments,
    preferences: libraryPreferences.papers,
  });
  const hasCrossPaperMention = mentions.some(
    (item) => item.kind !== "document" || item.id !== doc.id,
  );
  const composerDrafts = useRef(
    new Map<
      string,
      {
        prompt: string;
        quotes: ReaderSelection[];
        images: ImageAttachment[];
        skill?: string;
        mentions: import("@neoread/core").ChatMention[];
      }
    >(),
  );
  const composerValue = useRef({ prompt, quotes, images, skill, mentions });
  composerValue.current = { prompt, quotes, images, skill, mentions };
  const composerKey = `${doc.id}:${currentSession?.id ?? ""}`;
  useEffect(() => {
    const saved = composerDrafts.current.get(composerKey);
    setPrompt(saved?.prompt ?? "");
    setQuotes(saved?.quotes ?? []);
    setImages(saved?.images ?? []);
    setSkill(saved?.skill);
    setMentions(saved?.mentions ?? []);
    return () => {
      composerDrafts.current.set(composerKey, composerValue.current);
    };
  }, [composerKey]);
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
  const emptySession = useMemo(() => new ChatSession(doc.id), [doc.id]);
  const session = currentSession
    ? getChatSession(doc.id, currentSession.id)
    : emptySession;
  const chat = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const contextMeter = useMemo(
    () => contextWindowSummary(chat.messages),
    [chat.messages],
  );
  const compactCurrentSession = async () => {
    if (!currentSession || sending || chat.busy) return;
    try {
      const res = await api.compactChatSession(doc.id, currentSession.id);
      toast.success(
        `已压缩上下文：${formatCompactTokens(res.beforeTokens)} → ${formatCompactTokens(res.afterTokens)} tokens`,
      );
    } catch (error) {
      toast.error((error as Error).message);
    }
  };
  const forkFromMessage = async (message: Message, excludeMessage = false) => {
    if (!currentSession || sending || chat.busy) return undefined;
    const forked = await api.forkChatSession(doc.id, currentSession.id, {
      upToMessageId: message.id,
      excludeMessage,
    });
    await refreshSessions();
    if (currentDocument.current === doc.id) selectSession(forked.id);
    return forked;
  };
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
  useEffect(() => {
    if (
      !currentSession ||
      currentSession.latestRun?.status !== "running" ||
      chat.busy
    )
      return;
    const timer = setTimeout(() => void session.load(), 3000);
    return () => clearTimeout(timer);
  }, [
    currentSession?.latestRun?.id,
    currentSession?.latestRun?.status,
    chat.busy,
    session,
  ]);
  const sendSerial = useRef(0);
  const [preparing, setSending] = useState(false);
  const sending = preparing || chat.busy;
  const [steering, setSteering] = useState(false);
  const activeComposer = useRef(composerKey);
  activeComposer.current = composerKey;
  const steer = async () => {
    if (steering || !chat.busy || !session.canSteer || !prompt.trim()) return;
    setSteering(true);
    try {
      await session.steer(prompt.trim());
      if (activeComposer.current === composerKey)
        setPrompt((value) => (value === prompt ? "" : value));
      toast.success("纠偏指令已接收");
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSteering(false);
    }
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
    () => {
      if (returnLocation && !referenceBusy) void returnFromReference();
    },
    active && !!returnLocation,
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
    session.activate();
    abort.current = null;
    if (currentSession) void session.load();
    setSending(false);
    return () => {
      sendSerial.current++;
      abort.current?.abort();
      // A viewer switch must not abort its independently owned run.
      void flushProgress().catch((e) => toast.error(e.message));
    };
  }, [doc.id, session]);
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
    // The active reader consumes its deep link or citation once it is ready.
    if (!active || linkTarget?.id !== doc.id) return;
    if (linkTarget.chatSessionId) {
      if (useReaderStore.getState().linkTarget !== linkTarget) return;
      useReaderStore.getState().setLinkTarget(null);
      selectSession(linkTarget.chatSessionId);
      setRight(true);
      setRightTab("ai");
      return;
    }
    if (!adapter) return;
    if (linkTarget.annotation && !annotationsLoaded) return;
    if (useReaderStore.getState().linkTarget !== linkTarget) return;
    useReaderStore.getState().setLinkTarget(null);
    if (linkTarget.reference) {
      const { location, text, pageImage } = linkTarget.reference;
      // Image evidence covers the entire PDF page.
      const highlight =
        pageImage && location.type === "pdf"
          ? { ...location, rects: [{ x: 0, y: 0, width: 1, height: 1 }] }
          : location;
      void adapter
        .goTo(location)
        .then(() => adapter.flashReference?.(highlight, text))
        .catch((e) => toast.error(e.message));
    } else if (linkTarget.annotation) {
      const target = annotations.find((a) => a.id === linkTarget.annotation);
      if (target) {
        focusAnnotation(target);
        setRight(true);
        setRightTab("notes");
      } else toast.info("这条批注已不存在，已打开文档");
    } else if (linkTarget.location?.type === doc.type) {
      const position = linkTarget.location;
      void (
        adapter.focusLocation
          ? adapter.focusLocation(position)
          : adapter.goTo(position)
      ).catch(() => toast.info("已打开文档，但没找到对应的原文位置"));
    } else if (linkTarget.page && doc.type === "pdf")
      void adapter
        .goTo({ type: "pdf", page: linkTarget.page })
        .catch((e) => toast.error(e.message));
  }, [
    active,
    linkTarget,
    selectSession,
    adapter,
    annotationsLoaded,
    annotations,
    doc.id,
    doc.type,
  ]);
  const saveLocation = (next: DocumentLocation, percent: number) => {
    if (!active) return;
    setTranslationSelection(null);
    // The outline, tabs and panels follow the reader; keep their re-render
    // interruptible so it never delays the reader's own paint.
    startTransition(() => setLocation(next));
    if (navigationRef.current?.settle()) setReturnLocation(undefined);
    if (next.type === "pdf") setPageInput(String(next.page));
    if (next.type === "pdf") pdfProgress.current = savePDFProgress(next);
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
    kind: Annotation["kind"],
    noteText = "",
    color = markColor,
  ) => {
    const written = kind === "note" || kind === "question";
    const source = written ? noteSelection : selection;
    const target =
      kind === "bookmark"
        ? (adapter?.getLocation() ?? location)
        : source?.location;
    if (!target || annotationSaving.current) return;
    annotationSaving.current = true;
    setNoteSaving(written);
    let savedCount = 0;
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
                if (written) setNoteSelection(pending);
                else setSelection(pending);
              },
            );
      if (written && editingAnnotation)
        setAnnotations((items) => applySavedAnnotation(items, a));
      adapter?.clearSelection();
      if (kind === "bookmark")
        toast.success("已添加书签", { id: "neoread-annotation-save" });
      setNoteAnchor(null);
      setNoteSelection(null);
      setEditingAnnotation(null);
      setNote("");
      return a;
    } catch (e) {
      toast.error(
        savedCount
          ? `部分高亮已保存，其余保存失败：${(e as Error).message}`
          : (e as Error).message,
      );
    } finally {
      annotationSaving.current = false;
      setNoteSaving(false);
    }
  };
  useAnnotationUndo(
    doc.id,
    (items) => {
      setAnnotations(items);
      setAnnotationTarget(null);
      adapter?.clearSelection();
      setSelection(null);
    },
    () => !active || !annotationsLoaded || annotationSaving.current || noteOpen,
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
  const selectText = (next: ReaderSelection | null) => {
    if (next) {
      setHoveredAnnotation(null);
      setTranslationSelection(null);
    }
    setSelection(next);
    if (!next) setContextAnchor(null);
    selectionClipboard.selection(next);
  };
  // Optionally the selection toolbar waits for a right click on the selection;
  // a right click recaptures the selection, so match it by text, not identity.
  const contextToolbar = theme.selectionToolbarOnContextMenu === true;
  const [contextAnchor, setContextAnchor] = useState<{
    text: string;
    anchor: SelectionAnchor;
  } | null>(null);
  const toolbarAnchor = contextToolbar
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
  const askAnnotationAI = (annotation: Annotation) => {
    const quote = { text: annotation.quote, location: annotation.location };
    setQuotes((items) =>
      [
        ...items.filter(
          (item) =>
            JSON.stringify(item.location) !== JSON.stringify(quote.location),
        ),
        quote,
      ].slice(-6),
    );
    setRight(true);
    setRightTab("ai");
    adapter?.clearSelection();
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
        `回答一下我阅读时的这个问题：${annotation.note}`,
        annotation.quote
          ? [{ text: annotation.quote, location: annotation.location }]
          : [],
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
  const showAnswer = (messageId: string) => {
    setRight(true);
    setRightTab("ai");
    requestAnimationFrame(() =>
      document
        .querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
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
  const addQuote = () => {
    if (selection) {
      setQuotes((items) => [...items, selection].slice(-6));
      setRight(true);
      setRightTab("ai");
      adapter?.clearSelection();
      setSelection(null);
    }
  };
  const escalateToLibrary = (autoSend: boolean, rawQuestion = prompt) => {
    const quotePrefix = quotes.length
      ? quotes.map((q) => `> ${q.text.trim()}`).join("\n\n") + "\n\n"
      : "";
    const combinedPrompt = `${quotePrefix}${rawQuestion.trim()}`.trim();
    const effort =
      aiConfig?.efforts?.[provider]?.[aiConfig.models[provider] ?? ""];
    setPrompt("");
    setMentions([]);
    setQuotes([]);
    setSkill(undefined);
    if (libraryPreferences.mode !== "papers") {
      void updateLibraryPreferences({ mode: "papers" }).catch(() => {});
    }
    void launchLibraryAgent({
      scope: {
        mode: "custom",
        documentIds: [doc.id],
        label: `来自《${doc.title}》的跨论文问答`,
      },
      prompt: combinedPrompt,
      mentions,
      skill,
      ...(autoSend && combinedPrompt && provider
        ? { autoSend: { provider, webSearch, effort } }
        : {}),
    }).catch((error) => toast.error((error as Error).message));
    onBack();
  };
  const send = async (
    question = prompt,
    selected = quotes,
    useSection = false,
    attachments = images,
    directImage = false,
  ) => {
    if (abort.current || session.getSnapshot().busy || aiModelSaving) return;
    if (!directImage && hasCrossPaperMention) {
      if (!provider) {
        toast.info("请先在设置中选择 Agent SDK");
        onSettings();
        return;
      }
      if (!question.trim()) return;
      escalateToLibrary(true, question);
      return;
    }
    if (!provider) {
      toast.info("请先在设置中配置 AI");
      onSettings();
      return;
    }
    if (!question.trim() && attachments.length)
      question = "解释一下这张图或公式。";
    if (!question.trim()) return;
    if (!session.getSnapshot().loaded) {
      toast.error("对话还没加载好，请重试。");
      return;
    }
    setSending(true);
    setRight(true);
    setRightTab("ai");
    const controller = new AbortController();
    abort.current = controller;
    const serial = ++sendSerial.current;
    try {
      const captured = await readingContext(
        adapter,
        selected,
        useSection,
        attachments.length > 0,
      );
      const { context } = captured;
      if (controller.signal.aborted) return;
      if (!directImage) {
        setPrompt("");
        setSkill((current) => (current === skill ? undefined : current));
      }
      await session.send({
        provider,
        webSearch,
        prompt: question,
        skill: directImage ? undefined : skill,
        context,
        references: captured.references,
        readingLocation: captured.readingLocation,
        attachments,
      });
      if (serial !== sendSerial.current) return;
      const answer = session.getSnapshot().pending;
      if (
        !directImage &&
        ["saved", "syncing"].includes(
          session.getSnapshot().pending?.phase || "",
        )
      ) {
        setQuotes([]);
        setImages((current) =>
          current.filter(
            (image) => !attachments.some((sent) => sent.id === image.id),
          ),
        );
      }
      return answer?.phase === "saved" ? answer.savedId : undefined;
    } catch (e) {
      if (serial === sendSerial.current && (e as Error).name !== "AbortError")
        toast.error((e as Error).message);
    } finally {
      if (serial === sendSerial.current) {
        setSending(false);
        abort.current = null;
      }
    }
  };
  const regenerate = async () => {
    const current = useReaderStore.getState();
    if (abort.current || session.getSnapshot().busy || current.aiModelSaving)
      return;
    if (!provider) {
      onSettings();
      return;
    }
    const serial = ++sendSerial.current;
    setSending(true);
    try {
      await session.regenerate(provider);
    } catch (error) {
      if (serial === sendSerial.current) toast.error((error as Error).message);
    } finally {
      if (serial === sendSerial.current) setSending(false);
    }
  };
  // Requests from the translation pane quote the translation after its source.
  const explainBlock = (
    source: ReaderSelection,
    translation?: ReaderSelection,
  ) =>
    void send(
      "解释一下这段内容。",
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
          (block.caption || block.text).trim(),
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
      toast.info("请等待当前回答完成");
      return;
    }
    setRight(true);
    setRightTab("ai");
    if (action === "explain") {
      void send(
        "解释一下这张图和里面的符号在文中的意思。",
        [],
        false,
        [image],
        true,
      );
      return;
    }
    if (images.some((item) => item.id === image.id)) {
      composeInput.current?.focus();
      return;
    }
    if (images.length >= 4) {
      toast.info("每次最多附加 4 张图片");
      return;
    }
    setImages((current) => [...current, image]);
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
    prepareEPUBImage(doc.id, block).then(
      () => epubImageAction(block, action, anchor),
      () => toast.error("无法转换这张矢量图"),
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
      toast.info("请等待当前回答完成");
      return;
    }
    setRight(true);
    setRightTab("ai");
    void send("解释一下这张图。", [], false, [image], true);
  };
  const imageAttachments = (items: ImageAttachment[], removable = false) => (
    <div className="image-attachments">
      {items.map((image) => (
        <div key={image.id} className="image-attachment">
          <Button
            className="attachment-preview"
            variant="ghost"
            aria-label={`查看附件：${imageLabel(image)}`}
            onClick={() => setPreviewImage(image)}
          >
            <img
              src={blockImageURL(doc.id, image.id)}
              alt={imageLabel(image)}
            />
            <span>{imageLabel(image)}</span>
          </Button>
          {removable && (
            <Button
              className="attachment-remove"
              variant="ghost"
              size="icon-xs"
              aria-label={`移除附件：${imageLabel(image)}`}
              onClick={() =>
                setImages((current) =>
                  current.filter((item) => item.id !== image.id),
                )
              }
            >
              <X />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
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
        label="上一页"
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
            aria-label="跳转 PDF 页码"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            className="text-center"
          />
          {pageCount > 0 && (
            <span className="page-total">/ {pageCount}</span>
          )}
        </form>
      ) : null}
      <IconButton
        label="下一页"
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
    draft:
      !!prompt.trim() ||
      quotes.length > 0 ||
      images.length > 0 ||
      (noteOpen && !!note.trim()),
    saving: noteSaving || annotationSaving.current,
  };
  useEffect(
    () =>
      registerTabCloseGuard(doc.id, () => {
        if (closeState.current.saving)
          return {
            blocked: true,
            message: "批注正在保存，请保存完成后再关闭。",
          };
        if (closeState.current.busy || closeState.current.draft)
          return {
            message:
              "关闭会丢弃未发送的内容和未保存的批注，已保存的记录不会受影响。",
          };
        return null;
      }),
    [doc.id],
  );
  useEffect(() => {
    if (active) return;
    adapter?.clearSelection();
    setSelection(null);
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
  const overviewLabel = "文档概要";
  const actions = (
    <div className="toolbar-actions">
      {returnLocation && (
        <Button
          variant="outline"
          size="sm"
          disabled={referenceBusy}
          title={`返回阅读位置（${label(bindings.returnLocation)}）`}
          onClick={() => void returnFromReference()}
        >
          <ArrowLeft className="size-3" />
          返回阅读位置
        </Button>
      )}
      <div ref={setReadingToolbar} data-tour="reading-modes" />
      <IconButton label="添加书签" onClick={() => void annotate("bookmark")}>
        <BookmarkPlus />
      </IconButton>
      <Popover>
        <PopoverTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label="阅读外观" />
          }
        >
          <Type />
        </PopoverTrigger>
        <PopoverContent className="w-80">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">阅读外观</h3>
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
        label="Agent 与批注"
        active={right}
        expanded={right}
        onClick={() => setRight(!right)}
      >
        <Sparkles />
      </IconButton>
      <IconButton label="设置" onClick={onSettings}>
        <Settings2 />
      </IconButton>
    </div>
  );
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
                label="目录与搜索"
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
            <IconButton label="返回书库" onClick={back}>
              <ArrowLeft />
            </IconButton>
            <IconButton
              label="目录与搜索"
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
                  目录
                </TabsTrigger>
                <TabsTrigger value="search">
                  <Search className="size-3.5" />
                  搜索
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
                    aria-label="搜索文档"
                    ref={searchInput}
                    placeholder="搜索文档内容"
                    value={query}
                    onChange={(e) => updateSearchQuery(e.target.value)}
                    onClear={() => updateSearchQuery("")}
                  />
                </form>
                <ScrollArea className="min-h-0 flex-1">
                  <div className="sidebar-search-results pb-12">
                    {results.map((result) => (
                      <Button
                        key={result.id}
                        variant="ghost"
                        className="search-result"
                        onClick={() => openSearchResult(result)}
                      >
                        <small>
                          {locationLabel(result.location)}
                          {result.side === "translation"
                            ? " · 译文"
                            : result.side === "source"
                              ? " · 原文"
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
                  {searching ? "正在搜索…" : `${results.length} 个结果`}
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
                  sidebarsOpen={{ left, right }}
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
                  onReady={(engine, items) => {
                    setAdapter(engine);
                    setTOC(items);
                  }}
                  events={{
                    zoom: onZoom,
                    location: saveLocation,
                    selection: selectText,
                    annotation: selectAnnotation,
                    annotationHover: (target) =>
                      setHoveredAnnotation((current) =>
                        current &&
                        target &&
                        current.ids.join(",") === target.ids.join(",")
                          ? current
                          : target,
                      ),
                    linkPreview: setLinkPreview,
                    internalLink: (origin) => {
                      navigationRef.current?.remember(origin);
                      setReturnLocation(navigationRef.current?.origin);
                    },
                    blockAction,
                    epubBlockAction,
                  }}
                />
              );
            })()}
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
                onAnswer={(annotation) => void answerQuestion(annotation)}
                onColor={(annotation, color) => void recolor(annotation, color)}
              />
            )}

            {toolbarAnchor && selection && (
              <SelectionToolbar anchor={toolbarAnchor} pane={readingPane}>
                <ColorSwatches
                  action="高亮"
                  onPick={(color) => {
                    chooseColor(color);
                    void annotate("highlight", "", color);
                  }}
                />
                <IconButton
                  label="下划线"
                  onClick={() => void annotate("underline")}
                >
                  <Underline />
                </IconButton>
                <IconButton
                  label="添加批注"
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
                <IconButton
                  label="提问"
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
                <IconButton
                  label="问 AI"
                  onClick={() =>
                    void send(
                      "解释一下这段内容。",
                      [selection],
                    )
                  }
                >
                  <Sparkles />
                </IconButton>
                <IconButton label="加入对话" onClick={addQuote}>
                  <Quote />
                </IconButton>
                {!sourceReflow && !nativeLanguage && (
                  <IconButton
                    label="划词翻译"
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
                  批注<small>{listedAnnotations.length || ""}</small>
                </TabsTrigger>
                <TabsTrigger value="paper-note">
                  <BookOpen className="size-3.5" />
                  笔记
                </TabsTrigger>
              </TabsList>
              <TabsContent
                value="ai"
                className="ai-panel"
                style={
                  {
                    "--assistant-font-scale": assistantSize,
                    // Unset variables leave the interface font and weight.
                    ...(assistantFamily !== "sans-serif" && {
                      "--assistant-font-family":
                        translationFont(assistantFamily),
                    }),
                    ...(theme.assistantFontWeight === "bold" && {
                      "--assistant-font-weight": 600,
                    }),
                  } as CSSProperties
                }
              >
                <SessionPicker
                  documentId={doc.id}
                  sessions={sessions}
                  current={currentSession}
                  provider={provider}
                  running={sending}
                  workContext={workContext}
                  onChange={selectSession}
                  onRefresh={refreshSessions}
                />
                {sessionError && (
                  <div
                    className="px-3 py-2 text-sm text-destructive"
                    role="alert"
                  >
                    {sessionError}
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() =>
                        void refreshSessions().catch((error) =>
                          toast.error(error.message),
                        )
                      }
                    >
                      重试
                    </Button>
                  </div>
                )}
                <AssistantPanel
                  key={currentSession?.id ?? doc.id}
                  session={session}
                  onRegenerate={() => void regenerate()}
                  onSaveToNote={async (message) => {
                    try {
                      const markdown = formatAnswerWithNeoReadLinks(
                        message.content,
                        {
                          references: message.references,
                          webSources: message.webSources,
                          documents: libraryDocuments,
                          fallbackDocumentId: doc.id,
                        },
                      );
                      await appendAnswerToPaperNote(doc.id, markdown);
                      toast.success("已追加到论文笔记");
                    } catch (error) {
                      toast.error((error as Error).message);
                    }
                  }}
                  onExportMarkdown={async (message) => {
                    try {
                      const markdown = formatAnswerWithNeoReadLinks(
                        message.content,
                        {
                          references: message.references,
                          webSources: message.webSources,
                          documents: libraryDocuments,
                          fallbackDocumentId: doc.id,
                        },
                      );
                      await downloadAnswerMarkdown(
                        markdown,
                        `${doc.title || "论文"}-AI回答`,
                      );
                    } catch (error) {
                      toast.error((error as Error).message);
                    }
                  }}
                  onForkMessage={async (message) => {
                    try {
                      const forked = await forkFromMessage(message, false);
                      if (forked)
                        toast.success(`已创建分支会话：${forked.title}`);
                    } catch (error) {
                      toast.error((error as Error).message);
                    }
                  }}
                  onEditAndRerun={async (message, nextContent) => {
                    if (!provider) {
                      toast.info("请先在设置中选择 Agent SDK");
                      onSettings();
                      return;
                    }
                    try {
                      const forked = await forkFromMessage(message, true);
                      if (!forked) return;
                      const targetSession = getChatSession(doc.id, forked.id);
                      await targetSession.load();
                      await targetSession.send({
                        provider,
                        webSearch,
                        prompt: nextContent,
                        skill: message.skill,
                        context: message.context ?? "",
                        references: message.references ?? [],
                        readingLocation: message.readingLocation,
                        attachments: message.attachments ?? [],
                      });
                    } catch (error) {
                      toast.error((error as Error).message);
                    }
                  }}
                  onAnnotationsUpdated={(annotations) => {
                    const saved = annotations.filter(
                      (item) => item.documentId === currentDocument.current,
                    );
                    if (saved.length)
                      setAnnotations((items) =>
                        saved.reduce(applySavedAnnotation, items),
                      );
                  }}
                  regenerateDisabled={aiModelSaving || sending}
                  renderAnswer={(message, content) => (
                    <SourceReferences
                      key={message.id}
                      message={message}
                      toc={toc}
                      adapter={adapter}
                      onNavigate={visitReference}
                    >
                      {content}
                    </SourceReferences>
                  )}
                  renderPendingAnswer={(answer, content) => (
                    <LiveSourceReferences
                      documentId={doc.id}
                      sessionId={session.sessionId}
                      sources={answer.readSources}
                      adapter={adapter}
                      onNavigate={visitReference}
                    >
                      {content}
                    </LiveSourceReferences>
                  )}
                  empty={
                    workMode ? (
                      <div className="chat-empty work-quick-actions">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={sending}
                          onClick={() => {
                            setPrompt(
                              "看看工作区里有哪些文件和文件夹，简单介绍一下各自的用途。",
                            );
                            composeInput.current?.focus();
                          }}
                        >
                          <FolderOpen />
                          查看工作区文件
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!adapter || sending}
                          onClick={() => {
                            setPrompt(
                              "读一下当前文档，把主要内容整理成 Markdown 笔记存到工作区。",
                            );
                            composeInput.current?.focus();
                          }}
                        >
                          <BookOpen />
                          整理文档笔记
                        </Button>
                      </div>
                    ) : (
                      <div className="chat-empty">
                        <Button
                          variant="outline"
                          className="suggestion"
                          disabled={!adapter}
                          onClick={() =>
                            void send(
                              doc.type === "epub"
                                ? "总结一下这一章讲了什么。"
                                : "总结一下这一页讲了什么。",
                              [],
                              true,
                            )
                          }
                        >
                          <BookOpen />
                          总结当前{doc.type === "epub" ? "章节" : "页面"}
                          <ArrowLeft className="ml-auto rotate-180" />
                        </Button>
                        <Button
                          variant="outline"
                          className="suggestion"
                          disabled={!adapter}
                          onClick={() =>
                            void send(
                              "这一段有哪些关键概念？帮我解释一下。",
                              [],
                              true,
                            )
                          }
                        >
                          <MessageSquare />
                          解释核心概念
                          <ArrowLeft className="ml-auto rotate-180" />
                        </Button>
                        <CustomPrompts
                          disabled={!adapter || sending || aiModelSaving}
                          onSend={(prompt) => void send(prompt, [], true)}
                        />
                      </div>
                    )
                  }
                  extras={(message) => (
                    <>
                      {!!message.attachments?.length &&
                        imageAttachments(message.attachments)}
                    </>
                  )}
                  references={(message) => (
                    <>
                      {message.readingLocation && (
                        <span
                          className="chat-reading-location"
                          title="提问时的阅读位置"
                        >
                          <BookOpen size={12} aria-hidden="true" />
                          {referenceLabel(message.readingLocation, toc)}
                        </span>
                      )}
                      <SourceReferences
                        message={message}
                        toc={toc}
                        adapter={adapter}
                        onNavigate={visitReference}
                      />
                    </>
                  )}
                />
                <div
                  className="chat-compose"
                  data-tour="compose"
                  data-mode={workMode ? "work" : undefined}
                >
                  {quotes.length > 0 && (
                    <div className="quote-chips">
                      {quotes.map((q, i) => (
                        <div key={i}>
                          <Quote size={12} />
                          <span>{q.text}</span>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label="移除引用"
                            onClick={() =>
                              setQuotes((items) =>
                                items.filter((_, j) => j !== i),
                              )
                            }
                          >
                            <X />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  {!!images.length && imageAttachments(images, true)}
                  <ChatCommandInput
                    key={composerKey}
                    documentId={doc.id}
                    sessionId={currentSession?.id}
                    inputRef={composeInput}
                    value={prompt}
                    work={workMode}
                    onChange={setPrompt}
                    skill={skill}
                    onSkillChange={setSkill}
                    onNew={() => void newChatSession()}
                    onCompact={
                      currentSession && !sending && !chat.busy
                        ? () => void compactCurrentSession()
                        : undefined
                    }
                    onExit={() => setRight(false)}
                    onSend={() => {
                      if (sending) {
                        void steer();
                        return;
                      }
                      if (adapter) void send();
                    }}
                    {...mentionProps}
                  />
                  {hasCrossPaperMention && (
                    <div className="flex items-center justify-between gap-2 px-1 pt-1 text-xs text-muted-foreground">
                      <span>已提及跨论文对象，发送将转至书库 AI 会话</span>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => escalateToLibrary(false)}
                      >
                        转书库 AI
                      </Button>
                    </div>
                  )}
                  <div className="compose-footer">
                    {workMode && (
                      <div
                        ref={setWorkContext}
                        className="work-compose-context"
                      />
                    )}
                    <div className="flex min-w-0 items-center gap-1.5">
                      <ModelSelector
                        key={provider}
                        disabled={sending || !currentSession}
                        onSettings={onSettings}
                      />
                      {contextMeter && (
                        <span
                          className={`shrink-0 text-[11px] ${
                            contextMeter.high
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-muted-foreground"
                          }`}
                          title={`上次模型调用的输入 ${formatCompactTokens(contextMeter.usedTokens)} / ${formatCompactTokens(contextMeter.limitTokens)} tokens（可用 /compact 压缩）`}
                        >
                          上下文 {contextMeter.percent}%
                        </span>
                      )}
                    </div>
                    {sending ? (
                      <div className="flex items-center gap-1">
                        {session.canSteer && prompt.trim() && (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label="中途纠偏"
                            title="向当前运行注入纠偏指令"
                            disabled={steering || !chat.busy}
                            onClick={() => void steer()}
                          >
                            纠偏
                          </Button>
                        )}
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          aria-label="停止回答"
                          onClick={() => {
                            abort.current?.abort();
                            session.cancel();
                          }}
                        >
                          <Square className="size-3" />
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="icon-sm"
                        className="compose-submit"
                        aria-label={workMode ? "发送任务" : "发送问题"}
                        disabled={
                          !adapter ||
                          aiModelSaving ||
                          !provider ||
                          (!prompt.trim() && !images.length)
                        }
                        onClick={() => void send()}
                      >
                        <Send className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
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
                  documentId={doc.id}
                  annotations={annotations}
                  active={active && rightTab === "paper-note"}
                />
              </TabsContent>
            </Tabs>
          </aside>
        </ResizablePanel>
      </ResizablePanelGroup>

      <SelectionTranslation
        key={doc.id}
        selection={
          active && !sourceReflow && !nativeLanguage
            ? translationSelection
            : null
        }
        onClose={() => setTranslationSelection(null)}
      />
      <AnnotationHoverCard
        target={active && !selection && !noteOpen ? hoveredAnnotation : null}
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
        onLayout={(id, layout) => {
          const state = useReaderStore.getState();
          state.setTheme({
            annotationCardLayouts: {
              ...state.theme.annotationCardLayouts,
              [id]: layout,
            },
          });
        }}
      />
      <LinkPreviewPanel
        key={doc.id}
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
        key={doc.id}
        document={active && overviewOpen ? doc : null}
        onClose={() => setOverviewOpen(false)}
        onNavigate={async (location) => {
          await adapter?.goTo(location);
        }}
      />
    </div>
  );
}
