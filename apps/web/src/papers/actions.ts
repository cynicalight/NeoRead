import { confirmLargePaper } from "../LargePaperDialog";
import { api, reportDiagnostic, RequestError } from "@neoread/api";
import type {
  Document,
  LibraryMode,
  LibraryPreferences,
  PaperLibraryPreferences,
  ReadingStatus,
} from "@neoread/core";
import { toast } from "sonner";
import { t } from "../i18n";
import {
  invalidateDocumentTags,
  refreshLibrary,
  refreshTrash,
  updateLibraryPreferences,
  useReaderStore,
  verifyDocumentTags,
  verifyLibraryPreferences,
} from "../store";
import {
  categoryDrop,
  type CategoryPlacement,
  cleanCategory,
  paperCategories,
  removeCategoryPreferences,
  renameCategoryPreferences,
  hasTag,
  sameCategory,
  sameTag,
  inSmartCategory,
  validCategory,
  withinCategory,
  type PaperView,
} from "./model";
import { libraryUI, usePaperUI } from "./state";

type Patch = Parameters<typeof api.update>[1];
type SectionPreferences<L extends LibraryMode> = NonNullable<
  LibraryPreferences[L]
>;

const libraryDocs = (library: LibraryMode) =>
  useReaderStore.getState().documents.filter((d) => d.library === library);
const sectionPrefs = <L extends LibraryMode>(library: L) =>
  (useReaderStore.getState().libraryPreferences[library] ||
    {}) as SectionPreferences<L>;

/** Change one library's preferences, e.g. its sidebar organization. */
export function saveSectionPreferences<L extends LibraryMode>(
  library: L,
  change: (prefs: SectionPreferences<L>) => SectionPreferences<L>,
) {
  return updateLibraryPreferences({
    [library]: change(sectionPrefs(library)),
  }).catch((e) => toast.error((e as Error).message));
}

export const savePaperPreferences = (
  change: (prefs: PaperLibraryPreferences) => PaperLibraryPreferences,
) => saveSectionPreferences("papers", change);

/**
 * Apply patches optimistically, save them one by one, then reload. Failed
 * papers are reported and the reload restores their saved state.
 */
export async function patchPapers(changes: [Document, Patch][]) {
  if (!changes.length) return 0;
  const state = useReaderStore.getState();
  const local = new Map(changes.map(([doc, patch]) => [doc.id, patch]));
  state.setDocuments(
    state.documents.map((doc) =>
      local.has(doc.id)
        ? ({
            ...doc,
            ...local.get(doc.id),
            metadata: { ...doc.metadata, ...local.get(doc.id)!.metadata },
          } as Document)
        : doc,
    ),
  );
  let failed = 0;
  let message = "";
  for (const [doc, patch] of changes) {
    try {
      await api.update(
        doc.id,
        patch.folders ? { ...patch, expectedFolders: doc.folders } : patch,
      );
    } catch (e) {
      if (patch.tags) invalidateDocumentTags([doc.id]);
      failed++;
      message = (e as Error).message;
    }
  }
  await refreshLibrary().catch(() => {});
  if (failed)
    toast.error(
      t("{{count}} 篇未能保存：{{message}}", { count: failed, message }),
    );
  return changes.length - failed;
}

const inFolder = (doc: Document, name: string) =>
  doc.folders.some((folder) => sameCategory(folder, name));

export function addToCategory(docs: Document[], name: string) {
  return patchPapers(
    docs
      .filter((doc) => !inFolder(doc, name))
      .map((doc) => [doc, { folders: [...doc.folders, name] }]),
  );
}
export function removeFromCategory(docs: Document[], name: string) {
  return patchPapers(
    docs
      .filter((doc) => inFolder(doc, name))
      .map((doc) => [
        doc,
        {
          folders: doc.folders.filter((folder) => !sameCategory(folder, name)),
        },
      ]),
  );
}
/** Remove the category when every paper is in it, otherwise add all. */
export const toggleCategoryFor = (docs: Document[], name: string) =>
  docs.every((doc) => inFolder(doc, name))
    ? removeFromCategory(docs, name)
    : addToCategory(docs, name);

let tagWrites = Promise.resolve();

function queueTagWrite<T>(write: () => Promise<T>): Promise<T> {
  const next = tagWrites.then(write);
  tagWrites = next.then(
    () => {},
    () => {},
  );
  return next;
}

const sameBookTag = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

function writeDocumentTags(
  docs: Document[],
  edit: (tags: string[], equal: typeof sameTag) => string[],
) {
  const ids = new Set(docs.map((doc) => doc.id));
  return queueTagWrite(async () => {
    if (!(await verifyDocumentTags(ids))) {
      toast.error(t("无法重新载入标签，请重试"));
      return 0;
    }
    const changes: [Document, Patch][] = [];
    for (const doc of useReaderStore.getState().documents) {
      if (!ids.has(doc.id)) continue;
      const equal = doc.library === "books" ? sameBookTag : sameTag;
      const tags = edit(doc.tags, equal);
      if (tags.length !== doc.tags.length) changes.push([doc, { tags }]);
    }
    return patchPapers(changes);
  });
}

/** Add all selected tags in one patch per document. */
export function addTags(docs: Document[], names: string[]) {
  const selected = names.map((name) => name.trim()).filter(Boolean);
  if (!selected.length) return Promise.resolve(0);
  return writeDocumentTags(docs, (current, equal) => {
    const tags = [...current];
    for (const name of selected)
      if (!tags.some((tag) => equal(tag, name))) tags.push(name);
    return tags;
  });
}

export function removeTag(docs: Document[], name: string) {
  return writeDocumentTags(docs, (tags, equal) =>
    tags.filter((tag) => !equal(tag, name)),
  );
}

export function changePaperLibraryTag(
  name: string,
  to: string | undefined,
  expectedDocumentIds: string[],
) {
  return queueTagWrite(async () => {
    let attempted = false;
    let failure:
      "invalid_response" | "change_failed" | "preferences_failed" | undefined;
    try {
      let result = { changed: 0 };
      if (to) await verifyLibraryPreferences();
      const prefs = sectionPrefs("papers");
      // Smart categories follow the new name. Like a folder move, they are
      // saved in the same transaction and queued with other preference writes.
      if (
        to &&
        prefs.smartCategories?.some((category) => hasTag(category, name))
      )
        await updateLibraryPreferences(
          {
            papers: {
              ...prefs,
              smartCategories: prefs.smartCategories.map((category) =>
                hasTag(category, name)
                  ? {
                      ...category,
                      tags: replacePaperTag(
                        // A rule already naming the target keeps it once.
                        category.tags.map((tag) =>
                          sameTag(tag, to) ? name : tag,
                        ),
                        name,
                        to,
                      ),
                    }
                  : category,
              ),
            },
          },
          async ({ papers }) => {
            attempted = true;
            result = await api.changeLibraryTag(
              "papers",
              name,
              to,
              expectedDocumentIds,
              papers,
            );
          },
        );
      else {
        attempted = true;
        result = await api.changeLibraryTag(
          "papers",
          name,
          to,
          expectedDocumentIds,
        );
      }
      const ids = new Set(expectedDocumentIds);
      const withChangedTag = (doc: Document) =>
        ids.has(doc.id)
          ? { ...doc, tags: replacePaperTag(doc.tags, name, to) }
          : doc;
      // Queued edits need the committed tags even if refreshing fails.
      const state = useReaderStore.getState();
      state.setDocuments(state.documents.map(withChangedTag));
      state.setTrash(state.trash.map(withChangedTag));
      return result;
    } catch (error) {
      if (attempted) {
        invalidateDocumentTags(expectedDocumentIds);
        failure =
          error instanceof SyntaxError ? "invalid_response" : "change_failed";
      } else {
        failure = "preferences_failed";
      }
      throw error;
    } finally {
      const refreshed = await Promise.allSettled([
        refreshLibrary(),
        refreshTrash(),
      ]);
      if (failure) {
        const outcome = (read: PromiseSettledResult<boolean>) => {
          if (read.status === "rejected") return "failed";
          return read.value ? "reloaded" : "superseded";
        };
        reportDiagnostic({
          level: "error",
          event: "paper.tag_change.failed",
          operation: to ? "rename" : "remove",
          reasonCode: failure,
          documentsRefresh: outcome(refreshed[0]),
          trashRefresh: outcome(refreshed[1]),
        });
      }
      if (refreshed.some((result) => result.status === "rejected"))
        toast.error(t("无法刷新论文库"));
    }
  });
}

/** Replace the matching labels once, preserving unrelated labels and their order. */
export function replacePaperTag(tags: string[], name: string, to?: string) {
  let replacement = to;
  return tags.flatMap((tag) => {
    if (!sameTag(tag, name)) return tag;
    const next = replacement;
    replacement = undefined;
    return next ?? [];
  });
}

export const toggleTagFor = (docs: Document[], name: string) =>
  docs.every((doc) => hasTag(doc, name))
    ? removeTag(docs, name)
    : addTags(docs, [name]);

export const setReadingStatus = (
  docs: Document[],
  readingStatus: ReadingStatus,
) =>
  patchPapers(
    docs
      .filter((doc) => doc.readingStatus !== readingStatus)
      .map((doc) => [doc, { readingStatus }]),
  );
export const setStarred = (docs: Document[], favorite: boolean) =>
  patchPapers(
    docs
      .filter((doc) => doc.favorite !== favorite)
      .map((doc) => [doc, { favorite }]),
  );

const invalidName = () => t("分类名（含上级分类）须为 1–40 个字符");

/** Create a category, optionally placing documents in it. Returns false on bad names. */
export async function createCategory(
  library: LibraryMode,
  name: string,
  docs: Document[] = [],
  parent = "",
) {
  name = cleanCategory(parent ? `${parent}/${name}` : name);
  if (!validCategory(name)) {
    toast.error(invalidName());
    return false;
  }
  const existing = paperCategories(
    sectionPrefs(library),
    libraryDocs(library),
  ).find((item) => item.toLowerCase() === name.toLowerCase());
  if (!existing)
    await saveSectionPreferences(library, (prefs) => ({
      ...prefs,
      categories: [...paperCategories(prefs, libraryDocs(library)), name],
    }));
  if (docs.length) await addToCategory(docs, existing || name);
  return true;
}

/** Where the current view goes once `from` is renamed (`to`) or deleted. */
function followCategory(library: LibraryMode, from: string, to?: string) {
  const ui = libraryUI(library).getState();
  if (!ui.view.startsWith("folder:")) return;
  const current = ui.view.slice(7);
  if (!withinCategory(current, from)) return;
  ui.setView(
    to === undefined
      ? "all"
      : (`folder:${to}${current.slice(from.length)}` as PaperView),
  );
}

const folderMigration =
  (library: LibraryMode, from: string, to?: string) =>
  (prefs: LibraryPreferences) =>
    api.changeLibraryFolder(library, from, to, prefs[library]);

/** Rename a category; its subcategories move with it. */
export async function renameCategory(
  library: LibraryMode,
  from: string,
  to: string,
) {
  to = cleanCategory(to);
  if (to === from) return true;
  if (!validCategory(to)) {
    toast.error(invalidName());
    return false;
  }
  const prefs = sectionPrefs(library);
  const categories = paperCategories(prefs, libraryDocs(library));
  if (
    categories.some(
      (item) => item !== from && item.toLowerCase() === to.toLowerCase(),
    )
  ) {
    toast.error(t("已有名为“{{name}}”的分类", { name: to }));
    return false;
  }
  // Same queued, atomic path as dragging: a rename may follow a pending move.
  try {
    await updateLibraryPreferences(
      { [library]: renameCategoryPreferences(prefs, categories, from, to) },
      folderMigration(library, from, to),
    );
  } catch (e) {
    toast.error((e as Error).message);
    return false;
  }
  followCategory(library, from, to);
  await refreshLibrary().catch(() => {});
  return true;
}

export async function dropCategory(
  library: LibraryMode,
  from: string,
  target: string,
  placement: CategoryPlacement,
) {
  const current = sectionPrefs(library);
  const categories = paperCategories(current, libraryDocs(library));
  try {
    const move = categoryDrop(categories, from, target, placement);
    const prefs =
      from === move.path
        ? { ...current }
        : renameCategoryPreferences(current, categories, from, move.path);
    prefs.categories = move.categories;
    if (placement === "inside")
      prefs.collapsed = prefs.collapsed?.filter(
        (name) => name.toLowerCase() !== target.toLowerCase(),
      );
    await updateLibraryPreferences(
      { [library]: prefs },
      from === move.path
        ? undefined
        : folderMigration(library, from, move.path),
    );
    if (from !== move.path) {
      followCategory(library, from, move.path);
      await refreshLibrary();
    }
  } catch (error) {
    toast.error((error as Error).message);
  }
}

/** Delete a category and its subcategories; their documents stay. */
export async function deleteCategory(library: LibraryMode, name: string) {
  const prefs = sectionPrefs(library);
  const categories = paperCategories(prefs, libraryDocs(library));
  try {
    await updateLibraryPreferences(
      { [library]: removeCategoryPreferences(prefs, categories, name) },
      folderMigration(library, name),
    );
  } catch (e) {
    toast.error((e as Error).message);
    return;
  }
  followCategory(library, name);
  await refreshLibrary().catch(() => {});
}

export function openLink(url: string) {
  if (!url) return;
  if (window.neoreadDesktop?.openExternal)
    void window.neoreadDesktop
      .openExternal(url)
      .catch((e) => toast.error((e as Error).message));
  else window.open(url, "_blank", "noopener,noreferrer");
}

export function revealFile(doc: Document, open = false) {
  const desktop = window.neoreadDesktop;
  if (!desktop?.showDocumentFile) {
    toast.info(t("请在桌面版中打开文件"));
    return;
  }
  void (open ? desktop.openDocumentFile : desktop.showDocumentFile)(
    doc.id,
    doc.type,
  ).catch((e) => toast.error((e as Error).message));
}

const referencePattern =
  /^(?:https?:\/\/\S+|(?:arxiv:\s*)?\d{4}\.\d{4,5}(?:v\d+)?|(?:doi:\s*)?10\.\d{4,9}\/\S+)$/i;
/** A pasted arXiv ID, DOI or link; plain titles are only imported on request. */
export const looksLikeReference = (text: string) =>
  text.length <= 500 && referencePattern.test(text.trim());

/** Download a paper by identifier, link or title and show it in the list. */
export async function importReference(ref: string, target = "") {
  const smartCategory = target.startsWith("smart:") ? target.slice(6) : "";
  const folder = smartCategory
    ? ""
    : target.startsWith("folder:")
      ? target.slice(7)
      : target;
  const category = smartCategory ? { smartCategory } : folder ? { folder } : {};
  let doc;
  try {
    doc = target
      ? await api.resolveDocument(ref.trim(), {
          library: "papers",
          allowLarge: false,
          ...category,
        })
      : await api.resolveDocument(ref.trim());
  } catch (error) {
    if (!(error instanceof RequestError) || error.code !== "large-paper")
      throw error;
    const library = await confirmLargePaper();
    if (!library) throw new Error(t("已取消导入"));
    doc = await api.resolveDocument(ref.trim(), {
      library,
      allowLarge: true,
      ...(library === "papers" ? category : {}),
    });
  }
  await refreshLibrary().catch(() => {});
  const ui = usePaperUI.getState();
  if (doc.library === "papers") {
    const smart = useReaderStore
      .getState()
      .libraryPreferences.papers?.smartCategories?.find(
        (item) => item.id === smartCategory,
      );
    ui.setView(
      smart && inSmartCategory(doc, smart)
        ? `smart:${smart.id}`
        : folder && doc.folders.includes(folder)
          ? `folder:${folder}`
          : "all",
    );
    ui.setQuery("");
    ui.setTagFilter({ ...ui.tagFilter, tags: [] });
    ui.select(doc.id);
  }
  return doc;
}

// 查找结果直接体现在论文信息里；查找经常因来源缺少记录而失败，不弹提示。
export async function lookupPaper(doc: Document) {
  await api.lookupMetadata(doc.id).catch(() => {});
  await refreshLibrary().catch(() => {});
}
