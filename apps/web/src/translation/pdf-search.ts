import { searchExcerpt } from "../readers/search-excerpt";
import { lcsMatches } from "../text-align";
import { compact } from "./reflow";
import {
  isPDFPageDecoration,
  type PDFBlock,
  type SearchResult,
  type TranslationBlock,
} from "@neoread/core";

/** Search the text shown by the bilingual reader, retaining paragraph anchors. */
export function searchPDFBlocks(
  query: string,
  blocks: PDFBlock[],
  translations: TranslationBlock[],
): SearchResult[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const translated = new Map(translations.map((item) => [item.blockId, item]));
  const results: SearchResult[] = [];
  const alignments = new Map<string, (number | undefined)[]>();
  for (const block of blocks) {
    if (block.image || isPDFPageDecoration(block)) continue;
    const translation = translated.get(block.id);
    if (
      translation?.group &&
      translation.group.members[0] !== block.id &&
      translated.get(translation.group.members[0] ?? block.id)?.sentences.length
    )
      continue;
    const readable =
      (translation?.status === "complete" ||
        translation?.status === "failed") &&
      translation.sentences.length > 0;
    const texts = readable
      ? [
          {
            side: "source" as const,
            text: translation.sentences.map((s) => s.source).join(" "),
          },
          {
            side: "translation" as const,
            text: translation.sentences.map((s) => s.target).join(" "),
          },
        ]
      : [{ side: "source" as const, text: block.text }];
    for (const { side, text } of texts) {
      const lower = text.toLocaleLowerCase();
      let from = 0;
      while (from < lower.length && results.length < 100) {
        const index = lower.indexOf(needle, from);
        if (index < 0) break;
        let sentenceStart = 0;
        let physical = block;
        const sentenceIndexes =
          translation?.sentences.flatMap((sentence, i) => {
            const value = side === "source" ? sentence.source : sentence.target;
            const length = value.length;
            const hit =
              index < sentenceStart + length &&
              index + needle.length > sentenceStart;
            if (
              readable &&
              hit &&
              sentence.parts?.length &&
              index >= sentenceStart
            ) {
              const parts = sentence.parts;
              let part = parts[0];
              if (side === "source" && parts.length > 1) {
                // Repairing inline math can shift the visible column break.
                const shown = compact(value);
                const raw = parts.map((p) => compact(p.text));
                const extracted = raw.join("");
                const start = compact(
                  value.slice(0, index - sentenceStart),
                ).length;
                let offset: number | undefined = start;
                if (shown !== extracted) {
                  const key = `${block.id}:${i}`;
                  let alignment = alignments.get(key);
                  if (
                    !alignment &&
                    shown.length * extracted.length <= 1 << 20
                  ) {
                    alignment = lcsMatches(shown, extracted);
                    alignments.set(key, alignment);
                  }
                  // Inserted TeX delimiters have no extracted position.
                  offset = undefined;
                  if (alignment) {
                    const limit = start + compact(needle).length;
                    for (let k = start; k < limit && offset === undefined; k++)
                      offset = alignment[k];
                  }
                }
                if (offset !== undefined) {
                  let end = 0;
                  for (const [j, text] of raw.entries()) {
                    end += text.length;
                    if (end > offset) {
                      part = parts[j];
                      break;
                    }
                  }
                }
              }
              physical = blocks.find((b) => b.id === part?.blockId) ?? block;
            }
            sentenceStart += length + 1;
            return hit ? [i] : [];
          }) ?? [];
        results.push({
          id: `${block.id}:${side}:${index}`,
          blockId: block.id,
          side,
          excerpt: searchExcerpt(text, index, index + needle.length),
          location: {
            type: "pdf",
            page: physical.page,
            ...(side === "source" && translation?.group
              ? { reflowBlockId: physical.id }
              : {}),
            quote: query.trim(),
            quoteContext: { text, start: index },
            // Several notes may share a page region. Source hits have no
            // translation locator, so carry the exact paragraph as well.
            ...(side === "source" &&
            (physical.label === "footnote" ||
              physical.label === "vision_footnote")
              ? {
                  reflowPosition: { page: physical.page, blockId: physical.id },
                }
              : {}),
            ...(side === "translation"
              ? {
                  translation: {
                    blockId: block.id,
                    sourceHash: translation!.sourceHash,
                    sentenceIndexes,
                    start: index - (sentenceIndexes[0] ?? 0),
                    end: index + needle.length - (sentenceIndexes.at(-1) ?? 0),
                  },
                }
              : {}),
            x: physical.bounds.x + physical.bounds.width / 2,
            y: physical.bounds.y + physical.bounds.height / 2,
          },
        });
        from = index + Math.max(1, needle.length);
      }
    }
    if (results.length >= 100) break;
  }
  return results;
}
