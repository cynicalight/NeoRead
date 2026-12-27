import type { ReaderSelection } from "@neoread/core";
import { texText } from "./tex-text";

const maxAnswerQuoteChars = 4000;
const interactiveSelector = 'button, input, textarea, [role="toolbar"]';

function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;
}

function answerBodyOf(node: Node | null, root: HTMLElement): Element | null {
  const body = elementOf(node)?.closest(".chat-answer-body");
  return body && root.contains(body) ? body : null;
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

/**
 * Extracts a clean text/TeX snippet when the current DOM selection lies inside
 * a single rendered assistant answer body, ignoring buttons and tool traces.
 */
export function extractAssistantSelection(
  root: HTMLElement | null,
  selection: Selection | null,
): string | null {
  if (!root || !selection || !selection.rangeCount || selection.isCollapsed)
    return null;
  const range = selection.getRangeAt(0);
  const startBody = answerBodyOf(range.startContainer, root);
  if (!startBody || answerBodyOf(range.endContainer, root) !== startBody)
    return null;
  const startControl = elementOf(range.startContainer)?.closest(
    interactiveSelector,
  );
  if (
    startControl &&
    elementOf(range.endContainer)?.closest(interactiveSelector) === startControl
  ) {
    return null;
  }
  const raw = touchesMath(range) ? texText(range) : selection.toString();
  const normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!normalized) return null;
  const chars = Array.from(normalized);
  return chars.length > maxAnswerQuoteChars
    ? `${chars.slice(0, maxAnswerQuoteChars).join("").trimEnd()}…`
    : normalized;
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
