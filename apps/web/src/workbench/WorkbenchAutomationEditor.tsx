import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { SearchInput } from "../SearchInput";
import { X } from "lucide-react";
import { api } from "@neoread/api";
import type {
  AgentModel,
  AIConfig,
  LibraryMode,
  Document,
  WorkbenchAutomationInput,
  WorkbenchAutomationRule,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import { Textarea } from "@neoread/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { providerLabel } from "../ProviderIdentity";
import { LibraryIcon, libraryModes } from "../LibraryModeSwitcher";
import { pickedStyle } from "../picked";
import { DeliveryError } from "./WorkbenchArtifacts";
import { WorkbenchSelect } from "./WorkbenchSelect";
import {
  ruleFor,
  ruleKinds,
  weekdays,
  type AutomationWorkspace,
} from "./workbench-automation-config";
import { t } from "../i18n";

function WorkbenchScopePicker({
  value,
  onChange,
  disabled,
}: {
  value: LibraryMode[];
  onChange: (value: LibraryMode[]) => void;
  disabled?: boolean;
}) {
  return (
    <ToggleGroup
      multiple
      variant="outline"
      size="sm"
      value={value}
      onValueChange={(next) => {
        const libraries = next.filter(
          (library): library is LibraryMode =>
            library === "books" || library === "papers",
        );
        if (libraries.length) onChange(libraries);
      }}
      aria-label={t("资料库范围")}
    >
      {(["books", "papers"] as const).map((library) => (
        <ToggleGroupItem
          key={library}
          value={library}
          disabled={disabled}
          className={`${pickedStyle} rounded-full`}
          aria-label={libraryModes[library].label}
        >
          <LibraryIcon library={library} />
          {libraryModes[library].short}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

const ruleKindOptions = () =>
  (["once", "daily", "weekly", "monthly", "paper-import"] as const).map(
    (kind) => [kind, ruleKinds()[kind]] as const,
  );

export function WorkbenchAutomationEditor({
  initial,
  editing,
  workspaces,
  documents,
  config,
  onSave,
  onDraftChange,
  saveStatus,
  onClose,
}: {
  initial: WorkbenchAutomationInput;
  editing?: boolean;
  workspaces: AutomationWorkspace[];
  documents: Document[];
  config?: AIConfig;
  onSave: (input: WorkbenchAutomationInput) => Promise<void>;
  onDraftChange?: (draft: WorkbenchAutomationInput) => void;
  saveStatus?: { pending: true } | { error: string };
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const lastReportedDraft = useRef(initial);
  useEffect(() => {
    if (lastReportedDraft.current === draft) return;
    lastReportedDraft.current = draft;
    onDraftChange?.(draft);
  }, [draft, onDraftChange]);
  const [localError, setLocalError] = useState("");
  const [localSaving, setLocalSaving] = useState(false);
  const error =
    saveStatus && "error" in saveStatus ? saveStatus.error : localError;
  const saving = localSaving || !!(saveStatus && "pending" in saveStatus);
  const savingRef = useRef(false);
  const [modelCatalog, setModelCatalog] = useState<{
    provider: string;
    attempt: number;
    models?: AgentModel[];
    error?: string;
  }>();
  const [modelAttempt, setModelAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [showDocuments, setShowDocuments] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => nameInput.current?.focus(), []);
  const headingId = useId();
  const triggerHeadingId = useId();
  const scopeHeadingId = useId();
  const timeZonesId = useId();
  const timeZones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);
  const patch = (change: Partial<WorkbenchAutomationInput>) =>
    setDraft((value) => ({ ...value, ...change }));
  const patchRule = (change: Partial<WorkbenchAutomationRule>) =>
    setDraft((value) => ({ ...value, rule: { ...value.rule, ...change } }));
  const { provider, model, rule } = draft;
  useEffect(() => {
    if (!provider) return;
    const controller = new AbortController();
    void api
      .agentModels(provider, controller.signal, false, true)
      .then((catalog) => {
        if (!controller.signal.aborted)
          setModelCatalog({
            provider,
            attempt: modelAttempt,
            models: catalog.filter(
              (item) => provider !== "api" || item.capability?.text,
            ),
          });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setModelCatalog({
            provider,
            attempt: modelAttempt,
            error: error instanceof Error ? error.message : t("未知错误"),
          });
      });
    return () => controller.abort();
  }, [provider, modelAttempt]);
  const currentCatalog =
    modelCatalog?.provider === provider && modelCatalog.attempt === modelAttempt
      ? modelCatalog
      : undefined;
  const models = currentCatalog?.models ?? [];
  const modelsError = currentCatalog?.error;
  const workspaceId = draft.workspaceId ?? "";
  const workspaceOptions: [string, string][] = [
    ["", t("不访问工作区")],
    ...workspaces.map((item): [string, string] => [item.id, item.name]),
  ];
  const unavailableWorkspace =
    !!workspaceId && !workspaces.some((item) => item.id === workspaceId);
  if (unavailableWorkspace)
    workspaceOptions.unshift([workspaceId, t("所选工作区不可用")]);
  const providers = Object.entries(config?.capabilities ?? {})
    .filter(([, capability]) => capability.text)
    .map(([id]) => id);
  if (config?.primary && !providers.includes(config.primary))
    providers.unshift(config.primary);
  if (provider && !providers.includes(provider)) providers.unshift(provider);
  const providerOptions: [string, string][] = providers.map((id) => [
    id,
    providerLabel(id),
  ]);
  if (!provider) providerOptions.unshift(["", t("选择已配置的提供方")]);
  const modelOptions: [string, string][] = [
    ["", t("使用提供方默认设置")],
    ...models.map((item): [string, string] => [item.id, item.name]),
  ];
  if (model && !models.some((item) => item.id === model))
    modelOptions.push([model, model]);
  const selectedIds = draft.documentIds ?? [];
  const documentsById = new Map(documents.map((item) => [item.id, item]));
  const validDocument = (id: string) => {
    const item = documentsById.get(id);
    return item && !item.deletedAt && draft.libraries.includes(item.library);
  };
  const invalidDocuments = selectedIds.some((id) => !validDocument(id));
  const matches = showDocuments
    ? documents.filter(
        (item) =>
          validDocument(item.id) &&
          `${item.title} ${item.author} ${item.tags.join(" ")}`
            .toLocaleLowerCase()
            .includes(query.trim().toLocaleLowerCase()),
      )
    : [];
  const toggleDocument = (id: string) =>
    patch({
      documentIds: selectedIds.includes(id)
        ? selectedIds.filter((value) => value !== id)
        : [...selectedIds, id],
    });
  const chosenDays = rule.weekdays ?? [];
  const importNeedsPapers =
    rule.kind === "paper-import" && !draft.libraries.includes("papers");
  const validRule =
    !!rule.timeZone.trim() &&
    (rule.kind === "paper-import"
      ? !importNeedsPapers
      : rule.kind === "once"
        ? !!rule.at
        : !!rule.time &&
          (rule.kind !== "weekly" || chosenDays.length > 0) &&
          (rule.kind !== "monthly" ||
            (!!rule.dayOfMonth &&
              rule.dayOfMonth >= 1 &&
              rule.dayOfMonth <= 31)));
  const valid =
    draft.prompt.trim() &&
    draft.name.trim() &&
    provider &&
    validRule &&
    !invalidDocuments &&
    !unavailableWorkspace;
  const save = async () => {
    if (savingRef.current || saving || !valid) return;
    savingRef.current = true;
    setLocalSaving(true);
    setLocalError("");
    try {
      await onSave({
        name: draft.name.trim(),
        prompt: draft.prompt.trim(),
        workspaceId,
        provider,
        model: model ?? "",
        libraries: draft.libraries,
        documentIds: selectedIds,
        target: draft.target,
        rule: { ...rule, timeZone: rule.timeZone.trim() },
      });
    } catch (error) {
      setLocalError(
        error instanceof Error ? error.message : t("无法保存自动化任务。"),
      );
    } finally {
      savingRef.current = false;
      setLocalSaving(false);
    }
  };
  const close = () => {
    if (!savingRef.current && !saving) onClose();
  };

  return (
    <form
      className="workbench-automation-editor"
      aria-labelledby={headingId}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="workbench-catalog-detail-bar">
        <h2 id={headingId}>
          {editing ? t("编辑自动化任务") : t("新建自动化任务")}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("关闭任务编辑")}
          disabled={saving}
          onClick={close}
        >
          <X />
        </Button>
      </header>

      <div className="workbench-catalog-detail-scroll">
        <div className="workbench-automation-editor-section">
          <Field name={t("任务名称")}>
            <Input
              ref={nameInput}
              aria-label={t("任务名称")}
              maxLength={80}
              value={draft.name}
              onChange={(event) => patch({ name: event.target.value })}
            />
          </Field>
          <Field name={t("任务指令")}>
            <Textarea
              aria-label={t("任务指令")}
              rows={4}
              value={draft.prompt}
              onChange={(event) => patch({ prompt: event.target.value })}
            />
          </Field>
        </div>

        <section
          className="workbench-automation-editor-section"
          aria-labelledby={triggerHeadingId}
        >
          <h3 id={triggerHeadingId}>{t("触发规则")}</h3>
          <div className="workbench-automation-editor-grid">
            <Field name={t("触发方式")}>
              <WorkbenchSelect
                label={t("触发方式")}
                value={rule.kind}
                options={ruleKindOptions()}
                onChange={(kind) =>
                  patch({ rule: ruleFor(kind, rule.timeZone) })
                }
              />
            </Field>
            <Field name={t("时区")}>
              <Input
                aria-label={t("时区")}
                list={timeZonesId}
                value={rule.timeZone}
                onChange={(event) =>
                  patchRule({ timeZone: event.target.value })
                }
              />
              <datalist id={timeZonesId}>
                <option value="UTC" />
                {timeZones.map((zone) => (
                  <option key={zone} value={zone} />
                ))}
              </datalist>
            </Field>
          </div>
          {rule.kind === "once" && (
            <Field name={t("执行日期与时间")}>
              <Input
                aria-label={t("执行日期与时间")}
                type="datetime-local"
                value={rule.at ?? ""}
                onChange={(event) => patchRule({ at: event.target.value })}
              />
            </Field>
          )}
          {rule.kind !== "once" && rule.kind !== "paper-import" && (
            <div className="workbench-automation-editor-grid">
              <Field name={t("执行时间")}>
                <Input
                  aria-label={t("执行时间")}
                  type="time"
                  value={rule.time ?? ""}
                  onChange={(event) => patchRule({ time: event.target.value })}
                />
              </Field>
              {rule.kind === "monthly" && (
                <Field name={t("每月日期")}>
                  <Input
                    aria-label={t("每月日期")}
                    type="number"
                    min={1}
                    max={31}
                    value={rule.dayOfMonth ?? ""}
                    onChange={(event) =>
                      patchRule({
                        dayOfMonth: event.target.valueAsNumber || undefined,
                      })
                    }
                  />
                </Field>
              )}
            </div>
          )}
          {rule.kind === "weekly" && (
            <Field name={t("执行星期")}>
              <ToggleGroup
                aria-label={t("执行星期")}
                multiple
                variant="outline"
                size="sm"
                value={chosenDays.map(String)}
                onValueChange={(values) =>
                  patchRule({
                    weekdays: values.map(Number).sort((a, b) => a - b),
                  })
                }
              >
                {weekdays().map((day, index) => (
                  <ToggleGroupItem key={day} value={String(index + 1)}>
                    {day}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
          )}
          <p className="text-xs text-muted-foreground">
            {rule.kind === "paper-import"
              ? t("应用运行时，新论文成功导入文库后触发。")
              : t("应用关闭期间错过的触发不会补跑。")}
            {rule.kind === "monthly" &&
              t("如果当月没有所选日期，则在该月最后一天运行。")}
          </p>
          {importNeedsPapers && (
            <p role="alert" className="text-xs text-destructive">
              {t("论文导入触发需要在资料库范围内启用文库。")}
            </p>
          )}
        </section>

        <section
          className="workbench-automation-editor-section"
          aria-labelledby={scopeHeadingId}
        >
          <h3 id={scopeHeadingId}>{t("执行设置")}</h3>
          <p className="text-xs text-muted-foreground">
            {t("自动化使用独立的只读会话。")}
          </p>
          <div className="workbench-automation-editor-grid">
            <Field name={t("工作区")}>
              <WorkbenchSelect
                label={t("工作区")}
                value={workspaceId}
                options={workspaceOptions}
                onChange={(workspaceId) => patch({ workspaceId })}
              />
            </Field>
            <Field name={t("对话方式")}>
              <WorkbenchSelect
                label={t("对话方式")}
                value={draft.target}
                options={[
                  ["reuse", t("复用任务专用会话")],
                  ["new", t("每次新建会话")],
                ]}
                onChange={(target) => patch({ target })}
              />
            </Field>
          </div>
          <Field name={t("资料库范围")}>
            <WorkbenchScopePicker
              value={draft.libraries}
              onChange={(libraries) =>
                patch({
                  libraries,
                  documentIds: selectedIds.filter((id) => {
                    const item = documentsById.get(id);
                    return !item || libraries.includes(item.library);
                  }),
                })
              }
            />
          </Field>
          <div className="grid gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="justify-self-start"
              aria-expanded={showDocuments}
              onClick={() => setShowDocuments(!showDocuments)}
            >
              {t("指定文档（可选）")}
            </Button>
            {selectedIds.length > 0 && (
              <ul
                aria-label={t("已指定文档")}
                className="flex min-w-0 flex-wrap gap-1.5"
              >
                {selectedIds.map((id) => {
                  const title = documentsById.get(id)?.title || t("已移除文档");
                  return (
                    <li key={id} className="min-w-0 max-w-full">
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        className="max-w-full"
                        aria-label={t("移除《{{title}}》", { title })}
                        onClick={() => toggleDocument(id)}
                      >
                        <span className="truncate">
                          {title}
                          {!validDocument(id) && t("（不可用）")}
                        </span>
                        <X />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
            {invalidDocuments && (
              <p role="alert" className="text-xs text-destructive">
                {t("请移除不可用的文档后保存。")}
              </p>
            )}
            {showDocuments && (
              <div className="grid gap-2">
                <SearchInput
                  icon
                  aria-label={t("搜索文档")}
                  placeholder={t("搜索标题、作者或标签")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onClear={() => setQuery("")}
                />
                {matches.length ? (
                  <div
                    className="grid max-h-40 gap-1 overflow-auto"
                    role="group"
                    aria-label={t("可选文档")}
                  >
                    {matches.map((item) => (
                      <Button
                        key={item.id}
                        type="button"
                        size="sm"
                        variant={
                          selectedIds.includes(item.id) ? "secondary" : "ghost"
                        }
                        className="justify-start"
                        aria-pressed={selectedIds.includes(item.id)}
                        onClick={() => toggleDocument(item.id)}
                      >
                        <span className="truncate">{item.title}</span>
                      </Button>
                    ))}
                  </div>
                ) : (
                  <p role="status" className="text-xs text-muted-foreground">
                    {t("没有匹配的文档")}
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="workbench-automation-editor-grid">
            <Field name={t("提供方")}>
              <WorkbenchSelect
                label={t("提供方")}
                value={provider}
                options={providerOptions}
                onChange={(nextProvider) => {
                  if (nextProvider !== provider)
                    setModelAttempt((value) => value + 1);
                  patch({
                    provider: nextProvider,
                    model: config?.models[nextProvider] ?? "",
                  });
                }}
              />
            </Field>
            <Field name={t("模型")}>
              <WorkbenchSelect
                label={t("模型")}
                value={model ?? ""}
                options={modelOptions}
                disabled={!provider}
                onChange={(model) => patch({ model })}
              />
            </Field>
          </div>
          {modelsError && (
            <DeliveryError
              error={t("无法读取模型列表：{{error}}", { error: modelsError })}
              retry={() => setModelAttempt((value) => value + 1)}
            />
          )}
        </section>
      </div>

      <footer className="workbench-automation-editor-footer">
        {error && <DeliveryError error={error} />}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={close}
          >
            {t("取消")}
          </Button>
          <Button type="submit" disabled={!valid || saving}>
            {saving ? t("正在保存…") : t("保存")}
          </Button>
        </div>
      </footer>
    </form>
  );
}

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <span className="text-xs font-medium">{name}</span>
      {children}
    </div>
  );
}
