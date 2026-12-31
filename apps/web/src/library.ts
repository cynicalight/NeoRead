import type { Document, TagBoard } from "@neoread/core";

/** Fold case like the server's Go strings.ToLower, which has no final sigma. */
export const tagKey = (name: string) =>
  name
    .replace(/[\u03a3\u0130]/g, (c) => (c === "\u03a3" ? "σ" : "i"))
    .toLowerCase();
export const sameTag = (a: string, b: string) => tagKey(a) === tagKey(b);

/** Place `tag` right before or after `target`; the same list if nothing moves. */
export function moveTag(
  tags: string[],
  tag: string,
  target: string,
  side: "before" | "after",
) {
  const from = tags.findIndex((item) => sameTag(item, tag));
  if (from < 0 || sameTag(tag, target)) return tags;
  const rest = tags.filter((_, i) => i !== from);
  const at = rest.findIndex((item) => sameTag(item, target));
  if (at < 0) return tags;
  rest.splice(side === "after" ? at + 1 : at, 0, tags[from]);
  return rest.every((item, i) => item === tags[i]) ? tags : rest;
}

export function displayTitleTranslation(doc: Document) {
  const translation = doc.metadata.translatedTitle?.trim();
  if (!translation) return;
  const normalize = (title: string) =>
    title.trim().replace(/\s+/g, " ").toLowerCase();
  if (normalize(translation) !== normalize(doc.title)) return translation;
}

export interface LibraryFilters {
  format: string;
  tags: string[];
  sort: string;
}
export const initialFilters: LibraryFilters = {
  format: "all",
  tags: [],
  sort: "recent",
};
export function libraryTags(documents: Document[]) {
  const tags = new Map<string, string>();
  for (const d of documents)
    for (const tag of d.tags)
      if (!tags.has(tagKey(tag))) tags.set(tagKey(tag), tag);
  return [...tags.values()].sort((a, b) => a.localeCompare(b, "zh"));
}
/** Narrow documents already chosen by the sidebar view. */
export function filterDocuments(
  documents: Document[],
  query: string,
  filters: LibraryFilters,
) {
  const text = query.trim().toLocaleLowerCase();
  return documents
    .filter((d) => {
      const tags = d.tags.map(tagKey);
      return (
        (filters.format === "all" || d.type === filters.format) &&
        filters.tags.every((tag) => tags.includes(tagKey(tag))) &&
        `${d.title} ${d.author} ${d.tags.join(" ")} ${d.metadata.translatedTitle ?? ""}`
          .toLocaleLowerCase()
          .includes(text)
      );
    })
    .sort((a, b) =>
      filters.sort === "title"
        ? a.title.localeCompare(b.title, "zh")
        : filters.sort === "added"
          ? b.createdAt.localeCompare(a.createdAt)
          : b.lastOpenedAt.localeCompare(a.lastOpenedAt),
    );
}

export function matchTagBoard(
  documents: Document[],
  board: Pick<TagBoard, "tags" | "match">,
) {
  if (!board.tags.length) return documents;
  return documents.filter((document) => {
    const tags = new Set(document.tags.map(tagKey));
    const matches = (tag: string) => tags.has(tagKey(tag));
    return board.match === "any"
      ? board.tags.some(matches)
      : board.tags.every(matches);
  });
}
