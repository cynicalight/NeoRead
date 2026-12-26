import { createContext, useContext, useMemo } from "react";
import type { Link, PhrasingContent, Root, Text } from "mdast";
import { SKIP, visit } from "unist-util-visit";
import { t } from "../i18n";
import type { ToolActivity } from "@neoread/core";

export const LibraryResourceSession = createContext<string | undefined>(undefined);

/**
 * Library resource IDs are unique within a session and Pi keeps earlier tool
 * results in context, so an answer may cite resources from earlier turns.
 */
export function withEarlierResources(
  earlier: ToolActivity[],
  tools?: ToolActivity[],
) {
  const own = tools?.filter((tool) => tool.resources?.length) ?? [];
  return own.length ? [...earlier, ...own] : earlier;
}

// Navigation keys are saved citation keys (server-issued S labels, or the raw
// blockId of a search_document passage cited directly), or, before an answer
// is saved, the keys of passages its current attempt has actually read.
// Providers keep `sourceIds` referentially stable until the keys change.
type CitationNavigation = {
  sourceIds: readonly string[];
  previews?: Record<string, { text: string; label: string }>;
  navigate: (sourceId: string) => void;
};

export const ChatCitationNavigation = createContext<
  CitationNavigation | undefined
>(undefined);
export const LibraryCitationNavigation = createContext<
  CitationNavigation | undefined
>(undefined);

export function useConversationCitations() {
  const document = useContext(ChatCitationNavigation);
  const library = useContext(LibraryCitationNavigation);
  return useMemo(() => {
    if (!document || !library) return document ?? library;
    return {
      sourceIds: [...document.sourceIds, ...library.sourceIds],
      previews: { ...document.previews, ...library.previews },
      navigate: (sourceId: string) => {
        if (library.sourceIds.includes(sourceId)) library.navigate(sourceId);
        else document.navigate(sourceId);
      },
    };
  }, [document, library]);
}

// Streaming re-parses the tail block on every reveal; build each key set once.
const keySets = new WeakMap<readonly string[], ReadonlySet<string>>();
export function citationKeySet(sourceIds: readonly string[]) {
  let keys = keySets.get(sourceIds);
  if (!keys) keySets.set(sourceIds, (keys = new Set(sourceIds)));
  return keys;
}

// Keep paired native forms aligned with document_citations.go.
// Block IDs (corpus revision prefix may start with a digit) come first so
// "S1-x" is read as one key rather than "S1".
const blockKey = String.raw`[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)+`;
const sourceKey = String.raw`${blockKey}|[SR][1-9][0-9]*`;
const sourceList = String.raw`(?:${sourceKey})(?:[ \t]*[,，、;；][ \t]*(?:${sourceKey}))*`;
const nativeCitation = String.raw`\[${sourceList}\]|【${sourceList}】|［${sourceList}］|（${sourceList}）|\(${sourceList}\)`;
const describedCitation = String.raw`\[([^\[\]\r\n]*?)\bblockId(?:[ \t]+|[ \t]*[:：=][ \t]*)(${blockKey})[ \t]*\]`;
const citation = new RegExp(
  `${describedCitation}|${nativeCitation}|[^]*(?:|)`,
  "g",
);
const sourceKeys = new RegExp(sourceKey, "g");
const sourceKeyOnly = new RegExp(`^(?:${sourceKey})$`);
const sourceID = /^S[1-9][0-9]*$/;
const text = (value: string): Text => ({ type: "text", value });

function groupCitationLinks(parts: PhrasingContent[]): PhrasingContent[] {
  const grouped: PhrasingContent[] = [];
  for (let i = 0; i < parts.length; i++) {
    const first = parts[i];
    if (first.type !== "link") {
      grouped.push(first);
      continue;
    }
    const ids = new Set(
      new URLSearchParams(first.url.split("?")[1]).getAll("source"),
    );
    let next = i + 1;
    while (next < parts.length) {
      const gap = parts[next];
      const candidateIndex =
        gap.type === "text" && /^\s*$/.test(gap.value) ? next + 1 : next;
      const candidate = parts[candidateIndex];
      if (candidate?.type !== "link") break;
      new URLSearchParams(candidate.url.split("?")[1])
        .getAll("source")
        .forEach((id) => ids.add(id));
      i = candidateIndex;
      next = i + 1;
    }
    const params = new URLSearchParams();
    ids.forEach((id) => params.append("source", id));
    grouped.push({
      ...first,
      url: `#neoread-evidence?${params}`,
      children: [...ids].map((id) => text(`[${id}]`)),
    });
  }
  return grouped;
}

const noKeys: readonly string[] = [];
// Only known sources become links: saved, server-validated evidence, or
// passages the current attempt has read (validated again on click). Other
// answers retain readable labels.
export function remarkChatCitations({
  sourceIds = noKeys,
  generating = false,
}: { sourceIds?: readonly string[]; generating?: boolean } = {}) {
  const known = citationKeySet(sourceIds);
  return (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (node.type === "link" || node.type === "linkReference") return SKIP;
      if (node.type !== "text" || !parent || index === undefined) return;
      const parts: PhrasingContent[] = [];
      let start = 0;
      for (const match of node.value.matchAll(citation)) {
        parts.push(text(node.value.slice(start, match.index)));
        const raw = match[0];
        start = match.index + raw.length;
        const describedBlock = match[2];
        if (describedBlock && match[1].includes("blockId")) {
          parts.push(text(raw));
          continue;
        }
        const native = !raw.startsWith("");
        const markerParts = raw.replace(/^|$/g, "").split("");
        const kind = markerParts[0];
        if (
          !native &&
          !["cite", "filecite"].some(
            (name) => name.startsWith(kind) || kind.startsWith(name),
          )
        ) {
          parts.push(text(raw));
          continue;
        }
        const complete = native || raw.endsWith("");
        const ids = describedBlock
          ? [describedBlock]
          : native
            ? (raw.slice(1, -1).match(sourceKeys) ?? [])
            : markerParts.slice(1);
        if (!complete) {
          parts.push(text(generating ? "" : t("[引用未完成]")));
        } else if (
          (!native && kind !== "cite" && kind !== "filecite") ||
          !ids.length ||
          !ids.every((id) => sourceKeyOnly.test(id))
        ) {
          parts.push(text(t("[引用不可用]")));
        } else if (
          native &&
          !ids.some((id) => known.has(id)) &&
          !ids.every((id) => sourceID.test(id))
        ) {
          // Bracketed prose such as "(well-known)" is not a citation unless a
          // saved key confirms it.
          parts.push(text(raw));
        } else {
          for (const id of ids) {
            const label = `[${id}]`;
            parts.push(
              known.has(id)
                ? ({
                    type: "link",
                    url: `#neoread-evidence?${new URLSearchParams({ source: id })}`,
                    children: [text(label)],
                  } satisfies Link)
                : text(label),
            );
          }
        }
      }
      if (!start) return;
      parts.push(text(node.value.slice(start)));
      const visible = groupCitationLinks(
        parts.filter((part) => part.type !== "text" || part.value),
      );
      (parent.children as PhrasingContent[]).splice(index, 1, ...visible);
      return [SKIP, index + visible.length];
    });
  };
}
