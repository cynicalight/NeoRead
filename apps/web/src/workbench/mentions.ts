import type {
  Document,
  LibraryMode,
  LibraryPreferences,
  SmartCategory,
} from "@neoread/core";
import { tagKey } from "../library";
import { categoryParent, inSmartCategory } from "../papers/model";
import type { WorkbenchDraft } from "./WorkbenchComposer";
import { workbenchDocumentLimit } from "./composer-store";

export function mentionAt(text: string, caret: number) {
  const match =
    /(?:^|[\s\p{Script=Han}，。；：、])([@#])([^\s@#，。；：、]*)$/u.exec(
      text.slice(0, caret),
    );
  if (!match) return;
  return {
    start: caret - match[2].length - 1,
    end: caret,
    tags: match[1] === "#",
    query: match[2],
  };
}

type Trigger = NonNullable<ReturnType<typeof mentionAt>>;
type Option = {
  label: string;
  kind: string;
  ids: string[];
  smart?: SmartCategory;
};

export function mentionOptions(
  documents: Document[],
  libraries: LibraryMode[],
  preferences: LibraryPreferences,
  trigger: Trigger,
) {
  const groups = new Map<string, Option>();
  const papers: Option[] = [];
  const query = trigger.tags
    ? tagKey(trigger.query)
    : trigger.query.toLowerCase();
  const group = (
    kind: string,
    label: string,
    key: string,
    id: string,
    smart?: SmartCategory,
  ) => {
    if (!key.includes(query)) return;
    const name = kind + ":" + (smart?.id ?? key);
    const option = groups.get(name) ?? { label, kind, ids: [], smart };
    // One paper may belong to more than one child of the same category.
    if (option.ids.at(-1) !== id) option.ids.push(id);
    groups.set(name, option);
  };
  for (const doc of documents) {
    if (doc.deletedAt || !libraries.includes(doc.library)) continue;
    if (trigger.tags) {
      for (const tag of doc.tags) group("标签", tag, tagKey(tag), doc.id);
      continue;
    }
    if (
      papers.length < 8 &&
      (doc.title + " " + doc.author).toLowerCase().includes(query)
    ) {
      papers.push({
        label: doc.title,
        kind: doc.library === "papers" ? "论文" : "图书",
        ids: [doc.id],
      });
    }
    for (const folder of doc.folders) {
      for (let name = folder; name; name = categoryParent(name)) {
        group("分类", name, name.toLowerCase(), doc.id);
        if (preferences[doc.library]?.subcategoryItems === false) break;
      }
    }
    if (doc.library !== "papers") continue;
    for (const smart of preferences.papers?.smartCategories ?? []) {
      if (
        smart.name.toLowerCase().includes(query) &&
        inSmartCategory(doc, smart)
      )
        group("智能分类", smart.name, smart.name.toLowerCase(), doc.id, smart);
    }
  }
  const categories = [...groups.values()].sort(
    (a, b) => a.label.length - b.label.length,
  );
  const first = trigger.tags ? 12 : 4;
  return [
    ...categories.slice(0, first),
    ...papers,
    ...categories.slice(first),
  ].slice(0, 12);
}

export function addMention(
  draft: WorkbenchDraft,
  trigger: Trigger,
  option: Option,
) {
  const documentIds = [...new Set([...draft.documentIds, ...option.ids])];
  if (!option.ids.length || documentIds.length > workbenchDocumentLimit) return;
  const prompt =
    draft.prompt.slice(0, trigger.start) + draft.prompt.slice(trigger.end);
  return { ...draft, prompt, documentIds };
}
