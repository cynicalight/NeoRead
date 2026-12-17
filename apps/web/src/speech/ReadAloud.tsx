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
import type {
  ReaderAdapter,
  SpeechAnchor,
  SpeechProgress,
} from "@neoread/core";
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
import type { SpeechStart } from "./text";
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
  | { state: "rejected"; message: string; config?: SpeechConfig }
  | { state: "unknown"; message: string };
type PendingSave = {
  previous: SpeechConfig;
  draft: SpeechUpdate;
  result: Promise<SaveResult>;
};
type ConfigListener = {
  onSaveStart: (pending: PendingSave, isOrigin: boolean) => void;
  onSaveDone: (
    pending: PendingSave,
    result: SaveResult,
    isOrigin: boolean,
  ) => void;
  onConfigSynced: (saved: SpeechConfig, isOrigin: boolean) => void;
};
let pendingSave: PendingSave | undefined;
let configEpoch = 0;
let latestConfig: SpeechConfig | undefined;
let configUnconfirmed = false;
const configListeners = new Set<ConfigListener>();

function isRemarkOnlyDraft(previous: SpeechConfig, draft: SpeechUpdate) {
  const voice = draft.voice.trim();
  return (
    voice.length > 0 &&
    draft.voiceName !== undefined &&
    !changesSpeechService(previous, draft) &&
    voice === previous.voice &&
    draft.key === undefined
  );
}

function startSharedSave(
  previous: SpeechConfig,
  draft: SpeechUpdate,
  origin: ConfigListener,
) {
  configEpoch++;
  let entry!: PendingSave;
  const result = saveAndVerify(previous, draft).then((outcome) => {
    if (pendingSave === entry) pendingSave = undefined;
    if (outcome.state === "saved" || outcome.state === "changed") {
      configEpoch++;
      latestConfig = outcome.config;
      if (outcome.state === "saved") configUnconfirmed = false;
    } else if (outcome.state === "rejected" && outcome.config) {
      configEpoch++;
      latestConfig = outcome.config;
    } else if (outcome.state === "unknown") {
      configEpoch++;
      latestConfig = undefined;
      configUnconfirmed = true;
    }
    for (const listener of configListeners) {
      listener.onSaveDone(entry, outcome, listener === origin);
    }
    return outcome;
  });
  entry = { previous, draft, result };
  pendingSave = entry;
  for (const listener of configListeners) {
    listener.onSaveStart(entry, listener === origin);
  }
  return entry;
}

function publishSyncedConfig(saved: SpeechConfig, origin: ConfigListener) {
  if (pendingSave) return;
  configEpoch++;
  latestConfig = saved;
  for (const listener of configListeners) {
    listener.onConfigSynced(saved, listener === origin);
  }
}

async function saveAndVerify(
  previous: SpeechConfig,
  draft: SpeechUpdate,
): Promise<SaveResult> {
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
  if (isRemarkOnlyDraft(previous, draft)) {
    const voice = draft.voice.trim();
    const expected = draft.voiceName!.trim();
    const item = config.recent?.find((option) => option.id === voice);
    if (item && (item.name ?? "") === expected) {
      return { state: "saved", config };
    }
  }
  reportDiagnostic({ level: "info", event: "speech.config_unchanged" });
  return {
    state: "rejected",
    message: t("未确认保存成功，请检查朗读设置。"),
    config,
  };
}

const speechRates = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

function normalizeSpeechRate(value: number | undefined) {
  return typeof value === "number" &&
    speechRates.includes(value as (typeof speechRates)[number])
    ? value
    : 1;
}

function normalizeSpeechProgress(
  value: SpeechProgress | undefined,
): SpeechProgress | undefined {
  if (
    !value ||
    typeof value.page !== "number" ||
    !Number.isInteger(value.page) ||
    value.page < 1 ||
    (value.side !== "source" && value.side !== "translation")
  )
    return undefined;
  const blockId =
    typeof value.blockId === "string" && value.blockId.length > 0
      ? value.blockId
      : undefined;
  const sentence =
    typeof value.sentence === "number" &&
    Number.isInteger(value.sentence) &&
    value.sentence > 0
      ? value.sentence
      : undefined;
  const skipMath =
    typeof value.skipMath === "boolean" ? value.skipMath : undefined;
  const layoutRevision =
    typeof value.layoutRevision === "string" && value.layoutRevision.length > 0
      ? value.layoutRevision
      : undefined;
  return {
    page: value.page,
    side: value.side,
    ...(blockId ? { blockId } : {}),
    ...(sentence ? { sentence } : {}),
    ...(skipMath !== undefined ? { skipMath } : {}),
    ...(layoutRevision ? { layoutRevision } : {}),
  };
}

function progressForView(
  progress: SpeechProgress | undefined,
  view: string | undefined,
) {
  if (!progress) return undefined;
  if (view === "source" || view === "source-reflow")
    return progress.side === "source" ? progress : undefined;
  if (view === "translation")
    return progress.side === "translation" ? progress : undefined;
  return progress;
}

function sameProgress(
  first: SpeechProgress | undefined,
  second: SpeechProgress,
) {
  return (
    first?.page === second.page &&
    first.side === second.side &&
    first.blockId === second.blockId &&
    first.sentence === second.sentence &&
    first.skipMath === second.skipMath &&
    first.layoutRevision === second.layoutRevision
  );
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
  active = true,
  reader,
  pdf,
  page,
  highlight,
  skipMath = true,
  selection,
  toggleHost,
  host,
  onEnabledChange,
  view,
  layoutRevision,
  layoutReady = true,
  rate: rateProp,
  onRateChange,
  progress,
  onProgressChange,
}: {
  ref: Ref<ReadAloudHandle>;
  active?: boolean;
  reader?: ReaderAdapter;
  pdf: boolean;
  page: number;
  highlight: boolean;
  skipMath?: boolean;
  selection?: string;
  toggleHost?: HTMLElement | null;
  host?: HTMLElement | null;
  onEnabledChange?: (enabled: boolean) => void;
  view?: string;
  layoutRevision?: string;
  layoutReady?: boolean;
  rate?: number;
  onRateChange?: (rate: number) => void;
  progress?: SpeechProgress;
  onProgressChange?: (progress: SpeechProgress) => void;
}) {
  const [enabled, setEnabled] = useState(false);
  const [editing, setEditing] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [config, setConfig] = useState<SpeechConfig>();
  const [saving, setSaving] = useState(() => !!pendingSave);
  const [saveError, setSaveError] = useState("");
  const [error, setError] = useState("");
  const [playback, setPlayback] = useState<Playback>();
  const [localRate, setLocalRate] = useState(() =>
    normalizeSpeechRate(rateProp),
  );
  const rate = onRateChange ? normalizeSpeechRate(rateProp) : localRate;
  const [selected, setSelected] = useState<Target>();
  const player = useRef<SpeechPlayer | null>(null);
  const currentParagraph = useRef<SpeechAnchor | undefined>(undefined);
  const lastSavedProgress = useRef<SpeechProgress | undefined>(
    normalizeSpeechProgress(progress),
  );
  const onProgressChangeRef = useRef(onProgressChange);
  onProgressChangeRef.current = onProgressChange;
  const activeRef = useRef(active);
  activeRef.current = active;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const configRef = useRef(config);
  configRef.current = config;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const previousReader = useRef(reader);
  const pendingTarget = useRef(false);
  const previewPending = useRef(false);
  const inFlightGet = useRef(false);
  const awaitingSave = useRef<Promise<SaveResult> | undefined>(undefined);
  const needsConfirm = useRef(false);
  const listenerRef = useRef<ConfigListener | null>(null);
  const autoPlayGeneration = useRef(0);
  const request = useRef(0);
  const stop = () => {
    request.current++;
    autoPlayGeneration.current++;
    inFlightGet.current = false;
    awaitingSave.current = undefined;
    pendingTarget.current = false;
    previewPending.current = false;
    currentParagraph.current = undefined;
    player.current?.stop();
    player.current = null;
  };
  const close = () => {
    stop();
    setEditing(false);
    setRateOpen(false);
    setSaveError("");
    setSelected(undefined);
    setEnabled(false);
  };
  const syncExternalConfig = (saved: SpeechConfig) => {
    const current = configRef.current;
    const wasUnconfirmed = needsConfirm.current;
    needsConfirm.current = false;
    configRef.current = saved;
    if (current || enabledRef.current || wasUnconfirmed) setConfig(saved);
    if (wasUnconfirmed) {
      setError("");
      setSaveError(t("朗读设置已更新，请确认后重新开始。"));
    }
    if (inFlightGet.current) {
      inFlightGet.current = false;
      request.current++;
      pendingTarget.current = false;
      currentParagraph.current = undefined;
      return;
    }
    if (!current) return;
    if (current.revision === saved.revision) {
      if (!pendingSave) player.current?.applyRevision(saved.revision);
      return;
    }
    if (changesSpeechService(current, saved) || needsSetup(saved)) {
      const hadPlayer = !!player.current;
      if (hadPlayer) stop();
      if (hadPlayer || editingRef.current)
        setSaveError(t("朗读设置已更新，请确认后重新开始。"));
      setEditing(false);
    } else {
      player.current?.applyRevision(saved.revision);
    }
  };
  const configHandler = useRef<ConfigListener>({
    onSaveStart: () => {},
    onSaveDone: () => {},
    onConfigSynced: () => {},
  });
  configHandler.current = {
    onSaveStart: (pending) => {
      setSaving(true);
      if (!player.current) return;
      const current = configRef.current;
      const keepAudio =
        !!current &&
        current.revision === pending.previous.revision &&
        !changesSpeechService(current, pending.draft) &&
        pending.draft.voice.trim() === current.voice &&
        pending.draft.key === undefined;
      player.current.beginSettingsChange({ keepAudio });
    },
    onSaveDone: (pending, outcome, isOrigin) => {
      setSaving(false);
      if (isOrigin || awaitingSave.current === pending.result) return;
      if (outcome.state === "rejected") {
        if (outcome.config) {
          const hadConfig = !!configRef.current;
          configRef.current = outcome.config;
          if (hadConfig || enabledRef.current) setConfig(outcome.config);
        }
        player.current?.applyRevision(
          outcome.config?.revision ??
            configRef.current?.revision ??
            pending.previous.revision,
        );
        return;
      }
      if (outcome.state === "unknown") {
        const hadPlayer = !!player.current;
        if (hadPlayer) stop();
        configRef.current = undefined;
        needsConfirm.current = true;
        if (
          hadPlayer ||
          editingRef.current ||
          inFlightGet.current ||
          enabledRef.current
        ) {
          inFlightGet.current = false;
          request.current++;
          pendingTarget.current = false;
          currentParagraph.current = undefined;
          setEditing(false);
          setConfig(undefined);
          setError(outcome.message);
        }
        return;
      }
      if (outcome.state === "changed") {
        const hadPlayer = !!player.current;
        if (hadPlayer) stop();
        inFlightGet.current = false;
        request.current++;
        pendingTarget.current = false;
        currentParagraph.current = undefined;
        configRef.current = outcome.config;
        if (enabledRef.current || hadPlayer || editingRef.current)
          setConfig(outcome.config);
        setEditing(false);
        if (hadPlayer || editingRef.current)
          setSaveError(t("朗读设置已更新，请确认后重新开始。"));
        return;
      }
      if (outcome.state === "saved") syncExternalConfig(outcome.config);
    },
    onConfigSynced: (saved, isOrigin) => {
      if (!isOrigin && !pendingSave) syncExternalConfig(saved);
    },
  };
  useLayoutEffect(() => {
    const listener: ConfigListener = {
      onSaveStart: (pending, isOrigin) =>
        configHandler.current.onSaveStart(pending, isOrigin),
      onSaveDone: (pending, outcome, isOrigin) =>
        configHandler.current.onSaveDone(pending, outcome, isOrigin),
      onConfigSynced: (saved, isOrigin) =>
        configHandler.current.onConfigSynced(saved, isOrigin),
    };
    listenerRef.current = listener;
    configListeners.add(listener);
    setSaving(!!pendingSave);
    return () => {
      configListeners.delete(listener);
      listenerRef.current = null;
      if (!configListeners.size && !pendingSave) {
        latestConfig = undefined;
      }
    };
  }, []);
  useLayoutEffect(() => {
    onEnabledChange?.(enabled);
    return () => onEnabledChange?.(false);
  }, [enabled, onEnabledChange]);
  useLayoutEffect(() => () => close(), []);
  useLayoutEffect(() => {
    const previous = previousReader.current;
    previousReader.current = reader;
    if (previous && previous !== reader) close();
  }, [reader]);
  useLayoutEffect(() => {
    if (active) return;
    autoPlayGeneration.current++;
    previewPending.current = false;
    pendingTarget.current = false;
    if (!player.current) currentParagraph.current = undefined;
    setEditing(false);
    setRateOpen(false);
    if (
      player.current &&
      (playbackRef.current?.status === "loading" ||
        playbackRef.current?.status === "playing")
    ) {
      player.current.pause();
    }
  }, [active]);
  useLayoutEffect(() => {
    player.current?.setRate(rate);
  }, [rate]);
  useLayoutEffect(() => {
    lastSavedProgress.current = normalizeSpeechProgress(progress);
  }, [progress]);
  useLayoutEffect(() => {
    setSelected(undefined);
    previewPending.current = false;
    if (pendingTarget.current) close();
    else if (player.current) stop();
  }, [view, highlight, layoutRevision, skipMath]);

  const recoverConfigConflict = async () => {
    stop();
    const serial = request.current;
    const pending = pendingSave;
    setEditing(false);
    setError("");
    setSaveError("");
    setConfig(undefined);
    try {
      let fresh: SpeechConfig | undefined;
      if (pending) {
        awaitingSave.current = pending.result;
        const result = await pending.result;
        if (awaitingSave.current === pending.result)
          awaitingSave.current = undefined;
        if (serial !== request.current) return;
        if ("message" in result) {
          setConfig(undefined);
          setError(result.message);
          return;
        }
        fresh = result.config;
      } else {
        const epoch = configEpoch;
        inFlightGet.current = true;
        const fetched = await api.speechConfig();
        if (serial !== request.current) return;
        inFlightGet.current = false;
        const activeSave = pendingSave;
        if (activeSave) {
          awaitingSave.current = activeSave.result;
          const result = await activeSave.result;
          if (awaitingSave.current === activeSave.result)
            awaitingSave.current = undefined;
          if (serial !== request.current) return;
          if ("message" in result) {
            setConfig(undefined);
            setError(result.message);
            return;
          }
          fresh = result.config;
        } else if (epoch !== configEpoch) {
          if (!latestConfig) {
            setConfig(undefined);
            setError(t("无法确认朗读设置，请重试。"));
            return;
          }
          fresh = latestConfig;
        } else {
          fresh = fetched;
          if (listenerRef.current)
            publishSyncedConfig(fetched, listenerRef.current);
          else {
            configEpoch++;
            latestConfig = fetched;
          }
        }
      }
      if (!fresh) return;
      configRef.current = fresh;
      setConfig(fresh);
      setSaveError(t("朗读设置已更新，请确认后重新开始。"));
    } catch {
      if (serial !== request.current) return;
      inFlightGet.current = false;
      setConfig(undefined);
      setError(t("无法确认朗读设置，请重试。"));
    }
  };

  const start = (saved: SpeechConfig, target?: Target | SpeechStart) => {
    if (!activeRef.current) return;
    const pending = pendingSave;
    if (pending) {
      stop();
      const serial = request.current;
      const playSerial = ++autoPlayGeneration.current;
      if (typeof target === "object")
        currentParagraph.current = target.blockId
          ? {
              side: target.side,
              page: target.page,
              blockId: target.blockId,
            }
          : undefined;
      setSaveError("");
      setError("");
      setEditing(false);
      pendingTarget.current = target !== undefined;
      awaitingSave.current = pending.result;
      void pending.result.then((result) => {
        if (awaitingSave.current === pending.result)
          awaitingSave.current = undefined;
        if (serial !== request.current) return;
        pendingTarget.current = false;
        const next = acceptConfig(result);
        if (!next) return;
        if (needsSetup(next)) {
          currentParagraph.current = undefined;
          if (activeRef.current) setEditing(true);
        } else if (changesSpeechService(pending.previous, next)) {
          currentParagraph.current = undefined;
          setSaveError(t("朗读设置已更新，请确认后重新开始。"));
        } else if (
          activeRef.current &&
          playSerial === autoPlayGeneration.current
        ) {
          start(next, target);
        } else if (!player.current) {
          currentParagraph.current = undefined;
        }
      });
      return;
    }
    stop();
    setSaveError("");
    if (needsSetup(saved)) {
      setEditing(true);
      return;
    }
    setEditing(false);
    const startTarget: SpeechStart | undefined =
      typeof target === "object"
        ? target
        : typeof target === "string"
          ? undefined
          : {
              page,
              side: view === "translation" ? "translation" : "source",
            };
    if (typeof target !== "string" && (!reader || !layoutReady)) return;
    currentParagraph.current = startTarget?.blockId
      ? {
          side: startTarget.side,
          page: startTarget.page,
          blockId: startTarget.blockId,
        }
      : undefined;
    const startSide = startTarget?.side ?? "source";
    const instance = new SpeechPlayer(
      typeof target === "string"
        ? { text: target }
        : {
            reader: reader!,
            highlight,
            start: startTarget!,
          },
      saved.revision,
      rateRef.current,
      (next) => {
        if (player.current !== instance) return;
        if (next?.conflict) {
          void recoverConfigConflict();
          return;
        }
        if (!next) {
          player.current = null;
          currentParagraph.current = undefined;
        } else if (next.part) {
          currentParagraph.current = next.part.anchor;
          if (
            typeof target !== "string" &&
            next.part.page &&
            (next.status === "playing" || next.status === "paused")
          ) {
            const progressUpdate: SpeechProgress = {
              page: next.part.page,
              side: next.part.anchor?.side ?? startSide,
              ...(next.part.anchor?.blockId
                ? { blockId: next.part.anchor.blockId }
                : {}),
              ...(next.part.sentence ? { sentence: next.part.sentence } : {}),
              skipMath,
              ...(layoutRevision ? { layoutRevision } : {}),
            };
            if (!sameProgress(lastSavedProgress.current, progressUpdate)) {
              lastSavedProgress.current = progressUpdate;
              onProgressChangeRef.current?.(progressUpdate);
            }
          }
        }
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
    if (!active || !enabled || editing || !playback || playback.error) return;
    const key = (event: KeyboardEvent) => {
      if (!playbackSpace(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) togglePlayback();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [active, enabled, editing, playback]);
  const acceptConfig = (result: SaveResult) => {
    setEditing(false);
    if (result.state !== "saved") {
      if (player.current) stop();
      currentParagraph.current = undefined;
    }
    if (result.state === "unknown") {
      needsConfirm.current = true;
    }
    if ("message" in result) {
      setConfig(undefined);
      setError(result.message);
      return;
    }
    needsConfirm.current = false;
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
    const playSerial = ++autoPlayGeneration.current;
    if (typeof target === "object" && activeRef.current)
      currentParagraph.current = target;
    setEnabled(true);
    setSelected(target ?? selection);
    setError("");
    setSaveError("");
    setEditing(false);
    const pending = pendingSave;
    const requireConfirm = configUnconfirmed || needsConfirm.current;
    if (
      target !== undefined &&
      enabled &&
      config &&
      !editing &&
      !pending &&
      !requireConfirm
    ) {
      if (activeRef.current) start(config, target);
      else currentParagraph.current = undefined;
      return;
    }
    setConfig(undefined);
    pendingTarget.current = target !== undefined && !requireConfirm;
    try {
      let result: SaveResult;
      if (pending) {
        awaitingSave.current = pending.result;
        result = await pending.result;
        if (awaitingSave.current === pending.result)
          awaitingSave.current = undefined;
      } else {
        const epoch = configEpoch;
        inFlightGet.current = true;
        const fetched = await api.speechConfig();
        if (serial !== request.current) return;
        inFlightGet.current = false;
        const activeSave = pendingSave;
        if (activeSave) {
          awaitingSave.current = activeSave.result;
          result = await activeSave.result;
          if (awaitingSave.current === activeSave.result)
            awaitingSave.current = undefined;
        } else if (epoch !== configEpoch) {
          result = latestConfig
            ? { state: "saved", config: latestConfig }
            : { state: "unknown", message: t("无法确认朗读设置，请重试。") };
        } else {
          latestConfig = fetched;
          result = { state: "saved", config: fetched };
        }
      }
      if (serial !== request.current) return;
      pendingTarget.current = false;
      const saved = acceptConfig(result);
      if (!saved) return;
      if (requireConfirm) {
        configUnconfirmed = false;
        needsConfirm.current = false;
        currentParagraph.current = undefined;
        if (listenerRef.current)
          publishSyncedConfig(saved, listenerRef.current);
        setSaveError(t("朗读设置已更新，请确认后重新开始。"));
        return;
      }
      if (needsSetup(saved)) {
        currentParagraph.current = undefined;
        if (activeRef.current) setEditing(true);
      } else if (pending && changesSpeechService(pending.previous, saved)) {
        currentParagraph.current = undefined;
        setSaveError(t("朗读设置已更新，请确认后重新开始。"));
      } else if (
        target !== undefined &&
        activeRef.current &&
        playSerial === autoPlayGeneration.current
      ) {
        start(saved, target);
      } else if (!player.current) {
        currentParagraph.current = undefined;
      }
    } catch (cause) {
      if (serial !== request.current) return;
      inFlightGet.current = false;
      pendingTarget.current = false;
      currentParagraph.current = undefined;
      setError((cause as Error).message);
    }
  };
  useImperativeHandle(ref, () => ({ read: (target) => void show(target) }));
  const saveSettings = async (draft: SpeechUpdate, preview: boolean) => {
    if (!config || pendingSave || !listenerRef.current) return;
    const serial = request.current;
    const activePlayer = player.current;
    previewPending.current = preview;
    setSaveError("");
    try {
      const pending = startSharedSave(config, draft, listenerRef.current);
      const result = await pending.result;
      if (result.state === "rejected") {
        if (result.config) {
          configRef.current = result.config;
          if (serial === request.current) setConfig(result.config);
        }
        activePlayer?.applyRevision(result.config?.revision ?? config.revision);
        if (serial === request.current) setSaveError(result.message);
        return;
      }
      if (result.state === "saved" || result.state === "changed") {
        configRef.current = result.config;
      }
      const saved = acceptConfig(result);
      if (!saved) return;
      if (
        previewPending.current &&
        serial === request.current &&
        activeRef.current
      ) {
        start(saved, t("你好，这是朗读试听。"));
      } else if (changesSpeechService(config, saved) || needsSetup(saved)) {
        stop();
      } else if (serial === request.current) {
        activePlayer?.applyRevision(saved.revision);
      }
    } finally {
      previewPending.current = false;
    }
  };
  const paused = playback?.status === "paused";
  const loading = playback?.status === "loading";
  const settings = t("朗读设置");
  const provider = config && providers[config.provider].name();
  const exit = t("退出朗读模式");
  const selectedTarget = selection || selected;
  const defaultSide = view === "translation" ? "translation" : "source";
  const normalizedProgress = pdf
    ? progressForView(normalizeSpeechProgress(progress), view)
    : undefined;
  const pageCount = reader?.getPageCount?.();
  const resumable =
    normalizedProgress && (!pageCount || normalizedProgress.page <= pageCount)
      ? normalizedProgress
      : undefined;
  const currentLayoutRevision = layoutRevision || undefined;
  const layoutMatches =
    !resumable ||
    resumable.layoutRevision === currentLayoutRevision ||
    (resumable.blockId === undefined && resumable.layoutRevision === undefined);
  const resumeBlockId = layoutMatches ? resumable?.blockId : undefined;
  const resumeSentence =
    layoutMatches &&
    (resumable?.skipMath === undefined || resumable.skipMath === skipMath)
      ? resumable?.sentence
      : undefined;
  const hasDistinctResume =
    !!resumable &&
    (resumable.page !== page ||
      resumable.side !== defaultSide ||
      resumeBlockId !== undefined ||
      (resumeSentence ?? 0) > 0);
  const resumeLabel = hasDistinctResume
    ? resumable.side === "translation"
      ? t("继续第 {{page}} 页译文", { page: resumable.page })
      : t("继续第 {{page}} 页原文", { page: resumable.page })
    : undefined;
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
              {pdf && hasDistinctResume && resumeLabel && (
                <Button
                  size="sm"
                  disabled={saving || !reader?.getSpeechPage || !layoutReady}
                  variant={selectedTarget ? "outline" : "default"}
                  title={layoutReady ? resumeLabel : t("正在更新阅读索引")}
                  aria-label={resumeLabel}
                  onClick={() =>
                    start(config, {
                      page: resumable.page,
                      side: resumable.side,
                      blockId: resumeBlockId,
                      sentence: resumeSentence,
                      fallbackToPage: true,
                    })
                  }
                >
                  <Play />
                  <span className="speech-action-label">{resumeLabel}</span>
                </Button>
              )}
              {pdf && (
                <Button
                  size="sm"
                  disabled={saving || !reader?.getSpeechPage || !layoutReady}
                  variant={
                    selectedTarget || hasDistinctResume ? "outline" : "default"
                  }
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
            open={rateOpen}
            onOpenChange={setRateOpen}
            value={String(rate)}
            onValueChange={(value) => {
              if (!value) return;
              const next = normalizeSpeechRate(Number(value));
              if (onRateChange) onRateChange(next);
              else setLocalRate(next);
              player.current?.setRate(next);
            }}
          >
            <SelectTrigger size="sm" aria-label={t("播放速度")}>
              <SelectValue>{rate}×</SelectValue>
            </SelectTrigger>
            <SelectContent side="top" alignItemWithTrigger={false}>
              {speechRates.map((speed) => (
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
  const toggle = (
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
  );
  return (
    <>
      {toggleHost === undefined
        ? toggle
        : toggleHost
          ? createPortal(toggle, toggleHost)
          : null}
      {host ? createPortal(bar, host) : bar}
    </>
  );
}
