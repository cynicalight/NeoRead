import type { ReaderSelection, SelectionAnchor } from "@neoread/core";
import { texText } from "./tex-text";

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

function touchesMath(range: Range): boolean {
  const ancestor = elementOf(range.commonAncestorContainer);
  if (!ancestor) return false;
  if (ancestor.closest("[data-tex]")) return true;
  for (const math of ancestor.querySelectorAll("[data-tex]")) {
    if (range.intersectsNode(math)) return true;
  }
  return false;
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
    if (!clipped.toString().trim() && !touchesMath(clipped)) continue;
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
  const raw = touchesMath(matched) ? texText(matched) : matched.toString();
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

/** Prepends a quoted assistant snippet as a Markdown blockquote before the user's question. */
export function formatPromptWithAnswerQuote(
  prompt: string,
  answerQuote?: string,
): string {
  const quote = answerQuote?.trim();
  if (!quote) return prompt;
  const block = quote
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  const question = prompt.trim();
  return question ? `${block}\n\n${question}` : block;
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
