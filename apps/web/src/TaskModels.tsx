import { loadModelCatalog, subscribeModelCatalog } from "./model-catalog";
import { useEffect, useState } from "react";
import { api } from "@neoread/api";
import type {
  AIConfig,
  AgentModel,
  ModelTask,
  ReasoningEffort,
} from "@neoread/core";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@neoread/ui/components/select";
import { toast } from "sonner";
import {
  catalogRevision,
  effortLabel,
  usableModels,
  efforts,
  modelDisplayName,
  selectedAgentModel,
} from "./ModelSelector";
import { useReaderStore } from "./store";
import { ProviderIcon } from "./ProviderIdentity";
import { t } from "./i18n";

const AUTO = "__auto__";
type SettingTask = ModelTask | "readingLevels";
const tasks = (): [SettingTask, string][] => [
  ["chat", t("问答")],
  ["translation", t("翻译")],
  ["readingLevels", t("分层提炼")],
];
// Only the API agent sends images to a separately chosen model.
const apiTasks = (): [SettingTask, string][] => [
  ...tasks(),
  ["vision", t("图片")],
];
const fields = {
  chat: { models: "models", efforts: "efforts" },
  translation: { models: "translationModels", efforts: "translationEfforts" },
  readingLevels: {
    models: "readingLevelModels",
    efforts: "readingLevelEfforts",
  },
  vision: { models: "visionModels", efforts: "visionEfforts" },
} as const;

export function taskChoice(config: AIConfig, task: SettingTask) {
  const provider = config.primary;
  const model = config[fields[task].models]?.[provider] ?? "";
  const effort = config[fields[task].efforts]?.[provider]?.[model] ?? "medium";
  return { model, effort };
}

export function TaskModels({
  disabled,
  onAPIModelsLoaded,
  refreshKey = 0,
}: {
  disabled: boolean;
  refreshKey?: number;
  onAPIModelsLoaded?: (models: AgentModel[]) => void;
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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [openPicker, setOpenPicker] = useState("");
  useEffect(() => {
    if (provider !== "kimi") return;
    return subscribeModelCatalog((source, models) => {
      if (source !== provider) return;
      setCatalog({ provider, models });
      setError("");
    });
  }, [provider]);
  useEffect(() => {
    if (!provider) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void loadModelCatalog(
      provider,
      controller.signal,
      !!openPicker,
      !openPicker,
    )
      .then((models) => {
        if (!controller.signal.aborted && provider !== "kimi") {
          if (provider === "api") onAPIModelsLoaded?.(models);
          setCatalog({
            provider,
            models: models.map((model) => ({
              ...model,
              name: modelDisplayName(model.id, model.name),
            })),
          });
        }
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [provider, revision, openPicker, onAPIModelsLoaded, refreshKey]);
  if (!config || !provider) return null;
  const models = catalog.provider === provider ? catalog.models : [];

  const save = async (change: (latest: AIConfig) => AIConfig) => {
    if (useReaderStore.getState().aiModelSaving) return;
    setAIModelSaving(true);
    try {
      const latest = await api.aiConfig();
      if (latest.primary !== provider) {
        setAIConfig(latest);
        throw new Error(t("AI 连接已改变，请重新选择模型"));
      }
      setAIConfig(await api.saveAIConfig(change(latest)));
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setAIModelSaving(false);
    }
  };
  const chooseModel = (task: SettingTask, value: string) =>
    save((latest) => {
      const key = fields[task].models;
      return {
        ...latest,
        [key]: { ...latest[key], [provider]: value === AUTO ? "" : value },
      };
    });
  const chooseEffort = (
    task: SettingTask,
    model: string,
    value: ReasoningEffort,
  ) =>
    save((latest) => {
      if ((latest[fields[task].models]?.[provider] ?? "") !== model)
        throw new Error(t("模型已改变，请重新选择思考强度"));
      const key = fields[task].efforts;
      return {
        ...latest,
        [key]: {
          ...latest[key],
          [provider]: { ...latest[key]?.[provider], [model]: value },
        },
      };
    });

  const untested = models.some((m) => !m.disabled && !m.capability);
  const noVision =
    provider === "api" &&
    !loading &&
    !error &&
    models.length > 0 &&
    !untested &&
    usableModels(provider, models, "vision").length === 0;
  return (
    <div className="flex flex-col gap-2">
      {(provider === "api" ? apiTasks() : tasks()).map(([task, label]) => {
        const { model, effort } = taskChoice(config, task);
        const insights = task === "readingLevels";
        const follow = insights && !model;
        const capability = insights ? "chat" : task;
        const usable = usableModels(provider, models, capability);
        const recommended = insights
          ? undefined
          : selectedAgentModel(usable, "", capability);
        const current = model
          ? selectedAgentModel(models, model, capability)
          : null;
        // API choices list only models that passed this task's check.
        const unavailable =
          provider === "api" &&
          !!current &&
          !usable.some((m) => m.id === current.id);
        const empty =
          (provider === "api" || provider === "kimi") &&
          !loading &&
          !error &&
          usable.length === 0;
        const defaultLabel = insights
          ? t("跟随问答")
          : (recommended?.name ??
            (!empty
              ? t("默认模型")
              : provider === "api" && untested
                ? t("等待检测")
                : t("无可用模型")));
        const effortInfo = (
          current ??
          recommended ??
          (provider === "kimi" ? usable[0] : undefined)
        )?.effortInfo;
        const fixedEffort =
          (provider === "kimi" && !effortInfo) ||
          effortInfo?.mode === "fixed" ||
          effortInfo?.mode === "unknown";
        const options =
          current &&
          provider !== "api" &&
          provider !== "kimi" &&
          !models.some((m) => m.id === current.id)
            ? [current, ...usable]
            : usable;
        return (
          <div key={task}>
            <div className="flex items-center gap-2">
              <span
                className="w-20 shrink-0 text-sm"
                id={`${task}-model-label`}
              >
                {label}
              </span>
              <Select
                onOpenChange={(open) => {
                  setOpenPicker(open ? task : "");
                }}
                value={current?.id ?? recommended?.id ?? AUTO}
                disabled={disabled || saving}
                onValueChange={(value) =>
                  value &&
                  void chooseModel(
                    task,
                    value === recommended?.id ? AUTO : value,
                  )
                }
              >
                <SelectTrigger
                  className="min-w-0 flex-1"
                  aria-label={t("{{label}}模型", { label })}
                  aria-busy={loading || saving}
                >
                  {(current ?? recommended) && (
                    <ProviderIcon
                      provider={provider}
                      model={current ?? recommended}
                      size={20}
                    />
                  )}
                  <SelectValue>
                    {current
                      ? `${current.name}${unavailable ? t("（未通过检测）") : provider === "kimi" && !loading && !models.includes(current) ? t("（不可用）") : ""}`
                      : loading
                        ? t("加载模型…")
                        : defaultLabel}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="start" alignItemWithTrigger={false}>
                  {(insights || (!recommended && !empty)) && (
                    <SelectItem value={AUTO} label={defaultLabel}>
                      {defaultLabel}
                    </SelectItem>
                  )}
                  {options.map((m) => (
                    <SelectItem
                      key={m.id}
                      value={m.id}
                      label={m.name}
                      aria-label={m.name}
                    >
                      <ProviderIcon provider={provider} model={m} size={20} />
                      {m.name}
                    </SelectItem>
                  ))}
                  {!loading && error && (
                    <div
                      className="px-2 py-1.5 text-xs text-muted-foreground"
                      role="alert"
                    >
                      {error}
                    </div>
                  )}
                </SelectContent>
              </Select>
              <Select
                value={effort}
                disabled={
                  disabled ||
                  saving ||
                  follow ||
                  fixedEffort ||
                  (empty && !current)
                }
                onValueChange={(value) =>
                  value && void chooseEffort(task, model, value)
                }
              >
                <SelectTrigger
                  className="w-28"
                  aria-label={t("{{label}}思考强度", { label })}
                >
                  <SelectValue>
                    {follow
                      ? t("跟随问答")
                      : fixedEffort
                        ? t("固定／自动")
                        : effortLabel(effort)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {efforts.map((value) => (
                    <SelectItem key={value} value={value}>
                      {effortLabel(value)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        );
      })}
      {noVision && (
        <p className="text-xs text-muted-foreground" role="status">
          {t(
            "此 API Key 没有通过图片理解检测的模型，公式识别与图片提问不可用。",
          )}
        </p>
      )}
    </div>
  );
}
