import { api } from "@neoread/api";
import type { LibraryChatScope, LibraryChatSession } from "@neoread/core";

export const libraryChatOwner = "library";
export const libraryChatSaved = "neoread:library-chat-saved";
const drafts = new Map<string, LibraryChatSession>();
const saving = new Map<string, Promise<LibraryChatSession>>();

export function createLibraryChatDraft(
  provider: string,
  scope: LibraryChatScope,
): LibraryChatSession {
  const now = new Date().toISOString();
  // Use the final ID from the start so the viewer and the run share a store.
  const item: LibraryChatSession = {
    id: "library-" + crypto.randomUUID().replaceAll("-", ""),
    documentId: libraryChatOwner,
    title: "新会话",
    provider,
    createdAt: now,
    updatedAt: now,
    scope: structuredClone(scope),
  };
  drafts.set(item.id, item);
  return item;
}

export const libraryChatDraft = (id: string) => drafts.get(id);
export const listLibraryChatDrafts = () => [...drafts.values()];
export const forgetLibraryChatDraft = (id: string) => drafts.delete(id);

/** First send and manual rename can share a single creation request. */
export async function saveLibraryChatDraft(
  id: string,
  provider: string,
  title: string,
  titleManual = false,
): Promise<LibraryChatSession | undefined> {
  const draft = libraryChatDraft(id);
  if (!draft) return;
  const existing = saving.get(id);
  if (existing) return existing;
  const request = api
    .createLibraryChatSession(provider, draft.scope, { id, title, titleManual })
    .then((saved) => {
      drafts.delete(id);
      window.dispatchEvent(
        new CustomEvent<LibraryChatSession>(libraryChatSaved, {
          detail: saved,
        }),
      );
      return saved;
    })
    .finally(() => saving.delete(id));
  saving.set(id, request);
  return request;
}

export function firstQuestionTitle(prompt: string) {
  const text = [...prompt.trim().replace(/\s+/g, " ")];
  return text.slice(0, 32).join("") + (text.length > 32 ? "…" : "");
}
