import { create } from "zustand";
import { toast } from "sonner";
import { api } from "@neoread/api";
import type { DocumentNavigation } from "@neoread/core";
import { emptyNavigation } from "./navigation-model";
import { t } from "./i18n";

/** A document's table-of-contents edits, shared by the outline and the notes panel. */
export interface NavigationEntry {
  state: DocumentNavigation;
  loaded: boolean;
  error: string;
  saving: boolean;
}
const blank: NavigationEntry = {
  state: emptyNavigation(),
  loaded: false,
  error: "",
  saving: false,
};

const useNavigationStore = create<{
  documents: Record<string, NavigationEntry>;
}>(() => ({ documents: {} }));

const revisions = new Map<string, number>();
const queued = new Map<string, DocumentNavigation>();
const pending = new Map<string, Promise<boolean>>();
const loading = new Set<string>();

function put(id: string, patch: Partial<NavigationEntry>) {
  useNavigationStore.setState((s) => ({
    documents: {
      ...s.documents,
      [id]: { ...(s.documents[id] ?? blank), ...patch },
    },
  }));
}

export function useDocumentNavigation(id: string): NavigationEntry {
  return useNavigationStore((s) => s.documents[id] ?? blank);
}

/** Loads once; `force` refetches, as the outline does when it mounts. */
export function loadNavigation(id: string, force = false) {
  const current = useNavigationStore.getState().documents[id];
  if (!force && (current?.loaded || loading.has(id))) return;
  loading.add(id);
  put(id, { error: "", loaded: false });
  void api
    .navigation(id)
    .then(
      (value) => {
        revisions.set(id, value.revision);
        put(id, { state: value, loaded: true });
      },
      (e: unknown) =>
        put(id, { error: e instanceof Error ? e.message : t("无法读取目录") }),
    )
    .finally(() => loading.delete(id));
}

/** Forgets every document's edits; tests start from an empty store. */
export function clearNavigationCache() {
  revisions.clear();
  queued.clear();
  pending.clear();
  loading.clear();
  useNavigationStore.setState({ documents: {} });
}

/**
 * Edits show at once; saves run one at a time with the latest revision, so a
 * quick second edit is neither dropped nor kept waiting on the first round trip.
 */
export function saveNavigation(
  id: string,
  next: DocumentNavigation,
): Promise<boolean> {
  if (!useNavigationStore.getState().documents[id]?.loaded)
    return Promise.resolve(false);
  put(id, { state: next, saving: true });
  queued.set(id, next);
  let running = pending.get(id);
  if (!running) {
    running = flush(id).finally(() => {
      pending.delete(id);
      put(id, { saving: false });
    });
    pending.set(id, running);
  }
  return running;
}

async function flush(id: string) {
  try {
    for (let next = queued.get(id); next; next = queued.get(id)) {
      queued.delete(id);
      const saved = await api.saveNavigation(id, {
        ...next,
        revision: revisions.get(id) ?? 0,
      });
      revisions.set(id, saved.revision);
      // Newer edits already show; adopt the server copy once settled.
      if (!queued.has(id)) put(id, { state: saved });
    }
    return true;
  } catch (e) {
    queued.delete(id);
    toast.error(e instanceof Error ? e.message : t("目录保存失败"));
    loadNavigation(id, true);
    return false;
  }
}
