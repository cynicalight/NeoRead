import {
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
  Filter,
  LoaderCircle,
  MessageSquareDashed,
  MoreHorizontal,
  PanelRight,
  Puzzle,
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
  Message,
  WorkbenchAutomationInput,
  WorkbenchAutomationRun,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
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
import { ModelSelector } from "../ModelSelector";
import { WorkbenchLogo } from "../LibraryWorkbenchButton";
import {
  libraryMode,
  refreshAIConfig,
  useReaderStore,
} from "../store";
import { ChatView } from "../chat/ChatView";
import { ChatDocumentPicker } from "../chat/ChatDocumentPicker";
import { chatFileInput } from "../chat/chat-files";
import { ChatContext } from "../chat/ChatContext";
import { SideChatDrawer } from "../chat/SideChatDrawer";
import type { ChatSnapshot } from "../chat/chat-session";
import { getChatSession, notifyChatSessionsChanged, subscribeChatSessions } from "../chat/session-registry";
import { clearSentText, sendChatInstruction, startChatTurn } from "../chat/send-turn";
import { WorkspaceTrustDialog } from "../chat/WorkspacePermissionPicker";
import { SidebarAppActions } from "../SidebarAppActions";
import { LibrarySidebarResizer } from "../LibrarySidebarResizer";
import {
  WorkbenchRecentArtifacts,
  WorkbenchWorkspaceMenu,
} from "./WorkbenchHome";
import { ChatComposer, type WorkbenchSuggestion } from "../chat/ChatComposer";
import type { ChatDraft } from "../chat/chat-draft";
import type { WorkbenchComposerStore } from "./composer-store";
import { closeQuickChat } from "./quick-chat";
import {
  WorkbenchSidebar,
  type WorkbenchWorkspaceGroup,
} from "./WorkbenchSidebar";
import {
  WorkbenchSessionMenuItems,
  type WorkbenchSessionActions,
} from "./WorkbenchSessionMenu";
import { WorkbenchArtifacts } from "./WorkbenchArtifacts";
import { WorkbenchPlugins } from "./WorkbenchPlugins";
import { WorkbenchAutomations } from "./WorkbenchAutomations";
import { WorkbenchAutomationEditor } from "./WorkbenchAutomationEditor";
import { automationDefaults } from "./workbench-automation-config";
import {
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

type View =
  | { kind: "new"; workspaceKey: string; draftActive: boolean; draftId?: string }
  | { kind: "schedules"; id?: string; runId?: string; creating?: true }
  | { kind: "artifacts"; id?: string }
  | { kind: "plugins"; origin: Extract<View, { kind: "new" | "thread" }>; draftKey: string }
  | { kind: "thread"; id: string; target?: WorkbenchThreadTarget };
type Workspace = Awaited<ReturnType<typeof api.chatWorkspaces>>[number];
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

const defaultDraft: ChatDraft = { prompt: "" };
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
    { kind: "plugins", label: t("插件"), icon: Puzzle },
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
  const library = useReaderStore((s) => libraryMode(s.libraryPreferences));
  const [documentFilter, setDocumentFilter] = useState<string>();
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
  const [sideChatOpen, setSideChatOpen] = useState(false);
  const [sideChatQuote, setSideChatQuote] = useState<string>();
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
  const artifacts = useWorkbenchArtifacts(active);
  const automations = useWorkbenchAutomationCatalog(active && view.kind === "schedules");
  const sessionRuns = useWorkbenchSessionRuns(active && view.kind === "thread" ? view.id : undefined);
  const defaultWorkspace = workspaces.find((workspace) => workspace.isDefault);
  const pendingSessions = useStore(composerStore, (state) => state.pendingSessions);
  // A new task must never adopt another view's empty session or its permissions.
  const current = view.kind === "thread" ? sessions.find((s) => s.id === view.id) : undefined;
  const reportSession = useEffectEvent((id?: string, title?: string) =>
    onSessionChange?.(id ? { id, title: title ?? "" } : undefined),
  );
  const shownId = view.kind === "thread" ? view.id : undefined;
  const shownTitle = view.kind === "thread" ? current?.title : undefined;
  useEffect(() => reportSession(shownId, shownTitle), [shownId, shownTitle]);
  useEffect(() => {
    setSideChatOpen(false);
    setSideChatQuote(undefined);
  }, [current?.id]);
  const session =
    view.kind === "thread" && current
      ? getChatSession(current.id)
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
    const unsubscribe = subscribeChatSessions(() => {
      void refresh().catch((error: unknown) => {
        if (alive) setLoadError(errorMessage(error));
      });
    });
    return () => {
      unsubscribe();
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
  const drafts = useStore(composerStore, (state) => state.drafts);
  const activeTurnId = chat.busy || chat.messages.length ? current?.id : undefined;
  const recent = useMemo(
    () =>
      sessions
        .filter((s) => {
          if (documentFilter && !s.relatedDocumentIds?.includes(documentFilter) && s.documentId !== documentFilter) return false;
          if (s.hasMessages !== false || s.latestRun?.status === "running" || s.id === activeTurnId) return true;
          const draft = drafts[s.id];
          return draft?.prompt || draft?.files?.length || draft?.skill;
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [sessions, documentFilter, activeTurnId, drafts],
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
  const draft = drafts[draftKey] ?? defaultDraft;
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
  const changeDraft = (value: ChatDraft) =>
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
    });
  };
  const threadArtifacts = useMemo(
    () =>
      view.kind === "thread"
        ? artifacts.data?.filter((item) => item.sessionId === view.id)
        : undefined,
    [artifacts.data, view],
  );

  const remember = (value: DocumentChatSession) => {
    invalidateCatalog();
    notifyChatSessionsChanged();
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
    draft: ChatDraft;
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
    notifyChatSessionsChanged();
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
      const turn = await startChatTurn({
        draft,
        provider,
        webSearch: aiConfig?.webSearch,
        prepareSession: () => prepareSession(pending, trustedDirectory, workExtensions),
      });
      if (!turn) return;
      void turn.done.catch((error: unknown) => toast.error(errorMessage(error)));
      const taskView = view;
      setView((present) =>
        present === taskView ? { kind: "thread", id: turn.id } : present,
      );
      composerStore.setState((state) => {
        const clearSent = (value: ChatDraft) => ({
          ...clearSentText(value, draft),
          files: value.files?.filter(item => !draft.files?.includes(item)),
        });
        if (view.kind !== "new") {
          const latest = state.drafts[draftKey];
          if (!latest) return state;
          return { drafts: { ...state.drafts, [draftKey]: clearSent(latest) } };
        }
        const { [draftKey]: sent, ...drafts } = state.drafts;
        if (sent && sent !== draft) drafts[draftKey] = clearSent(sent);
        drafts[turn.id] ??= clearSent(draft);
        const { [draftKey]: _prepared, ...pendingSessions } = state.pendingSessions;
        return { drafts, pendingSessions };
      });
    });
  };
  const sendInstruction = async () => {
    if (!session || composerStore.getState().instructionRequests.has(draftKey)) return;
    const sent = await sendChatInstruction(session, draft.prompt, (pending) => {
      composerStore.setState(({ instructionRequests }) => {
        const next = new Set(instructionRequests);
        if (pending) next.add(draftKey);
        else next.delete(draftKey);
        return { instructionRequests: next };
      });
    });
    if (!sent) return;
    composerStore.setState((state) => {
      const latest = state.drafts[draftKey];
      return latest?.prompt === draft.prompt
        ? { drafts: { ...state.drafts, [draftKey]: { ...latest, prompt: "" } } }
        : state;
    });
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
        notifyChatSessionsChanged();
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
        void refresh()
          .catch((error: unknown) => toast.error(errorMessage(error)))
          .finally(notifyChatSessionsChanged);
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
    <ChatComposer
      modelOutside={home}
      workspaceId={workspaces.find((item) => item.directory === selectedWorkspace)?.id}
      suggestions={home ? suggestions(library) : undefined}
      onNew={() => startNew(selectedWorkspace)}
      onExit={() => {
        if (compact) closeQuickChat();
        else if (onLibrary) onLibrary();
        else useReaderStore.getState().open(null);
      }}
      onRefresh={async () => {
        await Promise.all([refresh(), refreshWorkspaces(AbortSignal.timeout(15_000))]);
      }}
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
      session={current}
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
    if (target.artifactId) openArtifact(target.artifactId);
    else if (target.automationRun) openAutomationRun(target.automationRun);
    else void openThreadTarget(target);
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
        onDeleteWorkspaceSessions={documentFilter
          ? undefined
          : (group) => openWorkspaceAction("deleteSessions", group)}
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
        <ChatDocumentPicker documents={documents} title={t("按文档筛选会话")} value={documentFilter}
          onPick={(id) => setDocumentFilter(id === documentFilter ? undefined : id)}
          trigger={<Button variant="ghost" className="nav-item paper-nav-item" aria-label={t("按文档筛选会话")} aria-pressed={!!documentFilter}>
            <Filter aria-hidden="true" />
            <span className="nav-label truncate">{documentFilter
              ? documents.find((doc) => doc.id === documentFilter)?.title ?? t("已移除文档")
              : t("全部文档")}</span>
          </Button>}>
          {documentFilter && <Button size="sm" variant="secondary" onClick={() => setDocumentFilter(undefined)}>{t("全部文档")}</Button>}
        </ChatDocumentPicker>
        {navigation().map(({ kind, label, icon: Icon }) => (
          <Button
            key={kind}
            variant="ghost"
            className={`nav-item paper-nav-item ${view.kind === kind ? "active" : ""}`}
            aria-current={view.kind === kind ? "page" : undefined}
            title={sidebarCollapsed ? label : undefined}
            onClick={() => {
              if (kind !== "plugins") setView({ kind });
              else if (view.kind !== "plugins") setView({
                kind,
                origin: view.kind === "new" || view.kind === "thread" ? view : newTask,
                draftKey,
              });
            }}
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
        ) : view.kind === "plugins" ? (
          <WorkbenchPlugins
            onTry={(skill) => {
              composerStore.setState(({ drafts }) => ({
                drafts: {
                  ...drafts,
                  [view.draftKey]: { ...(drafts[view.draftKey] ?? defaultDraft), skill },
                },
              }));
              setView(view.origin);
            }}
          />
        ) : view.kind === "artifacts" ? (
          <WorkbenchArtifacts
            items={artifacts.data}
            error={artifacts.error}
            retry={artifacts.refresh}
            selectedId={view.id}
            onSelect={(id) => setView({ kind: "artifacts", id })}
            defaultWorkspace={defaultWorkspace && { id: defaultWorkspace.id, name: defaultWorkspace.name }}
            onDeleted={({ id }) => {
              artifacts.update((items) => items.filter((item) => item.id !== id));
              setView((current) =>
                current.kind === "artifacts" && current.id === id
                  ? { kind: "artifacts" }
                  : current,
              );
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
                  <Button
                    variant={sideChatOpen ? "secondary" : "ghost"}
                    size="icon-sm"
                    aria-label={t("临时支线提问")}
                    title={t("临时支线提问")}
                    aria-pressed={sideChatOpen}
                    onClick={() => {
                      setSideChatQuote(undefined);
                      setSideChatOpen((open) => !open);
                    }}
                  >
                    <MessageSquareDashed />
                  </Button>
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
                <ChatView
                  key={session.sessionId}
                  session={session}
                  chat={chat}
                  busy={busy}
                  artifacts={artifacts}
                  sessionRuns={sessionRuns}
                  onOpenArtifact={openArtifact}
                  onOpenRun={openAutomationRun}
                  onSideChatAnswer={
                    !compact
                      ? (text) => {
                          setSideChatQuote(text);
                          setSideChatOpen(true);
                        }
                      : undefined
                  }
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
                <SideChatDrawer
                  open={sideChatOpen && !compact && !!current}
                  onClose={() => {
                    setSideChatOpen(false);
                    setSideChatQuote(undefined);
                  }}
                  sessionId={current.id}
                  parentMessages={chat.messages}
                  parentLoaded={chat.loaded && session?.sessionId === current.id}
                  originDocumentId={current.documentId || undefined}
                  provider={provider}
                  webSearch={aiConfig?.webSearch}
                  initialQuote={sideChatQuote}
                />
              </div>
            </section>
            {showContext && (
              <ChatContext
                sessionId={current.id}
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
                  ? t("「{{name}}」中的全部会话将被删除，包括阅读器中的会话，且无法恢复。目录和文件不受影响。", { name: confirmation.name })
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
    (draft?.prompt || draft?.files?.length || draft?.skill),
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
