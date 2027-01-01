import type { Document, LibraryPreferences, SmartCategory } from "@neoread/core";
import { tagKey } from "../library";
import { categoryParent, inSmartCategory } from "../papers/model";

// Mirrors validateWorkbenchScope. A group must fit in full.
export const workbenchDocumentLimit = 32;

export type ScopeOption = {
  kind: "category" | "smart" | "tag";
  id: string;
  description: string;
  rule?: string;
  ids: Set<string>;
};

export function scopeOptions(
  documents: Document[],
  preferences: LibraryPreferences,
  tags: boolean,
  query: string,
) {
  const groups = new Map<string, ScopeOption>();
  const term = tags ? tagKey(query) : query.toLowerCase();
  function add(kind: ScopeOption["kind"], label: string, documentId: string, smart?: SmartCategory) {
    const name = tags ? tagKey(label) : label.toLowerCase();
    if (!name.includes(term)) return;
    const id = smart?.id ?? name;
    const key = kind + ":" + id;
    let group = groups.get(key);
    if (!group) {
      group = {
        kind, id, description: label, ids: new Set(),
        rule: smart && "#" + smart.tags.join(" #"),
      };
      groups.set(key, group);
    }
    group.ids.add(documentId);
  }
  for (const doc of documents) {
    if (doc.deletedAt) continue;
    if (tags) {
      for (const tag of doc.tags) add("tag", tag, doc.id);
      continue;
    }
    for (const folder of doc.folders) {
      for (let name = folder; name; name = categoryParent(name)) {
        add("category", name, doc.id);
        if (preferences[doc.library]?.subcategoryItems === false) break;
      }
    }
    if (doc.library === "papers") {
      for (const smart of preferences.papers?.smartCategories ?? []) {
        if (smart.name.toLowerCase().includes(term) && inSmartCategory(doc, smart))
          add("smart", smart.name, doc.id, smart);
      }
    }
  }
  return [...groups.values()].sort((a, b) => a.description.length - b.description.length);
}
