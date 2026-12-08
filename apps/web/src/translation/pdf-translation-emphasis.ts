import { sentenceAnchor } from "@neoread/core";
import type { PDFBlock, PDFTextRun, TranslationBlock } from "@neoread/core";
import type { MarkdownEmphasis, TextRange } from "../chat/remark-emphasis";

export type BlockEmphasis = readonly (MarkdownEmphasis | undefined)[];

const textLabels = new Set([
  "text",
  "paragraph_title",
  "title",
  "figure_title",
  "table_title",
]);

// For saved translations without phrase alignment, only match literal terms
// and these exact, common English–Chinese technical equivalents.
const terms = new Map<string, readonly string[]>([
  ["ablation study", ["消融实验", "消融研究"]],
  ["attention mechanism", ["注意力机制"]],
  ["camera extrinsics", ["相机外参", "相机外在参数"]],
  ["camera intrinsics", ["相机内参", "相机内在参数"]],
  ["camera parameters", ["相机参数"]],
  ["camera pose", ["相机位姿", "相机姿态"]],
  ["cross attention", ["交叉注意力"]],
  ["depth estimation", ["深度估计"]],
  ["depth map", ["深度图", "深度映射"]],
  ["feature map", ["特征图", "特征映射"]],
  ["few shot learning", ["少样本学习", "小样本学习"]],
  ["fine tuning", ["微调"]],
  ["ground truth", ["真实值", "真实标签", "真值"]],
  ["keypoint tracking", ["关键点跟踪", "关键点追踪"]],
  ["loss function", ["损失函数"]],
  ["point cloud", ["点云"]],
  ["point map", ["三维点图", "点图", "点映射"]],
  ["self attention", ["自注意力"]],
  ["source image", ["源图像", "原始图像"]],
  ["tracking feature", ["跟踪特征", "追踪特征"]],
  ["training data", ["训练数据"]],
  ["visual feature", ["视觉特征"]],
  ["zero shot", ["零样本"]],
]);

const sourceWords = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

function occurrences(words: string[], phrase: string[]) {
  if (!phrase.length) return [];
  const starts: number[] = [];
  for (let i = 0; i <= words.length - phrase.length; i++) {
    if (
      words[i] === phrase[0] &&
      phrase.every((part, k) => words[i + k] === part)
    ) {
      starts.push(i);
    }
  }
  return starts;
}

function markedRuns(bold: boolean[], start: number, end: number): TextRange[] {
  const runs: TextRange[] = [];
  let first: number | undefined;
  for (let i = start; i <= end; i++) {
    if (i < end && bold[i]) {
      first ??= i;
    } else if (first !== undefined) {
      runs.push({ start: first, end: i });
      first = undefined;
    }
  }
  return runs;
}

const chineseWords = new Intl.Segmenter("zh", { granularity: "word" });

function targetRange(target: string, phrase: string): TextRange | undefined {
  const singular = phrase.endsWith("s") ? phrase.slice(0, -1) : phrase;
  const equivalents = terms.get(phrase) ?? terms.get(singular) ?? [];
  const literal = /^[a-z][a-z0-9 -]{2,}$/i.test(phrase) ? [phrase] : [];
  const candidates = [...equivalents, ...literal];
  const matches: TextRange[] = [];
  const hanBoundaries = equivalents.length
    ? new Set(
        [...chineseWords.segment(target)]
          .map((part) => part.index)
          .concat(target.length),
      )
    : undefined;
  for (const candidate of candidates) {
    const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const roman = /^[\x00-\x7f]+$/.test(candidate);
    const pattern = roman
      ? `(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`
      : escaped;
    for (const match of target.matchAll(new RegExp(pattern, "giu"))) {
      const start = match.index;
      const end = start + match[0].length;
      if (roman || (hanBoundaries?.has(start) && hanBoundaries.has(end))) {
        matches.push({ start, end });
      }
    }
  }
  matches.sort((a, b) => b.end - b.start - (a.end - a.start));
  const best = matches[0];
  return best &&
    matches.every((match) => match.start >= best.start && match.end <= best.end)
    ? best
    : undefined;
}

export function pdfBlockEmphasis(
  block: PDFBlock,
  translation: TranslationBlock,
  runs: readonly PDFTextRun[],
): BlockEmphasis | undefined {
  if (
    !textLabels.has(block.label) ||
    translation.status !== "complete" ||
    !translation.sentences.length
  )
    return;

  const { x, y, width, height } = block.bounds;
  const tolerance = 0.004;
  const words: string[] = [];
  const bold: boolean[] = [];
  for (const run of runs) {
    if (
      run.x < x - tolerance ||
      run.x > x + width + tolerance ||
      run.y < y - tolerance ||
      run.y > y + height + tolerance
    )
      continue;
    for (const word of sourceWords(run.text)) {
      words.push(word);
      bold.push(run.bold);
    }
  }
  if (!bold.includes(true)) return;

  const anchors = translation.sentences.map((sentence) =>
    sourceWords(sentenceAnchor(sentence)),
  );
  const claimed: TextRange[] = [];
  const result: (MarkdownEmphasis | undefined)[] = [];
  const add = (index: number, span: TextRange) => {
    if (result[index] === "all") return;
    const phrase = words.slice(span.start, span.end).join(" ");
    if (phrase === anchors[index].join(" ")) {
      result[index] = "all";
      return;
    }
    const range = targetRange(translation.sentences[index].target, phrase);
    if (range) result[index] = [...(result[index] ?? []), range];
  };

  for (const [index, anchor] of anchors.entries()) {
    const starts = occurrences(words, anchor);
    // A repeated opening heading still has a known location at the start.
    if (starts.length !== 1 && !(index === 0 && starts[0] === 0)) continue;
    const start = starts[0];
    const end = start + anchor.length;
    if (claimed.some((span) => span.start < end && start < span.end)) continue;
    claimed.push({ start, end });
    for (const span of markedRuns(bold, start, end)) add(index, span);
  }

  // Formula/operator extraction can prevent a whole anchor from matching.
  // In that case only transfer a bold run if its occurrence is identifiable.
  for (const span of markedRuns(bold, 0, words.length)) {
    if (
      claimed.some((known) => known.start < span.end && span.start < known.end)
    )
      continue;
    const phrase = words.slice(span.start, span.end);
    const mentions = anchors.flatMap((anchor, index) =>
      occurrences(anchor, phrase).map(() => index),
    );
    const pdfMentions = occurrences(words, phrase);
    if (pdfMentions.length !== mentions.length) continue;
    const index = mentions[pdfMentions.indexOf(span.start)];
    if (index !== undefined) add(index, span);
  }
  return result.some(Boolean) ? result : undefined;
}

class EmphasisPage {
  private byBlock = new WeakMap<
    PDFBlock,
    WeakMap<TranslationBlock, BlockEmphasis | undefined>
  >();

  constructor(private runs: readonly PDFTextRun[]) {}

  emphasize(block: PDFBlock, translation: TranslationBlock) {
    let entries = this.byBlock.get(block);
    if (!entries) {
      entries = new WeakMap();
      this.byBlock.set(block, entries);
    }
    if (!entries.has(translation)) {
      entries.set(translation, pdfBlockEmphasis(block, translation, this.runs));
    }
    return entries.get(translation);
  }
}

export class PdfEmphasisCache {
  private pages = new Map<number, Promise<EmphasisPage>>();

  constructor(private read: (page: number) => Promise<readonly PDFTextRun[]>) {}

  page(number: number) {
    const existing = this.pages.get(number);
    if (existing) this.pages.delete(number);
    const pending =
      existing ??
      Promise.resolve()
        .then(() => this.read(number))
        .then((runs) => new EmphasisPage(runs))
        .catch((error: unknown) => {
          if (this.pages.get(number) === pending) this.pages.delete(number);
          throw error;
        });
    this.pages.set(number, pending);
    const oldest = this.pages.keys().next().value;
    if (this.pages.size > 8 && oldest !== undefined) this.pages.delete(oldest);
    return pending;
  }
}
