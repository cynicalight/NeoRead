import { createStore, type StoreApi } from "zustand";
import type { WorkbenchDraft } from "./WorkbenchComposer";

// Matches validateWorkbenchScope on the server.
export const workbenchDocumentLimit = 32;

interface WorkbenchComposerState {
  drafts: Partial<Record<string, WorkbenchDraft>>;
  preparing: boolean;
  instructionRequests: ReadonlySet<string>;
}

export type WorkbenchComposerStore = StoreApi<WorkbenchComposerState>;

export function createWorkbenchComposerStore(): WorkbenchComposerStore {
  return createStore<WorkbenchComposerState>(() => ({
    drafts: {},
    preparing: false,
    instructionRequests: new Set(),
  }));
}
