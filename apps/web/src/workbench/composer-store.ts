import { createStore, type StoreApi } from "zustand";
import type { ChatDraft } from "../chat/chat-draft";

interface WorkbenchComposerState {
  drafts: Partial<Record<string, ChatDraft>>;
  requestedDraft?: string;
  requestDraft: (prompt: string) => void;
  preparing: boolean;
  instructionRequests: ReadonlySet<string>;
  /** Draft key → newly created session. This binding is not a permission grant. */
  pendingSessions: Partial<Record<string, string>>;
}

export type WorkbenchComposerStore = StoreApi<WorkbenchComposerState>;

export function createWorkbenchComposerStore(): WorkbenchComposerStore {
  let nextDraft = 0;
  return createStore<WorkbenchComposerState>((set) => ({
    drafts: {},
    requestDraft(prompt) {
      // Keep the existing workspace draft, including quick-chat attachments,
      // separate from tasks opened by the library.
      const key = `draft:${++nextDraft}`;
      set(({ drafts }) => ({
        drafts: { ...drafts, [key]: { prompt } },
        requestedDraft: key,
      }));
    },
    preparing: false,
    instructionRequests: new Set(),
    pendingSessions: {},
  }));
}
