import { beforeEach, expect, it, vi } from "vitest";
import type {
  Annotation,
  DocumentNavigation,
  EPUBChapterLink,
  NavigationEdit,
} from "@neoread/core";
import type { EPUBExportEntry } from "@neoread/api";

const mocks = vi.hoisted(() => ({
  annotations: vi.fn(),
  navigation: vi.fn(),
  epubChapters: vi.fn(),
  exportEPUB: vi.fn(),
}));
vi.mock("@neoread/api", () => ({ api: mocks }));
vi.mock("./epub-navigation-order", () => ({
  epubNavigationOrders: async () => ({}),
}));

import { originalEPUBBlob } from "./original-epub-export";
import { paper } from "./papers/fixtures";

const doc = paper({ id: "book", type: "epub" });
let seed = 1;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const below = (n: number) => Math.floor(random() * n);

interface Outline {
  links: EPUBChapterLink[];
  /** Outline entry ID → its parent's ID, as the reader keys edits. */
  parents: Map<string, string | null>;
  titles: Map<string, string>;
  hrefs: Map<string, string>;
}
function outline(): Outline {
  const parents = new Map<string, string | null>();
  const titles = new Map<string, string>();
  const hrefs = new Map<string, string>();
  const make = (prefix: string, parent: string | null, depth: number) =>
    Array.from({ length: below(depth ? 3 : 4) + (depth ? 0 : 1) }, (_, i) => {
      const id = `${prefix}${i}`;
      const href = `Text/ch${below(5)}.xhtml${random() < 0.3 ? `#s${i}` : ""}`;
      const title = `Title ${id}`;
      parents.set(id, parent);
      titles.set(id, title);
      hrefs.set(id, href);
      const link: EPUBChapterLink = { href, title };
      if (depth < 2) link.children = make(`${id}-`, id, depth + 1);
      return link;
    });
  return { links: make("", null, 0), parents, titles, hrefs };
}

const bookmark = (i: number): Annotation => ({
  id: `m${i}`,
  documentId: doc.id,
  kind: "bookmark",
  location: {
    type: "epub",
    href: `Text/ch${below(5)}.xhtml`,
    ...(random() < 0.7 && { blockId: `e-${String(i).padStart(32, "0")}` }),
  },
  quote: "",
  note: random() < 0.5 ? `Mark ${i}` : "",
  color: "",
  createdAt: "",
});

const flat = (entries: EPUBExportEntry[]): EPUBExportEntry[] =>
  entries.flatMap((e) => [e, ...flat(e.children ?? [])]);

beforeEach(() => vi.clearAllMocks());

it("sends nothing to rewrite when the reader changed nothing", async () => {
  mocks.annotations.mockResolvedValue([]);
  mocks.navigation.mockResolvedValue({ revision: 0, entries: {} });
  await originalEPUBBlob(doc, new AbortController().signal);
  expect(mocks.exportEPUB).toHaveBeenCalledExactlyOnceWith(
    doc.id,
    null,
    expect.any(AbortSignal),
  );
  expect(mocks.epubChapters).not.toHaveBeenCalled();
});

// Random outlines, bookmarks and edits: the request carries every kept entry
// once with its edited label and own target, drops deleted ones, keeps
// untouched nesting, and names a bookmark's block only when it has one.
it("sends the edited outline and bookmarks for random edits", async () => {
  for (let run = 0; run < 200; run++) {
    vi.clearAllMocks();
    const book = outline();
    const marks = Array.from({ length: below(4) }, (_, i) => bookmark(i));
    const ids = [
      ...book.parents.keys(),
      ...marks.map((m) => `bookmark:${m.id}`),
    ];
    const entries: Record<string, NavigationEdit> = {};
    for (const id of ids) {
      const edit: NavigationEdit = {};
      if (random() < 0.25) edit.label = `Renamed ${id} <&>`;
      if (random() < 0.15) edit.deleted = true;
      if (random() < 0.1) edit.collapsed = true;
      if (Object.keys(edit).length) entries[id] = edit;
    }
    const state: DocumentNavigation = { revision: 1, entries };
    mocks.annotations.mockResolvedValue(marks);
    mocks.navigation.mockResolvedValue(state);
    mocks.epubChapters.mockResolvedValue({ chapters: [], toc: book.links });
    await originalEPUBBlob(doc, new AbortController().signal);
    const [[, sent]] = mocks.exportEPUB.mock.calls as [
      [string, EPUBExportEntry[] | null],
    ];
    if (!Object.keys(entries).length && !marks.length) {
      expect(sent).toBeNull();
      continue;
    }
    const all = flat(sent!);
    const kept = ids.filter((id) => !entries[id]?.deleted);
    expect(all, `run ${run}`).toHaveLength(kept.length);
    const label = (id: string) => {
      if (entries[id]?.label) return entries[id].label;
      const mark = marks.find((m) => `bookmark:${m.id}` === id);
      return mark ? mark.note || "书签" : book.titles.get(id)!;
    };
    for (const id of kept) {
      const mark = marks.find((m) => `bookmark:${m.id}` === id);
      const location = mark?.location;
      const match = all.filter(
        (e) =>
          e.label === label(id) &&
          e.href ===
            (location?.type === "epub" ? location.href : book.hrefs.get(id)),
      );
      expect(match.length, `run ${run} ${id}`).toBeGreaterThan(0);
      const blockId = location?.type === "epub" ? location.blockId : undefined;
      expect(match.some((e) => e.blockId === blockId)).toBe(true);
    }
    // An outline entry under a kept parent stays under it.
    const byLabel = (text: string) => all.find((e) => e.label === text)!;
    for (const id of kept) {
      const parent = book.parents.get(id);
      if (!parent || entries[parent]?.deleted) continue;
      expect(
        byLabel(label(parent)).children?.some((c) => c.label === label(id)),
        `run ${run} ${id} under ${parent}`,
      ).toBe(true);
    }
  }
});
