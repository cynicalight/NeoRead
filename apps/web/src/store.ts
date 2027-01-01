import { create } from "zustand";
import {
  defaultTheme,
  type Document,
  type ReaderTheme,
  type AIConfig,
  type LibraryMode,
  type LibraryPreferences,
  type NeoReadLinkTarget,
  type DocumentLocation,
} from "@neoread/core";
import { api, type LibraryRevision } from "@neoread/api";
import { readingSession } from "./reading-session";
import { forgetProgress } from "./progress";
import { trayTransition } from "./tray-transition";
import { t } from "./i18n";
let openRevision = 0;
type ClosedTabGroup = {
  tabs: { id: string; index: number }[];
  activeId: string;
};
type WorkbenchTab = { active: boolean };

const leaveWorkbench = (tab: WorkbenchTab | null) =>
  tab?.active ? { active: false } : tab;

function sessionPatch(
  theme: ReaderTheme,
  tabIds: string[],
  active: Document | null,
) {
  const saved = theme.readingSession;
  const activeId = active?.id ?? null;
  return {
    tabIds,
    active,
    theme:
      saved?.activeId === activeId &&
      Array.isArray(saved.documentIds) &&
      saved.documentIds.length === tabIds.length &&
      saved.documentIds.every((id, i) => id === tabIds[i])
        ? theme
        : { ...theme, readingSession: { documentIds: tabIds, activeId } },
  };
}
export const documentTabsShown = (state: {
  tabIds: string[];
  closedTabGroups: ClosedTabGroup[];
  workbench: WorkbenchTab | null;
}) =>
  !!state.workbench ||
  state.tabIds.length > 0 ||
  state.closedTabGroups.length > 0;
export const useReaderStore = create<{
  documents: Document[];
  active: Document | null;
  tabIds: string[];
  visitedTabs: string[];
  workbench: WorkbenchTab | null;
  openWorkbench: () => void;
  closeWorkbench: () => void;
  sessionReady: boolean;
  restoreSession: () => void;
  openMany: (documents: Document[]) => void;
  closeTab: (id: string) => void;
  /** Move a tab to `index` in the tab order. */
  moveTab: (id: string, index: number) => void;
  closeTabs: (ids: string[]) => void;
  reopenTabs: () => Document | null;
  closedTabGroups: ClosedTabGroup[];
  theme: ReaderTheme;
  aiConfig?: AIConfig;
  aiModelSaving: boolean;
  libraryPreferences: LibraryPreferences;
  trash: Document[];
  trashStatus: "loading" | "error" | { library: LibraryMode };
  setTrash: (trash: Document[]) => void;
  /** A neoread:// target waiting for its document to open. */
  linkTarget: ReaderLinkTarget | null;
  setLinkTarget: (target: ReaderLinkTarget | null) => void;
  setLibraryPreferences: (preferences: LibraryPreferences) => void;
  setAIConfig: (config: AIConfig) => void;
  setAIModelSaving: (saving: boolean) => void;
  setDocuments: (documents: Document[]) => void;
  open: (active: Document | null) => void;
  setTheme: (patch: Partial<ReaderTheme>) => void;
}>((set, get) => ({
  documents: [],
  active: null,
  tabIds: [],
  visitedTabs: [],
  workbench: null,
  openWorkbench: () => {
    if (get().workbench?.active) return;
    ++openRevision;
    set({ workbench: { active: true } });
  },
  closeWorkbench: () => {
    ++openRevision;
    set({ workbench: null });
  },
  sessionReady: false,
  closedTabGroups: [],
  restoreSession: () =>
    set((state) => {
      if (state.sessionReady) return state;
      const session = readingSession(
        state.theme.readingSession,
        state.documents,
      );
      const active =
        state.documents.find((d) => d.id === session.activeId) ?? null;
      return {
        ...sessionPatch(state.theme, session.documentIds, active),
        visitedTabs: active ? [active.id] : [],
        sessionReady: true,
      };
    }),
  openMany: (documents) => {
    ++openRevision;
    set((state) => {
      if (!documents.length) return state;
      const active = documents[0];
      return {
        ...sessionPatch(
          state.theme,
          [...new Set([...state.tabIds, ...documents.map((d) => d.id)])],
          active,
        ),
        workbench: leaveWorkbench(state.workbench),
        visitedTabs: [...new Set([...state.visitedTabs, active.id])],
        sessionReady: true,
      };
    });
  },
  closeTab: (id) => get().closeTabs([id]),
  moveTab: (id, index) =>
    set((state) => {
      const from = state.tabIds.indexOf(id);
      const to = Math.max(0, Math.min(index, state.tabIds.length - 1));
      if (from < 0 || from === to) return state;
      const ids = state.tabIds.filter((tab) => tab !== id);
      ids.splice(to, 0, id);
      return sessionPatch(state.theme, ids, state.active);
    }),
  closeTabs: (requested) => {
    const before = get();
    const apply = () =>
      set((state) => {
        const removing = new Set(requested);
        const closed = state.tabIds.flatMap((id, index) =>
          removing.has(id) ? [{ id, index }] : [],
        );
        if (!closed.length) return state;
        const ids = state.tabIds.filter((id) => !removing.has(id));
        const activeRemoved = state.active && removing.has(state.active.id);
        const index = state.tabIds.indexOf(state.active?.id ?? "");
        const neighbor =
          state.tabIds.slice(index + 1).find((id) => !removing.has(id)) ??
          state.tabIds
            .slice(0, index)
            .reverse()
            .find((id) => !removing.has(id));
        const active = activeRemoved
          ? (state.documents.find((doc) => doc.id === neighbor) ?? null)
          : state.active;
        return {
          ...sessionPatch(state.theme, ids, active),
          visitedTabs: [
            ...new Set([
              ...state.visitedTabs.filter((id) => !removing.has(id)),
              ...(active ? [active.id] : []),
            ]),
          ],
          closedTabGroups: [
            ...state.closedTabGroups,
            {
              tabs: closed,
              activeId: activeRemoved
                ? state.active!.id
                : closed[closed.length - 1].id,
            },
          ].slice(-20),
        };
      });
    // Closing every tab from the reader returns to the library.
    if (
      !before.workbench?.active &&
      before.active &&
      requested.includes(before.active.id) &&
      before.tabIds.every((id) => requested.includes(id))
    )
      trayTransition(apply);
    else apply();
  },
  reopenTabs: () => {
    let opened: Document | null = null;
    set((state) => {
      const groups = [...state.closedTabGroups];
      while (groups.length) {
        const group = groups.pop()!;
        const restored = group.tabs.filter(
          (tab) =>
            !state.tabIds.includes(tab.id) &&
            state.documents.some((doc) => doc.id === tab.id),
        );
        if (!restored.length) continue;
        const ids = [...state.tabIds];
        for (const tab of restored)
          ids.splice(Math.min(tab.index, ids.length), 0, tab.id);
        const selected = restored.some((tab) => tab.id === group.activeId)
          ? group.activeId
          : restored[restored.length - 1].id;
        opened = state.documents.find((doc) => doc.id === selected)!;
        return {
          ...sessionPatch(state.theme, ids, opened),
          workbench: leaveWorkbench(state.workbench),
          visitedTabs: [...new Set([...state.visitedTabs, selected])],
          closedTabGroups: groups,
        };
      }
      return { closedTabGroups: groups };
    });
    return opened;
  },
  theme: defaultTheme,
  aiModelSaving: false,
  libraryPreferences: {},
  trash: [],
  trashStatus: "loading",
  setTrash: (trash) => set({ trash }),
  linkTarget: null,
  setLinkTarget: (linkTarget) => set({ linkTarget }),
  setLibraryPreferences: (libraryPreferences) =>
    set((state) => {
      if (
        libraryMode(state.libraryPreferences) ===
        libraryMode(libraryPreferences)
      )
        return { libraryPreferences };
      ++trashRevision;
      return { libraryPreferences, trash: [], trashStatus: "loading" };
    }),
  setAIConfig: (aiConfig) => set({ aiConfig }),
  setAIModelSaving: (aiModelSaving) => set({ aiModelSaving }),
  setDocuments: (documents) =>
    set((state) => {
      if (!state.sessionReady)
        return {
          documents,
          active: documents.find((d) => d.id === state.active?.id) ?? null,
        };
      const available = new Set(documents.map((d) => d.id));
      const ids = state.tabIds.filter((id) => available.has(id));
      const activeId =
        state.active &&
        (available.has(state.active.id)
          ? state.active.id
          : ids[
              Math.min(state.tabIds.indexOf(state.active.id), ids.length - 1)
            ]);
      const active = documents.find((d) => d.id === activeId) ?? null;
      return {
        documents,
        closedTabGroups: state.closedTabGroups.flatMap((group) => {
          const tabs = group.tabs.filter((tab) => available.has(tab.id));
          return tabs.length ? [{ ...group, tabs }] : [];
        }),
        ...sessionPatch(state.theme, ids, active),
        visitedTabs: [
          ...new Set([
            ...state.visitedTabs.filter((id) => available.has(id)),
            ...(active ? [active.id] : []),
          ]),
        ],
      };
    }),
  open: (active) => {
    ++openRevision;
    set((state) => ({
      ...sessionPatch(
        state.theme,
        active ? [...new Set([...state.tabIds, active.id])] : state.tabIds,
        active,
      ),
      workbench: leaveWorkbench(state.workbench),
      visitedTabs: active
        ? [...new Set([...state.visitedTabs, active.id])]
        : state.visitedTabs,
      sessionReady: true,
    }));
  },
  setTheme: (patch) =>
    set((state) => ({ theme: { ...state.theme, ...patch } })),
}));
let libraryRevision = 0;
const unverifiedTagIds = new Set<string>();

export function invalidateDocumentTags(ids: string[]) {
  // A read started before the write cannot confirm whether it committed.
  ++libraryRevision;
  for (const id of ids) unverifiedTagIds.add(id);
}

export async function verifyDocumentTags(ids: ReadonlyMap<string, Document>) {
  const needsReload = () =>
    [...unverifiedTagIds].some((id) => ids.has(id));
  if (!needsReload()) return true;
  await refreshLibrary().catch(() => {});
  return !needsReload();
}

export function forgetLibraryDocuments(ids: string[]) {
  ++libraryRevision;
  forgetProgress(ids);
  const state = useReaderStore.getState();
  state.setDocuments(state.documents.filter((d) => !ids.includes(d.id)));
}
export async function refreshLibrary() {
  const revision = ++libraryRevision;
  const documents = await api.documents();
  if (revision !== libraryRevision) return false;
  unverifiedTagIds.clear();
  useReaderStore.getState().setDocuments(documents);
  return true;
}
export async function refreshAIConfig() {
  const before = useReaderStore.getState().aiConfig;
  const config = await api.aiConfig();
  // A concurrent settings save owns its newer snapshot.
  if (useReaderStore.getState().aiConfig === before)
    useReaderStore.getState().setAIConfig(config);
}
export const primaryLibraryMode = (
  preferences: LibraryPreferences,
): LibraryMode => (preferences.primaryMode === "books" ? "books" : "papers");
export const libraryMode = (preferences: LibraryPreferences): LibraryMode =>
  preferences.mode === "books" || preferences.mode === "papers"
    ? preferences.mode
    : primaryLibraryMode(preferences);
let preferenceRevision: LibraryRevision = {};

export async function loadLibraryPreferences() {
  const revision: LibraryRevision = {};
  const preferences = await api.libraryPreferences(revision);
  preferenceRevision = revision;
  useReaderStore.getState().setLibraryPreferences({
    ...preferences,
    mode: primaryLibraryMode(preferences),
  });
}
let preferenceWrite = Promise.resolve();
let pendingMigration: Promise<void> | undefined;
// A failed migration may still have committed. If reloading failed too, older
// snapshots must not be saved until the server's preferences are reloaded.
let unverifiedPreferences = false;
let pendingTagRename: Promise<unknown> | undefined;

// A preference patch made during a rename is based on pre-rename rules.
// Reserve the interval as soon as the rename joins the tag queue.
export function guardTagRename<T>(task: Promise<T>) {
  pendingTagRename = task;
  return task.finally(() => {
    if (pendingTagRename === task) pendingTagRename = undefined;
  });
}

export async function reloadTagPreferences() {
  unverifiedPreferences = true;
  const revision: LibraryRevision = {};
  const persisted = await api.libraryPreferences(revision);
  preferenceRevision = revision;
  // Only startup selects the primary library. A refresh must keep the active
  // session (and its trash), including a switch made while the read was pending.
  const state = useReaderStore.getState();
  const mode = libraryMode(state.libraryPreferences);
  state.setLibraryPreferences(
    libraryMode(persisted) === mode ? persisted : { ...persisted, mode },
  );
  unverifiedPreferences = false;
}

/** Finish any migration and recover its server-side result before using the rules. */
export function verifyLibraryPreferences(): Promise<void> {
  // Wait for the tail, including saves queued after a folder migration.
  preferenceWrite = preferenceWrite.catch(() => {}).then(async () => {
    if (unverifiedPreferences) await reloadTagPreferences();
  });
  return preferenceWrite;
}

/**
 * Apply locally at once; writes are serialized so the last change wins.
 * `migrate` saves the affected library preferences with a server-side label change.
 */
export function updateLibraryPreferences(
  patch: Partial<LibraryPreferences>,
  migrate?: (
    preferences: LibraryPreferences,
    revision: LibraryRevision,
  ) => Promise<unknown>,
) {
  if (pendingTagRename)
    return Promise.reject(new Error(t("标签正在改名，请稍后重试")));
  // The caller built this patch from stale preferences. Reload before accepting a retry.
  if (unverifiedPreferences)
    return verifyLibraryPreferences().then(() => {
      throw new Error("书库设置已从服务器重新载入，请重试");
    });
  const state = useReaderStore.getState();
  const next = { ...state.libraryPreferences, ...patch };
  state.setLibraryPreferences(next);
  // Later snapshots can contain the optimistic change. Only persist them if its
  // migration commits too.
  const dependency = pendingMigration;
  const revision = preferenceRevision;
  preferenceWrite = preferenceWrite
    .catch(() => {})
    .then(async () => {
      await dependency;
      // Never authorize queued optimistic snapshots with a newer read's revision.
      if (revision !== preferenceRevision || unverifiedPreferences)
        throw new Error(t("书库设置已更新，请重试"));
      if (migrate) {
        await migrate(next, revision);
        return;
      }
      try {
        await api.saveLibraryPreferences(next, revision);
      } catch (error) {
        if ((error as { status?: number })?.status === 409)
          await reloadTagPreferences().catch(() => {});
        throw error;
      }
    });
  if (migrate) {
    const migration = preferenceWrite
      .catch(async (error) => {
        if (revision === preferenceRevision) {
          state.setLibraryPreferences(state.libraryPreferences);
          // A lost response may follow a successful commit.
          await reloadTagPreferences().catch(() => {});
          await refreshLibrary().catch(() => {});
        }
        throw error;
      })
      .finally(() => {
        if (pendingMigration === migration) pendingMigration = undefined;
      });
    preferenceWrite = pendingMigration = migration;
  }
  return preferenceWrite;
}
let trashRevision = 0;
/** The trash of the current library; older responses never overwrite newer ones. */
export async function refreshTrash() {
  const revision = ++trashRevision;
  const state = useReaderStore.getState();
  const library = libraryMode(state.libraryPreferences);
  useReaderStore.setState({ trashStatus: "loading" });
  try {
    const trash = await api.trash(library);
    if (revision !== trashRevision) return false;
    useReaderStore.setState({ trash, trashStatus: { library } });
    return true;
  } catch (error) {
    if (revision !== trashRevision) return false;
    useReaderStore.setState({ trashStatus: "error" });
    throw error;
  }
}
type ReaderLinkTarget = NeoReadLinkTarget & {
  location?: DocumentLocation;
  /** Internal navigation from a conversation, not part of external links. */
  chatSessionId?: string;
  referenceText?: string;
  /** A citation clicked in a note: the note stays in the side panel. */
  fromNote?: boolean;
};

/** Check the persisted parsing stage before entering a paper reader. */
export async function openLibraryDocument(
  doc: Document,
  target?: ReaderLinkTarget,
) {
  const revision = ++openRevision;
  if (doc.library === "papers") {
    const jobs = await api.processing();
    if (revision !== openRevision) return false;
    const job = jobs.find((job) => job.documentId === doc.id);
    if (!job || job.phase === "learning" || job.incomplete)
      throw new Error(t("论文飞速解析中，请稍等"));
  }
  const state = useReaderStore.getState();
  if (target && libraryMode(state.libraryPreferences) !== doc.library)
    void updateLibraryPreferences({ mode: doc.library }).catch(() => {});
  state.setLinkTarget(target ?? null);
  state.open(doc);
  return true;
}

/** Open the document a neoread:// link points to, in its own library. */
export async function openLinkTarget(target: ReaderLinkTarget) {
  let doc = useReaderStore.getState().documents.find((d) => d.id === target.id);
  if (!doc) {
    await refreshLibrary();
    doc = useReaderStore.getState().documents.find((d) => d.id === target.id);
  }
  if (!doc) return false;
  return openLibraryDocument(doc, target);
}

export async function openChatDocument(id: string, chatSessionId?: string, location?: DocumentLocation, referenceText?: string) {
  const opened = await openLinkTarget({ id, location, chatSessionId, referenceText });
  if (!opened) throw new Error(t("书库文档已不存在或打开已取消"));
}

let parsedRevision = 0;
/**
 * Open a document chosen with the system Open With menu. Papers still open only
 * once parsed: the papers library shows progress meanwhile, and a paper that
 * cannot finish is reported instead. A later Open With replaces the wait.
 */
export async function openWhenParsed(id: string, onWaiting: () => void) {
  const revision = ++parsedRevision;
  let doc = useReaderStore.getState().documents.find((d) => d.id === id);
  if (!doc) {
    await refreshLibrary();
    doc = useReaderStore.getState().documents.find((d) => d.id === id);
  }
  if (!doc) return false;
  let waiting = false;
  while (doc.library === "papers") {
    const job = (await api.processing()).find((job) => job.documentId === id);
    if (revision !== parsedRevision) return true;
    if (job && job.phase !== "learning") {
      if (job.incomplete)
        throw new Error(
          job.warning || job.detail || t("论文正文不完整，无法打开"),
        );
      break;
    }
    if (job && ["failed", "waiting", "paused"].includes(job.status))
      throw new Error(job.detail || t("论文解析没有完成，无法打开"));
    if (!waiting) {
      waiting = true;
      onWaiting();
      const state = useReaderStore.getState();
      if (libraryMode(state.libraryPreferences) !== "papers")
        void updateLibraryPreferences({ mode: "papers" }).catch(() => {});
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    if (revision !== parsedRevision) return true;
  }
  await openLibraryDocument(doc, { id });
  return true;
}

// Cache only safe reproducibility settings in the shell, available after sidecar failure.
useReaderStore.subscribe((state, previous) => {
  if (
    state.theme === previous.theme &&
    state.aiConfig === previous.aiConfig &&
    state.libraryPreferences === previous.libraryPreferences
  )
    return;
  if (typeof window !== "undefined")
    window.neoreadDesktop?.diagnosticSettings?.({
      ...state.theme,
      mode: state.libraryPreferences.mode,
      primaryMode: state.libraryPreferences.primaryMode,
      provider: state.aiConfig?.primary,
      chatModel: state.aiConfig?.models[state.aiConfig.primary],
      translationModel:
        state.aiConfig?.translationModels?.[state.aiConfig.primary],
    });
});
