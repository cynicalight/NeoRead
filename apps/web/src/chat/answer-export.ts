import {
  neoreadLink,
  type Document,
  type Message,
  type SourceReference,
  type WebSource,
} from "@neoread/core";
import { exportMarkdownFile } from "../document-export";
import { getPaperNote } from "../paper-note-state";

const blockKey = String.raw`[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)+`;
const sourceKey = String.raw`${blockKey}|S[1-9][0-9]*`;
const sourceList = String.raw`(?:${sourceKey})(?:[ \t]*[,，、;；][ \t]*(?:${sourceKey}))*`;
const citationPattern = new RegExp(
  String.raw`\[(${sourceList})\]|【(${sourceList})】|［(${sourceList})］`,
  "g",
);
const keyPattern = new RegExp(sourceKey, "g");

function sourceHref(ref: SourceReference, fallbackDocumentId?: string) {
  const id = ref.documentId || fallbackDocumentId;
  if (!id) return "";
  const page = ref.location?.type === "pdf" ? ref.location.page : undefined;
  return neoreadLink({ id, ...(page && page > 0 ? { page } : {}) });
}

function sourceLabel(
  ref: SourceReference,
  docsById: Map<string, Document>,
  fallbackDocumentId?: string,
) {
  const id = ref.documentId || fallbackDocumentId || "";
  const title = docsById.get(id)?.title || "";
  const loc =
    ref.location?.type === "pdf"
      ? `第 ${ref.location.page} 页`
      : ref.location?.type === "epub"
        ? "EPUB 原文"
        : "";
  if (title && loc) return `${title} · ${loc}`;
  return title || loc || ref.sourceId || ref.blockId || "原文";
}

function escapeLinkLabel(label: string) {
  return label.replace(/[\[\]\r\n]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Rewrite known inline citation keys into clickable `neoread://open` Markdown
 * links and append a deduplicated sources section. Fenced code blocks are left
 * untouched.
 */
export function formatAnswerWithNeoReadLinks(
  content: string,
  {
    references = [],
    webSources = [],
    documents = [],
    fallbackDocumentId,
  }: {
    references?: SourceReference[];
    webSources?: WebSource[];
    documents?: Document[];
    fallbackDocumentId?: string;
  } = {},
): string {
  const docsById = new Map(documents.map((doc) => [doc.id, doc]));
  const byKey = new Map<string, { label: string; href: string }>();
  const uniqueSources: { label: string; href: string }[] = [];
  const seenSources = new Set<string>();

  for (const ref of references) {
    const href = sourceHref(ref, fallbackDocumentId);
    if (!href) continue;
    const label = escapeLinkLabel(sourceLabel(ref, docsById, fallbackDocumentId));
    const entry = { label, href };
    if (ref.sourceId) byKey.set(ref.sourceId, entry);
    if (ref.blockId) byKey.set(ref.blockId, entry);
    const dedupeKey = `${href}|${label}`;
    if (!seenSources.has(dedupeKey)) {
      seenSources.add(dedupeKey);
      uniqueSources.push(entry);
    }
  }

  const lines = content.split("\n");
  let inFence = false;
  const rewritten = lines.map((line) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence || byKey.size === 0) return line;
    return line.replace(citationPattern, (full, g1, g2, g3) => {
      const list: string = g1 || g2 || g3 || "";
      const keys = list.match(keyPattern) ?? [];
      if (!keys.length || !keys.some((key) => byKey.has(key))) return full;
      return keys
        .map((key) => {
          const target = byKey.get(key);
          return target ? `[${target.label}](${target.href})` : `[${key}]`;
        })
        .join(" ");
    });
  });

  const sections: string[] = [rewritten.join("\n").trimEnd()];
  if (uniqueSources.length > 0) {
    sections.push(
      "### 原文参考\n\n" +
        uniqueSources.map((item) => `- [${item.label}](${item.href})`).join("\n"),
    );
  }
  const uniqueWeb = webSources.filter((item) => /^https?:\/\//i.test(item.url));
  if (uniqueWeb.length > 0) {
    sections.push(
      "### 网页参考\n\n" +
        uniqueWeb
          .map(
            (item) =>
              `- [${escapeLinkLabel(item.title || item.url)}](${item.url})`,
          )
          .join("\n"),
    );
  }
  return sections.filter(Boolean).join("\n\n") + "\n";
}

export async function appendAnswerToPaperNote(
  documentId: string,
  markdown: string,
): Promise<void> {
  const snippet = markdown.trim();
  if (!snippet) return;
  const note = getPaperNote(documentId);
  await note.load();
  const current = note.getSnapshot().body;
  const next = current.trim()
    ? `${current.trimEnd()}\n\n---\n\n${snippet}\n`
    : `${snippet}\n`;
  note.edit(next);
  await note.flush();
}

export async function downloadAnswerMarkdown(
  markdown: string,
  title = "AI回答",
): Promise<void> {
  const safe =
    title
      .replace(/[\\/:*?"<>|\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60) || "AI回答";
  await exportMarkdownFile(
    markdown,
    safe,
    "markdown",
    new AbortController().signal,
  );
}

export function answerNoteTargets(
  message: Message | undefined,
  documents: Document[],
  scopedDocumentIds: string[] = [],
): { id: string; title: string }[] {
  const docsById = new Map(
    documents
      .filter((doc) => !doc.deletedAt)
      .map((doc) => [doc.id, doc]),
  );
  const ordered: string[] = [];
  const add = (id?: string) => {
    if (id && docsById.has(id) && !ordered.includes(id)) ordered.push(id);
  };
  for (const ref of message?.references ?? []) add(ref.documentId);
  add(message?.documentId);
  for (const id of scopedDocumentIds) add(id);
  for (const doc of docsById.values()) {
    if (ordered.length >= 20) break;
    add(doc.id);
  }
  return ordered.map((id) => ({
    id,
    title: docsById.get(id)?.title || id,
  }));
}
