import type { ReadingLevel, ReadingLevelParagraph } from "@neoread/api";
import {
  isPDFPageDecoration,
  sentenceAnchor,
  type PDFBlock,
  type TranslationBlock,
} from "@neoread/core";
import { segmentSentences, needsSpace } from "./reflow";

export type Detail = "full" | "brief" | "key" | "point" | "topic";

/** Keep the exact substrings, including spaces, for server-side source verification. */
export function paperSentences(text: string) {
  const parts: string[] = [];
  let pending = "";
  for (const { source } of segmentSentences(text)) {
    const previous = parts.at(-1);
    if (
      previous &&
      (/\b(?:figs?|eqs?|refs?|secs?|dr|prof|et al|e\.g|i\.e|[A-Z])\.\s*$/i.test(
        previous,
      ) ||
        (/\d\s*\.\s*$/.test(previous) && /^\s*\d/.test(source)) ||
        (previous.match(/(?<!\\)\$/g)?.length ?? 0) % 2 === 1 ||
        !source.trim())
    ) {
      parts[parts.length - 1] += source;
    } else if (source.trim()) {
      parts.push(pending + source);
      pending = "";
    } else pending += source;
  }
  return parts;
}

export function levelParagraphs(blocks: PDFBlock[]) {
  const paragraphs = new Map<string, ReadingLevelParagraph>();
  for (const b of blocks) {
    if (
      b.image ||
      !["abstract", "text"].includes(b.label) ||
      isPDFPageDecoration(b) ||
      !b.text.trim() ||
      b.text.length > 12000 ||
      /\S+@\S+\.\w+/.test(b.text)
    )
      continue;
    const sentences = paperSentences(b.text);
    if (sentences.length && sentences.length <= 256)
      paragraphs.set(b.id, { blockId: b.id, sentences });
  }
  return paragraphs;
}

export function levelBatches(
  blocks: PDFBlock[],
  paragraphs: Map<string, ReadingLevelParagraph>,
  saved: Map<string, ReadingLevel>,
) {
  const batches: ReadingLevelParagraph[][] = [];
  let batch: ReadingLevelParagraph[] = [];
  let size = 0;
  for (const block of blocks) {
    if (block.label === "paragraph_title") batch = [];
    const paragraph = paragraphs.get(block.id);
    if (!paragraph || saved.get(block.id)?.source === block.text) continue;
    if (
      !batch.length ||
      batch.length >= 8 ||
      size + block.text.length > 12000
    ) {
      batch = [];
      batches.push(batch);
      size = 0;
    }
    batch.push(paragraph);
    size += block.text.length;
  }
  return batches;
}

// A local extract, available before any model call. Prefer repeated content words,
// quantitative findings and explicit contributions, keeping ties in reading order.
const stop =
  /^(?:about|after|also|and|are|been|between|both|but|can|each|for|from|has|have|here|however|into|its|more|most|one|only|our|over|section|see|such|that|the|their|these|they|this|than|then|thus|use|used|using|was|were|when|where|which|while|will|with|work|我们|这些|可以|通过|一个|进行|以及|本文|基于|其中|因此|使用|方法|能够|结果)$/i;
export const words =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : undefined;
export function localExtract(sentences: string[]) {
  const frequency = new Map<string, number>();
  const terms = sentences.map((sentence) => {
    const tokens = new Map<string, string>();
    for (const token of words?.segment(sentence.replace(/\$[^$]*\$/g, " ")) ??
      []) {
      const word = token.segment;
      if (
        !token.isWordLike ||
        word.length < 2 ||
        word.includes("_") ||
        /^[A-Za-z][a-z]$/.test(word) ||
        !/\p{L}/u.test(word) ||
        stop.test(word)
      )
        continue;
      const key = word.toLowerCase();
      if (!tokens.has(key)) frequency.set(key, (frequency.get(key) ?? 0) + 1);
      tokens.set(key, word);
    }
    return tokens;
  });
  const weight = (key: string) => frequency.get(key) ?? 0;
  const scores = sentences
    .map((source, i) => {
      const keys = Array.from(terms[i].keys());
      const repeated = keys.reduce((n, k) => n + weight(k) - 1, 0);
      const claim =
        /\b(propose|introduce|outperforms?|achieves?|show that|demonstrate|however|improves?|find that)\b|提出|表明|发现|提高|优于|然而|局限/i.test(
          source,
        );
      return {
        i,
        score:
          repeated / Math.max(1, keys.length) +
          Number(claim) * 2 +
          Number(/\d\s*(?:%|\.\s*\d|倍|分|BLEU\b)/i.test(source)),
      };
    })
    .sort((a, b) => b.score - a.score);
  const best = scores[0].i;
  const evidence = scores
    .slice(0, Math.min(3, Math.ceil(sentences.length / 2)))
    .sort((a, b) => a.i - b.i)
    .map(({ i }) => sentences[i].trim());
  const rank = ([key, word]: [string, string]) =>
    weight(key) +
    2 * Number(/^[A-Z]{2,}/.test(word)) +
    Math.min(word.length, 10) / 20;
  const topic = [...terms[best]]
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, 3)
    .map(([, word]) => word)
    .join(" · ");
  const takeaway = sentences[best].trim();
  return { evidence, topic: topic || takeaway, takeaway };
}

/** Always match the extracted anchor, never a translation model's repaired source. */
export function quoteTranslation(
  quote: string,
  translation?: TranslationBlock,
) {
  if (translation?.status !== "complete") return;
  const compact = (s: string) => s.replace(/\s+/g, "");
  const wanted = compact(quote);
  let source = "",
    target = "";
  for (const sentence of translation.sentences) {
    const part = compact(sentenceAnchor(sentence));
    if (!part) continue;
    if (!wanted.startsWith(source + part)) {
      source = "";
      target = "";
    }
    if (!wanted.startsWith(source + part)) continue;
    source += part;
    target +=
      (target && needsSpace(target, sentence.target) ? " " : "") +
      sentence.target;
    if (source === wanted) return target;
  }
}
