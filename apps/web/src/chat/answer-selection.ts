import type { ReaderSelection } from "@neoread/core";
import { texText } from "./tex-text";

const maxAnswerQuoteChars = 4000;
const interactiveSelector = 'button, input, textarea, [role="toolbar"]';
const diagramSelector = ".markdown-mermaid, .mermaid-diagram";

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
  const startEl = elementOf(range.startContainer);
  const endEl = elementOf(range.endContainer);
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
