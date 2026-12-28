import type { ReaderSelection, SelectionAnchor } from "@neoread/core";

const maxAnswerQuoteChars = 4000;
const interactiveSelector = 'button, input, textarea, [role="toolbar"]';
const diagramSelector = ".markdown-mermaid, .mermaid-diagram";

export type AssistantSelectionMatch = {
  text: string;
  anchor: SelectionAnchor;
};

function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;
}

function clampRangeToBody(range: Range, body: Element): Range | null {
  const bodyRange = document.createRange();
  bodyRange.selectNodeContents(body);
  // START_TO_END compares range.end vs bodyRange.start; END_TO_START compares range.start vs bodyRange.end.
  if (
    range.compareBoundaryPoints(Range.START_TO_END, bodyRange) <= 0 ||
    range.compareBoundaryPoints(Range.END_TO_START, bodyRange) >= 0
  ) {
    return null;
  }
  const clipped = range.cloneRange();
  if (clipped.compareBoundaryPoints(Range.START_TO_START, bodyRange) < 0) {
    clipped.setStart(bodyRange.startContainer, bodyRange.startOffset);
  }
  if (clipped.compareBoundaryPoints(Range.END_TO_END, bodyRange) > 0) {
    clipped.setEnd(bodyRange.endContainer, bodyRange.endOffset);
  }
  return clipped.collapsed ? null : clipped;
}

const blockContainerTags = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TR",
  "UL",
]);

const tableStructureTags = new Set([
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "TR",
]);

const tableElementTags = new Set([
  ...tableStructureTags,
  "TD",
  "TH",
]);

function isInterTableWhitespace(node: Node, value: string): boolean {
  if (value.trim()) return false;
  if (node.parentElement) {
    return tableStructureTags.has(node.parentElement.tagName);
  }
  const prev = node.previousSibling;
  const next = node.nextSibling;
  return (
    (prev?.nodeType === Node.ELEMENT_NODE &&
      tableElementTags.has((prev as Element).tagName)) ||
    (next?.nodeType === Node.ELEMENT_NODE &&
      tableElementTags.has((next as Element).tagName))
  );
}

function extractFragmentTextWithLayout(fragment: DocumentFragment): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? "";
      if (isInterTableWhitespace(node, value)) {
        return;
      }
      parts.push(value);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName;
    if (tag === "BR") {
      parts.push("\n");
      return;
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
    const next = el.nextElementSibling;
    if (!next) return;
    if ((tag === "TD" || tag === "TH") && (next.tagName === "TD" || next.tagName === "TH")) {
      parts.push("\t");
    } else if (blockContainerTags.has(tag) || blockContainerTags.has(next.tagName)) {
      parts.push("\n");
    }
  };
  for (const child of Array.from(fragment.childNodes)) {
    walk(child);
  }
  return parts.join("");
}

function wrapTableFragment(fragment: DocumentFragment): Node {
  const firstEl = fragment.firstElementChild;
  if (!firstEl) return fragment;
  const tag = firstEl.tagName;
  if (tag === "TD" || tag === "TH") {
    const table = document.createElement("table");
    const tbody = document.createElement("tbody");
    const tr = document.createElement("tr");
    tr.append(fragment);
    tbody.append(tr);
    table.append(tbody);
    return table;
  }
  if (tag === "TR") {
    const table = document.createElement("table");
    const tbody = document.createElement("tbody");
    tbody.append(fragment);
    table.append(tbody);
    return table;
  }
  if (tag === "THEAD" || tag === "TBODY" || tag === "TFOOT") {
    const table = document.createElement("table");
    table.append(fragment);
    return table;
  }
  return fragment;
}

/**
 * Extracts visible text from `range`, rewriting any touched KaTeX formulas back
 * to TeX and preserving table cell (`\t`) and row/block (`\n`) separators even
 * for plain-text selections without formulas.
 */
function extractRangeText(range: Range): string {
  const whole = range.cloneRange();
  const startMath = elementOf(range.startContainer)?.closest("[data-tex]");
  const endMath = elementOf(range.endContainer)?.closest("[data-tex]");
  if (startMath) whole.setStartBefore(startMath);
  if (endMath) whole.setEndAfter(endMath);

  const copy = whole.cloneContents();
  for (const math of copy.querySelectorAll<HTMLElement>("[data-tex]")) {
    math.replaceWith(
      math.classList.contains("display")
        ? `$$${math.dataset.tex}$$`
        : `$${math.dataset.tex}$`,
    );
  }

  const box = document.createElement("div");
  if (typeof box.innerText === "string") {
    box.style.cssText = "position:fixed;left:-99999px;top:0";
    box.append(wrapTableFragment(copy));
    const root = elementOf(whole.commonAncestorContainer) ?? document.body;
    root.append(box);
    const text = box.innerText;
    box.remove();
    return text;
  }
  return extractFragmentTextWithLayout(copy);
}

function anchorOf(range: Range): SelectionAnchor {
  if (typeof range.getBoundingClientRect !== "function") {
    return { x: 0, top: 0, bottom: 0 };
  }
  const rect = range.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    top: rect.top,
    bottom: rect.bottom,
  };
}

/**
 * Extracts a clean text/TeX snippet and visual anchor when the current DOM
 * selection intersects exactly one rendered assistant answer body, clamping
 * gutter drags and triple-click overflows while ignoring user turns, buttons,
 * and Mermaid/SVG diagrams.
 */
export function extractAssistantSelectionWithAnchor(
  root: HTMLElement | null,
  selection: Selection | null,
): AssistantSelectionMatch | null {
  if (!root || !selection || !selection.rangeCount || selection.isCollapsed)
    return null;
  const range = selection.getRangeAt(0);
  const rawStartEl = elementOf(range.startContainer);
  const rawEndEl = elementOf(range.endContainer);
  if (
    rawStartEl?.closest(".chat-message.user") ||
    rawEndEl?.closest(".chat-message.user")
  ) {
    return null;
  }

  let matched: Range | null = null;
  for (const body of root.querySelectorAll(".chat-answer-body")) {
    const clipped = clampRangeToBody(range, body);
    if (!clipped) continue;
    if (
      !clipped.toString().trim() &&
      !elementOf(clipped.commonAncestorContainer)?.closest("[data-tex]") &&
      ![
        ...(elementOf(clipped.commonAncestorContainer)?.querySelectorAll(
          "[data-tex]",
        ) ?? []),
      ].some((math) => clipped.intersectsNode(math))
    ) {
      continue;
    }
    if (matched) return null;
    matched = clipped;
  }
  if (!matched) return null;

  const startEl = elementOf(matched.startContainer);
  const endEl = elementOf(matched.endContainer);
  if (startEl?.closest(diagramSelector) || endEl?.closest(diagramSelector)) {
    return null;
  }
  const startControl = startEl?.closest(interactiveSelector);
  if (
    startControl &&
    endEl?.closest(interactiveSelector) === startControl
  ) {
    return null;
  }
  const raw = extractRangeText(matched);
  const normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!normalized) return null;
  const chars = Array.from(normalized);
  const text =
    chars.length > maxAnswerQuoteChars
      ? `${chars.slice(0, maxAnswerQuoteChars).join("").trimEnd()}…`
      : normalized;
  return { text, anchor: anchorOf(matched) };
}

/**
 * Extracts a clean text/TeX snippet when the current DOM selection lies inside
 * a single rendered assistant answer body, ignoring buttons and tool traces.
 */
export function extractAssistantSelection(
  root: HTMLElement | null,
  selection: Selection | null,
): string | null {
  return extractAssistantSelectionWithAnchor(root, selection)?.text ?? null;
}

/** Formats a rendered Mermaid or SVG diagram source as a fenced quote payload. */
export function formatDiagramQuote(
  language: "mermaid" | "svg",
  source: string,
): string {
  const body = source.replace(/\r\n?/g, "\n").trim();
  if (!body) return "";
  const maxBody = maxAnswerQuoteChars - language.length - 10;
  const chars = Array.from(body);
  const clipped =
    chars.length > maxBody
      ? `${chars.slice(0, maxBody).join("").trimEnd()}\n…`
      : body;
  return `\`\`\`${language}\n${clipped}\n\`\`\``;
}

/** Extracts display metadata when an answer quote is a fenced Mermaid or SVG diagram. */
export function parseDiagramQuote(
  quote: string,
): { language: "mermaid" | "svg"; preview: string } | null {
  const match = /^```(mermaid|svg)\r?\n([\s\S]*?)\r?\n```$/i.exec(quote.trim());
  if (!match) return null;
  const language = match[1].toLowerCase() as "mermaid" | "svg";
  const preview = match[2]
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" · ");
  return { language, preview: preview || language.toUpperCase() };
}

const maxSteeringInstructionBytes = 15_500;
const utf8Encoder = new TextEncoder();
const utf8Bytes = (text: string) => utf8Encoder.encode(text).length;

function toBlockquote(quote: string): string {
  return quote
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

function trimBlockquoteToUtf8Bytes(quote: string, maxBytes: number): string {
  const full = toBlockquote(quote);
  if (utf8Bytes(full) <= maxBytes) return full;
  const suffix = "…";
  const suffixBytes = utf8Bytes(suffix);
  if (maxBytes <= suffixBytes + 2) return "";
  const normalized = quote.replace(/\r\n?/g, "\n");
  let out = "> ";
  let used = 2;
  let lineStart = false;
  const limit = maxBytes - suffixBytes;
  for (const ch of normalized) {
    if (ch === "\n") {
      if (used + 2 > limit) break;
      out += "\n>";
      used += 2;
      lineStart = true;
      continue;
    }
    const add = lineStart ? ` ${ch}` : ch;
    const size = utf8Bytes(add);
    if (used + size > limit) break;
    out += add;
    used += size;
    lineStart = false;
  }
  const trimmed = out.replace(/(?:\n> ?)+$/, "").trimEnd();
  return trimmed && trimmed !== ">" ? `${trimmed}${suffix}` : "";
}

/** Prepends a quoted assistant snippet as a Markdown blockquote before the user's question. */
export function formatPromptWithAnswerQuote(
  prompt: string,
  answerQuote?: string,
): string {
  const quote = answerQuote?.trim();
  if (!quote) return prompt;
  const block = toBlockquote(quote);
  const question = prompt.trim();
  return question ? `${block}\n\n${question}` : block;
}

/**
 * Prepends any active reader selection and/or assistant quote before a steering
 * instruction while keeping the combined UTF-8 payload within the server's
 * 16,000-byte steering instruction limit.
 */
export function formatInstructionWithQuotes(
  prompt: string,
  readerQuote?: string,
  answerQuote?: string,
  maxBytes = maxSteeringInstructionBytes,
): string {
  const quotes = [readerQuote?.trim(), answerQuote?.trim()].filter(
    (item): item is string => !!item,
  );
  if (!quotes.length) return prompt;
  const question = prompt.trim();
  const questionBytes = utf8Bytes(question);
  if (question && questionBytes >= maxBytes) return question;
  const quoteBudget = question ? maxBytes - questionBytes - 2 : maxBytes;
  if (quoteBudget <= 0) return question;

  let blocks: string[];
  if (quotes.length === 1) {
    const block = trimBlockquoteToUtf8Bytes(quotes[0]!, quoteBudget);
    blocks = block ? [block] : [];
  } else {
    const pairBudget = quoteBudget - 2; // "\n\n" between the two quote blocks
    if (pairBudget <= 0) {
      const first = trimBlockquoteToUtf8Bytes(quotes[0]!, quoteBudget);
      blocks = first ? [first] : [];
    } else {
      const full0 = toBlockquote(quotes[0]!);
      const full1 = toBlockquote(quotes[1]!);
      const bytes0 = utf8Bytes(full0);
      const bytes1 = utf8Bytes(full1);
      if (bytes0 + bytes1 <= pairBudget) {
        blocks = [full0, full1];
      } else {
        const half = Math.floor(pairBudget / 2);
        const budget0 =
          bytes1 < half ? pairBudget - bytes1 : Math.min(bytes0, half);
        const budget1 = pairBudget - Math.min(bytes0, budget0);
        const b0 = trimBlockquoteToUtf8Bytes(quotes[0]!, budget0);
        const b1 = trimBlockquoteToUtf8Bytes(
          quotes[1]!,
          b0 ? pairBudget - utf8Bytes(b0) : quoteBudget,
        );
        blocks = [b0, b1].filter(Boolean);
      }
    }
  }
  if (!blocks.length) return question;
  const joined = blocks.join("\n\n");
  return question ? `${joined}\n\n${question}` : joined;
}

export function sameReaderQuote(
  a: ReaderSelection,
  b: ReaderSelection,
): boolean {
  return (
    a.text.trim() === b.text.trim() &&
    JSON.stringify(a.location) === JSON.stringify(b.location)
  );
}

/** Combines pinned quotes with the active reader selection without duplicating the same passage. */
export function mergeLiveReaderQuote(
  quotes: ReaderSelection[],
  liveQuote: ReaderSelection | null,
): ReaderSelection[] {
  if (!liveQuote) return quotes;
  if (quotes.some((item) => sameReaderQuote(item, liveQuote))) return quotes;
  return [...quotes, liveQuote];
}
