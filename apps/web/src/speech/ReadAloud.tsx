import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import {
  Headphones,
  LoaderCircle,
  Pause,
  Play,
  Settings2,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  X,
} from "lucide-react";
import {
  api,
  reportDiagnostic,
  RequestError,
  type SpeechConfig,
  type SpeechUpdate,
} from "@neoread/api";
import type { ReaderAdapter, SpeechAnchor } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoread/ui/components/select";
import { t } from "../i18n";
import { SpeechPlayer, type Playback } from "./player";
import {
  changesSpeechService,
  localSpeech,
  nativeProvider,
  providers,
  requiresKey,
  systemSpeech,
} from "./providers";
import { SpeechSettings } from "./SpeechSettings";

type Target = string | SpeechAnchor;
export type ReadAloudHandle = { read: (target: Target) => void };

type SaveResult =
  | { state: "saved" | "changed"; config: SpeechConfig }
  | { state: "rejected" | "unknown"; message: string };
let pendingSave:
  { previous: SpeechConfig; result: Promise<SaveResult> } | undefined;

async function saveAndVerify(draft: SpeechUpdate): Promise<SaveResult> {
  try {
    const config = await api.saveSpeechConfig(draft);
    if (config?.revision) return { state: "saved", config };
  } catch (cause) {
    if (cause instanceof RequestError && cause.status === 400)
      return { state: "rejected", message: cause.message };
  }
  const config = await api.speechConfig().catch(() => undefined);
  if (typeof config?.revision !== "string") {
    reportDiagnostic({ level: "error", event: "speech.config_check_failed" });
    return { state: "unknown", message: t("无法确认朗读设置，请重试。") };
  }
  if (config.revision !== draft.revision) {
    reportDiagnostic({ level: "warn", event: "speech.config_changed" });
    return { state: "changed", config };
  }
  reportDiagnostic({ level: "info", event: "speech.config_unchanged" });
  return { state: "rejected", message: t("未确认保存成功，请检查朗读设置。") };
}

function sameParagraph(first: SpeechAnchor | undefined, second: SpeechAnchor) {
  return (
    first?.blockId === second.blockId &&
    first.side === second.side &&
    first.page === second.page
  );
}

function needsSetup(saved: SpeechConfig) {
  return (
    !saved.revision ||
    (systemSpeech(saved.provider) && saved.provider !== nativeProvider()) ||
    (requiresKey(saved.provider, saved.baseUrl) && !saved.hasKey)
  );
}

const blockingOverlaySelector =
  '[role="dialog"]:not([data-neoread-floating-preview], [data-neoread-library-detail]), [role="alertdialog"], [role="menu"], [role="listbox"]';

function overlayHidden(element: Element) {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.hasAttribute("hidden")) return true;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return true;
  }
  return false;
}

function hasBlockingOverlay() {
  for (const overlay of document.querySelectorAll(blockingOverlaySelector)) {
    if (!overlayHidden(overlay)) return true;
  }
  return false;
}

function playbackSpace(event: KeyboardEvent) {
  if (
    (event.code !== "Space" && event.key !== " ") ||
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    hasBlockingOverlay()
  )
    return false;
  const target =
    event.target instanceof Element ? event.target : document.activeElement;
  if (
    !target ||
    target === document.body ||
    target === document.documentElement
  )
    return true;
  if (
    target.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="slider"], [role="dialog"], [data-neoread-floating-preview]',
    )
  )
    return false;
  if (
    target.closest(".speech-paragraph, .speech-controls, [data-speech-toggle]")
  )
    return true;
  return (
    !!target.closest(".reading-pane") &&
    !target.closest(
      'button, a, [role="button"], [role="checkbox"], [role="switch"]',
    )
  );
}

export function ReadAloud({
  ref,
  reader,
  pdf,
  page,
  highlight,
  skipMath = true,
  selection,
  host,
  onEnabledChange,
  view,
  layoutRevision,
  layoutReady = true,
}: {
  ref: Ref<ReadAloudHandle>;
  reader?: ReaderAdapter;
  pdf: boolean;
  page: number;
  highlight: boolean;
  skipMath?: boolean;
  selection?: string;
  host?: HTMLElement | null;
  onEnabledChange?: (enabled: boolean) => void;
  view?: string;
  layoutRevision?: string;
  layoutReady?: boolean;
}) {
  const [enabled, setEnabled] = useState(false);
  const [editing, setEditing] = useState(false);
  const [config, setConfig] = useState<SpeechConfig>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [error, setError] = useState("");
  const [playback, setPlayback] = useState<Playback>();
  const [rate, setRate] = useState(1);
  const [selected, setSelected] = useState<Target>();
  const player = useRef<SpeechPlayer | null>(null);
  const currentParagraph = useRef<SpeechAnchor | undefined>(undefined);
  const pendingTarget = useRef(false);
  const previewPending = useRef(false);
  const request = useRef(0);
  const stop = () => {
    request.current++;
    pendingTarget.current = false;
    previewPending.current = false;
    currentParagraph.current = undefined;
    player.current?.stop();
    player.current = null;
  };
  const close = () => {
    stop();
    setEditing(false);
    setSaveError("");
    setSelected(undefined);
    setEnabled(false);
  };
  useLayoutEffect(() => {
    onEnabledChange?.(enabled);
    return () => onEnabledChange?.(false);
  }, [enabled, onEnabledChange]);
  useLayoutEffect(() => () => close(), [reader]);
  useLayoutEffect(() => {
    setSelected(undefined);
    previewPending.current = false;
    if (pendingTarget.current) close();
    else if (player.current) stop();
  }, [view, highlight, layoutRevision]);

  const start = (saved: SpeechConfig, target?: Target) => {
    stop();
    setSaveError("");
    if (needsSetup(saved)) {
      setEditing(true);
      return;
    }
    setEditing(false);
    const anchor = typeof target === "object" ? target : undefined;
    if (typeof target !== "string" && (!reader || !layoutReady)) return;
    currentParagraph.current = anchor;
    const instance = new SpeechPlayer(
      typeof target === "string"
        ? { text: target }
        : {
            reader: reader!,
            highlight,
            start: anchor ?? {
              page,
              side: view === "translation" ? "translation" : "source",
            },
          },
      saved.revision,
      rate,
      (next) => {
        if (player.current !== instance) return;
        if (!next) {
          player.current = null;
          currentParagraph.current = undefined;
        } else if (next.part) currentParagraph.current = next.part.anchor;
        setPlayback(next);
      },
      skipMath,
    );
    player.current = instance;
    void instance.play();
  };
  const togglePlayback = () => {
    if (playback?.error) void player.current?.play();
    else if (playback?.status === "paused") void player.current?.resume();
    else player.current?.pause();
  };
  useLayoutEffect(() => {
    if (!enabled || editing || !playback || playback.error) return;
    const key = (event: KeyboardEvent) => {
      if (!playbackSpace(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) togglePlayback();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [enabled, editing, playback]);
  const acceptConfig = (result: SaveResult) => {
    setEditing(false);
    if (result.state !== "saved") {
      if (player.current) stop();
      currentParagraph.current = undefined;
    }
    if ("message" in result) {
      setConfig(undefined);
      setError(result.message);
      return;
    }
    setConfig(result.config);
    if (result.state === "changed") {
      setSaveError(t("朗读设置已更新，请确认后重新开始。"));
      return;
    }
    return result.config;
  };
  const show = async (target?: Target) => {
    if (target !== undefined && !layoutReady) return;
    if (
      typeof target === "object" &&
      sameParagraph(currentParagraph.current, target)
    ) {
      if (!player.current) close();
      else if (playback?.status === "loading") stop();
      else togglePlayback();
      return;
    }
    stop();
    const serial = request.current;
    if (typeof target === "object") currentParagraph.current = target;
    setEnabled(true);
    setSelected(target ?? selection);
    setError("");
    setSaveError("");
    setEditing(false);
    const pending = pendingSave;
    if (target !== undefined && enabled && config && !editing && !pending) {
      start(config, target);
      return;
    }
    setConfig(undefined);
    pendingTarget.current = target !== undefined;
    try {
      const result: SaveResult = pending
        ? await pending.result
        : { state: "saved", config: await api.speechConfig() };
      if (serial !== request.current) return;
      pendingTarget.current = false;
      const saved = acceptConfig(result);
      if (!saved) return;
      if (needsSetup(saved)) {
        currentParagraph.current = undefined;
        setEditing(true);
      } else if (pending && changesSpeechService(pending.previous, saved)) {
        currentParagraph.current = undefined;
      } else if (target !== undefined) start(saved, target);
    } catch (cause) {
      if (serial !== request.current) return;
      pendingTarget.current = false;
      currentParagraph.current = undefined;
      setError((cause as Error).message);
    }
  };
  useImperativeHandle(ref, () => ({ read: (target) => void show(target) }));
  const saveSettings = async (draft: SpeechUpdate, preview: boolean) => {
    if (!config || pendingSave) return;
    const serial = request.current;
    const active = player.current;
    const keepAudio =
      !changesSpeechService(config, draft) &&
      draft.voice.trim() === config.voice &&
      draft.key === undefined;
    active?.beginSettingsChange({ keepAudio });
    previewPending.current = preview;
    setSaving(true);
    setSaveError("");
    try {
      pendingSave = { previous: config, result: saveAndVerify(draft) };
      const result = await pendingSave.result;
      if (result.state === "rejected") {
        active?.applyRevision(config.revision);
        if (serial === request.current) setSaveError(result.message);
        return;
      }
      const saved = acceptConfig(result);
      if (!saved) return;
      if (previewPending.current && serial === request.current) {
        start(saved, t("你好，这是朗读试听。"));
      } else if (changesSpeechService(config, saved) || needsSetup(saved)) {
        stop();
      } else if (serial === request.current) {
        active?.applyRevision(saved.revision);
      }
    } finally {
      pendingSave = undefined;
      previewPending.current = false;
      setSaving(false);
    }
  };
  const paused = playback?.status === "paused";
  const loading = playback?.status === "loading";
  const settings = t("朗读设置");
  const provider = config && providers[config.provider].name();
  const exit = t("退出朗读模式");
  const selectedTarget = selection || selected;
  const pageLabel =
    view === "translation"
      ? t("从第 {{page}} 页连续朗读译文", { page })
      : t("从第 {{page}} 页连续朗读原文", { page });
  const selectedLabel =
    typeof selectedTarget === "object"
      ? selectedTarget.side === "translation"
        ? t("从这段译文连续朗读")
        : t("从这段原文连续朗读")
      : t("朗读选中内容");
  const bar = enabled && (
    <div className="speech-controls" role="group" aria-label={t("朗读控制")}>
      {error ? (
        <>
          <span role="alert" className="text-xs text-destructive">
            {error}
          </span>
          <Button variant="ghost" size="xs" onClick={() => void show()}>
            {t("重试")}
          </Button>
        </>
      ) : !config ? (
        <span role="status" className="text-xs">
          {t("加载中…")}
        </span>
      ) : (
        <>
          <span
            className="speech-provider max-w-40 truncate text-xs text-muted-foreground"
            title={
              localSpeech(config.provider)
                ? config.voice || provider
                : t("朗读会向所选服务逐句发送文字，并预取下一句。")
            }
          >
            {provider}
          </span>
          {saveError && !editing && (
            <span role="alert" className="text-xs text-destructive">
              {saveError}
            </span>
          )}
          {playback ? (
            <>
              {playback.error && (
                <span className="text-xs text-destructive" role="alert">
                  {playback.error}
                </span>
              )}
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("上一句")}
                disabled={loading || !playback.index}
                onClick={() => player.current?.move(-1)}
              >
                <SkipBack />
              </Button>
              <Button
                size="icon-sm"
                aria-keyshortcuts={playback.error ? undefined : "Space"}
                title={playback.error ? t("重试") : t("空格：暂停或继续朗读")}
                aria-label={
                  loading
                    ? t("正在合成…")
                    : playback.error
                      ? t("重试")
                      : paused
                        ? t("继续")
                        : t("暂停")
                }
                onClick={togglePlayback}
              >
                {loading ? (
                  <LoaderCircle className="motion-safe:animate-spin" />
                ) : paused || playback.error ? (
                  <Play />
                ) : (
                  <Pause />
                )}
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("下一句")}
                disabled={!playback.part}
                onClick={() => player.current?.move(1)}
              >
                <SkipForward />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("停止朗读")}
                title={t("停止朗读")}
                onClick={stop}
              >
                <Square />
              </Button>
            </>
          ) : (
            <>
              {selectedTarget && (
                <Button
                  size="sm"
                  title={selectedLabel}
                  aria-label={selectedLabel}
                  disabled={saving}
                  onClick={() => start(config, selectedTarget)}
                >
                  <Volume2 />
                  <span className="speech-action-label">{selectedLabel}</span>
                </Button>
              )}
              {pdf && (
                <Button
                  size="sm"
                  disabled={saving || !reader?.getSpeechPage || !layoutReady}
                  variant={selectedTarget ? "outline" : "default"}
                  title={layoutReady ? pageLabel : t("正在更新阅读索引")}
                  aria-label={pageLabel}
                  onClick={() => start(config)}
                >
                  <Play />
                  <span className="speech-action-label">{pageLabel}</span>
                </Button>
              )}
              {!pdf && !selectedTarget && (
                <span className="text-xs text-muted-foreground">
                  {t("请先选中要朗读的文字。")}
                </span>
              )}
              <Button
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => start(config, t("你好，这是朗读试听。"))}
              >
                {t("试听")}
              </Button>
            </>
          )}
          <Select
            value={String(rate)}
            onValueChange={(value) => {
              if (!value) return;
              setRate(Number(value));
              player.current?.setRate(Number(value));
            }}
          >
            <SelectTrigger size="sm" aria-label={t("播放速度")}>
              <SelectValue>{rate}×</SelectValue>
            </SelectTrigger>
            <SelectContent side="top" alignItemWithTrigger={false}>
              {[0.75, 1, 1.25, 1.5, 1.75, 2].map((speed) => (
                <SelectItem key={speed} value={String(speed)}>
                  {speed}×
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Popover
            open={editing}
            onOpenChange={(open) => {
              if (open && saving) return;
              if (open) setSaveError("");
              else previewPending.current = false;
              setEditing(open);
            }}
          >
            <PopoverTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={settings}
                  title={settings}
                />
              }
            >
              <Settings2 />
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="end"
              className="max-h-[var(--available-height)] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto p-3"
            >
              <PopoverTitle>{settings}</PopoverTitle>
              <SpeechSettings
                config={config}
                playing={!!playback && !playback.error}
                saving={saving}
                error={saveError}
                onCancel={() => {
                  setSaveError("");
                  setEditing(false);
                  if (!config.revision) close();
                }}
                onSave={saveSettings}
              />
            </PopoverContent>
          </Popover>
        </>
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={exit}
        title={exit}
        onClick={close}
      >
        <X />
      </Button>
    </div>
  );
  return (
    <>
      <Button
        size="icon-sm"
        data-speech-toggle=""
        variant={enabled ? "secondary" : "ghost"}
        title={enabled ? exit : t("朗读")}
        aria-pressed={enabled}
        aria-label={t("朗读")}
        onClick={() => (enabled ? close() : void show())}
      >
        {playback?.status === "playing" ? <Volume2 /> : <Headphones />}
      </Button>
      {host ? createPortal(bar, host) : bar}
    </>
  );
}
