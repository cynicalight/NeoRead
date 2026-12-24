import {
  lazy,
  Suspense,
  useCallback,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  CalendarClock,
  FileText,
  LoaderCircle,
  MoreHorizontal,
  PanelRight,
} from "lucide-react";
import { api } from "@neoread/api";
import {
  LayoutGroup,
  motion,
  useReducedMotion as useSystemReducedMotion,
} from "motion/react";
import { useStore } from "zustand";
import type {
  DocumentChatSession,
  LibraryMode,
  LibraryResourceRef,
  Message,
  ToolActivity,
  WorkbenchArtifact,
  WorkbenchAutomationInput,
  WorkbenchAutomationRun,
  WorkbenchFolderPlan,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Badge } from "@neoread/ui/components/badge";
import { Input } from "@neoread/ui/components/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@neoread/ui/components/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@neoread/ui/components/dropdown-menu";
import { toast } from "sonner";
import { LibraryIcon, libraryModes } from "../LibraryModeSwitcher";
import { ModelSelector } from "../ModelSelector";
import { WorkbenchLogo } from "../LibraryWorkbenchButton";
import {
  libraryMode,
  refreshAIConfig,
  refreshLibrary,
  refreshTrash,
  useReaderStore,
} from "../store";
import { AssistantPanel } from "../chat/AssistantPanel";
import { ChatFileList } from "../chat/ChatFiles";
import { chatFileInput, prepareChatFiles } from "../chat/chat-files";
import {
  GroupedLibraryResourceLinks,
  LibraryResourceScope,
} from "../chat/LibraryResourceLinks";
import type { ChatSnapshot } from "../chat/chat-session";
import { getChatSession } from "../chat/session-registry";
import { webSearchEnabled } from "../chat/web-search";
import { WorkspaceTrustDialog } from "../chat/WorkspacePermissionPicker";
import { SidebarAppActions } from "../SidebarAppActions";
import { LibrarySidebarResizer } from "../LibrarySidebarResizer";
import {
  WorkbenchRecentArtifacts,
  WorkbenchWorkspaceMenu,
} from "./WorkbenchHome";
import {
  WorkbenchComposer,
  type WorkbenchDraft,
  type WorkbenchSuggestion,
} from "./WorkbenchComposer";
import type { WorkbenchComposerStore } from "./composer-store";
import {
  WorkbenchSidebar,
  type WorkbenchWorkspaceGroup,
} from "./WorkbenchSidebar";
import {
  WorkbenchSessionMenuItems,
  type WorkbenchSessionActions,
} from "./WorkbenchSessionMenu";
import {
  ArtifactLink,
  DeliveryError,
  WorkbenchArtifacts,
} from "./WorkbenchArtifacts";
import { WorkbenchAutomations } from "./WorkbenchAutomations";
import { WorkbenchFolderReview } from "./WorkbenchFolderReview";
import { WorkbenchAutomationEditor } from "./WorkbenchAutomationEditor";
import { automationDefaults } from "./workbench-automation-config";
import {
  automationRunStatus,
  deliveryTime,
  useWorkbenchArtifacts,
  useWorkbenchAutomationCatalog,
  useWorkbenchSessionRuns,
  type WorkbenchThreadTarget,
} from "./workbench-delivery";
import { t } from "../i18n";
import { StatusAction } from "../StatusAction";
import { useShortcut } from "../shortcuts/shortcuts";
import { useReducedMotion } from "../motion";
import { ActivityContext, useViewedTask } from "./workbench-activity";
import "./workbench.css";

const MessageMarkdown = lazy(() =>
  import("../chat/MessageMarkdown").then(({ MessageMarkdown }) => ({
    default: MessageMarkdown,
  })),
);

type View =
  | { kind: "new"; workspaceKey: string; draftActive: boolean; draftId?: string }
  | { kind: "schedules"; id?: string; runId?: string; creating?: true }
  | { kind: "artifacts"; id?: string }
  | { kind: "thread"; id: string; target?: WorkbenchThreadTarget };
type Workspace = Awaited<ReturnType<typeof api.chatWorkspaces>>[number];
type ReportApproval =
  { pending: true } | { snapshot: WorkbenchArtifact } | { error: string };
type FolderApproval =
  | { pending: true }
  | { plan: WorkbenchFolderPlan; error?: string }
  | { error: string };
type SessionPatch = Parameters<typeof api.updateChatSession>[2];
type WorkspaceConfirmation = "deleteSessions" | "remove";
type Confirmation = {
  kind: WorkspaceConfirmation | "delete";
  id: string;
  name: string;
  key: string;
};
const defaultWorkspaceKey = "";
const unregisteredAutomationWorkspace = "__unregistered_workspace__";
const newTask = {
  kind: "new",
  workspaceKey: defaultWorkspaceKey,
  draftActive: false,
} satisfies View;

function workspaceKey(directory?: string, defaultDirectory?: string) {
  return directory && directory !== defaultDirectory
    ? directory
    : defaultWorkspaceKey;
}

const defaultDraft: WorkbenchDraft = { prompt: "", documentIds: [] };
const emptyChat: ChatSnapshot = {
  messages: [],
  messageKeys: {},
  archived: [],
  busy: false,
  loaded: false,
};
const noSubscription = () => () => {};
const emptySnapshot = () => emptyChat;
const suggestions = (library: LibraryMode): WorkbenchSuggestion[] =>
  (
    [
      { title: t("把本周导入的论文按主题归类"), library: "papers" },
      { title: t("从书库里找出讲解一个概念的章节"), library: "books" },
      { title: t("对比两篇论文的方法和实验"), library: "papers" },
      { title: t("根据我的批注整理复习提纲") },
    ] satisfies (WorkbenchSuggestion & { library?: LibraryMode })[]
  ).filter((item) => !item.library || item.library === library);
const navigation = () =>
  [
    { kind: "schedules", label: t("自动化任务"), icon: CalendarClock },
    { kind: "artifacts", label: t("产出"), icon: FileText },
  ] as const;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : t("操作失败，请重试。");
}

export function LiveWorkbench({
  active,
  composerStore,
  onSettings,
  onAbout,
  onQuickFind,
  onLibrary,
  compact = false,
  initialSessionId,
  onSessionChange,
}: {
  active: boolean;
  composerStore: WorkbenchComposerStore;
  onSettings: () => void;
  onAbout: () => void;
  onQuickFind: () => void;
  /** Back to the library tab; the sidebar offers it above "new session". */
  onLibrary?: () => void;
  /** Only the new-task composer and its conversation, as in the library's quick chat. */
  compact?: boolean;
  initialSessionId?: string;
  onSessionChange?: (
    session: { id: string; title: string } | undefined,
  ) => void;
}) {
  const documents = useReaderStore((s) => s.documents);
  // Tasks read the library the user was last in, as the sidebar's back button shows.
  const library = useReaderStore((s) => libraryMode(s.libraryPreferences));
  const libraries = useMemo(() => [library], [library]);
  const aiConfig = useReaderStore((s) => s.aiConfig);
  const aiModelSaving = useReaderStore((s) => s.aiModelSaving);
  const provider = aiConfig?.primary ?? "";
  const [view, setView] = useState<View>(() =>
    initialSessionId ? { kind: "thread", id: initialSessionId } : newTask,
  );

  const [sessions, setSessions] = useState<DocumentChatSession[]>([]);
  const [forking, setForking] = useState(false);
  const forkInFlight = useRef(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [showContext, setShowContext] = useState(!compact);
  // After the first send the composer moves from the new-task card to the
  // bottom of the conversation instead of jumping there.
  const layoutGroupId = useId();
  const systemReducedMotion = useSystemReducedMotion() === true;
  const appReducedMotion = useReducedMotion();
  const reducedMotion = systemReducedMotion || appReducedMotion;
  const composerLayoutId = reducedMotion ? undefined : "workbench-composer";
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useShortcut(
    "libraryLeft",
    () => setSidebarCollapsed((value) => !value),
    active && !compact,
  );
  const [guideOpen, setGuideOpen] = useState(false);
  const [newAutomation, setNewAutomation] = useState<WorkbenchAutomationInput>();
  const [automationSave, setAutomationSave] = useState<
    { pending: true } | { error: string } | undefined
  >();
  const automationDraftOrigin = useRef<View | undefined>(undefined);
  const [rename, setRename] = useState<{
    kind: "workspace" | "task";
    id: string;
    title: string;
  }>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [saving, setSaving] = useState(false);
  const catalogSerial = useRef(0);
  const workspaceSerial = useRef(0);
  const threadHost = useRef<HTMLDivElement>(null);
  const approvalLocks = useRef(new Set<string>());
  const [reportApprovals, setReportApprovals] = useState<
    Partial<Record<string, ReportApproval>>
  >({});
  const folderApprovalLocks = useRef(new Set<string>());
  const [folderApprovals, setFolderApprovals] = useState<Partial<Record<string, FolderApproval>>>({});
  const artifacts = useWorkbenchArtifacts(active);
  const automations = useWorkbenchAutomationCatalog(active && view.kind === "schedules");
  const sessionRuns = useWorkbenchSessionRuns(active && view.kind === "thread" ? view.id : undefined);
  const defaultWorkspace = workspaces.find((workspace) => workspace.isDefault);
  const pendingSessions = useStore(composerStore, (state) => state.pendingSessions);
  const pendingIds = useMemo(() => Object.values(pendingSessions), [pendingSessions]);
  const current =
    view.kind === "thread"
      ? sessions.find((s) => s.id === view.id)
      : view.kind === "new" && !view.draftId
        ? sessions.find(
            (s) =>
              s.title === "新会话" &&
              !s.latestRun &&
              !pendingSessions[`new:${view.workspaceKey}`] &&
              !pendingIds.includes(s.id) &&
              workspaceKey(s.workDirectory, defaultWorkspace?.directory) ===
                view.workspaceKey,
          )
        : undefined;
  const reportSession = useEffectEvent((id?: string, title?: string) =>
    onSessionChange?.(id ? { id, title: title ?? "" } : undefined),
  );
  const shownId = view.kind === "thread" ? view.id : undefined;
  const shownTitle = view.kind === "thread" ? current?.title : undefined;
  useEffect(() => reportSession(shownId, shownTitle), [shownId, shownTitle]);
  const session =
    view.kind === "thread" && current
      ? getChatSession("", current.id)
      : undefined;
  const chat = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    session?.getSnapshot ?? emptySnapshot,
  );
  const invalidateCatalog = useCallback(() => {
    ++catalogSerial.current;
  }, []);
  const refresh = useCallback(async () => {
    const serial = ++catalogSerial.current;
    const reserved = composerStore.getState().pendingSessions;
    const items = await api.chatSessions("", AbortSignal.timeout(15_000));
    if (serial === catalogSerial.current) {
      setSessions(items);
      setLoading(false);
      setLoadError("");
      // The complete catalog includes unfinished sessions. A workspace deletion
      // returns only a count; never infer the affected drafts from their keys.
      if (reserved === composerStore.getState().pendingSessions) {
        let remaining = reserved;
        for (const key in reserved) {
          if (items.some((item) => item.id === reserved[key])) continue;
          const { [key]: _deleted, ...kept } = remaining;
          remaining = kept;
        }
        if (remaining !== reserved) composerStore.setState({ pendingSessions: remaining });
      }
    }
    return items;
  }, [composerStore]);
  const refreshWorkspaces = useCallback(async (signal: AbortSignal) => {
    const serial = ++workspaceSerial.current;
    const entries = await api.chatWorkspaces(signal);
    if (!signal.aborted && serial === workspaceSerial.current)
      setWorkspaces(entries);
  }, []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void refreshWorkspaces(controller.signal).catch((error: unknown) => {
      if (!controller.signal.aborted) toast.error(errorMessage(error));
    });
    return () => controller.abort();
  }, [active, refreshWorkspaces]);
  useEffect(() => {
    if (active)
      void refreshAIConfig().catch((error: unknown) =>
        toast.error(errorMessage(error)),
      );
  }, [active]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        await refresh();
      } catch (error) {
        if (alive) setLoadError(errorMessage(error));
      } finally {
        if (alive) timer = setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      invalidateCatalog();
    };
  }, [active, refresh, invalidateCatalog, chat.busy]);
  useEffect(() => {
    if (active && session) {
      session.activate();
      void session.load();
    }
  }, [active, session, current?.latestRun?.id, current?.latestRun?.status]);
  const threadTarget = view.kind === "thread" ? view.target : undefined;
  const activity = use(ActivityContext);
  const requestedTask = activity?.target;
  const refreshActivity = activity?.refresh;
  const targetMessageId =
    threadTarget?.messageId ??
    (threadTarget?.chatRunId
      ? (sessionRuns.data?.find(
          (run) => run.chatRunId === threadTarget.chatRunId,
        )?.userMessageId ??
        (current?.latestRun?.id === threadTarget.chatRunId
          ? current.latestRun.userMessageId
          : undefined))
      : undefined);
  useEffect(() => {
    if (!active || !chat.loaded || !targetMessageId) return;
    const message = Array.from(
      threadHost.current?.querySelectorAll<HTMLElement>("[data-message-id]") ??
        [],
    ).find((item) => item.dataset.messageId === targetMessageId);
    if (!message) return;
    message.classList.add("workbench-turn-highlight");
    const frame = requestAnimationFrame(() =>
      message.scrollIntoView({ block: "center" }),
    );
    return () => {
      cancelAnimationFrame(frame);
      message.classList.remove("workbench-turn-highlight");
    };
  }, [active, chat.loaded, chat.messages, targetMessageId, threadTarget]);
  useViewedTask(
    threadHost,
    active && !requestedTask && chat.loaded && !loadError ? session?.sessionId : undefined,
    chat.messages,
  );
  const recent = useMemo(
    () =>
      sessions
        .filter((s) => s.latestRun || s.title !== "新会话")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [sessions],
  );
  const running = recent.filter((s) => s.latestRun?.status === "running");
  const groups = groupWorkbenchSessions(workspaces, defaultWorkspace, recent);
  const selectedWorkspace =
    view.kind === "new"
      ? view.workspaceKey
      : workspaceKey(current?.workDirectory, defaultWorkspace?.directory);
  const draftId = view.kind === "new" ? view.draftId : undefined;
  const draftKey =
    view.kind === "thread" ? view.id : draftId ?? `new:${selectedWorkspace}`;
  const requestedDraft = useStore(composerStore, (state) => state.requestedDraft);
  const homeRef = useRef<HTMLDivElement>(null);
  const followDraft = useEffectEvent((id: string) => {
    composerStore.setState({ requestedDraft: undefined });
    setView({ ...newTask, draftActive: true, draftId: id });
  });
  useEffect(() => {
    if (active && !compact && requestedDraft) followDraft(requestedDraft);
  }, [active, compact, requestedDraft]);
  useEffect(() => {
    if (!active || !draftId || loadError) return;
    const frame = requestAnimationFrame(() => {
      const input = homeRef.current?.querySelector("textarea");
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, draftId, loadError]);
  const draft =
    useStore(composerStore, (state) => state.drafts[draftKey]) ??
    (view.kind === "thread" ? sessionDraft(chat) : defaultDraft);
  const preparing = useStore(composerStore, (state) => state.preparing);
  const busy =
    preparing || chat.busy || current?.latestRun?.status === "running";
  const pendingRunId = chat.pending?.run?.id;
  useEffect(() => {
    if (pendingRunId) refreshActivity?.();
  }, [pendingRunId, chat.busy, refreshActivity]);
  const scheduledRun =
    !!pendingRunId &&
    sessionRuns.data?.some((run) => run.chatRunId === pendingRunId);
  const instructionPending = useStore(composerStore, (state) =>
    state.instructionRequests.has(draftKey),
  );
  const canSend =
    !!provider &&
    !busy &&
    !instructionPending &&
    !loading &&
    !aiModelSaving &&
    (!!draft.prompt.trim() || !!draft.files?.length);
  const changeDraft = (value: WorkbenchDraft) =>
    composerStore.setState(({ drafts }) => ({
      drafts: { ...drafts, [draftKey]: value },
    }));
  const openArtifact = (id: string) => setView({ kind: "artifacts", id });
  const openAutomationRun = (run: WorkbenchAutomationRun) =>
    setView({ kind: "schedules", id: run.automationId, runId: run.id });
  const createAutomation = (fromConversation: boolean) => {
    if (newAutomation) {
      setView({ kind: "schedules", creating: true });
      return;
    }
    automationDraftOrigin.current = view;
    setView({ kind: "schedules", creating: true });
    const defaults = automationDefaults(aiConfig);
    if (!fromConversation) {
      setNewAutomation(defaults);
      return;
    }
    const previous = previousQuestion(chat.messages);
    const currentProvider = draft.prompt.trim()
      ? provider
      : current?.provider || provider;
    const prompt = draft.prompt.trim() || previous?.content || "";
    setNewAutomation({
      ...defaults,
      name: (draft.prompt.trim() || !current
        ? (prompt.trim().split("\n", 1)[0] ?? "")
        : current.title
      ).slice(0, 80),
      prompt,
      provider: currentProvider,
      model: aiConfig?.models[currentProvider] ?? "",
      workspaceId:
        groups.find((group) => group.key === selectedWorkspace)?.id ??
        (selectedWorkspace ? unregisteredAutomationWorkspace : undefined),
      libraries,
      documentIds: draft.documentIds,
    });
  };
  const threadArtifacts = useMemo(
    () =>
      view.kind === "thread"
        ? artifacts.data?.filter((item) => item.sessionId === view.id)
        : undefined,
    [artifacts.data, view],
  );
  const latestDraftId = useMemo(() => {
    for (let index = chat.messages.length - 1; index >= 0; index--) {
      const message = chat.messages[index];
      if (message?.role === "assistant" && message.workbenchReportDraft)
        return message.id;
    }
  }, [chat.messages]);
  const approveReport = async (messageId: string) => {
    if (
      !current ||
      !session ||
      busy ||
      composerStore.getState().preparing ||
      session.getSnapshot().busy ||
      messageId !== latestDraftId ||
      approvalLocks.current.has(messageId)
    )
      return;
    approvalLocks.current.add(messageId);
    const update = (approval: ReportApproval) =>
      setReportApprovals((previous) => ({
        ...previous,
        [messageId]: approval,
      }));
    update({ pending: true });
    try {
      update({
        snapshot: await api.saveWorkbenchArtifact(current.id, messageId),
      });
      artifacts.refresh();
    } catch (error) {
      approvalLocks.current.delete(messageId);
      update({ error: errorMessage(error) });
    }
  };
  const applyFolderPlan = async (messageId: string) => {
    if (
      !current || !session || busy ||
      composerStore.getState().preparing || folderApprovalLocks.current.has(messageId)
    ) return;
    const snapshot = session.getSnapshot();
    const plan = snapshot.messages.find(
      (message) => message.id === messageId && message.role === "assistant",
    )?.workbenchFolderPlan;
    if (snapshot.busy || !plan || plan.appliedAt) return;

    folderApprovalLocks.current.add(messageId);
    const update = (approval: FolderApproval) =>
      setFolderApprovals((previous) => ({
        ...previous,
        [messageId]: approval,
      }));
    update({ pending: true });
    let applied: WorkbenchFolderPlan;
    try {
      applied = await api.applyWorkbenchFolderPlan(current.id, messageId);
    } catch (error) {
      folderApprovalLocks.current.delete(messageId);
      update({ error: errorMessage(error) });
      return;
    }
    update({ plan: applied });
    try {
      await Promise.all([
        refreshLibrary(),
        applied.trashPapers?.length ? refreshTrash() : undefined,
        api.libraryPreferences().then((preferences) => {
          const library = applied.library;
          const saved = preferences[library];
          const folders = applied.deleteFolders?.length
            ? {
                pinned: saved?.pinned,
                hidden: saved?.hidden,
                collapsed: saved?.collapsed,
                colorCategories: saved?.colorCategories,
              }
            : undefined;
          useReaderStore.setState((state) => ({
            libraryPreferences: {
              ...state.libraryPreferences,
              [library]: {
                ...state.libraryPreferences[library],
                categories: saved?.categories,
                ...folders,
              },
            },
          }));
        }),
      ]);
    } catch {
      update({ plan: applied, error: t("变更已应用，但未能刷新书库显示。") });
    }
  };
  const messageRuns = useMemo(() => {
    const userRuns = new Map<string, WorkbenchAutomationRun>();
    for (const run of sessionRuns.data ?? []) {
      if (run.userMessageId) userRuns.set(run.userMessageId, run);
    }
    const results = new Map<string, WorkbenchAutomationRun>();
    let run: WorkbenchAutomationRun | undefined;
    for (const message of chat.messages) {
      if (message.role === "user") run = userRuns.get(message.id);
      if (run) results.set(message.id, run);
    }
    return results;
  }, [chat.messages, sessionRuns.data]);
  const remember = (value: DocumentChatSession) => {
    invalidateCatalog();
    setSessions((previous) => {
      const index = previous.findIndex((item) => item.id === value.id);
      return index === -1
        ? [...previous, value]
        : previous.map((item) =>
            item.id === value.id
              ? { ...value, latestRun: value.latestRun ?? item.latestRun }
              : item,
          );
    });
  };
  const rememberWorkspace = (entry: Workspace) => {
    ++workspaceSerial.current;
    setWorkspaces((previous) =>
      previous.some((workspace) => workspace.id === entry.id)
        ? previous.map((workspace) =>
            workspace.id === entry.id ? entry : workspace,
          )
        : [...previous, entry],
    );
  };
  const withPreparation = async (action: () => Promise<void>) => {
    if (composerStore.getState().preparing) return;
    composerStore.setState({ preparing: true });
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      composerStore.setState({ preparing: false });
    }
  };
  // An existing session keeps its stored choice. A new draft is not a grant:
  // only an explicit send can request trust for its actual workspace.
  const draftPermission = view.kind === "new" && !current
    ? draft.workPermission ?? "default"
    : undefined;
  const [trust, setTrust] = useState<{
    view: View;
    pendingId?: string;
    draft: WorkbenchDraft;
    provider: string;
    library: LibraryMode;
    directory: string;
  }>();
  const createSession = async () => {
    const chosen = workspaces.find(
      (workspace) => workspace.directory === selectedWorkspace,
    );
    if (selectedWorkspace && !chosen)
      throw new Error(t("工作区已不可用，请选择其他工作区。"));
    const created = chosen
      ? await api.createChatSession("", provider, undefined, chosen.id)
      : await api.createChatSession("", provider);
    // Reserve the ID before validation or PATCH can fail. Polling, quick chat
    // and other drafts must not adopt an unfinished session by its title.
    composerStore.setState(({ pendingSessions }) => ({
      pendingSessions: { ...pendingSessions, [draftKey]: created.id },
    }));
    if (!chosen && !defaultWorkspace && created.workDirectory) {
      void refreshWorkspaces(AbortSignal.timeout(15_000)).catch(
        (error: unknown) => toast.error(errorMessage(error)),
      );
    }
    return created;
  };
  const prepareSession = async (
    pending: DocumentChatSession | undefined,
    trustedDirectory?: string,
    workExtensions = false,
  ) => {
    if (current) return current;
    if (!draftPermission) throw new Error(t("来源会话已不存在。"));
    const record = pending ?? await createSession();
    const directory = record.workDirectory || (pending &&
      (selectedWorkspace || (await api.defaultChatWorkDirectory()).directory));
    if (!directory) throw new Error(t("工作区已不可用，请选择其他工作区。"));
    if (draftPermission === "full-access" && directory !== trustedDirectory)
      throw new Error(t("工作区或权限已变化，请重新确认。"));
    if (draftPermission === "default" && record.workPermission !== "default" &&
        record.workPermission !== "full-access")
      throw new Error(t("工作区或权限已变化，请重新确认。"));
    if (record.workDirectory && draftPermission === "default" && record.workPermission === "default") {
      remember(record);
      return record;
    }
    const updated = await api.updateChatSession("", record.id, {
      ...(!record.workDirectory && { workDirectory: directory }),
      workPermission: draftPermission,
      ...(trustedDirectory && { trustedDirectory, workExtensions }),
    });
    if (updated.id !== record.id || updated.workPermission !== draftPermission ||
        updated.workDirectory !== directory || !!updated.workExtensions !== workExtensions)
      throw new Error(t("工作区或权限已变化，请重新确认。"));
    remember(updated);
    return updated;
  };
  const fileInput = chatFileInput(draft.files ?? [], files => changeDraft({ ...draft, files }), busy);
  const send = (trustedDirectory?: string, workExtensions = false) => {
    if (!canSend) return;
    if (
      draft.documentIds.some(
        (id) =>
          !documents.some(
            (document) =>
              document.id === id && libraries.includes(document.library),
          ),
      )
    ) {
      toast.error(t("所选文档已移动或不可用，请检查本轮范围。"));
      return;
    }
    void withPreparation(async () => {
      const pendingId = pendingSessions[draftKey];
      const pending = pendingId
        ? (await refresh()).find((item) => item.id === pendingId)
        : undefined;
      // If this read discovered the deletion, only a fresh send may proceed:
      // a confirmation for a previous session cannot authorize its replacement.
      if ((pendingId && !pending && (trustedDirectory || composerStore.getState().pendingSessions[draftKey])) ||
          (pending && (pending.latestRun || pending.automation || pending.title !== "新会话")))
        throw new Error(t("工作区或权限已变化，请重新确认。"));
      if (!trustedDirectory && draftPermission === "full-access") {
        const directory = pending?.workDirectory || selectedWorkspace || defaultWorkspace?.directory ||
          (await api.defaultChatWorkDirectory()).directory;
        if (!directory) throw new Error(t("工作区已不可用，请选择其他工作区。"));
        setTrust({ view, draft, provider, library, directory, pendingId: pending?.id });
        return;
      }
      const uploads = await prepareChatFiles(draft.files ?? []);
      const record = await prepareSession(pending, trustedDirectory, workExtensions);
      const controller = getChatSession("", record.id);
      controller.activate();
      if (!controller.getSnapshot().loaded) await controller.load();
      if (!controller.getSnapshot().loaded)
        throw new Error(t("无法读取任务会话，请重试。"));
      if (controller.getSnapshot().busy) return;
      const taskView = view;
      setView((present) =>
        present === taskView ? { kind: "thread", id: record.id } : present,
      );
      composerStore.setState((state) => {
        const clearSent = (value: WorkbenchDraft) => ({
          ...value,
          prompt: value.prompt === draft.prompt ? "" : value.prompt,
          files: value.files?.filter(item => !draft.files?.includes(item)),
        });
        if (view.kind !== "new") {
          const latest = state.drafts[draftKey];
          if (!latest) return state;
          return { drafts: { ...state.drafts, [draftKey]: clearSent(latest) } };
        }
        const { [draftKey]: sent, ...drafts } = state.drafts;
        if (sent && sent !== draft) drafts[draftKey] = clearSent(sent);
        drafts[record.id] ??= clearSent(draft);
        const { [draftKey]: _prepared, ...pendingSessions } = state.pendingSessions;
        return { drafts, pendingSessions };
      });
      void controller
        .send({
          provider,
          prompt: draft.prompt.trim() || t("请分析这些附件。"),
          context: "",
          references: [],
          attachments: uploads,
          libraries,
          documentIds: draft.documentIds.length ? draft.documentIds : undefined,
          webSearch: webSearchEnabled(provider, aiConfig?.webSearch),
        })
        .catch((error: unknown) => toast.error(errorMessage(error)));
    });
  };
  const sendInstruction = async () => {
    if (!session || composerStore.getState().instructionRequests.has(draftKey))
      return;
    const text = draft.prompt.trim();
    if (!text) return;
    composerStore.setState(({ instructionRequests }) => ({
      instructionRequests: new Set(instructionRequests).add(draftKey),
    }));
    try {
      await session.sendInstruction(text);
      composerStore.setState((state) => {
        const latest = state.drafts[draftKey];
        return latest?.prompt === draft.prompt
          ? {
              drafts: {
                ...state.drafts,
                [draftKey]: { ...latest, prompt: "" },
              },
            }
          : state;
      });
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      composerStore.setState(({ instructionRequests }) => {
        const next = new Set(instructionRequests);
        next.delete(draftKey);
        return { instructionRequests: next };
      });
    }
  };
  const saveRename = async () => {
    if (!rename?.title.trim() || saving) return;
    setSaving(true);
    try {
      const title = rename.title.trim();
      if (rename.kind === "workspace")
        rememberWorkspace(await api.renameChatWorkspace(rename.id, title));
      else remember(await api.updateChatSession("", rename.id, { title }));
      setRename(undefined);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  const confirmChange = async () => {
    if (!confirmation || saving) return;
    setSaving(true);
    const { id, kind } = confirmation;
    try {
      if (kind === "delete") {
        await api.deleteChatSession("", id);
        invalidateCatalog();
        setSessions((items) => items.filter((item) => item.id !== id));
        setView((value) =>
          value.kind === "thread" && value.id === id
            ? { kind: "new", workspaceKey: confirmation.key, draftActive: false }
            : value,
        );
        toast.success(t("已删除会话"));
      } else if (kind === "deleteSessions") {
        const { deleted } = await api.deleteChatWorkspaceSessions(id);
        setView((value) =>
          value.kind === "thread" && selectedWorkspace === confirmation.key
            ? { kind: "new", workspaceKey: confirmation.key, draftActive: false }
            : value,
        );
        void refresh().catch((error: unknown) => toast.error(errorMessage(error)));
        toast.success(
          deleted
            ? t("已删除 {{count}} 个会话", { count: deleted })
            : t("没有可删除的会话"),
        );
      } else {
        await api.removeChatWorkspace(id);
        ++workspaceSerial.current;
        setWorkspaces((items) => items.filter((item) => item.id !== id));
        setView((value) =>
          value.kind === "new" && value.workspaceKey === confirmation.key
            ? newTask
            : value,
        );
      }
      setConfirmation(undefined);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  const renameTask = (item: DocumentChatSession) =>
    setRename({ kind: "task", id: item.id, title: item.title });
  const openWorkspaceAction = (
    kind: WorkspaceConfirmation | "rename",
    group: WorkbenchWorkspaceGroup,
  ) => {
    if (!group.id) return;
    if (kind === "rename") {
      setRename({ kind: "workspace", id: group.id, title: group.name });
    } else {
      setConfirmation({ kind, id: group.id, name: group.name, key: group.key });
    }
  };
  const startNew = (key: string) =>
    setView({ kind: "new", workspaceKey: key, draftActive: true });
  const addWorkspace = async () => {
    if (addingWorkspace) return;
    setAddingWorkspace(true);
    try {
      const directory = window.neoreadDesktop?.chooseChatWorkDirectory
        ? await window.neoreadDesktop.chooseChatWorkDirectory()
        : (await api.chooseChatWorkDirectory()).directory;
      if (!directory) return;
      const workspace = await api.registerChatWorkspace(directory);
      rememberWorkspace(workspace);
      void refreshWorkspaces(AbortSignal.timeout(15_000)).catch(
        (error: unknown) => toast.error(errorMessage(error)),
      );
      startNew(workspace.isDefault ? defaultWorkspaceKey : workspace.directory);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setAddingWorkspace(false);
    }
  };
  const saveSession = async (
    item: DocumentChatSession,
    patch: SessionPatch,
  ) => {
    try {
      remember(await api.updateChatSession("", item.id, patch));
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const requestDelete = (item: DocumentChatSession) => {
    if (item.latestRun?.status === "running" || (item.id === current?.id && busy)) {
      toast.info(t("请先停止生成，再删除。"));
      return;
    }
    setConfirmation({
      kind: "delete",
      id: item.id,
      name: item.title,
      key: workspaceKey(item.workDirectory, defaultWorkspace?.directory),
    });
  };
  const composer = (placeholder: string, home = false) => (
    <motion.div
      className="workbench-composer-slot"
      layoutId={composerLayoutId}
      layout={composerLayoutId ? "position" : false}
      transition={{ type: "spring", duration: 0.4, bounce: 0.12 }}
    >
    <WorkbenchComposer
      modelOutside={home}
      suggestions={home ? suggestions(library) : undefined}
      libraries={libraries}
      documents={documents}
      draft={draft}
      onChange={changeDraft}
      placeholder={placeholder}
      canSend={canSend}
      busy={busy}
      draftPermission={draftPermission}
      onSend={() => send()}
      onSendInstruction={
        !scheduledRun &&
        !instructionPending &&
        chat.pending?.phase === "generating" &&
        chat.pending.run?.status === "running"
          ? () => void sendInstruction()
          : undefined
      }
      onCancel={
        session && chat.pending?.phase === "generating"
          ? () => session.cancel()
          : undefined
      }
      workSession={current}
      onPermissionChange={
        current && !current.automation
          ? (patch) => void withPreparation(() => saveSession(current, patch))
          : undefined
      }
      onSettings={onSettings}
    />
    </motion.div>
  );
  const openThread = (item: DocumentChatSession) => {
    setView({ kind: "thread", id: item.id });
  };
  const forkSession = async (item: DocumentChatSession) => {
    if (forkInFlight.current) return;
    forkInFlight.current = true;
    setForking(true);
    try {
      const fork = await api.forkChatSession(item.id);
      remember(fork);
      openThread(fork);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      forkInFlight.current = false;
      setForking(false);
    }
  };
  const sessionActions: WorkbenchSessionActions = {
    onRename: renameTask,
    onFork: (item) => void forkSession(item),
    onDelete: requestDelete,
    onPin: (item) => void saveSession(item, { pinned: !item.pinned }),
    onMove: (item, workspaceId) => void saveSession(item, { workspaceId }),
  };
  const openThreadTarget = async (target: WorkbenchThreadTarget) => {
    try {
      const match = (items: DocumentChatSession[]) =>
        items.find((item) => item.id === target.sessionId);
      const item = match(sessions) ?? match(await refresh());
      if (!item) {
        toast.info(t("来源会话已不存在。"));
        return;
      }
      setView((value) => value === view ? { kind: "thread", id: item.id, target } : value);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const followTask = useEffectEvent((target: WorkbenchThreadTarget) => {
    activity?.setTarget(undefined);
    void openThreadTarget(target);
  });
  useEffect(() => {
    if (active && !compact && requestedTask) followTask(requestedTask);
  }, [active, compact, requestedTask]);
  const confirmLabel =
    confirmation?.kind === "delete"
      ? t("删除")
      : confirmation?.kind === "deleteSessions"
        ? t("删除全部会话")
        : t("移除工作区");
  const confirmTitle =
    confirmation?.kind === "delete"
      ? t("删除会话？")
      : t("{{action}}？", { action: confirmLabel });
  return (
    <div
      className={`workbench live-workbench global-workbench${compact ? " workbench-compact" : ""}`}
    >
      {active && trust && trust.view === view && trust.draft === draft && trust.library === library &&
        trust.pendingId === pendingSessions[draftKey] &&
        trust.provider === provider && draftPermission === "full-access" && (
          <WorkspaceTrustDialog
            sending
            permission="full-access"
            directory={trust.directory}
            disabled={!canSend}
            onCancel={() => setTrust(undefined)}
            onConfirm={(workExtensions) => {
              setTrust(undefined);
              send(trust.directory, workExtensions);
            }}
          />
        )}
      {!compact && <WorkbenchSidebar
        active={active}
        groups={groups}
        workspaceKey={selectedWorkspace}
        workspaceChoices={workspaces}
        sessionActions={sessionActions}
        busySessionId={view.kind === "thread" && busy ? current?.id : undefined}
        forking={forking}
        activeSessionId={view.kind === "thread" ? view.id : undefined}
        draftActive={view.kind === "new" && view.draftActive}
        loading={loading}
        adding={addingWorkspace}
        onAddWorkspace={() => void addWorkspace()}
        onNew={startNew}
        onOpen={openThread}
        onRenameWorkspace={(group) => openWorkspaceAction("rename", group)}
        onDeleteWorkspaceSessions={(group) => openWorkspaceAction("deleteSessions", group)}
        onRemoveWorkspace={(group) => openWorkspaceAction("remove", group)}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed(!sidebarCollapsed)}
        onQuickFind={onQuickFind}
        onLibrary={onLibrary}
        footer={
          <SidebarAppActions
            onSettings={onSettings}
            onGuide={() => setGuideOpen(true)}
            onAbout={onAbout}
            tour={false}
          />
        }
      >
        {navigation().map(({ kind, label, icon: Icon }) => (
          <Button
            key={kind}
            variant="ghost"
            className={`nav-item paper-nav-item ${view.kind === kind ? "active" : ""}`}
            aria-current={view.kind === kind ? "page" : undefined}
            title={sidebarCollapsed ? label : undefined}
            onClick={() => setView({ kind })}
          >
            <Icon aria-hidden="true" />
            <span className="nav-label">{label}</span>
          </Button>
        ))}
      </WorkbenchSidebar>}
      {!compact && !sidebarCollapsed && (
        <LibrarySidebarResizer
          setting="workbenchSidebarWidth"
          label={t("调整工作台侧栏宽度")}
        />
      )}
      <LayoutGroup id={layoutGroupId}>
      <main className="workbench-main">
        {loadError && (view.kind === "new" || view.kind === "thread") ? (
          <section
            className="workbench-island items-center justify-center gap-3"
            role="alert"
          >
            <p className="text-sm text-muted-foreground">
              {loadError}
              <StatusAction
                label={t("重试")}
                onClick={() =>
                  void refresh().catch((error: unknown) =>
                    setLoadError(errorMessage(error)),
                  )
                }
              />
            </p>
          </section>
        ) : view.kind === "new" ? (
          <section className="workbench-island" aria-label={t("新任务")} {...fileInput.drop}>
            <div className="workbench-new" ref={homeRef}>
              <header className="workbench-greeting">
                <WorkbenchLogo className="workbench-greeting-logo" />
                <h1>{t("今天我们来做点什么？")}</h1>
              </header>
              {composer(t("让 Agent 在书库和文库中查找、阅读、整理…"), true)}
              <div className="workbench-home-options">
                <WorkbenchWorkspaceMenu
                  groups={groups}
                  value={selectedWorkspace}
                  adding={addingWorkspace}
                  onChange={startNew}
                  onAdd={() => void addWorkspace()}
                />
                {!compact && selectedWorkspace === defaultWorkspaceKey && (
                  <OtherDrafts
                    store={composerStore}
                    current={draftKey}
                    onSelect={(id) =>
                      setView({ ...newTask, draftActive: true, draftId: id })
                    }
                  />
                )}
                <div className="ml-auto min-w-0">
                  <ModelSelector disabled={busy} onSettings={onSettings} />
                </div>
              </div>
              {!compact && running.length > 0 && (
                <section className="w-full" aria-label={t("进行中的任务")}>
                  <h3 className="paper-nav-heading px-0">{t("进行中")}</h3>
                  {running.map((item) => (
                    <Button
                      key={item.id}
                      variant="ghost"
                      className="nav-item"
                      onClick={() => openThread(item)}
                    >
                      <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />
                      <span className="truncate">{item.title}</span>
                    </Button>
                  ))}
                </section>
              )}
              {!compact && (
                <WorkbenchRecentArtifacts
                  items={artifacts.data ?? []}
                  onOpen={openArtifact}
                  onViewAll={() => setView({ kind: "artifacts" })}
                />
              )}
            </div>
          </section>
        ) : view.kind === "schedules" ? (
          <WorkbenchAutomations
            items={automations.data}
            error={automations.error}
            refresh={() => {
              automations.refresh();
              artifacts.refresh();
            }}
            selectedId={view.id}
            runId={view.runId}
            workspaces={workspaces}
            sessions={loading ? undefined : sessions}
            documents={documents}
            config={aiConfig ?? undefined}
            artifacts={artifacts.data}
            onSelect={(id, runId) => setView({ kind: "schedules", id, runId })}
            onCreate={() => createAutomation(false)}
            createPanel={
              view.creating && newAutomation ? (
                <WorkbenchAutomationEditor
                  initial={newAutomation}
                  workspaces={workspaces}
                  documents={documents}
                  config={aiConfig ?? undefined}
                  onDraftChange={setNewAutomation}
                  saveStatus={automationSave}
                  onClose={() => {
                    setNewAutomation(undefined);
                    setAutomationSave(undefined);
                    setView(
                      automationDraftOrigin.current ?? { kind: "schedules" },
                    );
                    automationDraftOrigin.current = undefined;
                  }}
                  onSave={async (input) => {
                    setAutomationSave({ pending: true });
                    try {
                      const item = await api.createWorkbenchAutomation(input);
                      setNewAutomation(undefined);
                      setAutomationSave(undefined);
                      automationDraftOrigin.current = undefined;
                      automations.refresh();
                      setView((current) =>
                        current.kind === "schedules" && current.creating
                          ? { kind: "schedules", id: item.id }
                          : current,
                      );
                    } catch (error) {
                      setAutomationSave({ error: errorMessage(error) });
                    }
                  }}
                />
              ) : undefined
            }
            onOpenThread={(target) => void openThreadTarget(target)}
            onOpenArtifact={openArtifact}
          />
        ) : view.kind === "artifacts" ? (
          <WorkbenchArtifacts
            items={artifacts.data}
            error={artifacts.error}
            retry={artifacts.refresh}
            selectedId={view.id}
            onSelect={(id) => setView({ kind: "artifacts", id })}
            defaultWorkspace={defaultWorkspace && { id: defaultWorkspace.id, name: defaultWorkspace.name }}
            onDeleted={({ id, messageId }) => {
              artifacts.update((items) => items.filter((item) => item.id !== id));
              setView((current) =>
                current.kind === "artifacts" && current.id === id
                  ? { kind: "artifacts" }
                  : current,
              );
              if (!messageId) return;
              const approval = reportApprovals[messageId];
              if (approval && "snapshot" in approval && approval.snapshot.id === id) {
                approvalLocks.current.delete(messageId);
                setReportApprovals((previous) => ({ ...previous, [messageId]: undefined }));
              }
            }}
            onOpenThread={(target) => void openThreadTarget(target)}
          />
        ) : current && session ? (
          <div className="workbench-thread">
            <section
              className="workbench-island workbench-thread-island"
              aria-label={t("任务对话")}
            >
              {!compact && <header className="workbench-header">
                <h2
                  className="min-w-0 truncate text-sm font-medium"
                  title={current.title}
                >
                  {current.title}
                </h2>
                <div className="flex shrink-0 items-center gap-1">
                  {libraries.map((library) => (
                    <Badge
                      key={library}
                      variant="secondary"
                      className="hidden gap-1 sm:inline-flex"
                    >
                      <LibraryIcon library={library} />
                      {libraryModes[library].short}
                    </Badge>
                  ))}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("从对话创建自动化任务")}
                    title={t("从对话创建自动化任务")}
                    onClick={() => createAutomation(true)}
                  >
                    <CalendarClock />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("上下文")}
                    title={t("上下文")}
                    aria-pressed={showContext}
                    onClick={() => setShowContext(!showContext)}
                  >
                    <PanelRight />
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t("更多会话操作")}
                        />
                      }
                    >
                      <MoreHorizontal />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className="workbench-action-menu"
                    >
                      <WorkbenchSessionMenuItems
                        kind="dropdown"
                        session={current}
                        actions={sessionActions}
                        moveChoices={workspaces.filter(
                          ({ directory }) =>
                            directory !==
                            (current.workDirectory ??
                              defaultWorkspace?.directory),
                        )}
                        busy={busy}
                        forking={forking}
                      />
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </header>}
              <div className="ai-panel" ref={threadHost} {...fileInput.drop}>
                <AssistantPanel
                  key={session.sessionId}
                  session={session}
                  empty={null}
                  libraryResourcesFromTurnOnly
                  extras={(message) => (
                    <WorkbenchTurnExtras
                      message={message}
                      latestDraft={message.id === latestDraftId}
                      approval={reportApprovals[message.id]}
                      folderApproval={folderApprovals[message.id]}
                      busy={busy}
                      run={messageRuns.get(message.id)}
                      artifacts={threadArtifacts}
                      onApprove={() => void approveReport(message.id)}
                      onApplyFolderPlan={() => void applyFolderPlan(message.id)}
                      onOpenArtifact={openArtifact}
                      onOpenRun={openAutomationRun}
                    />
                  )}
                  references={(message) => <ChatFileList items={message.attachments} />}
                  regenerateDisabled={!provider || busy || aiModelSaving || scheduledRun}
                  onRegenerate={() =>
                    void session
                      .regenerate(provider)
                      .catch((error: unknown) =>
                        toast.error(errorMessage(error)),
                      )
                  }
                />
                <div className="workbench-compose-dock">
                  {composer(t("继续追问，或让 Agent 接着处理…"))}
                </div>
              </div>
            </section>
            {showContext && (
              <WorkbenchContext
                key={current.id}
                chat={chat}
                artifacts={threadArtifacts}
                artifactError={artifacts.error}
                retryArtifacts={artifacts.refresh}
                runs={sessionRuns.data}
                runsError={sessionRuns.error}
                retryRuns={sessionRuns.refresh}
                onOpenArtifact={openArtifact}
                onOpenRun={openAutomationRun}
              />
            )}
          </div>
        ) : (
          <section className="workbench-island items-center justify-center gap-3">
            <p className="text-sm text-muted-foreground">
              {loading ? t("正在加载任务…") : t("任务已不存在")}
            </p>
            {!loading && (
              <Button variant="outline" onClick={() => setView(newTask)}>
                {t("新任务")}
              </Button>
            )}
          </section>
        )}
      </main>
      </LayoutGroup>
      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("工作台指南")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("工作台指南还在编写中。")}
          </p>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!rename}
        onOpenChange={(open) => {
          if (!open && !saving) setRename(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {rename?.kind === "workspace"
                ? t("重命名工作区")
                : t("重命名任务")}
            </DialogTitle>
          </DialogHeader>
          <Input
            aria-label={
              rename?.kind === "workspace" ? t("工作区名称") : t("任务名称")
            }
            value={rename?.title ?? ""}
            maxLength={80}
            onChange={(event) => {
              if (rename) setRename({ ...rename, title: event.target.value });
            }}
          />
          <DialogFooter variant="action">
            <Button
              onClick={() => void saveRename()}
              disabled={saving || !rename?.title.trim()}
            >
              {t("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open && !saving) setConfirmation(undefined);
        }}
      >
        <AlertDialogContent showCloseButton={!saving}>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation?.kind === "delete"
                ? t("“{{title}}”中的所有对话将被删除，且无法恢复。", { title: confirmation.name })
                : confirmation?.kind === "deleteSessions"
                  ? t("「{{name}}」中的所有工作台会话将被删除，且无法恢复。目录和文件不受影响。", { name: confirmation.name })
                  : confirmation &&
                    t("从列表移除「{{name}}」，不会删除目录或文件。仍有关联会话时，请先将会话移到其他工作区。", { name: confirmation.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="action">
            <AlertDialogAction
              variant={confirmation?.kind === "remove" ? "default" : "destructive"}
              onClick={(event) => {
                event.preventDefault();
                void confirmChange();
              }}
              disabled={saving}
            >
              {saving && confirmation?.kind !== "remove" ? t("删除中…") : confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function OtherDrafts({ store, current, onSelect }: {
  store: WorkbenchComposerStore;
  current: string;
  onSelect: (id?: string) => void;
}) {
  const drafts = useStore(store, (state) => state.drafts);
  const others = Object.entries(drafts).filter(([key, draft]) =>
    key !== current && (key === "new:" || key.startsWith("draft:")) &&
    (draft?.prompt || draft?.files?.length || draft?.documentIds.length),
  );
  if (!others.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" />}>
        {t("其他草稿")}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="workbench-action-menu">
        {others.map(([key, draft]) => (
          <DropdownMenuItem
            key={key}
            onClick={() => onSelect(key === "new:" ? undefined : key)}
          >
            <span className="truncate">{draft?.prompt.trim() || t("新会话")}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function groupWorkbenchSessions(
  workspaces: Workspace[],
  defaultWorkspace: Workspace | undefined,
  recent: DocumentChatSession[],
) {
  const groupsByKey = new Map<string, WorkbenchWorkspaceGroup>();
  groupsByKey.set(defaultWorkspaceKey, {
    key: defaultWorkspaceKey,
    id: defaultWorkspace?.id,
    isDefault: true,
    name: defaultWorkspace?.name ?? t("默认工作区"),
    directory: defaultWorkspace?.directory,
    sessions: [],
  });
  for (const workspace of workspaces) {
    if (workspace.isDefault) continue;
    groupsByKey.set(workspace.directory, {
      key: workspace.directory,
      id: workspace.id,
      name: workspace.name,
      directory: workspace.directory,
      sessions: [],
    });
  }
  for (const item of recent) {
    const key = workspaceKey(item.workDirectory, defaultWorkspace?.directory);
    let group = groupsByKey.get(key);
    if (!group) {
      group = {
        key,
        name: key.split(/[/\\]/).filter(Boolean).at(-1) || key,
        directory: key,
        sessions: [],
      };
      groupsByKey.set(key, group);
    }
    group.sessions.push(item);
  }
  return [...groupsByKey.values()];
}

function previousQuestion(messages: Message[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role === "user") return message;
  }
}

function sessionDraft(chat: ChatSnapshot): WorkbenchDraft {
  const message = previousQuestion(chat.messages);
  return message ? {
    prompt: "",
    documentIds: message.documentIds ?? [],
  } : defaultDraft;
}

function WorkbenchContext({
  chat,
  artifacts,
  artifactError,
  retryArtifacts,
  runs,
  runsError,
  retryRuns,
  onOpenArtifact,
  onOpenRun,
}: {
  chat: ChatSnapshot;
  artifacts?: WorkbenchArtifact[];
  artifactError?: string;
  retryArtifacts: () => void;
  runs?: WorkbenchAutomationRun[];
  runsError?: string;
  retryRuns: () => void;
  onOpenArtifact: (id: string) => void;
  onOpenRun: (run: WorkbenchAutomationRun) => void;
}) {
  const messages = chat.messages;
  const pendingTools = chat.pending?.tools;
  const resources = useMemo(() => {
    const items = new Map<string, LibraryResourceRef>();
    const collect = (tools?: ToolActivity[]) => {
      for (const tool of tools ?? [])
        for (const resource of tool.resources ?? [])
          items.set(resource.id, resource);
    };
    for (const message of messages) collect(message.tools);
    collect(pendingTools);
    return [...items.values()];
  }, [messages, pendingTools]);
  return (
    <aside className="workbench-context" aria-label={t("任务上下文")}>
      <section>
        <h3 className="workbench-context-heading">{t("产出")}</h3>
        {artifactError && (
          <DeliveryError error={artifactError} retry={retryArtifacts} />
        )}
        {artifacts?.length
          ? artifacts.map((item) => (
              <ArtifactLink key={item.id} item={item} onOpen={onOpenArtifact} />
            ))
          : !artifactError && (
              <p className="text-muted-foreground">
                {artifacts ? t("暂无产出") : t("正在加载产出…")}
              </p>
            )}
      </section>
      {(runsError || !!runs?.length) && (
        <section>
          <h3 className="workbench-context-heading">{t("自动化运行")}</h3>
          {runsError && <DeliveryError error={runsError} retry={retryRuns} />}
          {runs?.map((run) => (
            <Button
              key={run.id}
              size="sm"
              variant="ghost"
              className="w-full justify-start"
              onClick={() => onOpenRun(run)}
            >
              <CalendarClock />
              {automationRunStatus()[run.status]} ·{" "}
              {deliveryTime(run.startedAt ?? run.scheduledAt)}
            </Button>
          ))}
        </section>
      )}
      <hr className="workbench-context-divider" />
      <section>
        <h3 className="workbench-context-heading">{t("参考资料")}</h3>
        {resources.length ? (
          <GroupedLibraryResourceLinks resources={resources} />
        ) : (
          <p className="text-muted-foreground">{t("暂无参考资料")}</p>
        )}
      </section>
    </aside>
  );
}

function WorkbenchTurnExtras({
  message,
  latestDraft,
  approval,
  folderApproval,
  busy,
  run,
  artifacts,
  onApprove,
  onApplyFolderPlan,
  onOpenArtifact,
  onOpenRun,
}: {
  message: Message;
  latestDraft: boolean;
  approval?: ReportApproval;
  folderApproval?: FolderApproval;
  busy: boolean;
  run?: WorkbenchAutomationRun;
  artifacts?: WorkbenchArtifact[];
  onApprove: () => void;
  onApplyFolderPlan: () => void;
  onOpenArtifact: (id: string) => void;
  onOpenRun: (run: WorkbenchAutomationRun) => void;
}) {
  if (message.role === "user")
    return (
      run && (
        <Button
          variant="ghost"
          size="xs"
          className="mt-1"
          onClick={() => onOpenRun(run)}
        >
          <CalendarClock />
          {t("自动化运行")} · {automationRunStatus()[run.status]}
        </Button>
      )
    );
  const items =
    artifacts?.filter(
      (item) =>
        item.messageId === message.id ||
        (!item.messageId && run?.chatRunId && item.chatRunId === run.chatRunId),
    ) ?? [];
  const snapshot =
    approval && "snapshot" in approval ? approval.snapshot : undefined;
  if (snapshot && !items.some((item) => item.id === snapshot.id))
    items.push(snapshot);
  const draft = message.workbenchReportDraft;
  const folderPlan =
    folderApproval && "plan" in folderApproval
      ? folderApproval.plan
      : message.workbenchFolderPlan;
  const saved =
    (!artifacts && !!draft?.published) || items.some((item) => item.kind === "markdown");
  if (!draft && !folderPlan && !items.length) return null;
  return (
    <>
      {folderPlan && (
        <WorkbenchFolderReview
          plan={folderPlan}
          busy={busy}
          pending={!!folderApproval && "pending" in folderApproval}
          error={
            folderApproval && "error" in folderApproval
              ? folderApproval.error
              : undefined
          }
          onApply={onApplyFolderPlan}
        />
      )}
      {draft && (
        <WorkbenchReportReview
          draft={draft}
          saved={saved}
          latest={latestDraft}
          busy={busy}
          approval={approval}
          onApprove={onApprove}
        />
      )}
      {items.length > 0 && (
        <div className="mt-2 grid justify-items-start gap-1">
          {items.map((item) => (
            <ArtifactLink key={item.id} item={item} onOpen={onOpenArtifact} />
          ))}
        </div>
      )}
    </>
  );
}

function WorkbenchReportReview({
  draft,
  saved,
  latest,
  busy,
  approval,
  onApprove,
}: {
  draft: NonNullable<Message["workbenchReportDraft"]>;
  saved: boolean;
  latest: boolean;
  busy: boolean;
  approval?: ReportApproval;
  onApprove: () => void;
}) {
  const titleId = useId();
  const pending = approval && "pending" in approval;
  const error = approval && "error" in approval ? approval.error : undefined;
  return (
    <section className="workbench-report-review" aria-labelledby={titleId}>
      <header>
        <Badge variant="secondary">
          {saved ? t("已保存报告") : latest ? t("报告草稿") : t("旧版报告草稿")}
        </Badge>
        <h3 id={titleId}>{draft.title}</h3>
      </header>
      <Suspense
        fallback={
          <div className="whitespace-pre-wrap break-words">{draft.content}</div>
        }
      >
        <LibraryResourceScope resources={draft.resources}>
          <MessageMarkdown content={draft.content} animated={false} />
        </LibraryResourceScope>
      </Suspense>
      {latest && !saved && (
        <footer>
          <p>{t("可在下方输入修改意见。")}</p>
          <Button
            className="justify-self-start"
            size="sm"
            disabled={busy || pending}
            onClick={onApprove}
          >
            {pending ? t("正在保存…") : t("确认保存")}
          </Button>
          {error && <DeliveryError error={error} />}
        </footer>
      )}
    </section>
  );
}
