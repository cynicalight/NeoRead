import { loadModelCatalog } from "./model-catalog";
import { useEffect, useRef, useState } from "react";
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
  usableModels,
  modelDisplayName,
  selectedAgentModel,
} from "./ModelSelector";
import { useReaderStore } from "./store";
import { EffortSlider } from "./EffortSlider";
import {
  effortLabel,
  modelEffortSelection,
  effectiveModel,
} from "./model-efforts";
import { ProviderIcon } from "./ProviderIdentity";

const AUTO = "__auto__";
const tasks: [ModelTask, string][] = [
  ["chat", "问答"],
  ["translation", "翻译"],
];
// Only the API agent sends images to a separately chosen model.
const apiTasks: [ModelTask, string][] = [...tasks, ["vision", "图片"]];
const fields = {
  chat: { models: "models", efforts: "efforts" },
  translation: { models: "translationModels", efforts: "translationEfforts" },
  vision: { models: "visionModels", efforts: "visionEfforts" },
} as const;

export function taskChoice(config: AIConfig, task: ModelTask) {
  const provider = config.primary;
  const model = effectiveModel(
    config,
    provider,
    config[fields[task].models]?.[provider],
  );
  const effort = config[fields[task].efforts]?.[provider]?.[model];
  return { model, effort };
}

function TaskEffortSlider({
  levels,
  saved,
  label,
  disabled,
  fixed,
  save,
}: {
  levels: ReasoningEffort[];
  saved: ReasoningEffort;
  label: string;
  disabled: boolean;
  fixed: boolean;
  save: (value: ReasoningEffort) => Promise<void>;
}) {
  const [draft, setDraft] = useState<ReasoningEffort | null>(null);
  const value = draft && levels.includes(draft) ? draft : saved;
  if (fixed || !levels.length)
    return (
      <span className="text-xs text-muted-foreground" aria-label={label}>
        固定／自动
      </span>
    );
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0 flex-1">
        <EffortSlider
          levels={levels}
          effort={value}
          label={label}

          disabled={disabled}
          onChange={setDraft}
          onCommit={async (next) => {
            try {
              await save(next);
            } finally {
              setDraft(null);
            }
          }}
        />
      </div>
      <span className="w-12 text-end text-xs">{effortLabel(value)}</span>
    </div>
  );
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
  const lastRevision = useRef(revision);
  const [catalog, setCatalog] = useState<{
    provider: string;
    models: AgentModel[];
  }>({ provider: "", models: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [openPicker, setOpenPicker] = useState("");
  useEffect(() => {
    if (!provider) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const readOnly =
      !openPicker &&
      (!lastRevision.current || lastRevision.current === revision);
    lastRevision.current = revision;
    void loadModelCatalog(provider, controller.signal, !!openPicker, readOnly)
      .then((models) => {
        if (!controller.signal.aborted) {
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
      if (
        latest.primary !== provider ||
        (provider === "api" &&
          latest.activeAPIProfile !== config.activeAPIProfile)
      ) {
        setAIConfig(latest);
        throw new Error("AI 连接已改变，请重新选择模型");
      }
      setAIConfig(await api.saveAIConfig(change(latest)));
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setAIModelSaving(false);
    }
  };
  const chooseModel = (task: ModelTask, value: string) =>
    save((latest) => {
      const key = fields[task].models;
      return {
        ...latest,
        [key]: { ...latest[key], [provider]: value === AUTO ? "" : value },
      };
    });
  const chooseEffort = (
    task: ModelTask,
    model: string,
    value: ReasoningEffort,
  ) =>
    save((latest) => {
      if (
        effectiveModel(
          latest,
          provider,
          latest[fields[task].models]?.[provider],
        ) !== model
      )
        throw new Error("模型已改变，请重新选择思考强度");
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
      {(provider === "api" ? apiTasks : tasks).map(([task, label]) => {
        const { model, effort: savedEffort } = taskChoice(config, task);
        const usable = usableModels(provider, models, task);
        const recommended = selectedAgentModel(usable, "", task);
        const current = model ? selectedAgentModel(models, model, task) : null;
        // API choices list only models that passed this task's check.
        const unavailable =
          provider === "api" &&
          !!current &&
          !usable.some((m) => m.id === current.id);
        const empty =
          provider === "api" && !loading && !error && usable.length === 0;
        const defaultLabel =
          recommended?.name ??
          (!empty ? "默认模型" : untested ? "等待检测" : "无可用模型");
        const selected = current ?? recommended;
        const modelId = selected?.id;
        const {
          levels,
          active: effort,
          fixed: fixedEffort,
        } = modelEffortSelection(selected, savedEffort);
        const options =
          current &&
          provider !== "api" &&
          !models.some((m) => m.id === current.id)
            ? [current, ...usable]
            : usable;
        return (
          <div key={task}>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="w-10 shrink-0 text-sm"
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
                  aria-label={`${label}模型`}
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
                      ? `${current.name}${unavailable ? "（未通过检测）" : ""}`
                      : loading
                        ? "加载模型…"
                        : defaultLabel}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="start" alignItemWithTrigger={false}>
                  {!recommended && !empty && (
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
              <div className="w-full min-w-0 pl-12 sm:w-44 sm:pl-0">
                <TaskEffortSlider
                  key={JSON.stringify([
                    provider,
                    config.activeAPIProfile,
                    modelId,
                    model,
                  ])}
                  levels={levels}
                  saved={effort}
                  label={`${label}思考强度`}
                  fixed={fixedEffort}
                  disabled={disabled || saving || (empty && !current)}
                  save={(value) => chooseEffort(task, model, value)}
                />
              </div>
            </div>
          </div>
        );
      })}
      {noVision && (
        <p className="text-xs text-muted-foreground" role="status">
          此 API Key 没有通过图片理解检测的模型，公式识别与图片提问不可用。
        </p>
      )}
    </div>
  );
}
