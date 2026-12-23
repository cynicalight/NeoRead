import { subscribeModelCatalog } from "./model-catalog";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { api } from "@neoread/api";
import type {
  AIConfig,
  AgentModel,
  ModelTask,
  ReasoningEffort,
} from "@neoread/core";
import {
  RotateCcw,
  Signal,
  SignalHigh,
  SignalLow,
  SignalMedium,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import { Slider } from "@neoread/ui/components/slider";
import { Button } from "@neoread/ui/components/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@neoread/ui/components/select";
import { useReaderStore } from "./store";
import { ProviderIcon } from "./ProviderIdentity";
import { compactModelName } from "./model-name";
import { toast } from "sonner";
import { t } from "./i18n";

export const efforts: ReasoningEffort[] = ["low", "medium", "high", "max"];
// Base UI emits a scalar for a single-thumb pointer interaction, even when
// the controlled value is a one-element array. Keyboard input can emit an array.
const effortFromSlider = (value: number | readonly number[]) =>
  efforts[typeof value === "number" ? value : value[0]!]!;
// Effort levels stay in English in every language, as the model vendors name them.
const effortLabels = (): Record<ReasoningEffort, string> => ({
  low: "Low",
  medium: "Medium",
  high: "High",
  max: "Max",
});
export const effortLabel = (value: ReasoningEffort) => effortLabels()[value];
// Bars rise with the effort level.
const effortIcons: Record<ReasoningEffort, LucideIcon> = {
  low: SignalLow,
  medium: SignalMedium,
  high: SignalHigh,
  max: Signal,
};
// Use the same GPT label before and after the SDK catalog arrives.
export const modelDisplayName = (id: string, name = id) =>
  /^gpt-\d/i.test(id)
    ? id
        .replace(/^gpt-/i, "GPT-")
        .replace(/-([a-z])/g, (_, letter: string) => `-${letter.toUpperCase()}`)
    : name;

// Unset choices follow the server's per-task recommendation, then the CLI default.
export function selectedAgentModel(
  models: AgentModel[],
  configured: string,
  task: ModelTask = "chat",
) {
  return configured
    ? (models.find(
        (model) =>
          model.id === configured || model.aliases?.includes(configured),
      ) ?? {
        id: configured,
        name: modelDisplayName(configured),
        description: "",
        isDefault: false,
      })
    : (models.find((model) => model.recommendedFor?.includes(task)) ??
        models.find((model) => model.isDefault));
}

export function ModelSelector({
  disabled,
  onSettings,
}: {
  disabled: boolean;
  onSettings: () => void;
}) {
  const {
    aiConfig: config,
    setAIConfig,
    aiModelSaving: saving,
    setAIModelSaving,
  } = useReaderStore();
  const provider = config?.primary ?? "";
  const revision = catalogRevision(config);
  const [catalog, setCatalog] = useState<{
    provider: string;
    models: AgentModel[];
  }>({ provider: "", models: [] });
  const catalogUpdate = useRef(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [open, setOpen] = useState(false);
  const [effortSaving, setEffortSaving] = useState(false);
  const [animateEffort, setAnimateEffort] = useState(true);
  const effortQueue = useRef<ReasoningEffort | null>(null);
  const effortSaveRunning = useRef(false);
  const catalogKey = useRef("");
  const [draftEffort, setDraftEffort] = useState<ReasoningEffort | null>(null);
  const effortTextId = useId();
  useEffect(() => {
    if (!provider) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const update = ++catalogUpdate.current;
    const key = `${provider}\n${revision}`;
    setLoading(true);
    // A retry on reopen keeps the last result on screen until the new one
    // arrives, so the picker text does not flash through the loading state.
    if (catalogKey.current !== key) {
      catalogKey.current = key;
      setCatalog({ provider: "", models: [] });
      setError("");
    }
    void api
      .agentModels(provider, controller.signal, false, true)
      .then((models) => {
        if (controller.signal.aborted || update !== catalogUpdate.current)
          return;
        setCatalog({
          provider,
          models: models.map((model) => ({
            ...model,
            name: modelDisplayName(model.id, model.name),
          })),
        });
        setError("");
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted && update === catalogUpdate.current)
          setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [provider, revision, retry]);
  useEffect(
    () =>
      subscribeModelCatalog((updatedProvider, models) => {
        if (updatedProvider !== provider) return;
        ++catalogUpdate.current;
        setLoading(false);
        setCatalog({
          provider,
          models: models.map((model) => ({
            ...model,
            name: modelDisplayName(model.id, model.name),
          })),
        });
        setError("");
      }),
    [provider],
  );
  const models = catalog.provider === provider ? catalog.models : [];
  // Only a first load without any result shows the loading text.
  const pending = loading && !error && models.length === 0;
  const configuredModel = config?.models[provider] ?? "";
  const usable = usableModels(provider, models, "chat");
  const current = configuredModel
    ? selectedAgentModel(models, configuredModel)
    : selectedAgentModel(usable, "");
  const effortInfo = (current ?? (provider === "kimi" ? usable[0] : undefined))
    ?.effortInfo;
  const fixedEffort =
    (provider === "kimi" && !effortInfo) ||
    effortInfo?.mode === "fixed" ||
    effortInfo?.mode === "unknown";
  const currentEffort =
    config?.efforts?.[provider]?.[configuredModel] ?? "medium";
  const effort = draftEffort ?? currentEffort;
  useEffect(() => {
    setDraftEffort(null);
  }, [provider, configuredModel]);
  // An API model that failed its check is never offered again.
  const options =
    current &&
    provider !== "api" &&
    provider !== "kimi" &&
    !models.some((model) => model.id === current.id)
      ? [current, ...usable]
      : usable;

  const choose = async (value: string | null) => {
    if (
      !value ||
      value === current?.id ||
      useReaderStore.getState().aiModelSaving
    )
      return;
    setAIModelSaving(true);
    try {
      const latest = await api.aiConfig();
      if (latest.primary !== provider) {
        setAIConfig(latest);
        throw new Error(t("AI 连接已改变，请重新选择模型"));
      }
      setAIConfig(
        await api.saveAIConfig({
          ...latest,
          models: { ...latest.models, [provider]: value },
        }),
      );
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setAIModelSaving(false);
    }
  };
  const chooseEffort = async (value: ReasoningEffort) => {
    if (useReaderStore.getState().aiModelSaving && !effortSaveRunning.current)
      return;
    setDraftEffort(value);
    effortQueue.current = value;
    if (effortSaveRunning.current) return;
    effortSaveRunning.current = true;
    setEffortSaving(true);
    setAIModelSaving(true);
    try {
      // Keep interaction immediate; serialize writes so an older response
      // cannot replace a more recent choice or clear an in-progress drag.
      while (effortQueue.current !== null) {
        const next = effortQueue.current;
        effortQueue.current = null;
        const latest = await api.aiConfig();
        if (
          latest.primary !== provider ||
          (latest.models[provider] ?? "") !== configuredModel
        ) {
          setAIConfig(latest);
          throw new Error(t("模型已改变，请重新选择思考强度"));
        }
        setAIConfig(
          await api.saveAIConfig({
            ...latest,
            efforts: {
              ...latest.efforts,
              [provider]: {
                ...latest.efforts?.[provider],
                [configuredModel]: next,
              },
            },
          }),
        );
        setDraftEffort((draft) => (draft === next ? null : draft));
      }
    } catch (error) {
      effortQueue.current = null;
      setDraftEffort(null);
      toast.error((error as Error).message);
    } finally {
      effortSaveRunning.current = false;
      setEffortSaving(false);
      setAIModelSaving(false);
    }
  };
  const showEffort = Boolean(current) && !fixedEffort;
  const EffortIcon = effortIcons[currentEffort];
  if (!provider)
    return (
      <Button
        className="model-select-trigger"
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={onSettings}
      >
        {t("选择模型")}
      </Button>
    );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setDraftEffort(null);
        if (next && error) setRetry((value) => value + 1);
      }}
    >
      <PopoverTrigger
        render={<Button variant="ghost" size="sm" />}
        className="model-select-trigger"
        aria-label={t("选择模型和思考强度")}
        aria-describedby={showEffort ? effortTextId : undefined}
        title={
          showEffort
            ? t("思考强度：{{effort}}", { effort: effortLabel(currentEffort) })
            : undefined
        }
        disabled={disabled}
      >
        <ProviderIcon provider={provider} size={20} />
        <span className="model-trigger-name">
          {current
            ? compactModelName(current.name)
            : pending
              ? t("加载模型…")
              : t("选择模型")}
        </span>
        {/* Effort means nothing until a model that takes one is chosen. */}
        {showEffort && (
          <>
            <EffortIcon className="model-trigger-effort" aria-hidden="true" />
            <span id={effortTextId} hidden>
              {effortLabel(currentEffort)}
            </span>
          </>
        )}
      </PopoverTrigger>
      <PopoverContent
        className="effort-panel"
        side="top"
        align="start"
        sideOffset={8}
      >
        <div className="effort-heading">
          <Zap size={16} className="effort-symbol" aria-hidden="true" />
          <PopoverTitle className="effort-title" aria-live="polite">
            {fixedEffort ? t("自动") : effortLabel(effort)}
          </PopoverTitle>
          <Button
            variant="ghost"
            size="icon"
            className="effort-reset"
            aria-label={t("恢复默认思考强度")}
            title={t("恢复默认思考强度（Medium）")}
            disabled={
              disabled ||
              fixedEffort ||
              (saving && !effortSaving) ||
              effort === "medium"
            }
            onClick={() => {
              setAnimateEffort(true);
              void chooseEffort("medium");
            }}
          >
            <RotateCcw size={16} />
          </Button>
          <Select
            value={current?.id ?? null}
            disabled={disabled || saving}
            onValueChange={(value) => void choose(value)}
          >
            <SelectTrigger
              className="effort-model-trigger shadow-none"
              aria-label={t("选择模型")}
              aria-busy={loading || saving}
            >
              {current && (
                <ProviderIcon provider={provider} model={current} size={20} />
              )}
              <SelectValue>
                {current?.name ?? (pending ? t("加载模型…") : t("选择模型"))}
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              className="model-select-menu"
              side="top"
              align="center"
              sideOffset={8}
              alignItemWithTrigger={false}
            >
              {options.map((model) => (
                <SelectItem
                  key={model.id}
                  value={model.id}
                  label={model.name}
                  className="model-select-option"
                >
                  <ProviderIcon provider={provider} model={model} size={20} />
                  <span className="model-select-name">{model.name}</span>
                </SelectItem>
              ))}
              {pending && (
                <div className="model-select-status" role="status">
                  {t("正在获取模型…")}
                </div>
              )}
              {!pending && error && (
                <div className="model-select-status" role="alert">
                  {t("{{error}}。关闭后重新打开可重试。", { error })}
                </div>
              )}
              {!pending && !error && options.length === 0 && (
                <div className="model-select-status">{t("暂无可用模型")}</div>
              )}
            </SelectContent>
          </Select>
        </div>
        <div className="effort-slider-wrap">
          <Slider
            className="effort-slider"
            min={0}
            max={3}
            step={1}
            value={[efforts.indexOf(effort)]}
            disabled={disabled || fixedEffort || (saving && !effortSaving)}
            data-instant={!animateEffort || undefined}
            style={
              {
                "--effort-position": efforts.indexOf(effort) / 3,
              } as CSSProperties
            }
            thumbLabel={t("思考强度")}
            getAriaValueText={(_, value) => effortLabel(efforts[value]!)}
            onValueChange={(value, details) => {
              setAnimateEffort(details.reason !== "keyboard");
              setDraftEffort(effortFromSlider(value));
            }}
            onValueCommitted={(value) =>
              void chooseEffort(effortFromSlider(value))
            }
          />
          <div className="effort-ticks" aria-hidden="true">
            {efforts.map((value) => (
              <span key={value} />
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The API agent's catalog carries per-model check results; reload it after
 * the address, the added models or any model check changes. */
export function catalogRevision(config: AIConfig | null | undefined) {
  if (config?.primary !== "api") return "";
  const checks = Object.entries(config.capabilities)
    .filter(([key]) => key.startsWith("api:"))
    .map(([key, value]) => `${key}@${value.checkedAt}`)
    .sort();
  return [
    config.activeAPIProfile ?? "",
    config.api.url,
    config.api.protocol ?? "auto",
    ...(config.apiModels ?? []),
    ...(config.apiDisabledModels ?? []).map((id) => `disabled:${id}`),
    ...checks,
  ].join("\n");
}

/** API models are offered only when enabled and for tasks whose checks they passed. */
export function usableModels(
  provider: string,
  models: AgentModel[],
  task: ModelTask,
) {
  if (provider !== "api") return models;
  return models.filter(
    (model) =>
      !model.disabled &&
      model.capability?.text &&
      (task !== "vision" || model.capability.vision),
  );
}
