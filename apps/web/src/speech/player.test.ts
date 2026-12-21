import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, RequestError } from "@neoread/api";
import type { ReaderAdapter } from "@neoread/core";
import { SpeechPlayer, type Playback } from "./player";
import { deferred, mockClips } from "./test-helpers";
import { speechParts, speechSelection, type SpeechStart } from "./text";

let clips: ReturnType<typeof mockClips>;
const audio = new Blob(["sample"], { type: "audio/mpeg" });
const status = vi.fn<(state?: Playback) => void>();
const speech = () => vi.mocked(api.synthesizeSpeech);
const inputs = () => speech().mock.calls.map(([input]) => input.text);
const queue = () =>
  new SpeechPlayer({ text: "第一句。第二句。第三句。" }, "v1", 1, status);

function pdfQueue(
  pages: number,
  getSpeechPage: NonNullable<ReaderAdapter["getSpeechPage"]>,
  start: SpeechStart,
  {
    setSpeechParagraph,
    focusPassages,
    getSpeechBlockOrder,
    skipMath = true,
  }: Pick<
    ReaderAdapter,
    "setSpeechParagraph" | "focusPassages" | "getSpeechBlockOrder"
  > & {
    skipMath?: boolean;
  } = {},
) {
  const reader = {
    getPageCount: () => pages,
    getSpeechPage,
    getSpeechBlockOrder,
    setSpeechParagraph,
    focusPassages,
    getLocation: () => ({ type: "pdf" as const, page: 1 }),
    goTo: async () => {},
  } as unknown as ReaderAdapter;
  return new SpeechPlayer(
    { reader, start, highlight: !!focusPassages },
    "v1",
    1,
    status,
    skipMath,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  clips = mockClips();
  vi.spyOn(api, "synthesizeSpeech").mockResolvedValue(audio);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("joins wrapped Chinese and hyphenated English without splitting decimals or surrogate pairs", () => {
  const parts = [
    ...speechParts("中 文\n段落。中 文段落。\nBuild-\nings: 1.25 m.", 3, "b1"),
  ];
  expect(parts.map((part) => part.text)).toEqual([
    "中文段落。",
    "中文段落。",
    "Buildings: 1.25 m.",
  ]);
  expect(parts[1].passage).toEqual({
    blockId: "b1",
    sources: ["中文段落。"],
    sourceOffset: 5,
  });
  const long = "文".repeat(299) + "🧱" + "长".repeat(310);
  const split = [...speechParts(long, 1, undefined, false)].map(
    (part) => part.text,
  );
  expect(split.join("")).toBe(long);
  expect(
    split.every((part) => part.length <= 300 && !/[\uD800-\uDBFF]$/.test(part)),
  ).toBe(true);
});

it("keeps prose in a mixed footnote, skipping math without shifting the next highlight", () => {
  const first = "* 贡献相同。作者列出的顺序是随机的。";
  const parts = [
    ...speechParts(
      first +
        "Jakob 提议用自注意力取代 RNN。† 公式 $x_1 + y$ 之后保留 98.3%。\\[a=b\\] 继续。",
      3,
      "id",
    ),
  ];
  expect(parts.map((part) => part.text)).toEqual([
    "贡献相同。",
    "作者列出的顺序是随机的。",
    "Jakob 提议用自注意力取代 RNN。",
    "公式之后保留 98.3%。",
    "继续。",
  ]);
  expect(parts[3].passage?.sources).toEqual([
    "公式 $x_1 + y$ 之后保留 98.3%。",
  ]);
  expect(parts[4].passage?.sourceOffset).toBe(
    (
      first +
      "Jakob 提议用自注意力取代 RNN。† 公式 $x_1 + y$ 之后保留 98.3%。\\[a=b\\]"
    ).replace(/\s/g, "").length,
  );
  expect([...speechParts("$$x^2$$ † ∑ � 𝑥 = 𝑦")]).toHaveLength(0);
  expect([...speechParts("$x^2$", 1, undefined, false)][0].text).toBe("$x^2$");
  expect([...speechParts("Costs $5 and $10.")][0].text).toBe(
    "Costs $5 and $10.",
  );
});

it("recovers a symbol-only translated selection from captured target ranges, never its source or context", () => {
  expect(
    speechSelection({
      text: "*",
      location: {
        type: "pdf",
        page: 1,
        quote: "private source",
        translation: {
          blockId: "b",
          sourceHash: "a",
          sentenceIndexes: [0],
          start: 0,
          end: 4,
          ranges: [
            {
              blockId: "b",
              sourceHash: "a",
              sentenceIndexes: [0],
              start: 0,
              end: 4,
              quote: "贡献相同",
            },
          ],
        },
      },
    }),
  ).toBe("贡献相同");
});

it("plays one clip with one prefetch and reuses it across skips, pause and speed changes", async () => {
  const player = queue();
  await player.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["第一句。", "第二句。"]));
  player.setRate(1.5);
  player.pause();
  expect(clips[0]).toMatchObject({ playbackRate: 1.5, paused: true });
  expect(speech().mock.calls[1][1].aborted).toBe(true);
  await player.resume();
  expect(clips[0].paused).toBe(false);
  const staleEnd = clips[0].onended!;
  player.move(1);
  await vi.waitFor(() => expect(clips).toHaveLength(2));
  staleEnd();
  expect(clips[1].playbackRate).toBe(1.5);
  expect(inputs()).toEqual(["第一句。", "第二句。", "第三句。"]);
  player.move(-1);
  await vi.waitFor(() => expect(clips).toHaveLength(3));
  expect(inputs()).toHaveLength(3);
  player.stop();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
  expect(clips.every((clip) => clip.paused)).toBe(true);
});

it.each(["before resume", "after resume"])(
  "keeps a paused page ending in place when ended arrives %s",
  async (order) => {
    const mark = vi.fn();
    const player = pdfQueue(
      2,
      async (page) => [{ blockId: String(page), text: `第${page}页。` }],
      { page: 1, side: "translation" },
      { setSpeechParagraph: mark },
    );
    await player.play();
    await vi.waitFor(() => expect(inputs()).toHaveLength(2));
    const ended = clips[0].onended!;
    player.pause();
    if (order === "before resume") ended();
    else clips[0].ended = true;
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "paused",
      index: 0,
    });
    expect(mark).toHaveBeenCalledExactlyOnceWith({
      page: 1,
      side: "translation",
      blockId: "1",
    });
    await player.resume();
    ended();
    expect(clips[0].play).toHaveBeenCalledOnce();
    expect(clips).toHaveLength(2);
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "playing",
      index: 1,
    });
    expect(mark).toHaveBeenLastCalledWith({
      page: 2,
      side: "translation",
      blockId: "2",
    });
    player.stop();
  },
);

it.each(["resolve", "reject"])(
  "ignores a late play attempt after rapid pause and resume (%s)",
  async (outcome) => {
    const attempt = deferred<void>();
    clips = mockClips(attempt.promise);
    const player = queue();
    const first = player.play();
    await vi.waitFor(() => expect(clips).toHaveLength(1));
    player.pause();
    await player.resume();
    const count = status.mock.calls.length;
    if (outcome === "resolve") attempt.resolve();
    else attempt.reject(new DOMException("paused", "AbortError"));
    await first;
    expect(status.mock.calls).toHaveLength(count);
    expect(status.mock.lastCall?.[0]?.status).toBe("playing");
    expect(clips[0].paused).toBe(false);
    expect(inputs()).toEqual(["第一句。", "第二句。"]);
    player.stop();
  },
);

it("changes voice on the next sentence without replacing the current audio or reusing a stale prefetch", async () => {
  const player = queue();
  await player.play();
  await vi.waitFor(() => expect(inputs()).toHaveLength(2));
  player.applyRevision("v2");
  await vi.waitFor(() =>
    expect(inputs()).toEqual(["第一句。", "第二句。", "第二句。"]),
  );
  expect(clips[0].paused).toBe(false);
  expect(speech().mock.calls[1][1].aborted).toBe(true);
  expect(speech().mock.calls[2][0].revision).toBe("v2");
  player.pause();
  player.applyRevision("v3");
  expect(inputs()).toHaveLength(3);
  await player.resume();
  clips[0].onended!();
  await vi.waitFor(() => expect(clips).toHaveLength(2));
  expect(speech().mock.calls[3][0]).toEqual({
    text: "第二句。",
    revision: "v3",
  });
  player.stop();
});

it.each(["current", "prefetch"])(
  "keeps an in-flight %s synthesis without playing it until a same-version save finishes",
  async (stage) => {
    const { promise, resolve: finish } = deferred<Blob>();
    if (stage === "prefetch") speech().mockResolvedValueOnce(audio);
    speech().mockReturnValueOnce(promise);
    const player = queue();
    const first = player.play();
    const index = stage === "current" ? 0 : 1;
    await vi.waitFor(() => expect(inputs()).toHaveLength(index + 1));
    player.beginSettingsChange({ keepAudio: true });
    if (index) clips[0].onended!();
    expect(speech().mock.calls[index][1].aborted).toBe(false);
    finish(audio);
    await first;
    expect(clips).toHaveLength(index);
    player.applyRevision("v1");
    await vi.waitFor(() => expect(clips).toHaveLength(index + 1));
    expect(inputs()).toEqual(
      ["第一句。", "第二句。", "第三句。"].slice(0, index + 2),
    );
    player.stop();
  },
);

it("holds a late PDF page before synthesis and discards it on conflict", async () => {
  const { promise: page, resolve: finish } = deferred<void>();
  const getSpeechPage = vi.fn(async (number: number) => {
    if (number === 2) await page;
    return [{ blockId: String(number), text: `第${number}页。` }];
  });
  const mark = vi.fn();
  const player = pdfQueue(
    2,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await player.play();
  await vi.waitFor(() =>
    expect(getSpeechPage).toHaveBeenCalledWith(2, true, "translation"),
  );
  player.beginSettingsChange({ keepAudio: true });
  clips[0].onended!();
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(inputs()).toEqual(["第1页。"]);
  expect(mark).toHaveBeenCalledTimes(1);
  player.stop();
  expect(mark).toHaveBeenLastCalledWith();
  expect(clips).toHaveLength(1);
});

it("holds a loading sentence through a save even when the old request rejects late", async () => {
  const { promise, reject } = deferred<Blob>();
  speech().mockReturnValueOnce(promise);
  const player = queue();
  const first = player.play();
  await vi.waitFor(() => expect(speech()).toHaveBeenCalledOnce());
  player.beginSettingsChange();
  expect(speech().mock.calls[0][1].aborted).toBe(true);
  reject(new RequestError("409"));
  await first;
  expect(status.mock.lastCall?.[0]?.status).toBe("loading");
  expect(clips).toHaveLength(0);
  expect(speech()).toHaveBeenCalledOnce();
  player.applyRevision("v2");
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  expect(speech().mock.calls.map(([input]) => input)).toEqual([
    { text: "第一句。", revision: "v1" },
    { text: "第一句。", revision: "v2" },
    { text: "第二句。", revision: "v2" },
  ]);
  player.stop();
});

it("does not play a late response after stop even if the provider ignored abort", async () => {
  const player = queue();
  const { promise, resolve: finish } = deferred<Blob>();
  speech().mockReturnValueOnce(promise);
  const playing = player.play();
  await vi.waitFor(() => expect(speech()).toHaveBeenCalledOnce());
  player.stop();
  expect(speech().mock.calls[0][1].aborted).toBe(true);
  finish(audio);
  await playing;
  expect(clips).toHaveLength(0);
  expect(status).toHaveBeenLastCalledWith();
});

it("keeps prefetch failure silent until needed, retries that sentence only on demand", async () => {
  const player = queue();
  speech()
    .mockResolvedValueOnce(audio)
    .mockRejectedValueOnce(new RequestError("quota"));
  await player.play();
  expect(status).toHaveBeenLastCalledWith(
    expect.objectContaining({ status: "playing" }),
  );
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "error", error: "quota" }),
    ),
  );
  expect(inputs()).toHaveLength(2);
  await player.play();
  await vi.waitFor(() =>
    expect(inputs()).toEqual(["第一句。", "第二句。", "第二句。", "第三句。"]),
  );
  player.stop();
});

it("starts at the requested page, skips blank pages, follows parsed blocks and clears focus at the end", async () => {
  const getSpeechPage = vi.fn(async (page: number) =>
    page === 3 ? [] : [{ blockId: String(page), text: `第${page}页。` }],
  );
  const focusPassages = vi.fn(async () => {});
  const player = pdfQueue(
    4,
    getSpeechPage,
    { page: 2, side: "source" },
    { focusPassages },
  );
  await player.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["第2页。", "第4页。"]));
  expect(focusPassages).toHaveBeenCalledTimes(1);
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(focusPassages).toHaveBeenLastCalledWith(
      [expect.objectContaining({ blockId: "4" })],
      true,
    ),
  );
  clips[1].onended!();
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith());
  expect(focusPassages).toHaveBeenLastCalledWith([]);
  expect(getSpeechPage.mock.calls.map(([page]) => page)).toEqual([2, 3, 4]);
});

it.each(["translation", "source"] as const)(
  "reads forward on the %s side from the clicked block, following audio rather than prefetch",
  async (side) => {
    const start = { side, page: 2, blockId: "middle" };
    const setSpeechParagraph = vi.fn();
    const focusPassages = vi.fn(async () => {});
    const getSpeechPage = vi.fn(
      async (page: number, _skip?: boolean, requested?: string) => {
        if (requested !== side) throw new Error("wrong side");
        if (page === 2)
          return [
            { blockId: "before", text: "不能回到段前。" },
            { blockId: "middle", text: "第一句。第二句。" },
            { blockId: "formula", text: "$$x^2$$" },
            { blockId: "after", text: "下一段。" },
          ];
        return page === 4 ? [{ blockId: "last", text: "最后一页。" }] : [];
      },
    );
    const player = pdfQueue(4, getSpeechPage, start, {
      setSpeechParagraph,
      focusPassages,
    });
    await player.play();
    expect(setSpeechParagraph).toHaveBeenCalledExactlyOnceWith(start);
    clips[0].onended!();
    await vi.waitFor(() =>
      expect(inputs()).toEqual(["第一句。", "第二句。", "下一段。"]),
    );
    expect(setSpeechParagraph).toHaveBeenCalledTimes(1);
    clips[1].onended!();
    await vi.waitFor(() =>
      expect(setSpeechParagraph).toHaveBeenLastCalledWith({
        ...start,
        blockId: "after",
      }),
    );
    player.pause();
    expect(setSpeechParagraph).toHaveBeenCalledTimes(2);
    await player.resume();
    clips[2].onended!();
    await vi.waitFor(() =>
      expect(setSpeechParagraph).toHaveBeenLastCalledWith({
        side,
        blockId: "last",
        page: 4,
      }),
    );
    const visitedPages = getSpeechPage.mock.calls.map(([page]) => page);
    if (side === "source") expect(visitedPages).toEqual([2, 3, 4]);
    else expect([...new Set(visitedPages)]).toEqual([2, 3, 4]);
    if (side === "translation") expect(focusPassages).not.toHaveBeenCalled();
    else expect(focusPassages).toHaveBeenCalledTimes(4);
    clips[3].onended!();
    await vi.waitFor(() =>
      expect(setSpeechParagraph).toHaveBeenLastCalledWith(),
    );
    expect(status).toHaveBeenLastCalledWith();
  },
);

it("does not send other paragraphs if the clicked block disappears during a reparse", async () => {
  const player = pdfQueue(
    2,
    async () => [{ blockId: "changed", text: "private" }],
    { side: "translation", page: 1, blockId: "gone" },
  );
  await player.play();
  expect(speech()).not.toHaveBeenCalled();
  expect(status.mock.lastCall?.[0]?.error).not.toContain("OCR");
});

it("skips empty translation pages without reading the source or suggesting OCR", async () => {
  const getSpeechPage = vi.fn(async () => []);
  const player = pdfQueue(3, getSpeechPage, { page: 2, side: "translation" });
  await player.play();
  expect(getSpeechPage.mock.calls).toEqual([
    [2, true, "translation"],
    [3, true, "translation"],
  ]);
  expect(speech()).not.toHaveBeenCalled();
  expect(status.mock.lastCall?.[0]?.error).toContain("译文");
});

it("rechecks an empty PDF start on retry but keeps the sentence on a synthesis error", async () => {
  const start = { page: 2, side: "translation" as const, blockId: "chosen" };
  const setSpeechParagraph = vi.fn();
  const getSpeechPage = vi
    .fn(async (page: number) =>
      page === 2
        ? [
            { blockId: "before", text: "不要重读。" },
            { blockId: "chosen", text: "保留 $x$。" },
          ]
        : [{ blockId: "last", text: "下一页。" }],
    )
    .mockResolvedValueOnce([]);
  const player = pdfQueue(3, getSpeechPage, start, {
    setSpeechParagraph,
    skipMath: false,
  });
  await player.play();
  expect(inputs()).toEqual([]);
  expect(status.mock.lastCall?.[0]?.error).toContain("译文");
  speech().mockRejectedValueOnce(new RequestError("quota"));
  await player.play();
  expect(status.mock.lastCall?.[0]?.error).toBe("quota");
  expect(setSpeechParagraph).not.toHaveBeenCalled();
  await player.play();
  await vi.waitFor(() =>
    expect(inputs()).toEqual(["保留 $x$。", "保留 $x$。", "下一页。"]),
  );
  expect(
    (getSpeechPage.mock.calls as unknown[][]).every(
      ([page, skip, side]) =>
        (page === 2 || page === 3) && skip === false && side === "translation",
    ),
  ).toBe(true);
  expect([...new Set(getSpeechPage.mock.calls.map(([page]) => page))]).toEqual([
    2, 3,
  ]);
  expect(setSpeechParagraph).toHaveBeenCalledExactlyOnceWith(start);
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(setSpeechParagraph).toHaveBeenLastCalledWith({
      page: 3,
      side: "translation",
      blockId: "last",
    }),
  );
  player.stop();
  expect(setSpeechParagraph).toHaveBeenLastCalledWith();
});

it("never submits empty text to a paid provider", async () => {
  const player = new SpeechPlayer({ text: "\n  …" }, "v1", 1, status);
  await player.play();
  expect(speech()).not.toHaveBeenCalled();
  expect(status.mock.lastCall?.[0]?.error).not.toContain("OCR");
  expect(status).toHaveBeenLastCalledWith(
    expect.objectContaining({ status: "error" }),
  );
});

it("uses latest completed translations before entering subsequent or prefetched blocks without falling back to source", async () => {
  const pages: Record<number, { blockId: string; text: string }[]> = {
    1: [
      { blockId: "a", text: "甲。" },
      { blockId: "b", text: "乙。" },
      { blockId: "c", text: "丙。" },
    ],
  };
  const mark = vi.fn();
  const getSpeechPage = vi.fn(async (page: number) => [...(pages[page] ?? [])]);
  const player = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await player.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "乙。"]));
  // Retranslate block c before it is prefetched.
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "新丙。" },
  ];
  clips[0].onended!();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "乙。", "新丙。"]));
  clips[1].onended!();
  await vi.waitFor(() =>
    expect(mark).toHaveBeenLastCalledWith({
      page: 1,
      side: "translation",
      blockId: "c",
    }),
  );
  expect(inputs()).not.toContain("丙。");
  player.stop();

  // Retranslate an already-prefetched block b before a ends, and drop a pending block without source fallback.
  speech().mockClear();
  mark.mockClear();
  clips = mockClips();
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  const second = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await second.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "乙。"]));
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "新乙。" },
    { blockId: "c", text: "丙。" },
  ];
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(inputs()).toEqual(["甲。", "乙。", "新乙。", "丙。"]),
  );
  expect(status.mock.lastCall?.[0]?.part?.text).toBe("新乙。");
  // Drop c while b is playing (e.g. re-translation pending): never fall back to source, stop cleanly at page end.
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "新乙。" },
  ];
  clips[1].onended!();
  await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith());
  second.stop();
});

it("retries a failed PDF page load from the failed page while synthesis errors only retry the sentence", async () => {
  const failedOnce = new Set<number>();
  const getSpeechPage = vi.fn(async (page: number) => {
    if (!failedOnce.has(page)) {
      failedOnce.add(page);
      throw new Error(`page ${page} failed`);
    }
    return [{ text: `第${page}页。` }];
  });
  const player = pdfQueue(2, getSpeechPage, { page: 1, side: "source" });
  await player.play();
  expect(status.mock.lastCall?.[0]).toMatchObject({
    status: "error",
    index: 0,
  });
  expect(getSpeechPage).toHaveBeenCalledTimes(1);
  expect(inputs()).toEqual([]);

  // Manual retry rebuilds iterator at page 1 and succeeds; prefetch of page 2 fails once.
  await player.play();
  await vi.waitFor(() =>
    expect(getSpeechPage.mock.calls.map(([p]) => p)).toEqual([1, 1, 2]),
  );
  expect(inputs()).toEqual(["第1页。"]);
  // Prefetch failure on page 2 surfaces on end of page 1 without auto-retrying.
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "error",
      index: 1,
    }),
  );
  expect(getSpeechPage.mock.calls.map(([p]) => p)).toEqual([1, 1, 2]);

  // Manual retry rebuilds from page 2 (not page 1) and plays page 2.
  await player.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["第1页。", "第2页。"]));
  expect(getSpeechPage.mock.calls.map(([p]) => p)).toEqual([1, 1, 2, 2]);
  // Page 1 remains cached for previous-sentence navigation.
  player.move(-1);
  await vi.waitFor(() => expect(clips).toHaveLength(3));
  expect(getSpeechPage.mock.calls.map(([p]) => p)).toEqual([1, 1, 2, 2]);
  player.stop();
});

it("re-verifies translation after slow synthesis, on retry, on double-previous, on resume after voice change, and on newly completed middle blocks", async () => {
  // 1) Slow synthesis invalidated when block becomes pending or re-translated during loading.
  const slow = deferred<Blob>();
  speech()
    .mockResolvedValueOnce(audio)
    .mockReturnValueOnce(slow.promise);
  let pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  const mark = vi.fn();
  const getSpeechPage = vi.fn(async () => [...pageBlocks]);
  const slowPlayer = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await slowPlayer.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "乙。"]));
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.status).toBe("loading"),
  );
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "c", text: "丙。" },
  ];
  slow.resolve(audio);
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "乙。", "丙。"]));
  expect(mark.mock.calls.map(([anchor]) => anchor?.blockId)).toEqual(["a", "c"]);
  expect(status.mock.lastCall?.[0]?.part?.text).toBe("丙。");
  slowPlayer.stop();

  // 2) Retry after synthesis error picks up re-translated text.
  speech().mockReset();
  speech()
    .mockRejectedValueOnce(new RequestError("quota"))
    .mockResolvedValue(audio);
  clips = mockClips();
  pageBlocks = [{ blockId: "b", text: "旧乙。" }];
  const retryPlayer = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
    blockId: "b",
  });
  await retryPlayer.play();
  expect(status.mock.lastCall?.[0]).toMatchObject({
    status: "error",
    error: "quota",
  });
  pageBlocks = [{ blockId: "b", text: "新乙。" }];
  await retryPlayer.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["旧乙。", "新乙。"]));
  expect(status.mock.lastCall?.[0]?.part?.text).toBe("新乙。");
  retryPlayer.stop();

  // 3) Double move(-1) after multi-sentence block re-translation replaces the whole block and preserves sentence index.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  pageBlocks = [
    { blockId: "a", text: "旧甲一。旧甲二。" },
    { blockId: "b", text: "乙。" },
  ];
  const backPlayer = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
  });
  await backPlayer.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() => expect(clips).toHaveLength(2));
  clips[1].onended!();
  await vi.waitFor(() => expect(clips).toHaveLength(3));
  expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。");
  pageBlocks = [
    { blockId: "a", text: "新甲一。新甲二。" },
    { blockId: "b", text: "乙。" },
  ];
  backPlayer.move(-1);
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("新甲二。"),
  );
  backPlayer.move(-1);
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("新甲一。"),
  );
  backPlayer.stop();

  // 4) Pause + voice change + re-translate b -> resume prefetches new b directly with v2, never stale b/v2.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "旧乙。" },
  ];
  const resumePlayer = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
  });
  await resumePlayer.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "旧乙。"]));
  resumePlayer.pause();
  resumePlayer.applyRevision("v2");
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "新乙。" },
  ];
  await resumePlayer.resume();
  await vi.waitFor(() =>
    expect(speech().mock.calls.at(-1)?.[0]).toEqual({
      text: "新乙。",
      revision: "v2",
    }),
  );
  expect(
    speech().mock.calls.some(
      ([input]) => input.text === "旧乙。" && input.revision === "v2",
    ),
  ).toBe(false);
  resumePlayer.stop();

  // 5) Newly completed middle block b inserted between a and prefetched c before a ends.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "c", text: "丙。" },
  ];
  const insertPlayer = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
  });
  await insertPlayer.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "丙。"]));
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  insertPlayer.stop();
});

it("moves backward cleanly on a 3-block translation page without jumping forward", async () => {
  const mark = vi.fn();
  const getSpeechPage = vi.fn(async () => [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ]);
  const player = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await player.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "playing",
      index: 1,
      part: expect.objectContaining({ text: "乙。" }),
    }),
  );
  player.move(-1);
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "playing",
      index: 0,
      part: expect.objectContaining({ text: "甲。" }),
    }),
  );
  expect(mark.mock.calls.map(([anchor]) => anchor?.blockId)).toEqual([
    "a",
    "b",
    "a",
  ]);
  expect(clips).toHaveLength(3);
  player.stop();
});

it("picks up a newly completed trailing block before advancing to page 2 or ending a 1-page PDF", async () => {
  // Multi-page: page 1 initially [a], page 2 [c] prefetched; b finishes on page 1 before a ends.
  const pages: Record<number, { blockId: string; text: string }[]> = {
    1: [{ blockId: "a", text: "甲。" }],
    2: [{ blockId: "c", text: "丙。" }],
  };
  const getSpeechPage = vi.fn(async (page: number) => [...(pages[page] ?? [])]);
  const twoPage = pdfQueue(2, getSpeechPage, { page: 1, side: "translation" });
  await twoPage.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "丙。"]));
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
  ];
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  clips[1].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("丙。"),
  );
  twoPage.stop();

  // Single-page: page 1 initially [a], end-of-stream prefetched; b finishes before a ends.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  pages[1] = [{ blockId: "a", text: "甲。" }];
  const onePage = pdfQueue(1, getSpeechPage, { page: 1, side: "translation" });
  await onePage.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
  ];
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  onePage.stop();
});

it("keeps sentence offsets aligned across resumed re-translation, shrinking blocks, and growing blocks", async () => {
  let pageBlocks = [
    { blockId: "a", text: "甲一。甲二。甲三。" },
    { blockId: "b", text: "乙。" },
  ];
  const getSpeechPage = vi.fn(async () => [...pageBlocks]);

  // 1) Resumed at sentence=1, pause + voice change + equal-length re-translation -> re-synthesizes 新甲二 (keeping sentence=1 offset, never 新甲一 or stale 甲二) and prefetches 新甲三.
  const resumed = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
    blockId: "a",
    sentence: 1,
  });
  await resumed.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲二。", "甲三。"]));
  resumed.pause();
  resumed.applyRevision("v2");
  pageBlocks = [
    { blockId: "a", text: "新甲一。新甲二。新甲三。" },
    { blockId: "b", text: "乙。" },
  ];
  const oldClipPlayCount = clips[0].play.mock.calls.length;
  await resumed.resume();
  await vi.waitFor(() =>
    expect(speech().mock.calls.slice(2).map(([input]) => input)).toEqual([
      { text: "新甲二。", revision: "v2" },
      { text: "新甲三。", revision: "v2" },
    ]),
  );
  expect(clips[0].play).toHaveBeenCalledTimes(oldClipPlayCount);
  expect(status.mock.lastCall?.[0]?.part?.text).toBe("新甲二。");
  clips[1].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("新甲三。"),
  );
  resumed.stop();

  // 2) Shrinking block: 3 sentences -> 2 sentences while playing sentence 1 -> advances to 乙 instead of repeating 新甲二.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  pageBlocks = [
    { blockId: "a", text: "甲一。甲二。甲三。" },
    { blockId: "b", text: "乙。" },
  ];
  const shrinking = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
  });
  await shrinking.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("甲二。"),
  );
  pageBlocks = [
    { blockId: "a", text: "新甲一。新甲二。" },
    { blockId: "b", text: "乙。" },
  ];
  clips[1].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  shrinking.stop();

  // 3) Growing block: 2 sentences -> 3 sentences while playing sentence 1 (乙 prefetched) -> plays 新甲三 then 乙.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  pageBlocks = [
    { blockId: "a", text: "甲一。甲二。" },
    { blockId: "b", text: "乙。" },
  ];
  const growing = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
  });
  await growing.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲一。", "甲二。", "乙。"]));
  pageBlocks = [
    { blockId: "a", text: "新甲一。新甲二。新甲三。" },
    { blockId: "b", text: "乙。" },
  ];
  clips[1].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("新甲三。"),
  );
  clips[2].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  growing.stop();
});

it("preserves forward intent across settings wait and loading pause, scans skipped/next pages for newly completed blocks, and skips pending blocks when moving backward", async () => {
  // 1) Forward intent preserved while waiting on settings save (both newly inserted block and shrinking block).
  let pages: Record<number, { blockId: string; text: string }[]> = {
    1: [
      { blockId: "a", text: "甲。" },
      { blockId: "c", text: "丙。" },
    ],
  };
  const getSpeechPage = vi.fn(async (page: number) => [...(pages[page] ?? [])]);
  const heldSave = pdfQueue(1, getSpeechPage, { page: 1, side: "translation" });
  await heldSave.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "丙。"]));
  heldSave.beginSettingsChange();
  clips[0].onended!();
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  heldSave.applyRevision("v2");
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  expect(speech().mock.calls.at(-2)?.[0]).toEqual({
    text: "乙。",
    revision: "v2",
  });
  heldSave.stop();

  // 2) Forward intent preserved when paused during loading synthesis and resumed after middle block completes.
  const slowC = deferred<Blob>();
  speech().mockReset();
  speech()
    .mockResolvedValueOnce(audio)
    .mockReturnValueOnce(slowC.promise)
    .mockResolvedValue(audio);
  clips = mockClips();
  pages = {
    1: [
      { blockId: "a", text: "甲。" },
      { blockId: "c", text: "丙。" },
    ],
  };
  const pausedLoad = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
  });
  await pausedLoad.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "丙。"]));
  clips[0].onended!();
  pausedLoad.pause();
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  await pausedLoad.resume();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  pausedLoad.stop();

  // 3) Cross-page prefix and skipped-page insertions are picked up in page order before prefetched later blocks.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  pages = {
    1: [{ blockId: "a", text: "甲。" }],
    2: [],
    3: [{ blockId: "c", text: "丙。" }],
  };
  const crossPage = pdfQueue(3, getSpeechPage, {
    page: 1,
    side: "translation",
  });
  await crossPage.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "丙。"]));
  pages[2] = [{ blockId: "b", text: "乙。" }];
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  // Also insert prefix block before c on page 3 before b ends.
  pages[3] = [
    { blockId: "b2", text: "乙二。" },
    { blockId: "c", text: "丙。" },
  ];
  clips[1].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙二。"),
  );
  crossPage.stop();

  // 4) Backward navigation skips a pending previous block to the nearest earlier readable block, or keeps current if none.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  const mark = vi.fn();
  pages = {
    1: [
      { blockId: "a", text: "甲。" },
      { blockId: "b", text: "乙。" },
      { blockId: "c", text: "丙。" },
      { blockId: "d", text: "丁。" },
    ],
  };
  const backSkip = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await backSkip.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() => expect(clips).toHaveLength(2));
  clips[1].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("丙。"),
  );
  // Make b pending and go offline, then press Previous: must jump directly to cached a (index 0) with zero new requests.
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "乙。", "丙。", "丁。"]));
  const requestsBeforeBack = speech().mock.calls.length;
  speech().mockRejectedValue(new TypeError("offline"));
  pages[1] = [
    { blockId: "a", text: "甲。" },
    { blockId: "c", text: "丙。" },
    { blockId: "d", text: "丁。" },
  ];
  backSkip.move(-1);
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "playing",
      index: 0,
      part: expect.objectContaining({ text: "甲。" }),
    }),
  );
  expect(speech()).toHaveBeenCalledTimes(requestsBeforeBack);
  expect(mark.mock.calls.map(([anchor]) => anchor?.blockId)).toEqual([
    "a",
    "b",
    "c",
    "a",
  ]);
  speech().mockReset();
  speech().mockResolvedValue(audio);
  // Move forward to c, make a pending too (no readable earlier history), press Previous: keep c playing untouched.
  clips[3].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("丙。"),
  );
  const clipCountBefore = clips.length;
  pages[1] = [
    { blockId: "c", text: "丙。" },
    { blockId: "d", text: "丁。" },
  ];
  backSkip.move(-1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(clips).toHaveLength(clipCountBefore);
  expect(status.mock.lastCall?.[0]).toMatchObject({
    status: "playing",
    index: 1,
    part: expect.objectContaining({ text: "丙。" }),
  });
  backSkip.stop();
});

it("rolls back backward navigation when earlier history becomes unreadable during a slow save or slow synthesis", async () => {
  // 1) Slow same-revision save while previous block becomes unreadable -> rolls back cleanly to 乙 without stalling.
  let pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  const mark = vi.fn();
  const getSpeechPage = vi.fn(async () => [...pageBlocks]);
  const saveBack = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await saveBack.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  pageBlocks = [
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  saveBack.beginSettingsChange({ keepAudio: true });
  saveBack.move(-1);
  expect(status.mock.lastCall?.[0]?.status).toBe("loading");
  const requestsBeforeApply = speech().mock.calls.length;
  saveBack.applyRevision("v1");
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "playing",
      index: 1,
      part: expect.objectContaining({ text: "乙。" }),
    }),
  );
  expect(speech()).toHaveBeenCalledTimes(requestsBeforeApply);
  expect(mark).toHaveBeenLastCalledWith({
    page: 1,
    side: "translation",
    blockId: "b",
  });
  saveBack.stop();

  // 2) Slow synthesis after voice change v2: target 甲 becomes unreadable mid-synthesis -> rolls back to 乙/v2 instead of stopping.
  speech().mockReset();
  const slowA = deferred<Blob>();
  speech()
    .mockResolvedValueOnce(audio)
    .mockResolvedValueOnce(audio)
    .mockResolvedValueOnce(audio)
    .mockResolvedValueOnce(audio) // prefetch 丙/v2
    .mockReturnValueOnce(slowA.promise) // 甲/v2
    .mockResolvedValue(audio);
  clips = mockClips();
  mark.mockClear();
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  const synthBack = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await synthBack.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  synthBack.applyRevision("v2");
  await vi.waitFor(() => expect(speech()).toHaveBeenCalledTimes(4));
  synthBack.move(-1);
  await vi.waitFor(() =>
    expect(speech().mock.calls.at(-1)?.[0]).toEqual({
      text: "甲。",
      revision: "v2",
    }),
  );
  pageBlocks = [
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  slowA.resolve(audio);
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "playing",
      index: 1,
      part: expect.objectContaining({ text: "乙。" }),
    }),
  );
  expect(mark).toHaveBeenLastCalledWith({
    page: 1,
    side: "translation",
    blockId: "b",
  });
  synthBack.stop();

  // 3) Paused at 乙, 甲 invalid, slow same-revision save + Previous -> stays paused at 乙 with 0 active audio.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  mark.mockClear();
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  const pausedBack = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation" },
    { setSpeechParagraph: mark },
  );
  await pausedBack.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  pausedBack.pause();
  expect(status.mock.lastCall?.[0]).toMatchObject({
    status: "paused",
    index: 1,
  });
  pageBlocks = [
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  pausedBack.beginSettingsChange({ keepAudio: true });
  pausedBack.move(-1);
  const pausedClipCount = clips.length;
  pausedBack.applyRevision("v1");
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "paused",
      index: 1,
      part: expect.objectContaining({ text: "乙。" }),
    }),
  );
  expect(clips).toHaveLength(pausedClipCount);
  expect(clips.every((clip) => clip.paused)).toBe(true);
  pausedBack.stop();

  // 4) Five blocks 甲乙丙丁戊: play to 丙, 乙 invalid, v2 + Previous skips 乙, 甲 becomes invalid mid-synthesis -> rolls back to 丙 with intact history so second Previous stays at 丙 (never jumps to 戊 or stops).
  for (const total of [4, 5] as const) {
    speech().mockReset();
    const slowBackA = deferred<Blob>();
    speech()
      .mockResolvedValueOnce(audio) // 甲/v1
      .mockResolvedValueOnce(audio) // 乙/v1
      .mockResolvedValueOnce(audio) // 丙/v1
      .mockResolvedValueOnce(audio) // 丁/v1
      .mockResolvedValueOnce(audio) // 丁/v2 prefetch
      .mockReturnValueOnce(slowBackA.promise) // 甲/v2
      .mockResolvedValue(audio);
    clips = mockClips();
    mark.mockClear();
    const five = [
      { blockId: "a", text: "甲。" },
      { blockId: "b", text: "乙。" },
      { blockId: "c", text: "丙。" },
      { blockId: "d", text: "丁。" },
      ...(total === 5 ? [{ blockId: "e", text: "戊。" }] : []),
    ];
    pageBlocks = [...five];
    const multi = pdfQueue(
      1,
      getSpeechPage,
      { page: 1, side: "translation" },
      { setSpeechParagraph: mark },
    );
    await multi.play();
    await vi.waitFor(() => expect(clips).toHaveLength(1));
    clips[0].onended!();
    await vi.waitFor(() => expect(clips).toHaveLength(2));
    clips[1].onended!();
    await vi.waitFor(() =>
      expect(status.mock.lastCall?.[0]?.part?.text).toBe("丙。"),
    );
    await vi.waitFor(() => expect(speech()).toHaveBeenCalledTimes(4));
    pageBlocks = five.filter((block) => block.blockId !== "b");
    multi.applyRevision("v2");
    await vi.waitFor(() => expect(speech()).toHaveBeenCalledTimes(5));
    multi.move(-1);
    await vi.waitFor(() =>
      expect(speech().mock.calls.at(-1)?.[0]).toEqual({
        text: "甲。",
        revision: "v2",
      }),
    );
    pageBlocks = five.filter(
      (block) => block.blockId !== "a" && block.blockId !== "b",
    );
    slowBackA.resolve(audio);
    await vi.waitFor(() =>
      expect(status.mock.lastCall?.[0]).toMatchObject({
        status: "playing",
        index: 2,
        part: expect.objectContaining({ text: "丙。" }),
      }),
    );
    const clipsAfterRollback = clips.length;
    multi.move(-1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(clips).toHaveLength(clipsAfterRollback);
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "playing",
      index: 2,
      part: expect.objectContaining({ text: "丙。" }),
    });
    expect(inputs()).not.toContain("戊。");
    multi.stop();
  }

  // 5) Duplicate sentence text shared across blocks A and B: invalidating B offline must not evict A's cached audio.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  clips = mockClips();
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "b", text: "乙。甲。" },
    { blockId: "c", text: "丙。" },
    { blockId: "d", text: "丁。" },
  ];
  const dupCache = pdfQueue(1, getSpeechPage, {
    page: 1,
    side: "translation",
  });
  await dupCache.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  clips[0].onended!();
  await vi.waitFor(() => expect(clips).toHaveLength(2));
  clips[1].onended!();
  await vi.waitFor(() => expect(clips).toHaveLength(3));
  clips[2].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("丙。"),
  );
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "乙。", "丙。", "丁。"]));
  const callsBeforeOffline = speech().mock.calls.length;
  speech().mockRejectedValue(new TypeError("offline"));
  pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "c", text: "丙。" },
    { blockId: "d", text: "丁。" },
  ];
  dupCache.move(-1);
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]).toMatchObject({
      status: "playing",
      index: 0,
      part: expect.objectContaining({ text: "甲。" }),
    }),
  );
  expect(speech()).toHaveBeenCalledTimes(callsBeforeOffline);
  dupCache.stop();
});

it("uses stable layout block order to find a newly completed successor even when the just-played block fails re-translation", async () => {
  let pageBlocks = [
    { blockId: "a", text: "甲。" },
    { blockId: "c", text: "丙。" },
  ];
  const mark = vi.fn();
  const getSpeechPage = vi.fn(async () => [...pageBlocks]);
  const getSpeechBlockOrder = vi.fn(() => ["x", "a", "b", "c"]);
  const player = pdfQueue(
    1,
    getSpeechPage,
    { page: 1, side: "translation", blockId: "a" },
    { setSpeechParagraph: mark, getSpeechBlockOrder },
  );
  await player.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["甲。", "丙。"]));
  // Before a ends: earlier block x completes, middle block b completes, and a fails re-translation (disappears).
  // Must advance forward to b (not jump backwards to x, and not skip b to c).
  pageBlocks = [
    { blockId: "x", text: "零。" },
    { blockId: "b", text: "乙。" },
    { blockId: "c", text: "丙。" },
  ];
  clips[0].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  expect(inputs()).not.toContain("零。");
  clips[1].onended!();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("丙。"),
  );
  expect(mark.mock.calls.map(([anchor]) => anchor?.blockId)).toEqual([
    "a",
    "b",
    "c",
  ]);
  player.stop();
});

it("re-verifies the paused translation clip on resume even without change subscriptions", async () => {
  let pageBlocks = [
    { blockId: "a", text: "旧甲。" },
    { blockId: "b", text: "乙。" },
  ];
  const getSpeechPage = vi.fn(async () => [...pageBlocks]);
  const player = pdfQueue(1, getSpeechPage, { page: 1, side: "translation" });
  await player.play();
  await vi.waitFor(() => expect(inputs()).toEqual(["旧甲。", "乙。"]));
  player.pause();

  // Case 1: block a updated while paused -> resume synthesizes and plays 新甲 instead of old clip.
  pageBlocks = [
    { blockId: "a", text: "新甲。" },
    { blockId: "b", text: "乙。" },
  ];
  const oldPlayCount = clips[0].play.mock.calls.length;
  await player.resume();
  await vi.waitFor(() => expect(inputs()).toContain("新甲。"));
  expect(clips[0].play).toHaveBeenCalledTimes(oldPlayCount);
  expect(status.mock.lastCall?.[0]?.part?.text).toBe("新甲。");

  // Case 2: block a enters preview (disappears from completed speech page) while paused -> resume skips to 乙.
  player.pause();
  const secondClipPlays = clips[1].play.mock.calls.length;
  pageBlocks = [{ blockId: "b", text: "乙。" }];
  await player.resume();
  await vi.waitFor(() =>
    expect(status.mock.lastCall?.[0]?.part?.text).toBe("乙。"),
  );
  expect(clips[1].play).toHaveBeenCalledTimes(secondClipPlays);
  player.stop();
});

it("does not auto-retry from error state on translation changes, verifies resume even if paused before first audio.play settles, and ignores AbortError from audio released during slow save", async () => {
  // 1) Error state stays in error when translation updates arrive (no auto-play until explicit retry).
  let pageBlocks = [{ blockId: "a", text: "旧甲。" }];
  const listeners = new Set<() => void>();
  const reader = {
    getPageCount: () => 1,
    getSpeechPage: vi.fn(async () => [...pageBlocks]),
    onSpeechTranslationChange: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getLocation: () => ({ type: "pdf" as const, page: 1 }),
    goTo: async () => {},
  } as unknown as ReaderAdapter;
  const errPlayer = new SpeechPlayer(
    { reader, start: { page: 1, side: "translation" }, highlight: false },
    "v1",
    1,
    status,
  );
  await errPlayer.play();
  expect(status.mock.lastCall?.[0]?.status).toBe("playing");
  clips[0].onerror?.();
  expect(status.mock.lastCall?.[0]?.status).toBe("error");
  const synthCountAfterErr = speech().mock.calls.length;
  pageBlocks = [{ blockId: "a", text: "新甲。" }];
  for (const fn of listeners) fn();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(status.mock.lastCall?.[0]?.status).toBe("error");
  expect(speech()).toHaveBeenCalledTimes(synthCountAfterErr);
  // Explicit retry picks up 新甲.
  await errPlayer.play();
  await vi.waitFor(() => expect(inputs()).toContain("新甲。"));
  expect(status.mock.lastCall?.[0]?.status).toBe("playing");
  errPlayer.stop();

  // 2) Paused before the initial audio.play() settles (started === false): resume still verifies updated translation.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  const firstPlay = deferred<void>();
  clips = mockClips(firstPlay.promise);
  pageBlocks = [{ blockId: "a", text: "旧甲。" }];
  const unstarted = pdfQueue(1, vi.fn(async () => [...pageBlocks]), {
    page: 1,
    side: "translation",
  });
  const playing = unstarted.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  unstarted.pause();
  firstPlay.resolve();
  await playing;
  pageBlocks = [{ blockId: "a", text: "新甲。" }];
  const oldPlays = clips[0].play.mock.calls.length;
  await unstarted.resume();
  await vi.waitFor(() => expect(inputs()).toContain("新甲。"));
  expect(clips[0].play).toHaveBeenCalledTimes(oldPlays);
  unstarted.stop();

  // 3) Slow save invalidation releases old audio: a late AbortError from that released play() must not fail the player.
  speech().mockReset();
  speech().mockResolvedValue(audio);
  const slowPlay = deferred<void>();
  clips = mockClips(slowPlay.promise);
  pageBlocks = [{ blockId: "a", text: "旧甲。" }];
  const saveListeners = new Set<() => void>();
  const saveReader = {
    getPageCount: () => 1,
    getSpeechPage: vi.fn(async () => [...pageBlocks]),
    onSpeechTranslationChange: (fn: () => void) => {
      saveListeners.add(fn);
      return () => saveListeners.delete(fn);
    },
    getLocation: () => ({ type: "pdf" as const, page: 1 }),
    goTo: async () => {},
  } as unknown as ReaderAdapter;
  const savePlayer = new SpeechPlayer(
    { reader: saveReader, start: { page: 1, side: "translation" }, highlight: false },
    "v1",
    1,
    status,
  );
  const startPromise = savePlayer.play();
  await vi.waitFor(() => expect(clips).toHaveLength(1));
  savePlayer.beginSettingsChange();
  pageBlocks = [{ blockId: "a", text: "新甲。" }];
  for (const fn of saveListeners) fn();
  await vi.waitFor(() => expect(clips[0].onended).toBeNull());
  slowPlay.reject(new DOMException("aborted", "AbortError"));
  await startPromise;
  expect(status.mock.lastCall?.[0]?.status).toBe("loading");
  savePlayer.applyRevision("v2");
  await vi.waitFor(() => expect(status.mock.lastCall?.[0]?.part?.text).toBe("新甲。"));
  savePlayer.stop();
});

it.each(["playing", "paused"] as const)(
  "cancels an in-flight backward translation precheck on deactivation from %s state",
  async (initialState) => {
    let gate: ReturnType<typeof deferred<void>> | undefined;
    const getSpeechPage = vi.fn(async () => {
      if (gate) await gate.promise;
      return [
        { blockId: "a", text: "甲。" },
        { blockId: "b", text: "乙。" },
      ];
    });
    const player = pdfQueue(1, getSpeechPage, {
      page: 1,
      side: "translation",
    });
    await player.play();
    await vi.waitFor(() => expect(clips).toHaveLength(1));
    clips[0].onended!();
    await vi.waitFor(() => expect(clips).toHaveLength(2));
    if (initialState === "paused") player.pause();
    const synthCount = speech().mock.calls.length;
    gate = deferred<void>();
    player.move(-1);
    player.pauseIfActive();
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(clips).toHaveLength(2);
    expect(clips.every((clip) => clip.paused)).toBe(true);
    expect(speech()).toHaveBeenCalledTimes(synthCount);
    expect(status.mock.lastCall?.[0]?.status).toBe("paused");
    player.stop();
  },
);
