import type { Document } from "@neoread/core";
import { t } from "./i18n";
import { creatorName } from "./papers/format";
import { compatibleTitles, pairKey, searchText } from "./papers/model";

export const relationLimit = 100;
const normalize = (text: string) =>
  text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const compactISBN = (text: string) => text.replace(/[\s-]/g, "");
const identifier = (text: string) =>
  normalize(text)
    .replace(
      /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*|https?:\/\/arxiv\.org\/abs\/|arxiv:\s*|isbn(?:-1[03])?:?\s*)/,
      "",
    )
    .replace(/^10\.48550\/arxiv\./, "")
    .replace(/^(\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})v\d+$/, "$1");

function identifiers({ metadata: m }: Document) {
  const ids: string[] = [];
  if (m.doi) ids.push(identifier(m.doi));
  if (m.arxiv) ids.push(identifier(m.arxiv));
  if (m.isbn) ids.push(compactISBN(identifier(m.isbn)));
  return ids;
}

export function relatedCandidates(
  doc: Document,
  docs: Document[],
  query: string,
) {
  const term = identifier(query);
  if (!term) return [];
  const terms = term.split(" ");
  const compact = compactISBN(term);
  const excluded = new Set([doc.id, ...doc.related]);
  const exact: Document[] = [],
    others: Document[] = [];
  for (const d of docs) {
    if (d.deletedAt || excluded.has(d.id)) continue;
    const ids = identifiers(d);
    const m = d.metadata;
    if (
      ids.includes(term) ||
      (m.isbn && compactISBN(identifier(m.isbn)) === compact) ||
      normalize(d.title) === term
    ) {
      exact.push(d);
      continue;
    }
    const text = normalize(
      [searchText(d), d.author, m.isbn, ...ids].join("\n"),
    );
    if (terms.every((part) => text.includes(part))) others.push(d);
  }
  return exact.concat(others);
}

const generic = new Set(
  "book books paper papers pdf epub reading read unread review research study notes other general introduction analysis methods learning model models using from with this that into about and for the how new 图书 论文 阅读 已读 未读 待读 在读 收藏 重要 其他 其它 默认 未分类 笔记 研究 分析 方法 综述 学习 入门 教程 模型 应用 基于".split(
    " ",
  ),
);
const words = new Intl.Segmenter("zh", { granularity: "word" });
const meaningful = (word: string) =>
  !generic.has(word) &&
  /\p{L}/u.test(word) &&
  word.length >= (/\p{Script=Han}/u.test(word) ? 2 : 3);
function keywords(doc: Document) {
  const result = new Set<string>();
  for (const { segment, isWordLike } of words.segment(
    normalize(`${doc.title} ${doc.metadata.translatedTitle ?? ""}`),
  )) {
    if (isWordLike && meaningful(segment)) result.add(segment);
  }
  return result;
}
function authors(doc: Document) {
  const names = doc.metadata.creators?.length
    ? doc.metadata.creators.map(creatorName)
    : doc.author.split(/\s*(?:[;；、]|\band\b)\s*/i);
  return names.filter(
    (name) =>
      /\p{L}.*\s+\p{L}|\p{Script=Han}{2}/u.test(name.trim()) &&
      !/^(unknown( authors?)?|anonymous|佚名|未知(作者)?|无名氏|匿名)$/i.test(
        normalize(name),
      ),
  );
}
function identity(d: Document) {
  const keys = identifiers(d);
  const title = normalize(d.title).replace(/[^\p{L}\p{N}]/gu, "");
  if (title.length >= 10) keys.push(`title:${title}`);
  return keys;
}

/** Derive only from local document metadata. A suggestion is never a link. */
export function relatedSuggestions(
  doc: Document,
  docs: Document[],
  notDuplicates: string[] = [],
) {
  const excluded = new Set([
    doc.id,
    ...doc.related,
    ...(doc.metadata.dismissedRelated ?? []),
  ]);
  const seen = new Map<string, Document[]>();
  const distinct = new Set(notDuplicates);
  function remember(d: Document, keys: string[]) {
    for (const key of keys) {
      const bucket = seen.get(key);
      if (bucket) bucket.push(d);
      else seen.set(key, [d]);
    }
  }
  remember(doc, identity(doc));
  const tags = new Set(doc.tags.map(normalize).filter(meaningful));
  const names = new Set(authors(doc).map(normalize));
  const tokens = keywords(doc);
  const matches: { doc: Document; score: number; reason: string }[] = [];
  for (const d of docs) {
    if (excluded.has(d.id)) {
      if (d.id !== doc.id) remember(d, identity(d));
      continue;
    }
    if (d.deletedAt || d.related.length >= relationLimit) continue;
    const commonTags = d.tags.filter((tag) => tags.has(normalize(tag)));
    const commonAuthors = names.size
      ? authors(d).filter((name) => names.has(normalize(name)))
      : [];
    const commonWords = tokens.size
      ? [...keywords(d)].filter((word) => tokens.has(word))
      : [];
    if (!commonTags.length && !commonAuthors.length && commonWords.length < 2)
      continue;
    const score =
      Math.min(commonTags.length, 3) * 4 +
      Math.min(commonAuthors.length, 2) * 3 +
      Math.min(commonWords.length, 4);
    const reason = [
      commonTags.length && t("共同标签：{{tag}}", { tag: commonTags[0] }),
      commonAuthors.length &&
        t("共同作者：{{name}}", { name: commonAuthors[0] }),
      commonWords.length &&
        t("标题关键词：{{words}}", {
          words: commonWords.slice(0, 2).join(" · "),
        }),
    ]
      .filter(Boolean)
      .slice(0, 2)
      .join(" · ");
    matches.push({ doc: d, score, reason });
  }
  matches.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));
  const result: typeof matches = [];
  for (const match of matches) {
    const keys = identity(match.doc);
    if (
      keys.some((key) =>
        seen
          .get(key)
          ?.some(
            (other) =>
              !distinct.has(pairKey(other.id, match.doc.id)) &&
              (!key.startsWith("title:") || compatibleTitles(other, match.doc)),
          ),
      )
    )
      continue;
    remember(match.doc, keys);
    result.push(match);
    if (result.length === 3) break;
  }
  return result;
}
