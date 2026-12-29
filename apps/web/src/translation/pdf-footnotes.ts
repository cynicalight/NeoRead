import type { PDFBlock, TranslationBlock } from "@neoread/core";
import { reflowSourceParts } from "./reflow";

interface Marker {
  sentence: number;
  start: number;
  end: number;
  label: string;
}
export interface FootnoteGroup {
  notes: PDFBlock[];
  source?: Marker;
  target?: Marker;
}

const superscripts = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const normalize = (s: string) =>
  s
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => String(superscripts.indexOf(c)))
    .replace(/\s/g, "")
    .replaceAll("，", ",");
const raised =
  /\^\{\d+(?:\s*[,，]\s*\d+)*\}(?:\s*[,，]\s*\^\{\d+\})*|[⁰¹²³⁴⁵⁶⁷⁸⁹]+(?:\s*[,，]\s*[⁰¹²³⁴⁵⁶⁷⁸⁹]+)*/gu;
const marker = new RegExp(
  String.raw`\$\^\{\\text\{(\d+(?:\s*[,，]\s*\d+)*)\}\}\$|\$?(?:${raised.source})\$?|\d+(?:\s*[,，]\s*\d+)*`,
  "gu",
);
const proseEnd = /(?:[\p{L}]{2,}|[\p{Script=Han}。！？.!?）)])\s*$/u;
const unitEnd =
  /(?:^|[^a-zA-Z])(?:[kmcdhnuµμfpyz]m|dam|in|ft|yd|mi|ha|kg|ms|Hz|Pa|kPa|MPa|kW|mol|rad)\s*$/u;
const proseBoundary = (before: string) =>
  proseEnd.test(before) && !unitEnd.test(before);

// Layout supplies the superscript evidence. A translated sentence may only
// retain the digits, so insist on an isolated marker at a prose boundary.
function locate(parts: string[], numbers: string): Marker | undefined {
  let found: Marker | undefined;
  for (const [sentence, text] of parts.entries()) {
    for (const match of text.matchAll(marker)) {
      const label = match[1] ?? match[0].replace(/[$^{}]/g, "");
      if (normalize(label) !== numbers) continue;
      const start = match.index,
        end = start + match[0].length;
      const before = text.slice(0, start),
        after = text.slice(end);
      if (
        !/^(?:\s*$|\s*[.,;:!?。！？；，、：)）])/u.test(after) ||
        !proseBoundary(before) ||
        /(?:^|\s)(?:Fig(?:ure)?|Table|Section|Eq|图|表|第)\s*$/iu.test(
          before,
        ) ||
        /[`*[\]<>]|\\\(|\\\[/.test(text) ||
        (before.match(/\$/g)?.length ?? 0) % 2
      )
        continue;
      if (found) return;
      found = { sentence, start, end, label };
    }
  }
  return found;
}

export function pdfFootnotes(
  blocks: PDFBlock[],
  translations: ReadonlyMap<string, TranslationBlock>,
  previews: ReadonlyMap<string, unknown>,
  reflow: boolean,
  translated: boolean,
  owners?: ReadonlyMap<string, string>,
) {
  const notes = new Map<string, PDFBlock | null>();
  const rows = new Map<string, FootnoteGroup[]>();
  const parents = new Map<string, string>();
  const ids = new Set<string>();
  const ranges = new Map<string, Map<number, PDFBlock>>();
  const grouped = new Set(owners?.values());
  const noteBlocks = new Map<string, PDFBlock>();
  for (const b of blocks) {
    if (b.label !== "footnote" && b.label !== "vision_footnote") continue;
    if (owners?.has(b.id) || grouped.has(b.id)) noteBlocks.set(b.id, b);
    else ids.add(b.id);
    const number = /^(?:\^\{(\d+)\}|([⁰¹²³⁴⁵⁶⁷⁸⁹]+)|(\d+)(?=\s|[.、]))/u.exec(
      (b.mathText ?? b.text).trimStart(),
    );
    if (!number) continue;
    const key = `${b.page}:${normalize(number[0].replace(/[^\p{N}]/gu, ""))}`;
    notes.set(
      key,
      notes.has(key) ||
        owners?.has(b.id) ||
        b.image ||
        previews.has(b.id) ||
        translations.get(b.id)?.group
        ? null
        : b,
    );
  }
  // Parts identify whole sentence boundaries only. A target shared with
  // prose cannot be split at a source offset, so it must stay in the row.
  for (const owner of grouped) {
    const row = translations.get(owner);
    if (!row?.group || previews.has(owner)) continue;
    const members = row.group.members;
    if (!members.some((id) => noteBlocks.has(id))) continue;
    const pure = members.every((id) => noteBlocks.has(id));
    const bySentence = new Map<number, PDFBlock>();
    for (const [i, sentence] of row.sentences.entries()) {
      const parts = sentence.parts;
      if (!parts?.[0]) continue;
      const id = parts[0].blockId;
      const note = noteBlocks.get(id);
      if (
        note &&
        (owners?.get(note.id) ?? note.id) === owner &&
        parts.every((part) => part.blockId === id) &&
        sentence.target.trim()
      )
        bySentence.set(i, note);
    }
    // A shared sentence in a notes-only group has one indivisible translation.
    if (
      pure &&
      (bySentence.size !== row.sentences.length ||
        new Set(bySentence.values()).size !== members.length)
    ) {
      ids.add(owner);
    } else if (
      bySentence.size &&
      row.status === "complete" &&
      (translated || reflow)
    ) {
      ranges.set(owner, bySentence);
      for (const note of bySentence.values()) ids.add(note.id);
    }
  }
  if (notes.size && (reflow || translated)) {
    const refs: { block: PDFBlock; numbers: string; keys: string[] }[] = [];
    const seen = new Set<string>();
    for (const block of blocks) {
      if (
        block.label !== "text" ||
        block.image ||
        ids.has(block.id) ||
        owners?.has(block.id)
      )
        continue;
      const text = block.mathText ?? block.text;
      for (const match of text.matchAll(raised)) {
        const numbers = normalize(match[0].replace(/[^\p{N},，]/gu, ""));
        const keys = numbers.split(",").map((n) => `${block.page}:${n}`);
        for (const key of keys) {
          if (seen.has(key)) notes.set(key, null);
          seen.add(key);
        }
        // Avoid exponents, e.g. d^{2}, 10^{20}, and partial groups.
        if (
          !proseBoundary(text.slice(0, match.index)) ||
          /^\s*[,，]\s*(?:\^|[⁰¹²³⁴⁵⁶⁷⁸⁹\d])/.test(
            text.slice(match.index + match[0].length),
          )
        )
          continue;
        refs.push({ block, numbers, keys });
      }
    }
    for (const { block, numbers, keys } of refs) {
      const group = keys
        .map((k) => notes.get(k))
        .filter((n): n is PDFBlock => !!n);
      const translation = translations.get(block.id);
      if (
        !group[0] ||
        group.length !== keys.length ||
        previews.has(block.id) ||
        translation?.group
      )
        continue;
      const parts = reflowSourceParts(block.text, translation);
      const source = locate(
        parts.map((p) => p.display ?? p.text),
        numbers,
      );
      if (!source) continue;
      const target =
        translated && translation?.status === "complete"
          ? locate(
              translation.sentences.map((s) => s.target),
              numbers,
            )
          : undefined;
      if (target && target.sentence !== source.sentence) continue;
      if (!reflow && !target) continue;
      const row = rows.get(block.id) ?? [];
      row.push({ notes: group, source, target });
      rows.set(block.id, row);
      for (const note of group) parents.set(note.id, block.id);
    }
  }
  // A marker changes placement only. Keep unmatched units in reading order.
  if (!parents.size && !owners?.size)
    return { rows, parents, ids, ranges, ordered: blocks };
  const ordered: PDFBlock[] = [];
  for (const block of blocks) {
    if (owners?.has(block.id) || parents.has(block.id)) continue;
    ordered.push(block);
    const groups = rows.get(block.id);
    if (groups) for (const group of groups) ordered.push(...group.notes);
  }
  return { rows, parents, ids, ranges, ordered };
}
