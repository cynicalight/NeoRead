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
    skipMath = true,
  }: Pick<ReaderAdapter, "setSpeechParagraph" | "focusPassages"> & {
    skipMath?: boolean;
  } = {},
) {
  const reader = {
    getPageCount: () => pages,
    getSpeechPage,
    setSpeechParagraph,
    focusPassages,
  } as ReaderAdapter;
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
  await vi.waitFor(() => expect(getSpeechPage).toHaveBeenCalledTimes(2));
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
    expect(getSpeechPage.mock.calls.map(([page]) => page)).toEqual([2, 3, 4]);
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
  expect(getSpeechPage.mock.calls).toEqual([
    [2, false, "translation"],
    [2, false, "translation"],
    [3, false, "translation"],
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
