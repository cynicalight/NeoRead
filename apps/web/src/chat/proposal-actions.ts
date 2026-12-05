import { api } from "@neoread/api";
import type { ActionProposal, ApplyChatProposalRequest } from "@neoread/core";
import {
  syncExternalPaperNote,
  withExternalPaperNoteWrites,
} from "../paper-note-state";
import { syncUpdatedDocuments } from "../store";

export type ProposalSelection = ApplyChatProposalRequest & {
  selectedItemIds: string[];
};

export function applyProposal(
  proposal: ActionProposal,
  request: ProposalSelection,
) {
  const noteIds = proposal.items
    .filter(
      (item) =>
        item.kind === "note_update" &&
        request.selectedItemIds.includes(item.id),
    )
    .map((item) => item.documentId);
  return withExternalPaperNoteWrites(noteIds, async () => {
    const result = await api.applyChatProposal(proposal.id, request);
    syncUpdatedDocuments(result.updatedDocuments);
    for (const note of result.updatedNotes)
      syncExternalPaperNote(note.documentId, note, {
        force: request.forceNoteOverwrite,
      });
    return result;
  });
}
