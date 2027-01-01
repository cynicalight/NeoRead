import type { Document, WorkPermission } from "@neoread/core";
import type { ChatFile } from "./chat-files";

export interface ChatDraft {
  /** A selection only. Never persist trust in a draft. */
  workPermission?: WorkPermission;
  files?: ChatFile[];
  /** Explicit workbench scope, independent of inline document mentions. */
  documentIds?: string[];
  prompt: string;
  skill?: string;
}

export function matchingDocuments(documents: Document[], query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return documents.filter((doc) => {
    if (doc.deletedAt) return false;
    if (!terms.length) return true;
    const text = `${doc.title} ${doc.author} ${doc.tags.join(" ")}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
