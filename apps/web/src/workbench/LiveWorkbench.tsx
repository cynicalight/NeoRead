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
  BookOpen,
  CalendarClock,
  FileText,
  LoaderCircle,
  MoreHorizontal,
  PanelRight,
  Sparkles,
} from "lucide-react";
import { api } from "@neoread/api";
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
  AlertDialogCancel,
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
import { SidebarAppActions } from "../SidebarAppActions";
import {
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
import { WorkbenchMascot } from "./WorkbenchMascot";
import { WorkbenchComposer, type WorkbenchDraft } from "./WorkbenchComposer";
import { ResearchProjects, useResearchInbox } from "./ResearchProjects";
import { createWorkbenchComposerStore, type WorkbenchComposerStore } from "./composer-store";
import {
  WorkbenchSidebar,
  type WorkbenchWorkspaceGroup,
  type SessionFilter,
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
import { ActivityContext, useViewedTask } from "./workbench-activity";
import "./workbench.css";

const MessageMarkdown = lazy(() =>
  import("../chat/MessageMarkdown").then(({ MessageMarkdown }) => ({
    default: MessageMarkdown,
  })),
);

type View =
  | {
      kind: "new";
      workspaceKey: string;
      draftActive: boolean;
      research?: {
        id: string;
        version: number;
        draft: WorkbenchDraft;
        composer: WorkbenchComposerStore;
        sources: [string, string][];
      };
    }
  | { kind: "research"; id?: string; question?: string }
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
type WorkspaceConfirmation = "archive" | "remove";
type Confirmation = {
  kind: WorkspaceConfirmation;
  id: string;
  name: string;
  key: string;
};
const defaultWorkspaceKey = "";
const unregisteredAutomationWorkspace = "__unregistered_workspace__";
const newTask: View = {
  kind: "new",
  workspaceKey: defaultWorkspaceKey,
  draftActive: false,
};

function workspaceKey(directory?: string, defaultDirectory?: string) {
  return directory && directory !== defaultDirectory
    ? directory
    : defaultWorkspaceKey;
}

const defaultDraft: WorkbenchDraft = {
  prompt: "",
  libraries: ["books", "papers"],
  documentIds: [],
};
const emptyChat: ChatSnapshot = {
  messages: [],
  messageKeys: {},
  archived: [],
  busy: false,
  loaded: false,
};
const noSubscription = () => () => {};
const emptySnapshot = () => emptyChat;
const suggestions = (): { title: string; libraries: LibraryMode[] }[] => [
  { title: t("把本周导入的论文按主题归类"), libraries: ["papers"] },
  { title: t("从书库里找出讲解一个概念的章节"), libraries: ["books"] },
  { title: t("对比两篇论文的方法和实验"), libraries: ["papers"] },
  { title: t("根据我的批注整理复习提纲"), libraries: ["books", "papers"] },
];
const navigation = () =>
  [
    { kind: "research", label: t("研究项目"), icon: BookOpen },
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
}: {
  active: boolean;
  composerStore: WorkbenchComposerStore;
  onSettings: () => void;
  onAbout: () => void;
}) {
  const documents = useReaderStore((s) => s.documents);
  const aiConfig = useReaderStore((s) => s.aiConfig);
  const aiModelSaving = useReaderStore((s) => s.aiModelSaving);
  const provider = aiConfig?.primary ?? "";
  const [view, setView] = useState<View>(newTask);
  const [sessions, setSessions] = useState<DocumentChatSession[]>([]);
  const [sessionFilter, setSessionFilter] = useState<SessionFilter>("hide");
  const [forking, setForking] = useState(false);
  const forkInFlight = useRef(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [showContext, setShowContext] = useState(true);
  const [newAutomation, setNewAutomation] =
    useState<WorkbenchAutomationInput>();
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
  const [folderApprovals, setFolderApprovals] = useState<
    Partial<Record<string, FolderApproval>>
  >({});
  const inbox = useResearchInbox(active);
  const artifacts = useWorkbenchArtifacts(active && view.kind !== "new");
  const automations = useWorkbenchAutomationCatalog(
    active && view.kind === "schedules",
  );
  const sessionRuns = useWorkbenchSessionRuns(
    active && view.kind === "thread" ? view.id : undefined,
  );
  const defaultWorkspace = workspaces.find((workspace) => workspace.isDefault);
  const current =
    view.kind === "thread"
      ? sessions.find((s) => s.id === view.id)
      : view.kind === "new" && !view.research
        ? sessions.find(
            (s) =>
              s.title === "新会话" &&
              !s.latestRun &&
              !s.archived &&
              workspaceKey(s.workDirectory, defaultWorkspace?.directory) ===
                view.workspaceKey,
          )
        : undefined;
  const session =
    view.kind === "thread" && current && !current.archived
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
    const items = await api.chatSessions("", AbortSignal.timeout(15_000));
    if (serial === catalogSerial.current) {
      setSessions(items);
      setLoading(false);
      setLoadError("");
    }
    return items;
  }, []);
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
  const lastQuestion = previousQuestion(chat.messages)?.content.trim();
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
  const running = recent.filter(
    (s) => !s.archived && s.latestRun?.status === "running",
  );
  const groups = groupWorkbenchSessions(workspaces, defaultWorkspace, recent);
  const selectedWorkspace =
    view.kind === "new"
      ? view.workspaceKey
      : workspaceKey(current?.workDirectory, defaultWorkspace?.directory);
  // Archiving the open thread (including via another window) clears its view
  // without creating or selecting a new draft in the sidebar.
  if (view.kind === "thread" && current?.archived) {
    setView({
      kind: "new",
      workspaceKey: selectedWorkspace,
      draftActive: false,
    });
  }
  const draftKey =
    view.kind === "thread" ? view.id : `new:${selectedWorkspace}`;
  const research = view.kind === "new" ? view.research : undefined;
  // Editing a research question must neither replace the view during send
  // nor overwrite the workspace's unsent scratch draft.
  const draftStore = research?.composer ?? composerStore;
  const storedDraft = useStore(draftStore, (state) => state.drafts[draftKey]);
  const draft = storedDraft ?? research?.draft ??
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
    draftStore.setState(({ drafts }) => ({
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
      libraries: draft.libraries,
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
      !current ||
      current.archived ||
      !session ||
      busy ||
      composerStore.getState().preparing ||
      folderApprovalLocks.current.has(messageId)
    )
      return;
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
  const prepareSession = async () => {
    if (current) return current;
    const chosen = workspaces.find(
      (workspace) => workspace.directory === selectedWorkspace,
    );
    if (selectedWorkspace && !chosen)
      throw new Error(t("工作区已不可用，请选择其他工作区。"));
    const created = chosen
      ? await api.createChatSession("", provider, undefined, chosen.id)
      : await api.createChatSession("", provider);
    if (!chosen && !defaultWorkspace && created.workDirectory) {
      void refreshWorkspaces(AbortSignal.timeout(15_000)).catch(
        (error: unknown) => toast.error(errorMessage(error)),
      );
    }
    remember(created);
    return created;
  };
  const fileInput = chatFileInput(draft.files ?? [], files => changeDraft({ ...draft, files }), busy);
  const send = () => {
    if (!canSend) return;
    if (
      draft.documentIds.some(
        (id) =>
          !documents.some(
            (document) =>
              document.id === id && draft.libraries.includes(document.library),
          ),
      )
    ) {
      toast.error(t("所选文档已移动或不可用，请检查本轮范围。"));
      return;
    }
    void withPreparation(async () => {
      const uploads = await prepareChatFiles(draft.files ?? []);
      if (research) {
        const catalog = await api.researchProjects();
        const project = catalog.projects.find(p => p.id === research.id);
        if (project?.version !== research.version || !draft.documentIds.length || research.sources.some(([id, rev]) => catalog.revisions[id] !== rev))
          throw new Error(t("项目范围或记忆已更改，请从研究项目重新提问。"));
      }
      const record = await prepareSession();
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
        if (research) {
          const latest = draftStore.getState().drafts[draftKey] ?? draft;
          return { drafts: { ...state.drafts, [record.id]: clearSent(latest) } };
        }
        if (view.kind !== "new") {
          const latest = state.drafts[draftKey];
          if (!latest) return state;
          return { drafts: { ...state.drafts, [draftKey]: clearSent(latest) } };
        }
        const { [draftKey]: sent, ...drafts } = state.drafts;
        if (sent && sent !== draft) drafts[draftKey] = clearSent(sent);
        drafts[record.id] ??= clearSent(draft);
        return { drafts };
      });
      void controller
        .send({
          provider,
          prompt: draft.prompt.trim() || t("请分析这些附件。"),
          context: "",
          references: [],
          attachments: uploads,
          libraries: draft.libraries,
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
      if (kind === "archive") {
        const { archived } = await api.archiveChatWorkspaceSessions(id);
        void refresh().catch((error: unknown) =>
          toast.error(errorMessage(error)),
        );
        toast.success(
          archived
            ? t("已归档 {{count}} 个会话", { count: archived })
            : t("没有待归档的会话"),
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
  const toggleArchive = (item: DocumentChatSession) => {
    if (
      !item.archived &&
      (item.latestRun?.status === "running" ||
        (item.id === current?.id && busy))
    ) {
      toast.info(t("请先停止生成，再归档会话。"));
      return;
    }
    void saveSession(item, { archived: !item.archived });
  };
  const composer = (placeholder: string) => (
    <WorkbenchComposer
      documents={documents}
      draft={draft}
      fixedScope={!!research}
      onChange={changeDraft}
      placeholder={placeholder}
      canSend={canSend}
      busy={busy}
      onSend={send}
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
      workPermission={current?.workPermission}
      onPermissionChange={
        current && !current.automation
          ? (workPermission) =>
              void withPreparation(() =>
                saveSession(current, { workPermission }),
              )
          : undefined
      }
      onSettings={onSettings}
    />
  );
  const openThread = (item: DocumentChatSession) => {
    if (item.archived) {
      toast.info(t("请先取消归档，再打开会话。"));
      return;
    }
    setView({ kind: "thread", id: item.id });
  };
  const forkSession = async (item: DocumentChatSession) => {
    if (forkInFlight.current) return;
    forkInFlight.current = true;
    setForking(true);
    try {
      const fork = await api.forkChatSession(item.id);
      remember(fork);
      setSessionFilter((filter) => (filter === "archived" ? "all" : filter));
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
    onArchive: toggleArchive,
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
      if (item.archived) {
        toast.info(t("请先取消归档，再打开会话。"));
        return;
      }
      setView((value) =>
        value === view ? { kind: "thread", id: item.id, target } : value,
      );
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const followTask = useEffectEvent((target: WorkbenchThreadTarget) => {
    activity?.setTarget(undefined);
    void openThreadTarget(target);
  });
  useEffect(() => {
    if (active && requestedTask) followTask(requestedTask);
  }, [active, requestedTask]);
  const books = documents.filter((d) => d.library === "books").length;
  const confirmLabel =
    confirmation?.kind === "archive" ? t("归档所有会话") : t("移除工作区");
  return (
    <div className="workbench live-workbench global-workbench">
      <WorkbenchSidebar
        active={active}
        groups={groups}
        workspaceKey={selectedWorkspace}
        workspaceChoices={workspaces}
        sessionFilter={sessionFilter}
        onSessionFilterChange={setSessionFilter}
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
        onArchiveWorkspace={(group) => openWorkspaceAction("archive", group)}
        onRemoveWorkspace={(group) => openWorkspaceAction("remove", group)}
        footer={<SidebarAppActions onSettings={onSettings} onAbout={onAbout} />}
      >
        <nav className="global-workbench-nav" aria-label={t("工作台页面")}>
          {navigation().map(({ kind, label, icon: Icon }) => (
            <Button
              key={kind}
              variant="ghost"
              className={`nav-item ${view.kind === kind ? "active" : ""}`}
              aria-label={label}
              aria-current={view.kind === kind ? "page" : undefined}
              onClick={() => setView({ kind })}
            >
              <Icon />
              {label}
              {kind === "research" && inbox.items.length > 0 && (
                <Badge variant="secondary" className="ml-auto" aria-label={t("待核对")}>
                  {inbox.items.length === 50 ? "50+" : inbox.items.length}
                </Badge>
              )}
            </Button>
          ))}
        </nav>
      </WorkbenchSidebar>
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
        ) : view.kind === "research" ? (
          <ResearchProjects
            initialId={view.id}
            fromChat={view.question}
            documents={documents}
            inbox={inbox}
            onWatch={(input) => {
              if (newAutomation) {
                toast.info(t("请先保存或取消已有的自动化任务草稿。"));
                return;
              }
              automationDraftOrigin.current = view;
              setNewAutomation(input);
              setView({ kind: "schedules", creating: true });
            }}
            onAsk={({ id, version, memories }, draft, revisions) => {
              const sources: [string, string][] = [];
              for (const { source } of memories) {
                if (source && revisions[source.documentId] === source.revision &&
                    draft.documentIds.includes(source.documentId)) {
                  sources.push([source.documentId, source.revision]);
                }
              }
              setView({
                kind: "new",
                workspaceKey: defaultWorkspaceKey,
                draftActive: true,
                research: { id, version, draft, sources, composer: createWorkbenchComposerStore() },
              });
            }}
          />
        ) : view.kind === "new" ? (
          <section className="workbench-island" aria-label={t("新任务")} {...fileInput.drop}>
            <div className="workbench-new">
              <header className="flex flex-col items-center gap-3">
                <WorkbenchMascot size={88} />
                <h1 className="text-xl font-semibold">{research ? t("核对本次提问") : t("要做什么？")}</h1>
                <p className="text-xs text-muted-foreground">
                  {t("书库 {{books}} 本 · 文库 {{papers}} 篇", {
                    books,
                    papers: documents.length - books,
                  })}
                </p>
              </header>
              {composer(t("让 Agent 在书库和文库中查找、阅读、整理…"))}
              {research ? (
                <Button variant="ghost" size="sm" onClick={() => setView({ kind: "research", id: research.id })}>
                  {t("返回研究项目")}
                </Button>
              ) : <>
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => createAutomation(true)}
              >
                <CalendarClock /> {t("从当前草稿创建自动化任务")}
              </Button>
              <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                {suggestions().map(({ title, libraries }) => (
                  <Button
                    key={title}
                    variant="ghost"
                    className="workbench-card h-auto min-w-0 justify-start px-3 py-2.5"
                    onClick={() =>
                      changeDraft({ ...draft, prompt: title, libraries, documentIds: [] })
                    }
                  >
                    <Sparkles className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate text-left">
                      {title}
                    </span>
                    {libraries.map((library) => (
                      <LibraryIcon
                        key={library}
                        library={library}
                        className="size-3.5 text-muted-foreground"
                      />
                    ))}
                  </Button>
                ))}
              </div>
              </>}
              {running.length > 0 && (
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
              <header className="workbench-header">
                <h2
                  className="min-w-0 truncate text-sm font-medium"
                  title={current.title}
                >
                  {current.title}
                </h2>
                <div className="flex shrink-0 items-center gap-1">
                  {draft.libraries.map((library) => (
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
                      {lastQuestion && (
                        <DropdownMenuItem onClick={() => setView({
                          kind: "research",
                          question: lastQuestion.split(/\n(?:研究项目|Research project) · /)[0],
                        })}>
                          {t("持续关注上一条提问")}
                        </DropdownMenuItem>
                      )}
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
              </header>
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
                  regenerateDisabled={
                    !provider ||
                    busy ||
                    aiModelSaving ||
                    current.archived ||
                    scheduledRun
                  }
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
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("{{action}}？", { action: confirmLabel })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation &&
                (confirmation.kind === "archive"
                  ? t(
                      "归档「{{name}}」中的工作台会话。消息不会删除，可在「仅显示已归档」中恢复。",
                      { name: confirmation.name },
                    )
                  : t(
                      "从列表移除「{{name}}」，不会删除目录或文件。仍有关联会话时，请先将会话移到其他工作区。",
                      { name: confirmation.name },
                    ))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter variant="action">
            <AlertDialogCancel disabled={saving}>{t("取消")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                void confirmChange();
              }}
              disabled={saving}
            >
              {confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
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
  return message
    ? {
        prompt: "",
        libraries: message.libraries ?? defaultDraft.libraries,
        documentIds: message.documentIds ?? [],
      }
    : defaultDraft;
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
