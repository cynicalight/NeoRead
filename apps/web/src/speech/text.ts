import type {
  PDFBlock,
  PDFPassage,
  ReaderAdapter,
  ReaderSelection,
  SpeechAnchor,
} from "@neoread/core";

export interface SpeechPart {
  text: string;
  page?: number;
  passage?: PDFPassage;
  anchor?: SpeechAnchor;
}

const sentences = new Intl.Segmenter("zh", { granularity: "sentence" });
const readable = /[\p{Letter}\p{Number}]/u;
const formula =
  /\$\$[\s\S]*?\$\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\\begin\{(equation\*?|align\*?|math|displaymath|gather\*?)\}[\s\S]*?\\end\{\1\}|(?<![\\$])\$(?!\s)(?:\\.|[^$\\])+?(?<!\s)\$(?!\d)/gu;
const equation =
  /(?<![\p{L}\p{N}])(?:[a-zA-Zα-ωΑ-Ω\u{1D400}-\u{1D7FF}](?:[_^][\w{}]+)?|\d+(?:\.\d+)?)(?:[ \t]*[=≈≠≤≥±×÷∝∈∑√∫^_][ \t]*(?:[a-zA-Zα-ωΑ-Ω\u{1D400}-\u{1D7FF}]+[²³⁰-⁹₀-₉]*|\d+(?:\.\d+)?))+(?![a-zA-Z])/gu;
const symbols =
  /[\p{Co}\p{Cf}\p{So}\p{Sk}\uFFFC\uFFFD\uFE0F*†‡•※§¶∑∏∫√∞≈≠≤≥∝∈∂∇∅⊕⊗→←⇒↔∗∧∨\u{1D400}-\u{1D7FF}]+/gu;

export function isSpeechFormula(block: PDFBlock) {
  return ["formula_number", "display_formula", "inline_formula"].includes(
    block.label,
  );
}

export function speechSelection(selection: ReaderSelection) {
  if (readable.test(selection.text)) return selection.text;
  const { location } = selection;
  if (selection.parts?.length)
    return selection.parts.map((part) => part.text).join("\n");
  if (location.translation)
    return (
      location.translation.ranges?.map((range) => range.quote).join("\n") ||
      selection.text
    );
  return location.type === "pdf"
    ? location.quote || selection.text
    : selection.text;
}

function maskSpeech(text: string) {
  const blank = (value: string) => " ".repeat(value.length);
  return text
    .replace(formula, blank)
    .replace(equation, blank)
    .replace(symbols, blank);
}

function joinLines(text: string) {
  return text
    .replace(
      /([\p{Script=Han}，。！？：；、])\s+(?=[\p{Script=Han}，。！？：；、])/gu,
      "$1",
    )
    .replace(/\s+([，。！？：；、,;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function* splitLongSentence(sentence: string) {
  let rest = sentence.trim();
  while (rest.length > 300) {
    const head = rest.slice(0, 300);
    const boundary = Math.max(
      head.lastIndexOf("，"),
      head.lastIndexOf("；"),
      head.lastIndexOf(" "),
    );
    const end =
      boundary >= 150
        ? boundary + 1
        : /[\uD800-\uDBFF]$/.test(head)
          ? 299
          : 300;
    yield rest.slice(0, end).trim();
    rest = rest.slice(end).trimStart();
  }
  if (rest) yield rest;
}

export function* speechParts(
  raw: string,
  page?: number,
  blockId?: string,
  skipMath = true,
): Generator<SpeechPart> {
  const text = joinLines(
    raw
      .replace(/\u00ad/g, "")
      .replace(/(\p{Script=Latin})-\s*\n\s*(?=\p{Ll})/gu, "$1"),
  );
  const masked = skipMath ? maskSpeech(text) : text;
  let cursor = 0,
    offset = 0;
  for (const { segment } of sentences.segment(masked)) {
    for (const part of splitLongSentence(segment)) {
      const start = masked.indexOf(part, cursor);
      offset += text.slice(cursor, start).replace(/\s/g, "").length;
      cursor = start + part.length;
      const source = text.slice(start, cursor);
      const spoken = joinLines(part);
      if (readable.test(spoken)) {
        const passage = blockId
          ? { blockId, sources: [source], sourceOffset: offset }
          : undefined;
        yield { text: spoken, page, passage };
      }
      offset += source.replace(/\s/g, "").length;
    }
  }
}

export type SpeechStart = Pick<SpeechAnchor, "page" | "side"> & {
  blockId?: string;
};

export async function* pdfSpeech(
  reader: ReaderAdapter,
  start: SpeechStart,
  signal: AbortSignal,
  skipMath = true,
) {
  const last = reader.getPageCount?.() ?? 0;
  if (!reader.getSpeechPage) return;
  const { side } = start;
  for (let page = start.page; page <= last; page++) {
    signal.throwIfAborted();
    const blocks = await reader.getSpeechPage(page, skipMath, side);
    signal.throwIfAborted();
    const offset =
      start.blockId !== undefined && page === start.page
        ? blocks.findIndex((block) => block.blockId === start.blockId)
        : 0;
    if (offset < 0) return;
    for (const { text, blockId } of blocks.slice(offset)) {
      const anchor = blockId ? { side, page, blockId } : undefined;
      for (const part of speechParts(text, page, blockId, skipMath))
        yield { ...part, anchor };
    }
  }
}
