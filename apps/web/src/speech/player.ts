import { api, reportDiagnostic, RequestError } from "@neoread/api";
import type { ReaderAdapter, SpeechAnchor } from "@neoread/core";
import { t } from "../i18n";
import {
  pdfSpeech,
  speechParts,
  type SpeechPart,
  type SpeechStart,
} from "./text";

export interface Playback {
  status: "loading" | "playing" | "paused" | "error";
  part?: SpeechPart;
  index: number;
  error?: string;
  conflict?: boolean;
}

type Source =
  | { text: string }
  | {
      reader: ReaderAdapter;
      highlight: boolean;
      start: SpeechStart;
    };

export class SpeechPlayer {
  private lifetime = new AbortController();
  private parts: Promise<SpeechPart | undefined>[] = [];
  private resolvedParts: (SpeechPart | undefined)[] = [];
  private iterator: Iterator<SpeechPart> | AsyncIterator<SpeechPart>;
  private index = 0;
  private generation = 0;
  private deactivateGeneration = 0;
  private playAttempt = 0;
  private advanceOnResume = false;
  private audio?: HTMLAudioElement;
  private paused = false;
  private errored = false;
  private started = false;
  private clip?: SpeechPart;
  private highlighted = false;
  private activeParagraph?: SpeechAnchor;
  private currentBlock?: {
    page: number;
    blockId: string;
    sentence: number;
    blockText?: string;
  };
  private pendingTransition?: {
    mode: "forward" | "backward" | "retry";
    fromBlock?: {
      page: number;
      blockId: string;
      sentence: number;
      blockText?: string;
    };
    rollback?: {
      index: number;
      part?: SpeechPart;
      block?: {
        page: number;
        blockId: string;
        sentence: number;
        blockText?: string;
      };
      wasPaused: boolean;
      parts: Promise<SpeechPart | undefined>[];
      resolvedParts: (SpeechPart | undefined)[];
      iterator: Iterator<SpeechPart> | AsyncIterator<SpeechPart>;
    };
  };
  private iteratorError?: SpeechStart;
  private failedPart?: { index: number; start: SpeechStart; surfaced: boolean };
  private cache = new Map<string, Blob>();
  private settingsChange?: { waitingToPlay: boolean };
  private unsubscribeTranslation?: () => void;
  private liveCheck = 0;
  private pending?: {
    index: number;
    sent: boolean;
    controller: AbortController;
    audio: Promise<Blob | undefined>;
  };

  constructor(
    private readonly source: Source,
    private revision: string,
    private rate: number,
    private readonly notify: (state?: Playback) => void,
    private readonly skipMath = true,
  ) {
    this.iterator = this.createIterator();
    if ("reader" in source && source.start.side === "translation") {
      this.unsubscribeTranslation = source.reader.onSpeechTranslationChange?.(
        () => void this.revalidateCurrentTranslation(),
      );
    }
  }

  private async isTranslationClipValid(clip: SpeechPart) {
    if (
      !("reader" in this.source) ||
      this.source.start.side !== "translation" ||
      !this.source.reader.getSpeechPage ||
      !clip.page ||
      !clip.anchor?.blockId
    )
      return true;
    const latest = await this.source.reader.getSpeechPage(
      clip.page,
      this.skipMath,
      "translation",
    );
    const updated = latest.find(
      (block) => block.blockId === clip.anchor!.blockId,
    );
    return !!updated && updated.text === clip.blockText;
  }

  private async revalidateCurrentTranslation() {
    if (this.lifetime.signal.aborted || this.errored) return;
    const clip = this.clip;
    if (!clip?.page || !clip.anchor?.blockId) return;
    const generation = this.generation;
    const check = ++this.liveCheck;
    let valid: boolean;
    try {
      valid = await this.isTranslationClipValid(clip);
    } catch {
      return;
    }
    if (
      valid ||
      this.errored ||
      this.lifetime.signal.aborted ||
      this.generation !== generation ||
      this.liveCheck !== check ||
      this.clip !== clip
    )
      return;
    if (this.paused) {
      this.release();
      this.clearFocus();
      this.clip = undefined;
      this.notify({ status: "paused", index: this.index });
      return;
    }
    if (this.settingsChange) {
      this.release();
      this.clearFocus();
      this.clip = undefined;
      this.settingsChange.waitingToPlay = true;
      this.notify({ status: "loading", index: this.index });
      return;
    }
    this.clearFocus();
    void this.play(this.index, "retry");
  }

  private createIterator(start?: SpeechStart) {
    const { source, skipMath } = this;
    this.iteratorError = undefined;
    return "text" in source
      ? speechParts(source.text, undefined, undefined, skipMath)
      : pdfSpeech(
          source.reader,
          start ?? source.start,
          this.lifetime.signal,
          skipMath,
          (retry) => {
            this.iteratorError = retry;
          },
        );
  }

  private part(index: number) {
    return (this.parts[index] ??= Promise.resolve(this.iterator.next()).then(
      (result) => {
        const value = result.done ? undefined : result.value;
        this.resolvedParts[index] = value;
        return value;
      },
      (cause) => {
        if (this.iteratorError && !this.lifetime.signal.aborted) {
          this.failedPart = {
            index,
            start: this.iteratorError,
            surfaced: false,
          };
          this.iteratorError = undefined;
        }
        throw cause;
      },
    ));
  }

  private replaceBlockParts(
    blockStart: number,
    page: number,
    blockId: string,
    updatedText: string,
    latest: { blockId?: string; text: string }[],
    updatedIndex: number,
  ) {
    const baseSentence = this.resolvedParts[blockStart]?.sentence ?? 0;
    const anchor: SpeechAnchor = { side: "translation", page, blockId };
    const followingBlockIds = latest
      .slice(updatedIndex + 1)
      .map((block) => block.blockId)
      .filter((id): id is string => !!id);
    const allFresh = [
      ...speechParts(updatedText, page, blockId, this.skipMath),
    ].map((part, sentence) => ({
      ...part,
      anchor,
      sentence,
      blockText: updatedText,
      followingBlockIds,
    }));
    const slicedFresh = allFresh.slice(baseSentence);
    const nextAfterUpdated = latest[updatedIndex + 1]?.blockId;
    const continueStart: SpeechStart = nextAfterUpdated
      ? { page, side: "translation", blockId: nextAfterUpdated }
      : { page: page + 1, side: "translation" };
    return { baseSentence, allFresh, slicedFresh, continueStart };
  }

  private findBlockStart(fromIndex: number, page: number, blockId: string) {
    let blockStart = fromIndex;
    while (blockStart > 0) {
      const prev = this.resolvedParts[blockStart - 1];
      if (prev?.page === page && prev.anchor?.blockId === blockId) {
        blockStart--;
      } else {
        break;
      }
    }
    return blockStart;
  }

  private async syncTranslationAt(
    index: number,
    options: {
      checkInsertedAfter?: {
        page: number;
        blockId: string;
        sentence: number;
        blockText?: string;
      };
      mode?: "forward" | "backward" | "retry";
      prefetch?: boolean;
    } = {},
  ): Promise<{ changed: boolean; targetIndex: number }> {
    const mode = options.mode ?? "retry";
    if (
      !("reader" in this.source) ||
      this.source.start.side !== "translation" ||
      !this.source.reader.getSpeechPage
    ) {
      return { changed: false, targetIndex: index };
    }
    const getSpeechPage = this.source.reader.getSpeechPage;
    if (index >= this.parts.length || this.parts[index] === undefined) {
      if (mode !== "backward") return { changed: false, targetIndex: index };
      // Never advance the forward iterator to fill a missing slot while moving backward.
      for (
        let prevIdx = Math.min(index - 1, this.resolvedParts.length - 1);
        prevIdx >= 0;
        prevIdx--
      ) {
        if (this.parts[prevIdx] !== undefined) {
          return this.syncTranslationAt(prevIdx, { mode: "backward" });
        }
      }
      return { changed: false, targetIndex: -1 };
    }
    const cached = await this.part(index);
    const after = options.checkInsertedAfter;
    const readTranslationPage = async (
      page: number,
      fallbackBlockId?: string,
    ) => {
      try {
        return await getSpeechPage(page, this.skipMath, "translation");
      } catch (cause) {
        if (!this.lifetime.signal.aborted && !options.prefetch) {
          this.failedPart = {
            index,
            start: {
              page,
              side: "translation",
              ...(fallbackBlockId
                ? { blockId: fallbackBlockId, fallbackToPage: true }
                : {}),
            },
            surfaced: true,
          };
        }
        throw cause;
      }
    };
    let cachedPageLatest: { blockId?: string; text: string }[] | undefined;
    // Forward transitions scan in page order from after.page through cached.page (or last page at EOF)
    // so grown trailing sentences, mid-page/trailing insertions, newly completed skipped pages,
    // and next-page prefix insertions are never missed.
    if (after && mode === "forward") {
      const sameBlock =
        cached?.page === after.page && cached.anchor?.blockId === after.blockId;
      if (!sameBlock) {
        const lastPage = this.source.reader.getPageCount?.() ?? after.page;
        const limitPage = cached?.page ?? lastPage;
        for (let scanPage = after.page; scanPage <= limitPage; scanPage++) {
          const latestPage = await readTranslationPage(
            scanPage,
            scanPage === cached?.page ? cached.anchor?.blockId : undefined,
          );
          if (cached?.page === scanPage) cachedPageLatest = latestPage;
          if (scanPage === after.page) {
            const afterIndex = latestPage.findIndex(
              (block) => block.blockId === after.blockId,
            );
            if (afterIndex >= 0) {
              const afterBlock = latestPage[afterIndex];
              if (
                after.blockText !== undefined &&
                afterBlock.text !== after.blockText
              ) {
                const afterStart = this.findBlockStart(
                  Math.max(0, index - 1),
                  after.page,
                  after.blockId,
                );
                const { baseSentence, allFresh, slicedFresh, continueStart } =
                  this.replaceBlockParts(
                    afterStart,
                    after.page,
                    after.blockId,
                    afterBlock.text,
                    latestPage,
                    afterIndex,
                  );
                const nextSentence = after.sentence + 1;
                if (nextSentence < allFresh.length) {
                  if (!options.prefetch) this.cancelPending();
                  this.parts.length = afterStart;
                  this.resolvedParts.length = afterStart;
                  for (const fresh of slicedFresh) {
                    this.parts.push(Promise.resolve(fresh));
                    this.resolvedParts.push(fresh);
                  }
                  this.iterator = this.createIterator(continueStart);
                  return {
                    changed: true,
                    targetIndex: afterStart + (nextSentence - baseSentence),
                  };
                }
              }
              const expectedNext = latestPage
                .slice(afterIndex + 1)
                .find(
                  (block) =>
                    !!block.blockId &&
                    speechParts(
                      block.text,
                      scanPage,
                      block.blockId,
                      this.skipMath,
                    ).next().done !== true,
                );
              if (expectedNext?.blockId) {
                if (
                  cached?.page === scanPage &&
                  cached.anchor?.blockId === expectedNext.blockId
                ) {
                  break;
                }
                if (!options.prefetch) this.cancelPending();
                this.parts.length = index;
                this.resolvedParts.length = index;
                this.iterator = this.createIterator({
                  page: scanPage,
                  side: "translation",
                  blockId: expectedNext.blockId,
                });
                return { changed: true, targetIndex: index };
              }
            } else {
              const layoutOrder =
                this.source.reader.getSpeechBlockOrder?.(scanPage);
              const afterLayoutIndex = layoutOrder
                ? layoutOrder.indexOf(after.blockId)
                : -1;
              if (afterLayoutIndex >= 0) {
                const afterIds = new Set(
                  layoutOrder!.slice(afterLayoutIndex + 1),
                );
                const expectedNext = latestPage.find(
                  (block) =>
                    !!block.blockId &&
                    afterIds.has(block.blockId) &&
                    speechParts(
                      block.text,
                      scanPage,
                      block.blockId,
                      this.skipMath,
                    ).next().done !== true,
                );
                if (expectedNext?.blockId) {
                  if (
                    cached?.page === scanPage &&
                    cached.anchor?.blockId === expectedNext.blockId
                  ) {
                    break;
                  }
                  if (!options.prefetch) this.cancelPending();
                  this.parts.length = index;
                  this.resolvedParts.length = index;
                  this.iterator = this.createIterator({
                    page: scanPage,
                    side: "translation",
                    blockId: expectedNext.blockId,
                  });
                  return { changed: true, targetIndex: index };
                }
              }
            }
          } else {
            const firstReadable = latestPage.find(
              (block) =>
                !!block.blockId &&
                speechParts(
                  block.text,
                  scanPage,
                  block.blockId,
                  this.skipMath,
                ).next().done !== true,
            );
            if (firstReadable?.blockId) {
              if (
                cached?.page === scanPage &&
                cached.anchor?.blockId === firstReadable.blockId
              ) {
                break;
              }
              if (!options.prefetch) this.cancelPending();
              this.parts.length = index;
              this.resolvedParts.length = index;
              this.iterator = this.createIterator({
                page: scanPage,
                side: "translation",
                blockId: firstReadable.blockId,
              });
              return { changed: true, targetIndex: index };
            }
          }
        }
      }
    }
    if (!cached?.page || !cached.anchor?.blockId) {
      return { changed: false, targetIndex: index };
    }
    const latest =
      cachedPageLatest ??
      (await readTranslationPage(cached.page, cached.anchor.blockId));
    const updatedIndex = latest.findIndex(
      (block) => block.blockId === cached.anchor!.blockId,
    );
    const updated = updatedIndex >= 0 ? latest[updatedIndex] : undefined;
    if (updated && updated.text === cached.blockText) {
      return { changed: false, targetIndex: index };
    }
    const blockStart = this.findBlockStart(
      index,
      cached.page,
      cached.anchor.blockId,
    );
    const nextAfterUpdated = (() => {
      if (updatedIndex >= 0) return latest[updatedIndex + 1]?.blockId;
      const layoutOrder = this.source.reader.getSpeechBlockOrder?.(cached.page);
      const cachedLayoutIndex = layoutOrder
        ? layoutOrder.indexOf(cached.anchor!.blockId)
        : -1;
      if (cachedLayoutIndex >= 0) {
        const afterIds = new Set(layoutOrder!.slice(cachedLayoutIndex + 1));
        return latest.find(
          (block) => !!block.blockId && afterIds.has(block.blockId),
        )?.blockId;
      }
      return cached.followingBlockIds?.find((id) =>
        latest.some((block) => block.blockId === id),
      );
    })();
    const continueStart: SpeechStart = nextAfterUpdated
      ? {
          page: cached.page,
          side: "translation",
          blockId: nextAfterUpdated,
        }
      : { page: cached.page + 1, side: "translation" };
    if (updated) {
      const { baseSentence, allFresh, slicedFresh } = this.replaceBlockParts(
        blockStart,
        cached.page,
        updated.blockId!,
        updated.text,
        latest,
        updatedIndex,
      );
      if (slicedFresh.length > 0) {
        if (!options.prefetch) this.cancelPending();
        const wantedSentence =
          cached.sentence ?? baseSentence + (index - blockStart);
        if (options.prefetch && blockStart + slicedFresh.length <= index) {
          if (blockStart + slicedFresh.length === index) {
            this.parts.length = blockStart;
            this.resolvedParts.length = blockStart;
            for (const fresh of slicedFresh) {
              this.parts.push(Promise.resolve(fresh));
              this.resolvedParts.push(fresh);
            }
          } else {
            this.parts.length = index;
            this.resolvedParts.length = index;
          }
          this.iterator = this.createIterator(continueStart);
          return { changed: true, targetIndex: index };
        }
        this.parts.length = blockStart;
        this.resolvedParts.length = blockStart;
        for (const fresh of slicedFresh) {
          this.parts.push(Promise.resolve(fresh));
          this.resolvedParts.push(fresh);
        }
        this.iterator = this.createIterator(continueStart);
        if (mode === "forward" && wantedSentence >= allFresh.length) {
          return {
            changed: true,
            targetIndex: blockStart + slicedFresh.length,
          };
        }
        const targetOffset = Math.max(
          0,
          Math.min(wantedSentence - baseSentence, slicedFresh.length - 1),
        );
        return {
          changed: true,
          targetIndex: options.prefetch ? index : blockStart + targetOffset,
        };
      }
    }
    if (mode === "backward") {
      // Target block disappeared or became unreadable while moving backward:
      // walk back to the nearest still-readable history entry instead of jumping forward.
      for (let prevIdx = blockStart - 1; prevIdx >= 0; prevIdx--) {
        const candidate = this.resolvedParts[prevIdx];
        if (!candidate?.page || !candidate.anchor?.blockId) continue;
        const candLatest =
          candidate.page === cached.page
            ? latest
            : await readTranslationPage(
                candidate.page,
                candidate.anchor.blockId,
              );
        const candIndex = candLatest.findIndex(
          (block) => block.blockId === candidate.anchor!.blockId,
        );
        if (candIndex < 0) continue;
        const candBlock = candLatest[candIndex];
        const candStart = this.findBlockStart(
          prevIdx,
          candidate.page,
          candidate.anchor.blockId,
        );
        const {
          baseSentence,
          slicedFresh,
          continueStart: candContinue,
        } = this.replaceBlockParts(
          candStart,
          candidate.page,
          candBlock.blockId!,
          candBlock.text,
          candLatest,
          candIndex,
        );
        if (slicedFresh.length === 0) {
          prevIdx = candStart;
          continue;
        }
        this.cancelPending();
        this.parts.length = candStart;
        this.resolvedParts.length = candStart;
        for (const fresh of slicedFresh) {
          this.parts.push(Promise.resolve(fresh));
          this.resolvedParts.push(fresh);
        }
        this.iterator = this.createIterator(candContinue);
        const wanted =
          candidate.sentence ?? baseSentence + (prevIdx - candStart);
        const targetOffset = Math.max(
          0,
          Math.min(wanted - baseSentence, slicedFresh.length - 1),
        );
        return { changed: true, targetIndex: candStart + targetOffset };
      }
      return { changed: false, targetIndex: -1 };
    }
    if (!options.prefetch) this.cancelPending();
    const cut = options.prefetch ? Math.max(blockStart, index) : blockStart;
    this.parts.length = cut;
    this.resolvedParts.length = cut;
    this.iterator = this.createIterator(continueStart);
    return { changed: true, targetIndex: cut };
  }

  private cancelPending() {
    this.pending?.controller.abort();
    this.pending = undefined;
  }

  private prepare(index: number, { verify = false } = {}) {
    if (!verify && this.pending?.index === index) return this.pending.audio;
    if (verify && this.pending?.index === index) return this.pending.audio;
    this.cancelPending();
    const controller = new AbortController();
    const ready = verify
      ? this.syncTranslationAt(index, {
          checkInsertedAfter:
            index === this.index + 1 ? this.currentBlock : undefined,
          mode: "forward",
          prefetch: true,
        }).then((sync) => {
          if (
            this.pending?.controller !== controller ||
            controller.signal.aborted
          )
            return;
          return this.part(sync.targetIndex);
        })
      : this.part(index);
    const audio = ready.then(async (part) => {
      if (
        !part ||
        this.pending?.controller !== controller ||
        controller.signal.aborted
      )
        return;
      const hit = this.cache.get(part.text);
      if (hit) return hit;
      this.pending.sent = true;
      const blob = await api.synthesizeSpeech(
        { text: part.text, revision: this.revision },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      this.cache.set(part.text, blob);
      if (this.cache.size > 6)
        this.cache.delete(this.cache.keys().next().value!);
      return blob;
    });
    this.pending = { index, controller, audio, sent: false };
    return audio;
  }

  private release() {
    this.playAttempt++;
    if (!this.audio) return;
    this.audio.onended = this.audio.onerror = null;
    this.audio.pause();
    URL.revokeObjectURL(this.audio.src);
    this.audio = undefined;
  }

  private follow(part: SpeechPart) {
    if (!("reader" in this.source) || !part.page) return;
    const { reader, highlight } = this.source;
    if (this.activeParagraph !== part.anchor) {
      this.activeParagraph = part.anchor;
      reader.setSpeechParagraph?.(part.anchor);
    }
    if (
      part.anchor?.side === "translation" ||
      (part.anchor && !highlight && reader.setSpeechParagraph)
    )
      return;
    let motion: Promise<void> | undefined;
    if (highlight && part.passage && reader.focusPassages) {
      this.highlighted = true;
      motion = reader.focusPassages([part.passage], true);
    } else {
      if (this.highlighted) {
        this.highlighted = false;
        void reader.focusPassages?.([]).catch(() => {});
      }
      const location = reader.getLocation?.();
      if (location?.type === "pdf" && location.page !== part.page)
        motion = reader.goTo?.({ type: "pdf", page: part.page });
    }
    void motion?.catch(() =>
      reportDiagnostic({ level: "warn", event: "speech.follow_failed" }),
    );
  }

  private clearFocus() {
    if (!("reader" in this.source)) return;
    if (this.activeParagraph) this.source.reader.setSpeechParagraph?.();
    this.activeParagraph = undefined;
    if (this.highlighted)
      void this.source.reader.focusPassages?.([]).catch(() => {});
    this.highlighted = false;
  }

  private fail(generation: number, cause: unknown) {
    if (generation !== this.generation) return;
    this.generation++;
    this.errored = true;
    this.cancelPending();
    this.release();
    this.clearFocus();
    this.currentBlock = undefined;
    this.pendingTransition = undefined;
    if (this.clip) this.cache.delete(this.clip.text);
    reportDiagnostic({ level: "error", event: "speech.playback_failed" });
    this.notify({
      status: "error",
      index: this.index,
      part: this.clip,
      conflict: cause instanceof RequestError && cause.status === 409,
      error:
        cause instanceof RequestError
          ? cause.message
          : t("无法播放朗读音频，请检查服务和音频格式"),
    });
  }

  async play(
    index = this.index,
    mode?: "forward" | "backward" | "retry",
  ) {
    if (this.lifetime.signal.aborted || index < 0) return;
    const transition = mode
      ? {
          mode,
          fromBlock: this.currentBlock,
          rollback:
            mode === "backward" && (this.audio || this.clip)
              ? {
                  index: this.index,
                  part: this.clip,
                  block: this.currentBlock,
                  wasPaused: this.paused,
                  parts: [...this.parts],
                  resolvedParts: [...this.resolvedParts],
                  iterator: this.iterator,
                }
              : undefined,
        }
      : (this.pendingTransition ?? {
          mode: "retry" as const,
          fromBlock: undefined,
          rollback: undefined,
        });
    const resolvedMode = transition.mode;
    const rollbackBackward = () => {
      const rollback = transition.rollback;
      this.pendingTransition = undefined;
      if (!rollback) {
        this.stop();
        return;
      }
      this.parts = [...rollback.parts];
      this.resolvedParts = [...rollback.resolvedParts];
      this.iterator = rollback.iterator;
      this.index = rollback.index;
      this.clip = rollback.part;
      this.currentBlock = rollback.block;
      if (rollback.wasPaused) {
        this.paused = true;
        this.notify({
          status: "paused",
          index: rollback.index,
          part: rollback.part,
        });
        return;
      }
      void this.play(rollback.index, "retry");
    };
    let initialIndex = index;
    let precheckedBackward = false;
    // Before tearing down current playback on backward navigation, ensure an earlier readable block exists.
    if (
      resolvedMode === "backward" &&
      !this.settingsChange &&
      "reader" in this.source &&
      this.source.start.side === "translation" &&
      this.source.reader.getSpeechPage
    ) {
      const checkGen = this.generation;
      const checkDeactivate = this.deactivateGeneration;
      const checkAudio = this.audio;
      try {
        const backCheck = await this.syncTranslationAt(initialIndex, {
          mode: "backward",
        });
        if (
          this.lifetime.signal.aborted ||
          this.deactivateGeneration !== checkDeactivate ||
          this.generation !== checkGen ||
          this.audio !== checkAudio
        )
          return;
        if (backCheck.targetIndex < 0) {
          if (this.audio) return;
          rollbackBackward();
          return;
        }
        initialIndex = backCheck.targetIndex;
        precheckedBackward = true;
      } catch {
        if (
          this.lifetime.signal.aborted ||
          this.deactivateGeneration !== checkDeactivate
        )
          return;
        if (!this.audio && transition.rollback) rollbackBackward();
        return;
      }
    }
    const generation = ++this.generation;
    this.errored = false;
    this.pendingTransition = transition;
    this.release();
    this.paused = false;
    this.advanceOnResume = false;
    this.index = initialIndex;
    this.clip = undefined;
    this.notify({ status: "loading", index: initialIndex });
    if (this.settingsChange) {
      this.settingsChange.waitingToPlay = true;
      return;
    }
    if (
      this.failedPart &&
      this.failedPart.surfaced &&
      initialIndex >= this.failedPart.index
    ) {
      const retry = this.failedPart;
      this.failedPart = undefined;
      this.parts.length = retry.index;
      this.resolvedParts.length = retry.index;
      this.iterator = this.createIterator(retry.start);
    }
    try {
      let targetIndex = initialIndex;
      let part: SpeechPart | undefined;
      let blob: Blob | undefined;
      const forwardFrom =
        resolvedMode === "forward" ? transition.fromBlock : undefined;
      for (let attempt = 0; attempt < 8; attempt++) {
        if (!(attempt === 0 && precheckedBackward)) {
          const precheck = await this.syncTranslationAt(targetIndex, {
            checkInsertedAfter: forwardFrom,
            mode: resolvedMode,
          });
          if (generation !== this.generation) return;
          if (precheck.targetIndex < 0) {
            rollbackBackward();
            return;
          }
          if (precheck.targetIndex !== targetIndex) {
            targetIndex = precheck.targetIndex;
            this.index = targetIndex;
          }
        }
        const pending = this.prepare(targetIndex);
        [part, blob] = await Promise.all([this.part(targetIndex), pending]);
        if (generation !== this.generation) return;
        this.pending = undefined;
        if (!blob || !part) break;
        const postcheck = await this.syncTranslationAt(targetIndex, {
          checkInsertedAfter: forwardFrom,
          mode: resolvedMode,
        });
        if (generation !== this.generation) return;
        if (postcheck.targetIndex < 0) {
          rollbackBackward();
          return;
        }
        if (!postcheck.changed) break;
        targetIndex = postcheck.targetIndex;
        this.index = targetIndex;
        part = undefined;
        blob = undefined;
      }
      if (!blob || !part) {
        if (targetIndex === 0) {
          if (!part && "reader" in this.source) {
            this.parts.length = 0;
            this.resolvedParts.length = 0;
            this.iterator = this.createIterator();
          }
          const selection =
            "text" in this.source ||
            (this.source.start.blockId !== undefined &&
              !this.source.start.fallbackToPage);
          const translation =
            "reader" in this.source && this.source.start.side === "translation";
          reportDiagnostic({
            level: "info",
            event: selection ? "speech.empty_selection" : "speech.empty_pages",
          });
          this.errored = true;
          this.pendingTransition = undefined;
          this.notify({
            status: "error",
            index: targetIndex,
            error: translation
              ? t("没有可朗读的译文，请等待翻译完成或切换到原文。")
              : selection
                ? t("这段内容没有可朗读的文字，请选择正文或关闭公式过滤。")
                : t("没有找到可朗读的文字，扫描件请先完成 OCR"),
          });
          return;
        }
        this.stop();
        return;
      }
      this.pendingTransition = undefined;
      this.clip = part;
      this.currentBlock =
        part.page && part.anchor?.blockId
          ? {
              page: part.page,
              blockId: part.anchor.blockId,
              sentence: part.sentence ?? 0,
              blockText: part.blockText,
            }
          : undefined;
      const audio = new Audio();
      this.audio = audio;
      this.started = false;
      audio.onerror = () => this.fail(generation, audio.error);
      audio.onended = () => {
        if (this.audio !== audio) return;
        if (this.paused) this.advanceOnResume = true;
        else void this.play(targetIndex + 1, "forward");
      };
      audio.src = URL.createObjectURL(blob);
      audio.playbackRate = this.rate;
      await this.startAudio(false);
    } catch (cause) {
      if (this.failedPart && this.index >= this.failedPart.index) {
        this.failedPart.surfaced = true;
      }
      this.fail(generation, cause);
    }
  }

  move(direction: -1 | 1) {
    if (this.clip || direction === -1)
      void this.play(
        this.index + direction,
        direction === 1 ? "forward" : "backward",
      );
  }

  setRate(rate: number) {
    this.rate = rate;
    if (this.audio) this.audio.playbackRate = rate;
  }

  private holdPending(keepAudio: boolean) {
    const loading = !this.audio && !!this.pending;
    if (loading) this.generation++;
    if (!keepAudio || !this.pending?.sent) this.cancelPending();
    return loading;
  }

  beginSettingsChange({ keepAudio = false } = {}) {
    this.settingsChange ??= { waitingToPlay: this.holdPending(keepAudio) };
  }

  applyRevision(revision: string) {
    if (this.lifetime.signal.aborted) return;
    if (!this.settingsChange && this.revision === revision) return;
    let waiting = this.settingsChange?.waitingToPlay;
    this.settingsChange = undefined;
    if (this.revision !== revision) {
      waiting = this.holdPending(false) || waiting;
      this.cache.clear();
    }
    this.revision = revision;
    if (this.paused) return;
    if (waiting) void this.play();
    else if (this.audio)
      void this.prepare(this.index + 1, { verify: true }).catch(() => {});
  }

  pause() {
    if (this.lifetime.signal.aborted || this.paused) return;
    this.paused = true;
    this.playAttempt++;
    if (!this.audio) this.generation++;
    this.audio?.pause();
    this.cancelPending();
    this.notify({ status: "paused", index: this.index, part: this.clip });
  }

  pauseIfActive() {
    this.deactivateGeneration++;
    if (this.lifetime.signal.aborted || this.errored) return;
    this.pause();
  }

  resume() {
    return this.startAudio(true);
  }

  private async startAudio(verifyTranslation: boolean) {
    if (this.lifetime.signal.aborted) return;
    this.paused = false;
    if (this.pendingTransition?.rollback) {
      this.pendingTransition.rollback.wasPaused = false;
    }
    if (this.advanceOnResume || this.audio?.ended)
      return this.play(this.index + 1, "forward");
    if (!this.audio || !this.clip) return this.play();
    const generation = this.generation;
    const attempt = ++this.playAttempt;
    const audio = this.audio;
    const clip = this.clip;
    try {
      if (verifyTranslation) {
        const valid = await this.isTranslationClipValid(clip);
        if (
          generation !== this.generation ||
          attempt !== this.playAttempt ||
          this.paused ||
          this.audio !== audio ||
          this.clip !== clip
        )
          return;
        if (!valid) {
          this.clearFocus();
          return this.play(this.index, "retry");
        }
      }
      await audio.play();
      if (
        generation !== this.generation ||
        attempt !== this.playAttempt ||
        this.paused ||
        this.audio !== audio ||
        audio.paused
      ) {
        if (this.paused || this.audio !== audio) audio.pause();
        return;
      }
      this.notify({ status: "playing", index: this.index, part: this.clip });
      if (!this.started) {
        this.started = true;
        this.follow(this.clip);
      }
      if (!this.settingsChange)
        void this.prepare(this.index + 1, { verify: true }).catch(() => {});
    } catch (cause) {
      if (
        generation === this.generation &&
        attempt === this.playAttempt &&
        this.audio === audio
      )
        this.fail(generation, cause);
    }
  }

  stop() {
    this.generation++;
    this.deactivateGeneration++;
    this.liveCheck++;
    this.errored = false;
    this.unsubscribeTranslation?.();
    this.unsubscribeTranslation = undefined;
    this.lifetime.abort();
    this.cancelPending();
    this.release();
    this.cache.clear();
    this.clearFocus();
    this.currentBlock = undefined;
    this.pendingTransition = undefined;
    this.resolvedParts.length = 0;
    this.failedPart = undefined;
    this.iteratorError = undefined;
    this.notify();
  }
}
