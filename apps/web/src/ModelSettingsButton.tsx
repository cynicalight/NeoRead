import { useId, useLayoutEffect, useRef, useState } from "react";
import type {
  AgentModel,
  APIModelSettings,
  ReasoningEffort,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  PopoverTitle,
} from "@neoread/ui/components/popover";
import { ChevronRight, Plus, SlidersHorizontal, Trash2 } from "lucide-react";

import { effortLabel } from "./model-efforts";

type Props = {
  model: AgentModel;
  connectionId?: string;
  effortOnly?: boolean;
  settings?: APIModelSettings;
  disabled: boolean;
  onSave: (
    connectionId: string,
    settings: APIModelSettings,
  ) => Promise<boolean>;
};

function LevelEditor({
  level,
  override,
  enabledValue,
  onChange,
}: {
  level: ReasoningEffort;
  override?: string | null;
  enabledValue?: string;
  onChange: (value: string | null) => void;
}) {
  const group = useId();
  const [editingMapping, setEditingMapping] = useState(false);
  const value = override === undefined ? (enabledValue ?? null) : override;
  const mapped =
    typeof override === "string" &&
    (editingMapping || override !== enabledValue);
  function change(next: string | null, edit = false) {
    setEditingMapping(edit);
    onChange(next);
  }
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded px-2 py-2 text-sm hover:bg-muted focus-visible:outline-ring"
          />
        }
      >
        <span>{effortLabel(level)}</span>
        <span className="ml-auto text-muted-foreground">
          {!mapped && value !== null
            ? "启用"
            : value === null
              ? "禁用"
              : "映射 → " + (value || "请输入值")}
        </span>
        <ChevronRight size={14} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3">
        <PopoverTitle>{effortLabel(level)}</PopoverTitle>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            className="size-4 accent-[#e76e24]"
            name={group}
            checked={!mapped && value !== null}
            disabled={enabledValue === undefined}
            onChange={() => enabledValue && change(enabledValue)}
          />
          启用{" "}
          <code className="text-xs text-muted-foreground">{enabledValue}</code>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            className="size-4 accent-[#e76e24]"
            name={group}
            checked={value === null}
            onChange={() => change(null)}
          />
          禁用
        </label>
        <div className="flex items-center gap-2">
          <label className="flex shrink-0 items-center gap-2">
            <input
              type="radio"
              className="size-4 accent-[#e76e24]"
              name={group}
              checked={mapped}
              onChange={() => change(enabledValue ?? "", true)}
            />
            映射
          </label>
          <Input
            aria-label={effortLabel(level) + " 发送值"}
            className="min-w-0 font-mono"
            value={mapped ? (value ?? "") : ""}
            placeholder={enabledValue}
            onChange={(e) => change(e.target.value, true)}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function ModelSettingsButton({
  model,
  connectionId,
  effortOnly = false,
  settings,
  disabled,
  onSave,
}: Props) {
  const detected = model.detectedEffortInfo ?? model.effortInfo;
  const manual =
    !!settings?.manualEfforts?.length ||
    !detected ||
    detected.mode === "unknown";
  const presets = detected?.budgetPresets;
  const defaultWire = (level: string) =>
    presets
      ? Object.hasOwn(presets, level)
        ? String(presets[level])
        : undefined
      : (detected?.mappings?.[level] ?? level);
  const levels = [
    ...new Set([
      ...(detected?.available ?? []),
      ...Object.keys(settings?.thinkingLevelMap ?? {}),
    ]),
  ];
  const listId = useId();
  const nextRowId = useRef(0);
  const focusRow = useRef<number | null>(null);
  const [rows, setRows] = useState<{ id: number; value: string }[]>([]);
  useLayoutEffect(() => {
    if (focusRow.current !== null) {
      document.getElementById(`${listId}-${focusRow.current}`)?.focus();
      focusRow.current = null;
    }
  }, [rows, listId]);
  function insertRow(index: number) {
    const row = { id: nextRowId.current++, value: "" };
    focusRow.current = row.id;
    setRows([...rows.slice(0, index + 1), row, ...rows.slice(index + 1)]);
  }
  function removeRow(index: number) {
    const remaining = rows.filter((_, i) => i !== index);
    if (!remaining.length)
      remaining.push({ id: nextRowId.current++, value: "" });
    focusRow.current = remaining[Math.min(index, remaining.length - 1)]!.id;
    if (rows[index]!.value.trim()) setEntryEdited(true);
    setRows(remaining);
  }
  const [entryEdited, setEntryEdited] = useState(false);
  const values = rows.map((row) => row.value.trim()).filter(Boolean);
  const invalidEntry =
    manual &&
    entryEdited &&
    (values.some((v) => !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(v)) ||
      new Set(values).size !== values.length);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<APIModelSettings>({});
  const [busy, setBusy] = useState(false);
  const map = draft.thinkingLevelMap;
  const invalidMap =
    invalidEntry ||
    (!manual &&
      Object.values(map ?? {}).some(
        (value) =>
          typeof value === "string" &&
          (!value.trim() ||
            value !== value.trim() ||
            value.length > 128 ||
            (!!presets &&
              (!/^[1-9]\d*$/.test(value) || Number(value) > 2147483647))),
      ));
  const invalidLimit =
    !!draft.contextWindow &&
    !!draft.maxOutput &&
    draft.maxOutput > draft.contextWindow;
  function resetDraft(settings?: APIModelSettings) {
    // Keep discovery live when only context limits are edited.
    setDraft({ ...settings });
    setEntryEdited(false);
    const legacy = settings?.thinkingLevelMap
      ? (model.effortInfo?.available ?? []).map(
          (id) => model.effortInfo?.mappings?.[id] ?? id,
        )
      : [];
    const saved = settings?.manualEfforts ?? [...new Set(legacy)];
    setRows(
      (saved.length ? saved : [""]).map((value) => ({
        id: nextRowId.current++,
        value,
      })),
    );
  }
  function changeLevel(level: ReasoningEffort, value: string | null) {
    setDraft((prev) => ({
      ...prev,
      thinkingLevelMap: {
        ...prev.thinkingLevelMap,
        [level]: value,
      },
    }));
  }
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={disabled || !connectionId}
        aria-label={(effortOnly ? "填写思考档位 " : "模型设置 ") + model.id}
        onClick={() => {
          resetDraft(settings);
          setOpen(true);
        }}
      >
        <SlidersHorizontal size={15} />
        {effortOnly ? "填写档位" : "模型设置"}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{effortOnly ? "思考档位" : "模型设置"}</DialogTitle>
          </DialogHeader>
          <p className="break-all text-sm text-muted-foreground">{model.id}</p>
          <form
            className="grid gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!connectionId || invalidMap || invalidLimit || busy) return;
              setBusy(true);
              try {
                const next =
                  manual && entryEdited
                    ? {
                        ...draft,
                        thinkingLevelMap: undefined,
                        manualEfforts: values.length ? values : undefined,
                      }
                    : draft;
                if (await onSave(connectionId, next)) setOpen(false);
              } finally {
                setBusy(false);
              }
            }}
          >
            {!effortOnly && (
              <div className="grid grid-cols-2 gap-3">
                {(["contextWindow", "maxOutput"] as const).map(
                  (field, index) => (
                    <label key={field} className="grid gap-1 text-sm">
                      {index === 0
                        ? "上下文窗口（tokens）"
                        : "最大输出（tokens）"}
                      <Input
                        type="number"
                        min={1}
                        max={2147483647}
                        step={1}
                        placeholder="自动"
                        value={draft[field] ?? ""}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            [field]:
                              e.target.value === ""
                                ? undefined
                                : Number(e.target.value),
                          })
                        }
                      />
                    </label>
                  ),
                )}
              </div>
            )}
            {invalidLimit && (
              <p role="alert" className="text-sm text-destructive">
                最大输出不能超过上下文窗口。
              </p>
            )}
            <fieldset>
              <legend className="mb-1 text-sm font-medium">思考档位</legend>
              {manual ? (
                <ol className="grid gap-1.5" aria-label="思考档位，从低到高">
                  {rows.map((row, index) => (
                    <li key={row.id} className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="w-6 shrink-0 text-right text-sm tabular-nums text-muted-foreground"
                      >
                        {index + 1}.
                      </span>
                      <Input
                        id={`${listId}-${row.id}`}
                        aria-label={`第 ${index + 1} 个思考档位`}
                        className="min-w-0 flex-1"
                        placeholder="填写档位值"
                        value={row.value}
                        onChange={(event) => {
                          const value = event.target.value;
                          setRows(
                            rows.map((item) =>
                              item.id === row.id ? { ...item, value } : item,
                            ),
                          );
                          setEntryEdited(true);
                        }}
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`在第 ${index + 1} 行后添加档位`}
                        title="在下方添加档位"
                        onClick={() => insertRow(index)}
                      >
                        <Plus />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="destructive-ghost"
                        aria-label={`删除第 ${index + 1} 个档位`}
                        title="删除档位"
                        disabled={rows.length === 1 && !row.value}
                        onClick={() => removeRow(index)}
                      >
                        <Trash2 />
                      </Button>
                    </li>
                  ))}
                </ol>
              ) : levels.length === 0 ? (
                <span className="text-sm text-muted-foreground">
                  固定／自动
                </span>
              ) : (
                <div className="divide-y">
                  {levels.map((level) => (
                    <LevelEditor
                      key={level}
                      level={level}
                      override={map?.[level]}
                      enabledValue={defaultWire(level)}
                      onChange={(value) => changeLevel(level, value)}
                    />
                  ))}
                </div>
              )}
            </fieldset>
            {invalidMap && (
              <p role="alert" className="text-sm text-destructive">
                {manual
                  ? "请填写有效且不重复的档位值。"
                  : "请填写有效的发送值。"}
              </p>
            )}
            <div className="flex justify-between">
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => resetDraft()}
              >
                恢复默认设置
              </Button>
              <Button
                type="submit"
                disabled={invalidMap || invalidLimit || busy}
              >
                保存
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
