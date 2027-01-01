import { appendNoteMarkdown } from "./note-images";
import { getPaperNote } from "./paper-note-state";

/** Inserts a block at the open editor's caret; false when it cannot. */
type InsertTarget = (
  markdown: string,
  template?: { expectedBody: string },
) => boolean;

const targets = new Map<string, InsertTarget>();

/** The document note editor on screen takes insertions at its caret. */
export function registerPaperNoteInsert(
  documentId: string,
  insert: InsertTarget,
) {
  targets.set(documentId, insert);
  return () => {
    if (targets.get(documentId) === insert) targets.delete(documentId);
  };
}

/** Templates require a live editor. Never append to a closed or loading note. */
export function insertPaperNoteTemplate(
  documentId: string,
  markdown: string,
  create = false,
) {
  const target = targets.get(documentId);
  if (!target) return false;
  const note = getPaperNote(documentId);
  return note.insertTemplate(
    () => target(markdown, { expectedBody: note.getSnapshot().body }),
    create,
  );
}

/**
 * Adds a block to a document's note: at the caret when its editor is open,
 * otherwise appended to the end and saved.
 */
export async function insertIntoPaperNote(
  documentId: string,
  markdown: string,
): Promise<"caret" | "end"> {
  if (targets.get(documentId)?.(markdown)) return "caret";
  const note = getPaperNote(documentId);
  // Keep the shared draft alive while it loads and saves.
  const release = note.subscribe(() => {});
  try {
    await note.load();
    note.edit(appendNoteMarkdown(note.getSnapshot().body, markdown) + "\n");
    await note.flush();
  } finally {
    release();
  }
  return "end";
}
