import { t } from "../i18n";
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { Document } from "@neoread/core";
import { Popover } from "@neoread/ui/components/popover";
import { PopoverListbox } from "@neoread/ui/components/popover-listbox";
import { useReaderStore } from "../store";
import { addMention, mentionAt, mentionOptions } from "./mentions";
import { workbenchDocumentLimit } from "./composer-store";
import type { WorkbenchDraft } from "./WorkbenchComposer";

export function useMentions(
  documents: Document[],
  draft: WorkbenchDraft,
  onChange: (draft: WorkbenchDraft) => void,
  busy: boolean,
) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const restore = useRef<number | null>(null);
  const [cursor, setCursor] = useState<{
    text: string;
    caret: number;
    mention: NonNullable<ReturnType<typeof mentionAt>>;
    open: boolean;
  }>();
  const [index, setIndex] = useState(0);
  const prefs = useReaderStore((s) => s.libraryPreferences);
  const trigger = !busy && cursor?.open && cursor.text === draft.prompt
    ? cursor.mention
    : undefined;
  const options = useMemo(
    () =>
      trigger ? mentionOptions(documents, draft.libraries, prefs, trigger) : [],
    [documents, draft.libraries, prefs, trigger],
  );
  const active = Math.min(index, options.length - 1);
  const close = () => setCursor((old) => old?.open ? { ...old, open: false } : old);
  useLayoutEffect(() => {
    if (restore.current === null) return;
    input.current?.focus();
    input.current?.setSelectionRange(restore.current, restore.current);
    restore.current = null;
  }, [draft.prompt]);
  useLayoutEffect(() => {
    if (trigger)
      document
        .getElementById(id + "-" + active)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [trigger, active, id]);

  function choose(i: number) {
    if (!trigger || !options[i]) return;
    const next = addMention(draft, trigger, options[i]);
    if (!next) return;
    restore.current = trigger.start;
    setCursor(undefined);
    onChange(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !trigger ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (
      options.length &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      event.preventDefault();
      setIndex(
        (active + (event.key === "ArrowDown" ? 1 : -1) + options.length) %
          options.length,
      );
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) choose(active);
    }
  }

  return {
    field: {
      ref: input,
      "aria-controls": trigger ? id : undefined,
      "aria-activedescendant":
        trigger && active >= 0 ? id + "-" + active : undefined,
      "aria-autocomplete": "list" as const,
      onChange: ({ currentTarget }: React.ChangeEvent<HTMLTextAreaElement>) => {
        const { value, selectionStart } = currentTarget;
        let mention = mentionAt(value, selectionStart);
        // A correction inside a previously typed mention leaves part of the
        // query to the right of the caret. Never consume the original suffix.
        if (mention && cursor?.text === draft.prompt && cursor.mention.start === mention.start) {
          const suffix = cursor.text.slice(cursor.mention.end);
          const end = value.length - suffix.length;
          if (end > selectionStart && value.endsWith(suffix)) {
            const full = mentionAt(value, end);
            if (full?.start === mention.start) mention = full;
          }
        }
        setCursor(mention ? { text: value, caret: selectionStart, mention, open: true } : undefined);
        setIndex(0);
        onChange({ ...draft, prompt: value });
      },
      onSelect: ({
        currentTarget,
      }: React.SyntheticEvent<HTMLTextAreaElement>) => {
        const { value, selectionStart, selectionEnd } = currentTarget;
        if (
          cursor?.text === value &&
          (selectionStart !== cursor.caret || selectionEnd !== cursor.caret)
        )
          close();
      },
      onClick: close,
      onBlur: close,
    },
    onKeyDown,
    popup: (
      <Popover
        open={!!trigger}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <PopoverListbox
          anchor={input}
          id={id}
          side="top"
          align="start"
          aria-label={t("选择提及的资料")}
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.map((option, i) => {
            const disabled = !trigger || !addMention(draft, trigger, option);
            const rule = option.smart && "#" + option.smart.tags.join(" #");
            return (
              <div
                role="option"
                key={
                  option.smart
                    ? "smart:" + option.smart.id
                    : option.kind + option.label + option.ids[0]
                }
                id={id + "-" + i}
                aria-selected={i === active}
                aria-disabled={disabled}
                onPointerMove={(e) => {
                  if (e.pointerType === "mouse") setIndex(i);
                }}
                onClick={() => choose(i)}
                className="flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 py-1 text-sm aria-selected:bg-accent aria-disabled:text-muted-foreground"
              >
                <span className="truncate" title={rule}>
                  {option.label}
                  {rule && (
                    <span className="ml-2 text-xs text-muted-foreground">{rule}</span>
                  )}
                </span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {t(option.kind)}{" "}
                  {option.ids.length > 1 && t("· {{total}} 份", { total: option.ids.length })}
                  {disabled && " · " + t("最多选 {{limit}} 份", { limit: workbenchDocumentLimit })}
                </span>
              </div>
            );
          })}
          {!options.length && (
            <p className="p-2 text-xs text-muted-foreground">
              {t("没有匹配的资料，按 Esc 继续输入")}
            </p>
          )}
        </PopoverListbox>
      </Popover>
    ),
  };
}
