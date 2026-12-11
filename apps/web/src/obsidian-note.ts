import type { Blockquote, Paragraph, PhrasingContent, Root, Text } from "mdast";
import { SKIP, visit } from "unist-util-visit";

export type FrontmatterScalar = string | number | boolean | null;
export type FrontmatterValue = FrontmatterScalar | FrontmatterScalar[];

export interface FrontmatterEntry {
  key: string;
  value: FrontmatterValue;
}

export interface ParsedFrontmatter {
  frontmatter: FrontmatterEntry[] | null;
  body: string;
}

export type ObsidianBlock =
  | { type: "markdown"; content: string }
  | {
      type: "details";
      open: boolean;
      summary: string;
      children: ObsidianBlock[];
    };

export type CalloutCategory =
  | "abstract"
  | "note"
  | "info"
  | "tip"
  | "success"
  | "question"
  | "warning"
  | "danger"
  | "example"
  | "quote";

export interface ParsedWikilinkImage {
  target: string;
  alt: string;
  width?: number;
  height?: number;
  isImage: boolean;
}

export interface ParsedWikilink {
  target: string;
  label: string;
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i;

const CALLOUT_CATEGORY_MAP: Record<string, CalloutCategory> = {
  abstract: "abstract",
  summary: "abstract",
  tldr: "abstract",
  note: "note",
  info: "info",
  todo: "info",
  tip: "tip",
  hint: "tip",
  important: "tip",
  success: "success",
  check: "success",
  done: "success",
  question: "question",
  help: "question",
  faq: "question",
  warning: "warning",
  caution: "warning",
  attention: "warning",
  danger: "danger",
  error: "danger",
  fail: "danger",
  failure: "danger",
  missing: "danger",
  bug: "danger",
  example: "example",
  quote: "quote",
  cite: "quote",
};

const DEFAULT_CALLOUT_TITLES: Record<string, string> = {
  abstract: "Abstract",
  summary: "Summary",
  tldr: "TL;DR",
  note: "Note",
  info: "Info",
  todo: "Todo",
  tip: "Tip",
  hint: "Hint",
  important: "Important",
  success: "Success",
  check: "Check",
  done: "Done",
  question: "Question",
  help: "Help",
  faq: "FAQ",
  warning: "Warning",
  caution: "Caution",
  attention: "Attention",
  danger: "Danger",
  error: "Error",
  fail: "Fail",
  failure: "Failure",
  missing: "Missing",
  bug: "Bug",
  example: "Example",
  quote: "Quote",
  cite: "Cite",
};

export function normalizeCalloutCategory(rawType: string): CalloutCategory {
  return CALLOUT_CATEGORY_MAP[rawType.toLowerCase()] ?? "note";
}

export function defaultCalloutTitle(rawType: string): string {
  const lower = rawType.toLowerCase();
  return (
    DEFAULT_CALLOUT_TITLES[lower] ??
    (rawType ? rawType[0].toUpperCase() + rawType.slice(1) : "Note")
  );
}

/** Strips inline `# comment` only when outside single/double quotes. */
function stripInlineYamlComment(raw: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (quote === '"' && ch === "\\" && i + 1 < raw.length) {
        i++;
        continue;
      }
      if (quote === "'" && ch === "'" && raw[i + 1] === "'") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function unquoteYamlString(raw: string): string | null {
  if (raw.length < 2) return null;
  if (raw.startsWith('"') && raw.endsWith('"')) {
    let out = "";
    for (let i = 1; i < raw.length - 1; i++) {
      if (raw[i] === "\\" && i + 1 < raw.length - 1) {
        const next = raw[++i];
        if (next === "n") out += "\n";
        else if (next === "t") out += "\t";
        else if (next === "r") out += "\r";
        else out += next;
      } else {
        out += raw[i];
      }
    }
    return out;
  }
  if (raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return null;
}

function parseYamlScalar(raw: string): FrontmatterScalar {
  const cleaned = stripInlineYamlComment(raw).trim();
  if (!cleaned) return null;
  const unquoted = unquoteYamlString(cleaned);
  if (unquoted !== null) return unquoted === "" ? null : unquoted;
  if (cleaned === "null" || cleaned === "~") return null;
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleaned)) {
    const num = Number(cleaned);
    if (Number.isFinite(num)) return num;
  }
  return cleaned;
}

function parseInlineYamlArray(raw: string): FrontmatterScalar[] | null {
  const cleaned = stripInlineYamlComment(raw).trim();
  if (!cleaned.startsWith("[") || !cleaned.endsWith("]")) return null;
  const inner = cleaned.slice(1, -1).trim();
  if (!inner) return [];
  const items: FrontmatterScalar[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      current += ch;
      if (quote === '"' && ch === "\\" && i + 1 < inner.length) {
        current += inner[++i];
        continue;
      }
      if (quote === "'" && ch === "'" && inner[i + 1] === "'") {
        current += inner[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ",") {
      items.push(parseYamlScalar(current));
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim() || items.length > 0) {
    const trimmed = current.trim();
    if (trimmed) items.push(parseYamlScalar(trimmed));
  }
  return items;
}

const YAML_KEY_LINE = /^([A-Za-z0-9_.\-\u4e00-\u9fff]+)[ \t]*:(.*)$/;

/**
 * Parses leading Obsidian YAML frontmatter (`--- ... ---`) without altering
 * notes that do not start with a valid frontmatter block.
 */
export function parseObsidianFrontmatter(markdown: string): ParsedFrontmatter {
  const normalized = markdown.startsWith("\uFEFF")
    ? markdown.slice(1)
    : markdown;
  const openMatch = /^---[ \t]*\r?\n/.exec(normalized);
  if (!openMatch) return { frontmatter: null, body: markdown };

  const rest = normalized.slice(openMatch[0].length);
  const lines = rest.split(/\r?\n/);
  let closeIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) {
      closeIndex = i;
      break;
    }
  }
  if (closeIndex === -1) return { frontmatter: null, body: markdown };

  const yamlLines = lines.slice(0, closeIndex);
  const entries: FrontmatterEntry[] = [];
  let i = 0;

  while (i < yamlLines.length) {
    const line = yamlLines[i];
    if (!line.trim() || /^\s*#/.test(line)) {
      i++;
      continue;
    }
    if (/^\s/.test(line)) {
      // Unexpected indented line outside a key/list block -> not valid frontmatter.
      return { frontmatter: null, body: markdown };
    }
    const match = YAML_KEY_LINE.exec(line);
    if (!match) return { frontmatter: null, body: markdown };

    const key = match[1].trim();
    const rawRest = match[2].trim();
    const withoutComment = stripInlineYamlComment(rawRest).trim();

    // Block scalar (`>`, `>-`, `|`, `|-`)
    if (/^[|>][+-]?$/.test(withoutComment)) {
      const folded = withoutComment.startsWith(">");
      const blockLines: string[] = [];
      let baseIndent: number | null = null;
      i++;
      while (i < yamlLines.length) {
        const next = yamlLines[i];
        if (!next.trim()) {
          blockLines.push("");
          i++;
          continue;
        }
        const indent = next.match(/^[ \t]+/)?.[0].length ?? 0;
        if (indent === 0) break;
        if (baseIndent === null) baseIndent = indent;
        blockLines.push(next.slice(Math.min(indent, baseIndent)));
        i++;
      }
      const joined = folded
        ? blockLines
            .join("\n")
            .replace(/\n{2,}/g, "\u0000")
            .replace(/\n/g, " ")
            .replace(/\u0000/g, "\n\n")
            .trim()
        : blockLines.join("\n").trimEnd();
      entries.push({ key, value: joined || null });
      continue;
    }

    // Inline array (`[a, b]`)
    const inlineArray = parseInlineYamlArray(rawRest);
    if (inlineArray !== null) {
      entries.push({ key, value: inlineArray });
      i++;
      continue;
    }

    // Empty inline value -> check for subsequent block list (`- item`)
    if (!withoutComment) {
      const listItems: FrontmatterScalar[] = [];
      let j = i + 1;
      let sawList = false;
      while (j < yamlLines.length) {
        const next = yamlLines[j];
        if (!next.trim() || /^\s*#/.test(next)) {
          j++;
          continue;
        }
        const itemMatch = /^[ \t]*-[ \t]+(.*)$/.exec(next);
        if (itemMatch) {
          sawList = true;
          listItems.push(parseYamlScalar(itemMatch[1]));
          j++;
          continue;
        }
        if (/^[ \t]*-[ \t]*$/.test(next)) {
          sawList = true;
          listItems.push(null);
          j++;
          continue;
        }
        break;
      }
      if (sawList) {
        entries.push({ key, value: listItems });
        i = j;
      } else {
        entries.push({ key, value: null });
        i++;
      }
      continue;
    }

    entries.push({ key, value: parseYamlScalar(rawRest) });
    i++;
  }

  if (entries.length === 0) return { frontmatter: null, body: markdown };

  const body = lines
    .slice(closeIndex + 1)
    .join("\n")
    .replace(/^\n+/, "");
  return { frontmatter: entries, body };
}

/** Allows only http:// and https:// URLs that parse cleanly. */
export function isSafeHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Validates and normalizes an Obsidian relative asset path (e.g. `figures/fig_01.png`).
 * Rejects empty paths, absolute paths, URI schemes, control characters, query strings,
 * and path traversal (`..`, raw or percent-encoded).
 */
export function sanitizeNoteAssetPath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  if (/[\x00-\x1f\x7f?]/.test(trimmed)) return null;
  if (trimmed.includes(":")) return null;

  // Strip optional Obsidian fragment suffix (`fig.png#center`)
  const withoutHash = trimmed.split("#")[0].trim();
  if (!withoutHash) return null;

  const normalized = withoutHash.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    normalized.startsWith("~") ||
    normalized.includes("//")
  ) {
    return null;
  }

  // Decode up to twice to catch single- and double-encoded traversal (`%2e%2e`, `%252e%252e`).
  let decoded = normalized;
  let filesystemPath = normalized;
  for (let pass = 0; pass < 2; pass++) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return null;
    }
    if (next === decoded) break;
    decoded = next.replace(/\\/g, "/");
    if (pass === 0) filesystemPath = decoded;
    if (
      /[\x00-\x1f\x7f?:]/.test(decoded) ||
      decoded.startsWith("/") ||
      decoded.startsWith("~") ||
      decoded.includes("//")
    ) {
      return null;
    }
  }

  const checkSegments = (candidate: string): string[] | null => {
    const stripped = candidate.replace(/^(?:\.\/)+/, "");
    if (!stripped) return null;
    const segments = stripped.split("/");
    for (const seg of segments) {
      if (!seg || seg === "." || seg === "..") return null;
    }
    return segments;
  };

  const cleanSegments = checkSegments(filesystemPath);
  if (!cleanSegments || !checkSegments(normalized) || !checkSegments(decoded)) {
    return null;
  }
  return cleanSegments.join("/");
}

export function buildNoteAssetUrl(
  documentId: string,
  relativePath: string,
): string | null {
  const clean = sanitizeNoteAssetPath(relativePath);
  if (!clean || !documentId) return null;
  return `/api/documents/${encodeURIComponent(documentId)}/note-assets?path=${encodeURIComponent(clean)}`;
}

export function parseWikilinkImage(inner: string): ParsedWikilinkImage {
  const parts = inner.split("|").map((part) => part.trim());
  const target = parts[0] ?? "";
  let width: number | undefined;
  let height: number | undefined;
  const altParts: string[] = [];

  for (let i = 1; i < parts.length; i++) {
    const token = parts[i];
    if (!token) continue;
    const sizeMatch = /^(\d{2,4})(?:x(\d{2,4}))?$/.exec(token);
    if (sizeMatch && width === undefined) {
      const parsedW = Number(sizeMatch[1]);
      if (parsedW >= 16 && parsedW <= 4096) width = parsedW;
      if (sizeMatch[2]) {
        const parsedH = Number(sizeMatch[2]);
        if (parsedH >= 16 && parsedH <= 4096) height = parsedH;
      }
      continue;
    }
    altParts.push(token);
  }

  const targetWithoutHash = target.split("#")[0].trim();
  const isImage = IMAGE_EXTENSION.test(targetWithoutHash);
  return {
    target,
    alt: altParts.join(" | "),
    width,
    height,
    isImage,
  };
}

export function parseWikilink(inner: string): ParsedWikilink {
  const pipe = inner.indexOf("|");
  if (pipe === -1) {
    const target = inner.trim();
    return { target, label: target };
  }
  const target = inner.slice(0, pipe).trim();
  const label = inner.slice(pipe + 1).trim() || target;
  return { target, label };
}

/**
 * Detects whether a note uses Obsidian extended syntax (YAML frontmatter,
 * callouts, wikilinks/embeds, `<details>` blocks, or Mermaid fences).
 */
export function hasObsidianSyntax(markdown: string): boolean {
  if (!markdown) return false;
  if (parseObsidianFrontmatter(markdown).frontmatter !== null) return true;

  const lines = markdown.split(/\r?\n/);
  let fence: { char: string; length: number } | null = null;
  for (const line of lines) {
    const stripped = line.replace(/^(?:[ \t]*>[ \t]*)+/, "");
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(stripped);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const info = fenceMatch[2].trim();
      if (!fence) {
        if (/^mermaid(?:\s|$)/i.test(info)) return true;
        fence = { char: marker[0], length: marker.length };
        continue;
      }
      if (marker[0] === fence.char && marker.length >= fence.length && !info) {
        fence = null;
        continue;
      }
    }
    if (fence) continue;

    if (/^[ \t]*>[ \t]*\[![a-zA-Z0-9_-]+\][+-]?(?:[ \t]|$)/.test(line)) {
      return true;
    }
    if (/^[ \t]*<details(?:\s[^>]*)?>/i.test(line)) {
      return true;
    }
    // Check wikilinks outside inline code spans.
    const withoutCode = line.replace(/`[^`]*`/g, "");
    if (/(?<!\\)!?\[\[[^\[\]\r\n]+\]\]/.test(withoutCode)) {
      return true;
    }
  }
  return false;
}

const GFM_TABLE_DELIMITER =
  /^\s*(?:\|\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?|\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?)\s*$/;

function splitQuotePrefix(line: string): {
  prefix: string;
  depth: number;
  rest: string;
} {
  let prefix = "";
  let depth = 0;
  let rest = line;
  while (true) {
    const match = /^([ \t]*>[ \t]?)/.exec(rest);
    if (!match) break;
    prefix += match[1];
    depth++;
    rest = rest.slice(match[1].length);
  }
  return { prefix, depth, rest };
}

function isLikelyTableRow(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed || !trimmed.includes("|")) return false;
  if (/^(?:#{1,6}\s|```|~~~)/.test(trimmed)) return false;
  return true;
}

/**
 * Ensures GFM tables immediately following a paragraph or label line
 * (such as `> **证据**：\n> | 指标 | Ours |`) have a blank separator line so
 * remark-gfm parses them as real tables rather than plain paragraphs.
 * Never modifies content inside fenced code blocks.
 */
export function normalizeMarkdownTables(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const output: string[] = [];
  let fence: { char: string; length: number; depth: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const current = splitQuotePrefix(line);
    output.push(line);

    const fenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(current.rest);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const info = fenceMatch[2].trim();
      if (!fence) {
        fence = {
          char: marker[0],
          length: marker.length,
          depth: current.depth,
        };
        continue;
      }
      if (
        current.depth === fence.depth &&
        marker[0] === fence.char &&
        marker.length >= fence.length &&
        !info
      ) {
        fence = null;
        continue;
      }
    }
    if (fence) continue;

    if (i + 2 >= lines.length) continue;
    const next = splitQuotePrefix(lines[i + 1]);
    const next2 = splitQuotePrefix(lines[i + 2]);
    if (next.depth !== current.depth || next2.depth !== current.depth) continue;

    if (
      current.rest.trim() !== "" &&
      !isLikelyTableRow(current.rest) &&
      isLikelyTableRow(next.rest) &&
      GFM_TABLE_DELIMITER.test(next2.rest)
    ) {
      output.push(current.depth > 0 ? current.prefix.trimEnd() : "");
    }
  }

  return output.join("\n");
}

/** Strips HTML tags safely from a `<summary>` label without executing anything. */
function sanitizeSummaryText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Splits trusted `<details><summary>` structural blocks safely without
 * enabling raw HTML rendering in ReactMarkdown. Fenced code blocks are
 * preserved untouched and arbitrary HTML attributes (e.g. `onclick`) are discarded.
 */
export function splitDetailsBlocks(markdown: string): ObsidianBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: ObsidianBlock[] = [];
  let buffer: string[] = [];
  let fence: { char: string; length: number } | null = null;

  const flushMarkdown = () => {
    const content = buffer.join("\n");
    if (content.trim()) {
      blocks.push({ type: "markdown", content });
    }
    buffer = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const info = fenceMatch[2].trim();
      if (!fence) {
        fence = { char: marker[0], length: marker.length };
      } else if (
        marker[0] === fence.char &&
        marker.length >= fence.length &&
        !info
      ) {
        fence = null;
      }
      buffer.push(line);
      i++;
      continue;
    }

    if (fence) {
      buffer.push(line);
      i++;
      continue;
    }

    const openMatch = /^[ \t]*<details(\s[^>]*)?>[ \t]*(.*)$/i.exec(line);
    if (!openMatch) {
      buffer.push(line);
      i++;
      continue;
    }

    const attrs = openMatch[1] ?? "";
    const open = /(?:^|\s)open(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?(?=\s|$)/i.test(
      attrs,
    );
    const trailingOnOpen = openMatch[2] ?? "";

    // Find matching </details> accounting for nested <details> and fenced code blocks.
    let depth = 1;
    let innerFence: { char: string; length: number } | null = null;
    const innerLines: string[] = [];
    if (trailingOnOpen) {
      if (/<\/details>/i.test(trailingOnOpen)) {
        const beforeClose = trailingOnOpen.replace(/<\/details>.*$/i, "");
        if (beforeClose.trim()) innerLines.push(beforeClose);
        depth = 0;
      } else {
        innerLines.push(trailingOnOpen);
      }
    }

    let j = i + 1;
    while (depth > 0 && j < lines.length) {
      const candidate = lines[j];
      const innerFenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(candidate);
      if (innerFenceMatch) {
        const marker = innerFenceMatch[1];
        const info = innerFenceMatch[2].trim();
        if (!innerFence) {
          innerFence = { char: marker[0], length: marker.length };
        } else if (
          marker[0] === innerFence.char &&
          marker.length >= innerFence.length &&
          !info
        ) {
          innerFence = null;
        }
        innerLines.push(candidate);
        j++;
        continue;
      }

      if (!innerFence) {
        if (/^[ \t]*<details(?:\s[^>]*)?>/i.test(candidate)) {
          depth++;
        } else if (/^[ \t]*<\/details>[ \t]*$/i.test(candidate)) {
          depth--;
          if (depth === 0) {
            j++;
            break;
          }
        }
      }
      innerLines.push(candidate);
      j++;
    }

    // Extract optional <summary>...</summary> from the start of innerLines.
    let summary = "展开详情";
    let bodyStart = 0;
    while (bodyStart < innerLines.length && !innerLines[bodyStart].trim()) {
      bodyStart++;
    }
    if (bodyStart < innerLines.length) {
      const firstLine = innerLines[bodyStart];
      const singleSummary =
        /^[ \t]*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>[ \t]*(.*)$/i.exec(
          firstLine,
        );
      if (singleSummary) {
        const parsed = sanitizeSummaryText(singleSummary[1]);
        if (parsed) summary = parsed;
        if (singleSummary[2].trim()) {
          innerLines[bodyStart] = singleSummary[2];
        } else {
          bodyStart++;
        }
      } else if (/^[ \t]*<summary(?:\s[^>]*)?>/i.test(firstLine)) {
        const summaryParts: string[] = [
          firstLine.replace(/^[ \t]*<summary(?:\s[^>]*)?>/i, ""),
        ];
        let k = bodyStart + 1;
        let closed = false;
        while (k < innerLines.length) {
          const endIdx = innerLines[k].toLowerCase().indexOf("</summary>");
          if (endIdx !== -1) {
            summaryParts.push(innerLines[k].slice(0, endIdx));
            const remainder = innerLines[k].slice(endIdx + "</summary>".length);
            if (remainder.trim()) {
              innerLines[k] = remainder;
              bodyStart = k;
            } else {
              bodyStart = k + 1;
            }
            closed = true;
            break;
          }
          summaryParts.push(innerLines[k]);
          k++;
        }
        if (closed) {
          const parsed = sanitizeSummaryText(summaryParts.join(" "));
          if (parsed) summary = parsed;
        }
      }
    }

    flushMarkdown();
    while (bodyStart < innerLines.length && !innerLines[bodyStart].trim()) {
      bodyStart++;
    }
    const innerMarkdown = innerLines.slice(bodyStart).join("\n");
    blocks.push({
      type: "details",
      open,
      summary,
      children: splitDetailsBlocks(innerMarkdown),
    });
    i = j;
  }

  flushMarkdown();
  return blocks;
}

const CALLOUT_PREFIX = /^\[!([a-zA-Z0-9_-]+)\]([+-])?(?:[ \t]+([^\n]*))?/;

function plainTextFromPhrasing(nodes: PhrasingContent[]): string {
  let out = "";
  for (const node of nodes) {
    if ("value" in node && typeof node.value === "string") {
      out += node.value;
    } else if ("children" in node && Array.isArray(node.children)) {
      out += plainTextFromPhrasing(node.children as PhrasingContent[]);
    }
  }
  return out;
}

/**
 * Remark plugin that transforms Obsidian callouts (`> [!type]+/- Title`) into
 * annotated blockquotes carrying `data-callout*` HAST properties while leaving
 * inner Markdown (bold, math, tables, images, lists) intact.
 */
export function remarkObsidianCallouts() {
  return (tree: Root) => {
    visit(tree, "blockquote", (node: Blockquote) => {
      const first = node.children[0];
      if (!first || first.type !== "paragraph") return;
      const firstInline = first.children[0];
      if (!firstInline || firstInline.type !== "text") return;

      const match = CALLOUT_PREFIX.exec(firstInline.value);
      if (!match) return;

      const rawType = match[1];
      const fold = match[2] ?? "";
      const category = normalizeCalloutCategory(rawType);

      // Separate the first line (callout header) from any remaining inline content in the paragraph.
      const remainderInFirstText = firstInline.value.slice(match[0].length);
      const titleParts: PhrasingContent[] = [];
      if (match[3]) titleParts.push({ type: "text", value: match[3] });

      const bodyInline: PhrasingContent[] = [];
      let foundBreak = false;

      if (remainderInFirstText.startsWith("\n")) {
        foundBreak = true;
        const afterNewline = remainderInFirstText.slice(1);
        if (afterNewline) {
          bodyInline.push({ type: "text", value: afterNewline });
        }
        bodyInline.push(...first.children.slice(1));
      } else {
        if (remainderInFirstText) {
          titleParts.push({ type: "text", value: remainderInFirstText });
        }
        for (let idx = 1; idx < first.children.length; idx++) {
          const child = first.children[idx];
          if (foundBreak) {
            bodyInline.push(child);
            continue;
          }
          if (child.type === "break") {
            foundBreak = true;
            continue;
          }
          if (child.type === "text") {
            const nl = child.value.indexOf("\n");
            if (nl !== -1) {
              if (nl > 0) {
                titleParts.push({
                  type: "text",
                  value: child.value.slice(0, nl),
                });
              }
              const after = child.value.slice(nl + 1);
              if (after) bodyInline.push({ type: "text", value: after });
              foundBreak = true;
              continue;
            }
          }
          titleParts.push(child);
        }
      }

      const title =
        plainTextFromPhrasing(titleParts).trim() ||
        defaultCalloutTitle(rawType);

      if (bodyInline.length > 0) {
        (first as Paragraph).children = bodyInline;
      } else {
        node.children.shift();
      }

      const data = (node.data ??= {});
      const hProperties = ((data as Record<string, unknown>).hProperties ??=
        {}) as Record<string, string>;
      hProperties["data-callout"] = category;
      hProperties["data-callout-type"] = rawType.toLowerCase();
      hProperties["data-callout-title"] = title;
      if (fold) hProperties["data-callout-fold"] = fold;
    });
  };
}

const WIKILINK_PATTERN = /(!)?\[\[([^\[\]\r\n]+)\]\]/g;

/**
 * Remark plugin that parses Obsidian `![[target|width]]` image embeds and
 * `[[target|label]]` wikilinks inside text nodes (never inside code or math).
 */
export function remarkObsidianWikilinks() {
  return (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (
        node.type === "link" ||
        node.type === "linkReference" ||
        node.type === "code" ||
        node.type === "inlineCode" ||
        node.type === "math" ||
        node.type === "inlineMath"
      ) {
        return SKIP;
      }
      if (node.type !== "text" || !parent || index === undefined) return;
      if (!node.value.includes("[[")) return;

      const value = node.value;
      const replacement: PhrasingContent[] = [];
      let cursor = 0;
      let matched = false;

      WIKILINK_PATTERN.lastIndex = 0;
      for (const match of value.matchAll(WIKILINK_PATTERN)) {
        const start = match.index ?? 0;
        // Skip escaped `\[[`
        if (start > 0 && value[start - 1] === "\\") continue;

        matched = true;
        const isEmbed = Boolean(match[1]);
        const inner = match[2];

        if (isEmbed) {
          const parsed = parseWikilinkImage(inner);
          if (parsed.isImage) {
            if (start > cursor) {
              const before = value.slice(cursor, start);
              if (before.endsWith("\n")) {
                const head = before.slice(0, -1);
                if (head) replacement.push({ type: "text", value: head });
                replacement.push({ type: "break" });
              } else {
                replacement.push({ type: "text", value: before });
              }
            }
            const props: Record<string, string> = {
              "data-obsidian-image": parsed.target,
              "data-obsidian-alt": parsed.alt,
            };
            if (parsed.width !== undefined) {
              props["data-obsidian-width"] = String(parsed.width);
            }
            if (parsed.height !== undefined) {
              props["data-obsidian-height"] = String(parsed.height);
            }
            replacement.push({
              type: "text",
              value: parsed.alt || parsed.target,
              data: {
                hName: "span",
                hProperties: props,
                hChildren: [],
              },
            } as Text);

            // If followed immediately by a newline (e.g. an italic caption below a figure),
            // preserve a hard line break while keeping same-line side-by-side images inline.
            const afterPos = start + match[0].length;
            if (value[afterPos] === "\n") {
              replacement.push({ type: "break" });
              cursor = afterPos + 1;
              continue;
            }
          } else {
            if (start > cursor) {
              replacement.push({
                type: "text",
                value: value.slice(cursor, start),
              });
            }
            const label = parsed.alt || parsed.target;
            replacement.push({
              type: "text",
              value: label,
              data: {
                hName: "span",
                hProperties: {
                  "data-obsidian-wikilink": parsed.target,
                  title: parsed.target,
                },
                hChildren: [{ type: "text", value: label }],
              },
            } as Text);
          }
        } else {
          if (start > cursor) {
            replacement.push({
              type: "text",
              value: value.slice(cursor, start),
            });
          }
          const parsed = parseWikilink(inner);
          replacement.push({
            type: "text",
            value: parsed.label,
            data: {
              hName: "span",
              hProperties: {
                "data-obsidian-wikilink": parsed.target,
                title: parsed.target,
              },
              hChildren: [{ type: "text", value: parsed.label }],
            },
          } as Text);
        }

        cursor = start + match[0].length;
      }

      if (!matched) return;
      if (cursor < value.length) {
        replacement.push({ type: "text", value: value.slice(cursor) });
      }
      (parent.children as PhrasingContent[]).splice(index, 1, ...replacement);
      return [SKIP, index + replacement.length];
    });
  };
}

/** Converts `<br>` / `<br />` HTML nodes into line breaks while keeping all other raw HTML disabled. */
export function remarkSafeLineBreaks() {
  return (tree: Root) => {
    visit(tree, "html", (node, index, parent) => {
      if (
        parent &&
        index !== undefined &&
        /^<br\s*\/?\s*>$/i.test(node.value.trim())
      ) {
        parent.children[index] = { type: "break" };
      }
    });
  };
}
