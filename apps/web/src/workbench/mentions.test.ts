import { expect, it } from "vitest";
import { paper } from "../papers/fixtures";
import { mentionAt, mentionOptions, addMention } from "./mentions";
import type { WorkbenchDraft } from "./WorkbenchComposer";

const docs = [
  paper({
    id: "a",
    title: "检索实验",
    folders: ["方法/检索"],
    tags: ["NLP", "RAG"],
  }),
  paper({ id: "b", title: "另一篇", folders: ["方法"], tags: ["nlp"] }),
  paper({ id: "c", library: "books", tags: ["NLP"] }),
  paper({ id: "d", deletedAt: "now", tags: ["NLP"] }),
];
const draft: WorkbenchDraft = {
  prompt: "对比 @方法 的实验",
  libraries: ["papers"],
  documentIds: ["b"],
};
it("resolves a folder, a smart category, a tag and a paper within the selected libraries", () => {
  const prefs = {
    smartCategories: [{ id: "s", name: "相关工作", tags: ["nlp", "rag"] }],
  };
  const options = (token: string) =>
    mentionOptions(
      docs,
      draft.libraries,
      { papers: prefs },
      mentionAt(token, token.length)!,
    );
  expect(options("#nlp")[0].ids).toEqual(["a", "b"]);
  expect(options("@方法")[0].ids).toEqual(["a", "b"]);
  expect(options("@相关工作")[0].ids).toEqual(["a"]);
  expect(options("@检索实验")[0].ids).toEqual(["a"]);
  expect(
    addMention(draft, mentionAt(draft.prompt, 6)!, options("@方法")[0]),
  ).toEqual({
    ...draft,
    prompt: "对比  的实验",
    documentIds: ["b", "a"],
  });
});
it("leaves email and Markdown headings alone and rejects oversized scopes intact", () => {
  expect(mentionAt("a@mail", 6)).toBeUndefined();
  expect(mentionAt("# 标题", 4)).toBeUndefined();
  const choice = {
    label: "全部",
    kind: "标签",
    ids: Array.from({ length: 32 }, (_, i) => String(i)),
  };
  expect(
    addMention(draft, mentionAt(draft.prompt, 6)!, choice),
  ).toBeUndefined();
});

it("keeps the rest of a sentence when inserting a mention mid-paragraph", () => {
  const prompt = "总结@检索实验的结论";
  const trigger = mentionAt(prompt, prompt.indexOf("的"))!;
  const [option] = mentionOptions(docs, draft.libraries, {}, trigger);
  expect(addMention({ ...draft, prompt }, trigger, option)?.prompt).toBe(
    "总结的结论",
  );
});

it("keeps equally named smart categories separate by ID and shows their rules", () => {
  const smartCategories = [
    { id: "first", name: "Review", tags: ["NLP"] },
    { id: "second", name: "Review", tags: ["RAG"] },
    { id: "third", name: "review", tags: ["RAG", "NLP"] },
  ];
  const options = mentionOptions(
    docs,
    ["papers"],
    { papers: { smartCategories } },
    mentionAt("@review", 7)!,
  );
  expect(options.map((o) => o.ids)).toEqual([["a", "b"], ["a"], ["a"]]);
  expect(options.map((o) => o.smart)).toEqual(smartCategories);
});

it("uses the subcategory preference of each selected library", () => {
  const book = paper({ id: "e", library: "books", folders: ["方法/检索"] });
  const trigger = mentionAt("@方法", 3)!;
  const prefs = {
    papers: { subcategoryItems: false },
    books: { subcategoryItems: true },
  };
  const options = mentionOptions(
    [...docs, book],
    ["books", "papers"],
    prefs,
    trigger,
  );
  expect(options.find((o) => o.label === "方法")?.ids).toEqual(["b", "e"]);
  const books = mentionOptions(
    [book],
    ["books"],
    { books: { subcategoryItems: false } },
    trigger,
  );
  expect(books.map((o) => o.label)).toEqual(["方法/检索"]);
});
