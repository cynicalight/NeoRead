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
  return splitPaperSentences(text, false);
}

function splitPaperSentences(text: string, legacy: boolean) {
  const parts: string[] = [];
  let pending = "";
  for (const { source } of segmentSentences(text)) {
    const previous = parts.at(-1);
    if (
      previous &&
      (/\b(?:figs?|eqs?|refs?|secs?|dr|prof|et al|e\.g|i\.e|[A-Z])\.\s*$/i.test(
        previous,
      ) ||
        (!legacy &&
          (/\bresp\.\s*$/i.test(previous) ||
            (/\[\s*[?？]\s*$/.test(previous) && /^\s*\]/.test(source)))) ||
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
  // PDF footnote markers sometimes land after the final period.
  if (parts.length > 1 && /^\s*\d{1,2}\s*$/.test(parts.at(-1)!)) {
    const marker = parts.pop()!;
    parts[parts.length - 1] += marker;
  }
  return parts;
}

export function levelParagraphs(
  blocks: PDFBlock[],
  extras = paperExtras(blocks),
) {
  const paragraphs = new Map<string, ReadingLevelParagraph>();
  for (const b of blocks) {
    if (
      b.image ||
      !["abstract", "text"].includes(b.label) ||
      isPDFPageDecoration(b) ||
      !b.text.trim() ||
      b.text.length > 12000 ||
      extras.has(b.id)
    )
      continue;
    const sentences = paperSentences(b.text);
    if (sentences.length && sentences.length <= 256)
      paragraphs.set(b.id, { blockId: b.id, sentences });
  }
  return paragraphs;
}

// Keep unspaced prose out of the mailbox and metric cutoffs out of the domain.
const contactLine =
  /^(?:(?:contact|e-?mail):?\s+)?(?:[\w.+%-]+|\{[^}]+\})\s*@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}$/i;

function bylineLine(
  line: string,
  afterTitle: boolean,
  beforeAbstract: boolean,
) {
  // A short request can look like a name followed by a contact address.
  if (/^(?:请|請|please\b)/i.test(line)) return;
  if (contactLine.test(line)) return "confirmed";
  const words = line.split(/\s+/);
  let mailbox = "";
  while (words.length && contactLine.test(words.at(-1)!))
    mailbox = words.pop()!.split("@")[0].toLowerCase();
  if (words.length === 1 && /^\p{Script=Han}{2,4}$/u.test(words[0])) {
    // Use the opening position as evidence for a name. Exclude requests
    // and descriptive labels by matching whole phrases.
    const prefix = words[0];
    if (
      mailbox &&
      (/[请請][发發寄投交]|[发發寄送投交][给給至到]|联系|聯繫|联络|聯絡|投稿|[发發]送|提交|[邮郵]寄/.test(
        prefix,
      ) ||
        /(?:数据|數據|资料|資料|结果|結果|[邮郵]箱|地址)$/.test(prefix))
    )
      return;
    if (beforeAbstract || (afterTitle && mailbox)) return "confirmed";
    return mailbox ? undefined : "candidate";
  }

  // Plain digits are ambiguous outside a list of independently numbered names.
  if (beforeAbstract && !mailbox && /\d/.test(line)) {
    const names = line.split(/,\s*/);
    const numberedName =
      /^(?:(?:\p{Lu}\p{Ll}[\p{L}’'-]*|\p{Lu}\.)\s+){1,3}\p{Lu}\p{Ll}[\p{L}’'-]*\d{1,2}$/u;
    if (names.length > 1 && names.every((name) => numberedName.test(name)))
      return "confirmed";
    return;
  }

  // Check individual tokens to keep long, nearly matching lines linear.
  if (
    !words.length ||
    !/^\p{Lu}/u.test(words[0]) ||
    !words.every((word, i) =>
      word === "for"
        ? /^(?:Institute|Center|Centre|Laboratory|School|Foundation)$/.test(
            words[i - 1],
          ) && /^\p{Lu}/u.test(words[i + 1] ?? "")
        : /^(?:\p{Lu}[\p{L}’'-]*[⁰¹²³⁴⁵⁶⁷⁸⁹]*,?|\p{Lu}\.|of|and|[∗*†‡])$/u.test(
            word,
          ),
    )
  )
    return;
  if (!mailbox) {
    if (words.length < 2) return;
    return beforeAbstract ? "confirmed" : "candidate";
  }
  // A two-part name immediately below the title can use a shared mailbox.
  // Elsewhere require stronger evidence than capitalization alone.
  if (
    (beforeAbstract && words.length === 1) ||
    (afterTitle &&
      words.length === 2 &&
      words.every((word) => /^\p{Lu}\p{Ll}+$/u.test(word))) ||
    words.some((word) => /[.,∗*†‡]$/.test(word)) ||
    words.some((word) => {
      const name = word.toLowerCase();
      return (
        /\p{Ll}/u.test(word) &&
        (mailbox.startsWith(name) || mailbox.endsWith(name))
      );
    })
  )
    return "confirmed";
}

// Keep the original block ids even when a run of credits is collapsed.
export function paperExtras(blocks: PDFBlock[]) {
  const extras = new Map<
    string,
    { first: string; kind: "authors" | "footnotes" | "publication" }
  >();
  const title = blocks.findIndex((b) => b.label === "doc_title");
  const page = blocks[title]?.page ?? 1;
  let bylineEnd = title;
  // A mailbox or an adjacent abstract confirms a run of name and affiliation
  // lines. Never extend that run across a body paragraph.
  for (let i = title + 1; i < blocks.length; i++) {
    const block = blocks[i];
    if (
      block.page !== page ||
      block.label === "abstract" ||
      block.label === "paragraph_title"
    )
      break;
    if (block.label !== "text") continue;
    const next = blocks[i + 1];
    const line = bylineLine(
      block.text.trim(),
      title >= 0 && i === title + 1,
      next?.page === page &&
        (next.label === "abstract" ||
          (next.label === "paragraph_title" &&
            /^(abstract\b|摘要)/i.test(next.text.trim()))),
    );
    if (!line) break;
    if (line === "confirmed") bylineEnd = i;
  }
  const unstructured =
    title < 0 &&
    !blocks.some(
      (b) => b.label === "abstract" || b.label === "paragraph_title",
    );
  // Large collaborations can put a numbered byline after the bibliography.
  const numberedAuthors =
    /^(?:(?:\p{Lu}\.\s*)+[\p{L}’'-]+,\s*\d+(?:,\d+)*\s+){3}/u;
  let references = false;
  let authorList = false;
  let previous: ReturnType<typeof extras.get>;
  for (const [i, block] of blocks.entries()) {
    if (block.label === "reference_content") references = true;
    if (["paragraph_title", "doc_title", "abstract"].includes(block.label))
      references = authorList = false;
    if (references && !authorList && block.label === "text")
      authorList = numberedAuthors.test(block.text.trimStart().slice(0, 300));
    const kind =
      block.label === "footnote"
        ? "footnotes"
        : block.label === "text" &&
            (authorList ||
              (i > title && i <= bylineEnd) ||
              (unstructured &&
                block.page === 1 &&
                contactLine.test(block.text.trim())))
          ? "authors"
          : block.label === "text" &&
              /^\s*doi\s*:\s*10\.\S+\s*$/i.test(block.text)
            ? "publication"
            : undefined;
    if (!kind) {
      previous = undefined;
      continue;
    }
    if (previous?.kind !== kind) previous = { first: block.id, kind };
    extras.set(block.id, previous);
  }
  return extras;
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
  /^(?:about|after|also|and|are|been|between|both|but|can|each|for|from|has|have|here|however|into|its|more|most|one|only|our|over|section|see|such|that|the|their|these|they|this|than|then|thus|use|used|using|was|were|when|where|which|while|will|with|work|我们|这些|这种|这个|它们|这样|大多数|主要|可能|例如|提出|采用|不同|一个|需要|因为|然而|可以|通过|进行|以及|本文|基于|其中|因此|使用|方法|能够|结果)$/i;
export const words =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : undefined;
/** Classify the main claim, not every number (a batch size is not a result). */
function paragraphRole(text: string): ReadingLevel["role"] {
  if (
    /[?？]\s*$|\b(?:we ask|research question|we investigate whether)\b|研究问题|探究是否/i.test(
      text,
    )
  )
    return "question";
  if (
    /\b(?:limitation[s]?|cannot|unable to|suffers? from|precludes?|bottleneck|fails? to)\b|局限|不足之处|无法|难以|受限于/i.test(
      text,
    )
  )
    return "limitation";
  if (
    /\b(?:achieves?|outperforms?|improves?|we find|results? (?:show|indicate)|BLEU score of)\b|结果表明|实验表明|提高了|超过了|优于|取得了/i.test(
      text,
    )
  )
    return "result";
  if (
    /\b(?:we (?:use|train|propose|apply|introduce|evaluate|compute|employ)|consists? of|is composed of|is computed|follows this|can be described as|is defined as)\b|提出|我们(?:用|将|采用|使用|训练|引入)|由.+组成|计算公式/i.test(
      text,
    )
  )
    return "method";
  if (
    /\b(?:previous|prior|earlier|traditionally|existing|recent work|have become|has been)\b|前人|已有|以往|此前|现有|通常/i.test(
      text,
    )
  )
    return "background";
  return "other";
}

// Prefer an author's named phrase to disconnected tokens. Keep abbreviations
// and hyphens in names, and avoid treating a whole clause as a topic.
function namedTopic(text: string) {
  const term =
    text.match(
      /(?:称为|命名为|定义为|称作)[“「"]([^”」"]{2,30})[”」"]/u,
    )?.[1] ??
    text.match(
      /^\s*([\p{L}-]{2,16}?)(?=可以描述为|是指|定义为|可表示为)/u,
    )?.[1] ??
    text.match(/^\s*([\p{L}-]{2,12})[：:]/u)?.[1] ??
    text.match(
      /[\p{Script=Han}]{2,6}[—–-][\p{Script=Han}]{2,6}?(?=结构|模型|网络|\s|[，。])/u,
    )?.[0];
  if (term) return term.replace(/^.*(?:采用|使用|通过)/, "");
  const phrase =
    text.match(
      /\b(?:propose|introduce|present|call(?:ed)?)\s+(?:(?:a|an|the|novel|new)\s+)*([\w-]+(?:\s+[\w-]+){0,3}?)(?=\s+(?:for|that|which|to|with|as)\b|[,.:;]|$)/i,
    )?.[1] ??
    text.match(
      /(?:提出|称为|引入|使用|采用)(?:了)?(?:一种|一个)?(?:新的)?([\p{Script=Han}A-Za-z-]{2,12})(?=[，。：；、\s]|$)/u,
    )?.[1];
  if (phrase && !/^(与|对|将|和|在)|[的了与将和为]$/.test(phrase))
    return phrase.trim();
  const name = text.match(
    /\b[A-Z][a-zA-Z0-9-]{3,}(?=\s*(?:遵循|模型|架构|算法|使用|是|可以))/u,
  )?.[0];
  if (name) return name;
  const candidate = text
    .match(
      /[\p{Script=Han}]{2,6}(?:性函数|求和|损失|矩阵|分布|变换|算法|指标|策略|系数|参数)(?=[，。；\s]|$)/u,
    )?.[0]
    ?.replace(/^.*(?:通过|进行|采用|计算|使用|的)/, "");
  return candidate && !/(合并为|我们|描述为|转换为|是个|包含)/.test(candidate)
    ? candidate
    : undefined;
}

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
  const evidenceIndexes = scores
    .slice(0, Math.min(3, Math.max(2, Math.ceil(sentences.length / 2))))
    .sort((a, b) => a.i - b.i)
    .map(({ i }) => i);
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
  const role = paragraphRole(takeaway);
  return {
    evidenceIndexes,
    evidence: evidenceIndexes.map((i) => sentences[i].trim()),
    takeaway,
    topic:
      namedTopic(sentences[0]) || namedTopic(takeaway) || topic || takeaway,
    role: role === "other" ? paragraphRole(sentences[0]) : role,
  };
}

const compact = (s: string) => s.replace(/\s+/g, "");

// A failed retry may leave the previous translation intact.
export function hasReadableTranslation(
  translation?: TranslationBlock,
): translation is TranslationBlock {
  return (
    (translation?.status === "complete" || translation?.status === "failed") &&
    translation.sentences.some((sentence) => sentence.target.trim())
  );
}

/** Always match the extracted anchor, never a translation model's repaired source. */
export function quoteTranslation(
  quote: string,
  translation?: TranslationBlock,
) {
  if (!hasReadableTranslation(translation)) return;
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

// A rotated arXiv stamp can be interleaved with a real sentence. Strip it
// from the local reading label only; evidence always keeps its exact source.
export function withoutPreprintStamp(text: string) {
  return (
    text
      .replace(
        /arXiv:\s*\d{4}\.\d+(?:v\d+)?\s*\[[^\]]+\]\s*(?:\d{4}\s*年\s*\d+\s*月\s*\d+\s*日|\d+\s+\w+\s+\d{4})/gi,
        "",
      )
      .trim() || text
  );
}

/** Keep evidence in the language of the PDF, even when the reader shows a translation. */
export function paragraphInsight(
  sentences: string[],
  translation?: TranslationBlock,
  ai?: ReadingLevel,
) {
  let insight = ai ?? localExtract(sentences);
  const translate = (quote: string) => {
    if (!translation) return quote;
    const exact = quoteTranslation(quote, translation);
    if (exact || !ai) return exact;
    // Older cached evidence can end just before a detached footnote marker.
    const last = sentences.at(-1)!.trim();
    if (last.startsWith(quote) && /^\s+\d{1,2}$/.test(last.slice(quote.length)))
      return quoteTranslation(last, translation);
    // A saved fragment must match a former split exactly and identify one
    // repaired sentence. Never infer a translation from a substring alone.
    const matches = sentences.filter(
      (s) =>
        s.includes(quote) &&
        s.trim() !== quote &&
        splitPaperSentences(s, true).some((part) => part.trim() === quote),
    );
    if (matches.length === 1) return quoteTranslation(matches[0], translation);
  };
  if (
    !ai &&
    hasReadableTranslation(translation) &&
    insight.evidence.some((q) => !translate(q))
  ) {
    const anchors = translation.sentences.map(sentenceAnchor);
    if (
      anchors.length &&
      anchors.every((s) => s.trim()) &&
      compact(anchors.join("")) === compact(sentences.join(""))
    )
      insight = localExtract(anchors);
  }
  const point = ai
    ? ai.takeaway
    : withoutPreprintStamp(translate(insight.takeaway) ?? "");
  const targets = translation?.sentences
    .map((s) => s.target)
    .filter((s) => s.trim());
  const subject =
    !ai && point && targets?.length
      ? localExtract(targets.map(withoutPreprintStamp)).topic
      : !ai && /^arXiv\b/i.test(insight.topic) && point
        ? localExtract([point]).topic
        : insight.topic;
  const excerpts = insight.evidence
    .map(translate)
    .filter((q): q is string => !!q);
  return { ...insight, point, subject, excerpts };
}
