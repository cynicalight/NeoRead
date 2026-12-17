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
  private iterator: Iterator<SpeechPart> | AsyncIterator<SpeechPart>;
  private index = 0;
  private generation = 0;
  private playAttempt = 0;
  private advanceOnResume = false;
  private audio?: HTMLAudioElement;
  private paused = false;
  private started = false;
  private clip?: SpeechPart;
  private highlighted = false;
  private activeParagraph?: SpeechAnchor;
  private cache = new Map<string, Blob>();
  private settingsChange?: { waitingToPlay: boolean };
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
  }

  private createIterator() {
    const { source, skipMath } = this;
    return "text" in source
      ? speechParts(source.text, undefined, undefined, skipMath)
      : pdfSpeech(source.reader, source.start, this.lifetime.signal, skipMath);
  }

  private part(index: number) {
    return (this.parts[index] ??= Promise.resolve(this.iterator.next()).then(
      (result) => (result.done ? undefined : result.value),
    ));
  }

  private cancelPending() {
    this.pending?.controller.abort();
    this.pending = undefined;
  }

  private prepare(index: number) {
    if (this.pending?.index === index) return this.pending.audio;
    this.cancelPending();
    const controller = new AbortController();
    const audio = this.part(index).then(async (part) => {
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
      const location = reader.getLocation();
      if (location.type === "pdf" && location.page !== part.page)
        motion = reader.goTo({ type: "pdf", page: part.page });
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
    this.cancelPending();
    this.release();
    this.clearFocus();
    if (this.clip) this.cache.delete(this.clip.text);
    reportDiagnostic({ level: "error", event: "speech.playback_failed" });
    this.notify({
      status: "error",
      index: this.index,
      part: this.clip,
      error:
        cause instanceof RequestError
          ? cause.message
          : t("无法播放朗读音频，请检查服务和音频格式"),
    });
  }

  async play(index = this.index) {
    if (this.lifetime.signal.aborted || index < 0) return;
    const generation = ++this.generation;
    this.release();
    this.paused = false;
    this.advanceOnResume = false;
    this.index = index;
    this.clip = undefined;
    this.notify({ status: "loading", index });
    if (this.settingsChange) {
      this.settingsChange.waitingToPlay = true;
      return;
    }
    try {
      const pending = this.prepare(index);
      const [part, blob] = await Promise.all([this.part(index), pending]);
      if (generation !== this.generation) return;
      this.pending = undefined;
      if (!blob || !part) {
        if (index === 0) {
          if (!part && "reader" in this.source) {
            this.parts.length = 0;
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
          this.notify({
            status: "error",
            index,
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
      this.clip = part;
      const audio = new Audio();
      this.audio = audio;
      this.started = false;
      audio.onerror = () => this.fail(generation, audio.error);
      audio.onended = () => {
        if (this.audio !== audio) return;
        if (this.paused) this.advanceOnResume = true;
        else void this.play(index + 1);
      };
      audio.src = URL.createObjectURL(blob);
      audio.playbackRate = this.rate;
      await this.resume();
    } catch (cause) {
      this.fail(generation, cause);
    }
  }

  move(direction: -1 | 1) {
    if (this.clip || direction === -1) void this.play(this.index + direction);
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
    else if (this.audio) void this.prepare(this.index + 1).catch(() => {});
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

  async resume() {
    if (this.lifetime.signal.aborted) return;
    this.paused = false;
    if (this.advanceOnResume || this.audio?.ended)
      return this.play(this.index + 1);
    if (!this.audio || !this.clip) return this.play();
    const generation = this.generation;
    const attempt = ++this.playAttempt;
    try {
      await this.audio.play();
      if (
        generation !== this.generation ||
        attempt !== this.playAttempt ||
        this.audio.paused
      )
        return;
      this.notify({ status: "playing", index: this.index, part: this.clip });
      if (!this.started) {
        this.started = true;
        this.follow(this.clip);
      }
      if (!this.settingsChange)
        void this.prepare(this.index + 1).catch(() => {});
    } catch (cause) {
      if (attempt === this.playAttempt) this.fail(generation, cause);
    }
  }

  stop() {
    this.generation++;
    this.lifetime.abort();
    this.cancelPending();
    this.release();
    this.cache.clear();
    this.clearFocus();
    this.notify();
  }
}
