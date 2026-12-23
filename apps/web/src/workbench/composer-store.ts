import { createStore, type StoreApi } from "zustand";
import type { WorkbenchDraft } from "./WorkbenchComposer";

interface WorkbenchComposerState {
  drafts: Partial<Record<string, WorkbenchDraft>>;
  preparing: boolean;
  instructionRequests: ReadonlySet<string>;
  /** Draft key → newly created session. This binding is not a permission grant. */
  pendingSessions: Partial<Record<string, string>>;
}

export type WorkbenchComposerStore = StoreApi<WorkbenchComposerState>;

export function createWorkbenchComposerStore(): WorkbenchComposerStore {
  return createStore<WorkbenchComposerState>(() => ({
    drafts: {},
    preparing: false,
    instructionRequests: new Set(),
    pendingSessions: {},
  }));
}
