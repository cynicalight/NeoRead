import {
  neoreadLink,
  type LibraryResourceRef,
  type Message,
  type TOCItem,
  type ToolActivity,
} from "@neoread/core";
import { t } from "../i18n";
import { referenceLabel } from "../references";

const VALID_DOC_ID = /^[0-9a-f]{32}$/;

// Mirror citation syntax from citations.ts so saved note links stay consistent
// with what the user saw in chat.
const blockKey = String.raw`[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)+`;
const sourceKey = String.raw`${blockKey}|[SR][1-9][0-9]*`;
const sourceList = String.raw`(?:${sourceKey})(?:[ \t]*[,，、;；][ \t]*(?:${sourceKey}))*`;
const nativeCitation = String.raw`\[${sourceList}\]|【${sourceList}】|［${sourceList}］|（${sourceList}）|\(${sourceList}\)`;
const describedCitation = String.raw`\[([^\[\]\r\n]*?)\bblockId(?:[ \t]+|[ \t]*[:：=][ \t]*)(${blockKey})[ \t]*\]`;
const citationPattern = new RegExp(
  `${describedCitation}|${nativeCitation}|[^]*(?:|)`,
  "g",
);
const sourceKeysPattern = new RegExp(sourceKey, "g");
const sourceKeyOnly = new RegExp(`^(?:${sourceKey})$`);

type ResolvedCitation = {
  label: string;
  href?: string;
};

function escapeLinkLabel(label: string) {
  return label.replace(/\s+/g, " ").trim().replace(/[[\]]/g, "\\$&");
}

function buildCitationMap(
  message: Pick<Message, "documentId" | "references">,
  targetDocumentId: string,
  toc: TOCItem[],
  tools: ToolActivity[],
): Map<string, ResolvedCitation> {
  const map = new Map<string, ResolvedCitation>();
  const docId = message.documentId;
  const docToc = docId && docId === targetDocumentId ? toc : [];
  for (const ref of message.references ?? []) {
    const key = ref.sourceId ?? ref.blockId;
    if (!key) continue;
    const label = referenceLabel(ref.location, docToc);
    let href: string | undefined;
    if (VALID_DOC_ID.test(docId)) {
      if (
        ref.location.type === "pdf" &&
        Number.isInteger(ref.location.page) &&
        ref.location.page > 0
      ) {
        href = neoreadLink({ id: docId, page: ref.location.page });
      } else if (ref.location.type === "epub" && ref.location.href) {
        href = neoreadLink({
          id: docId,
          href: ref.location.href,
          block: ref.location.blockId || ref.blockId,
        });
      } else {
        href = neoreadLink({ id: docId });
      }
    }
    map.set(key, { label, href });
  }
  const effectiveTarget = targetDocumentId || docId;
  for (const tool of tools) {
    for (const resource of tool.resources ?? []) {
      map.set(resource.id, resolveLibraryResource(resource, effectiveTarget));
    }
  }
  return map;
}

function resolveLibraryResource(
  resource: LibraryResourceRef,
  targetDocumentId: string,
): ResolvedCitation {
  const sameDoc = !!targetDocumentId && resource.documentId === targetDocumentId;
  const page =
    typeof resource.page === "number" &&
    Number.isInteger(resource.page) &&
    resource.page > 0
      ? resource.page
      : undefined;
  let label: string;
  if (sameDoc && page) {
    label = t("第 {{page}} 页", { page });
  } else if (sameDoc && resource.label) {
    label = resource.label;
  } else {
    label = resource.label
      ? `${resource.title} · ${resource.label}`
      : resource.title;
  }
  const href = VALID_DOC_ID.test(resource.documentId)
    ? neoreadLink({
        id: resource.documentId,
        ...(resource.kind === "annotation" &&
        resource.annotationId &&
        VALID_DOC_ID.test(resource.annotationId)
          ? { annotation: resource.annotationId }
          : {}),
        ...(page
          ? { page }
          : resource.href
            ? { href: resource.href, block: resource.blockId }
            : {}),
      })
    : undefined;
  return { label, href };
}

function extractCitationIds(match: RegExpExecArray): string[] | null {
  const raw = match[0];
  const describedBlock = match[2];
  if (describedBlock && match[1]?.includes("blockId")) return null;
  const native = !raw.startsWith("");
  if (!native) {
    if (!raw.endsWith("")) return null;
    const parts = raw.slice(1, -1).split("");
    const kind = parts[0];
    if (kind !== "cite" && kind !== "filecite") return null;
    const ids = parts.slice(1);
    return ids.length && ids.every((id) => sourceKeyOnly.test(id)) ? ids : null;
  }
  const ids = describedBlock
    ? [describedBlock]
    : (raw.slice(1, -1).match(sourceKeysPattern) ?? []);
  return ids.length && ids.every((id) => sourceKeyOnly.test(id)) ? ids : null;
}

function formatCitationTokens(
  ids: string[],
  citations: Map<string, ResolvedCitation>,
): string {
  const seen = new Set<string>();
  const rendered: string[] = [];
  for (const id of ids) {
    const resolved = citations.get(id);
    if (!resolved) {
      const fallback = `[${id}]`;
      if (!seen.has(fallback)) {
        seen.add(fallback);
        rendered.push(fallback);
      }
      continue;
    }
    const label = escapeLinkLabel(resolved.label);
    const dedupeKey = `${label}\0${resolved.href ?? ""}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    rendered.push(resolved.href ? `[${label}](${resolved.href})` : `[${label}]`);
  }
  return rendered.join(t("、"));
}

function replaceCitationsInText(
  text: string,
  citations: Map<string, ResolvedCitation>,
): string {
  citationPattern.lastIndex = 0;
  type MatchEntry = { start: number; end: number; ids: string[] };
  const matches: MatchEntry[] = [];
  let match: RegExpExecArray | null;
  while ((match = citationPattern.exec(text)) !== null) {
    const ids = extractCitationIds(match);
    if (!ids || !ids.some((id) => citations.has(id))) continue;
    matches.push({
      start: match.index,
      end: match.index + match[0].length,
      ids,
    });
  }
  if (!matches.length) return text;
  // Merge consecutive citation markers separated only by optional spaces so
  // `[S1][S2]` pointing to the same page becomes one clean link.
  const merged: MatchEntry[] = [];
  for (const entry of matches) {
    const prev = merged[merged.length - 1];
    if (prev && /^[ \t]*$/.test(text.slice(prev.end, entry.start))) {
      prev.end = entry.end;
      prev.ids.push(...entry.ids);
    } else {
      merged.push({ ...entry, ids: [...entry.ids] });
    }
  }
  let out = "";
  let cursor = 0;
  for (const entry of merged) {
    out += text.slice(cursor, entry.start);
    out += formatCitationTokens(entry.ids, citations);
    cursor = entry.end;
  }
  out += text.slice(cursor);
  return out;
}

/** Finds closing `]` matching `[` at `open`, skipping escapes and inline code. */
function findClosingBracket(line: string, open: number): number {
  let depth = 0;
  for (let i = open; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (line[i + ticks] === "`") ticks++;
      const close = line.indexOf("`".repeat(ticks), i + ticks);
      if (close !== -1) {
        i = close + ticks - 1;
        continue;
      }
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Finds closing `)` matching `(` at `open`, handling escapes and nested parens. */
function findClosingParen(line: string, open: number): number {
  let depth = 0;
  for (let i = open; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Rewrites citations in one prose line while leaving code, math and links untouched. */
function replaceCitationsInLine(
  line: string,
  citations: Map<string, ResolvedCitation>,
): string {
  // Skip Markdown reference link definitions such as `[S1]: https://...`.
  if (/^[ \t]{0,3}\[[^\]\r\n]+\]:[ \t]/.test(line)) return line;
  let out = "";
  let segmentStart = 0;
  let i = 0;
  const flush = (end: number) => {
    if (end > segmentStart) {
      out += replaceCitationsInText(line.slice(segmentStart, end), citations);
    }
  };
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    // Inline code span: `` `...` ``
    if (ch === "`") {
      let ticks = 1;
      while (line[i + ticks] === "`") ticks++;
      const delim = "`".repeat(ticks);
      let searchFrom = i + ticks;
      let close = -1;
      while (searchFrom < line.length) {
        const idx = line.indexOf(delim, searchFrom);
        if (idx === -1) break;
        const before = idx > 0 && line[idx - 1] === "`";
        const after = line[idx + ticks] === "`";
        if (!before && !after) {
          close = idx;
          break;
        }
        searchFrom = idx + 1;
      }
      if (close !== -1) {
        flush(i);
        out += line.slice(i, close + ticks);
        i = close + ticks;
        segmentStart = i;
        continue;
      }
      i += ticks;
      continue;
    }
    // Inline math: `$...$` or `$$...$$`
    if (ch === "$") {
      let size = 1;
      while (line[i + size] === "$") size++;
      if (size <= 2) {
        let close = -1;
        for (let j = i + size; j < line.length; j++) {
          if (line[j] === "\\") {
            j++;
            continue;
          }
          if (line[j] !== "$") continue;
          let run = 1;
          while (line[j + run] === "$") run++;
          if (run === size && j > i + size) {
            close = j;
            break;
          }
          j += run - 1;
        }
        if (close !== -1) {
          flush(i);
          out += line.slice(i, close + size);
          i = close + size;
          segmentStart = i;
          continue;
        }
      }
      i += size;
      continue;
    }
    // Existing Markdown inline links/images: `[label](dest)` or `![alt](dest)`
    if (ch === "[" || (ch === "!" && line[i + 1] === "[")) {
      const bracketStart = ch === "!" ? i + 1 : i;
      const bracketEnd = findClosingBracket(line, bracketStart);
      if (bracketEnd !== -1 && line[bracketEnd + 1] === "(") {
        const parenEnd = findClosingParen(line, bracketEnd + 1);
        if (parenEnd !== -1) {
          flush(i);
          out += line.slice(i, parenEnd + 1);
          i = parenEnd + 1;
          segmentStart = i;
          continue;
        }
      }
    }
    i++;
  }
  flush(line.length);
  return out;
}

/**
 * Formats a saved Agent answer for appending into a document's paper note:
 * preserves Markdown structure (headings, lists, tables, math, Mermaid/SVG
 * diagrams) verbatim while converting known chat citations into clickable
 * `neoread://` links where supported.
 */
export function formatAnswerForPaperNote(
  message: Pick<Message, "documentId" | "content" | "references">,
  options: {
    targetDocumentId?: string;
    toc?: TOCItem[];
    tools?: ToolActivity[];
  } = {},
): string {
  const body = message.content.replace(/\r\n?/g, "\n").trim();
  if (!body) return "";
  const citations = buildCitationMap(
    message,
    options.targetDocumentId ?? message.documentId,
    options.toc ?? [],
    options.tools ?? [],
  );
  if (!citations.size) return body;

  const lines = body.split("\n");
  let fenceChar: "`" | "~" | "" = "";
  let fenceLen = 0;
  let inBlockMath = false;

  const result = lines.map((line) => {
    if (fenceChar) {
      const trimmed = line.replace(/^[ \t>]*/, "");
      const closeMatch = /^(`{3,}|~{3,})[ \t]*$/.exec(trimmed);
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        fenceChar = "";
        fenceLen = 0;
      }
      return line;
    }
    if (inBlockMath) {
      if (/^[ \t>]*\$\$[ \t]*$/.test(line)) inBlockMath = false;
      return line;
    }
    const trimmed = line.replace(/^[ \t>]*/, "");
    const openFence = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (openFence) {
      const marker = openFence[1];
      const info = openFence[2] ?? "";
      // CommonMark: backtick fence info strings cannot contain backticks.
      if (marker[0] === "~" || !info.includes("`")) {
        fenceChar = marker[0] as "`" | "~";
        fenceLen = marker.length;
        return line;
      }
    }
    if (/^[ \t>]*\$\$[ \t]*$/.test(line)) {
      inBlockMath = true;
      return line;
    }
    return replaceCitationsInLine(line, citations);
  });

  return result.join("\n");
}
