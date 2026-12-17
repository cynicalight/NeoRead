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
  /** Zero-based sentence index within its block, or within the page when unparsed. */
  sentence?: number;
  /** Block text snapshot used to detect re-translated blocks before entering them. */
  blockText?: string;
  /** Remaining block IDs on the same page in reading order. */
  followingBlockIds?: string[];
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
  sentence?: number;
  /** Resume from the start of the page if a saved blockId no longer exists. */
  fallbackToPage?: boolean;
};

export async function* pdfSpeech(
  reader: ReaderAdapter,
  start: SpeechStart,
  signal: AbortSignal,
  skipMath = true,
  onPageError?: (retry: SpeechStart) => void,
) {
  const last = reader.getPageCount?.() ?? 0;
  if (!reader.getSpeechPage || last < 1) return;
  const { side } = start;
  const clamped =
    !!start.fallbackToPage && (start.page < 1 || start.page > last);
  const firstPage = start.fallbackToPage
    ? Math.max(1, Math.min(start.page, last))
    : start.page;
  const startBlockId = clamped ? undefined : start.blockId;
  let pendingSentence =
    !clamped &&
    typeof start.sentence === "number" &&
    Number.isInteger(start.sentence) &&
    start.sentence > 0
      ? start.sentence
      : 0;
  const readPage = async (page: number, retry: SpeechStart) => {
    try {
      const blocks = await reader.getSpeechPage!(page, skipMath, side);
      signal.throwIfAborted();
      return blocks;
    } catch (cause) {
      if (!signal.aborted) onPageError?.(retry);
      throw cause;
    }
  };
  for (let page = firstPage; page <= last; page++) {
    signal.throwIfAborted();
    const blocks = await readPage(
      page,
      page === firstPage ? start : { page, side },
    );
    const matched =
      startBlockId !== undefined && page === firstPage
        ? blocks.findIndex((block) => block.blockId === startBlockId)
        : 0;
    if (matched < 0 && !start.fallbackToPage) return;
    const offset = matched < 0 ? 0 : matched;
    if (matched < 0) pendingSentence = 0;
    const sliced = blocks.slice(offset);
    if (
      side === "translation" &&
      sliced.length > 0 &&
      sliced.every((block) => !!block.blockId) &&
      !(page === firstPage && startBlockId === undefined && pendingSentence > 0)
    ) {
      let snapshot = blocks;
      let cursorIndex = offset;
      let firstBlock = true;
      let needsRefresh = false;
      const yielded = new Set<string>();
      while (cursorIndex < snapshot.length) {
        if (needsRefresh) {
          const previous = snapshot[cursorIndex - 1];
          const remainingIds = snapshot
            .slice(cursorIndex)
            .map((block) => block.blockId)
            .filter((id): id is string => !!id);
          const retryStart: SpeechStart = remainingIds[0]
            ? { page, side, blockId: remainingIds[0], fallbackToPage: true }
            : { page, side };
          const latest = await readPage(page, retryStart);
          needsRefresh = false;
          const prevIndex = previous?.blockId
            ? latest.findIndex((block) => block.blockId === previous.blockId)
            : -1;
          if (prevIndex >= 0) {
            snapshot = latest;
            cursorIndex = prevIndex + 1;
          } else {
            const layoutOrder = previous?.blockId
              ? reader.getSpeechBlockOrder?.(page)
              : undefined;
            const prevLayoutIndex =
              layoutOrder && previous?.blockId
                ? layoutOrder.indexOf(previous.blockId)
                : -1;
            const allowedAfter =
              prevLayoutIndex >= 0
                ? new Set(layoutOrder!.slice(prevLayoutIndex + 1))
                : new Set(remainingIds);
            const nextIndex = latest.findIndex(
              (block) =>
                !!block.blockId &&
                allowedAfter.has(block.blockId) &&
                !yielded.has(block.blockId),
            );
            if (nextIndex < 0) break;
            snapshot = latest;
            cursorIndex = nextIndex;
          }
        }
        while (
          cursorIndex < snapshot.length &&
          snapshot[cursorIndex].blockId &&
          yielded.has(snapshot[cursorIndex].blockId!)
        ) {
          cursorIndex++;
        }
        if (cursorIndex >= snapshot.length) break;
        const { text, blockId } = snapshot[cursorIndex];
        if (blockId) yielded.add(blockId);
        const anchor = blockId ? { side, page, blockId } : undefined;
        const followingBlockIds = snapshot
          .slice(cursorIndex + 1)
          .map((block) => block.blockId)
          .filter((id): id is string => !!id);
        const parts = [...speechParts(text, page, blockId, skipMath)];
        const applyToBlock =
          page === firstPage && firstBlock && pendingSentence > 0;
        const skip =
          applyToBlock && pendingSentence < parts.length ? pendingSentence : 0;
        if (applyToBlock) pendingSentence = 0;
        firstBlock = false;
        cursorIndex++;
        for (let i = 0; i < parts.length; i++) {
          if (i >= skip) {
            needsRefresh = true;
            yield {
              ...parts[i],
              anchor,
              sentence: i,
              blockText: text,
              followingBlockIds,
            };
          }
        }
      }
      continue;
    }
    if (page === firstPage && startBlockId === undefined) {
      const pageParts: SpeechPart[] = [];
      let pageSentence = 0;
      for (const { text, blockId } of sliced) {
        const anchor = blockId ? { side, page, blockId } : undefined;
        let blockSentence = 0;
        for (const part of speechParts(text, page, blockId, skipMath)) {
          const sentence = blockId ? blockSentence++ : pageSentence;
          pageSentence++;
          pageParts.push({ ...part, anchor, sentence });
        }
      }
      const skip = pendingSentence < pageParts.length ? pendingSentence : 0;
      pendingSentence = 0;
      for (let i = skip; i < pageParts.length; i++) yield pageParts[i];
      continue;
    }
    let pageSentence = 0;
    for (let blockIndex = 0; blockIndex < sliced.length; blockIndex++) {
      const { text, blockId } = sliced[blockIndex];
      const anchor = blockId ? { side, page, blockId } : undefined;
      const parts = [...speechParts(text, page, blockId, skipMath)];
      const applyToBlock =
        page === firstPage && blockIndex === 0 && pendingSentence > 0;
      const skip =
        applyToBlock && pendingSentence < parts.length ? pendingSentence : 0;
      if (applyToBlock) pendingSentence = 0;
      for (let i = 0; i < parts.length; i++) {
        const sentence = blockId ? i : pageSentence;
        pageSentence++;
        if (i >= skip) yield { ...parts[i], anchor, sentence };
      }
    }
  }
}
