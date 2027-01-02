import { useEffect, useId, useImperativeHandle, useRef, useState, type RefObject } from "react";
import { ChevronRight, X } from "lucide-react";
import type { Document } from "@neoread/core";
import { matchingDocuments } from "./chat-draft";
import { api, type SkillDraft, type SkillSummary } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { Popover } from "@neoread/ui/components/popover";
import { PopoverListbox } from "@neoread/ui/components/popover-listbox";
import { Textarea } from "@neoread/ui/components/textarea";
import { toast } from "sonner";
import { CreateSkillDialog } from "./CreateSkillDialog";
import type { CustomPrompt } from "./custom-prompts";
import { useCustomPrompts } from "./custom-prompts";
import { t } from "../i18n";

const commands = () =>
  [
    { name: "new", description: t("新建会话") },
    { name: "exit", description: t("收起面板") },
    { name: "prompt", description: t("插入常用提示词") },
    { name: "import", description: t("导入本地 PDF 或 EPUB") },
    { name: "create-skill", description: t("创建技能") },
  ] as const;
const promptPrefix = "/prompt ";
const slashQuery = /^\/[^\s/]*$/;
const createSkillRequest = /^\/create-skill\s([\s\S]*)$/i;

type CommandOption =
  | { kind: "command"; command: ReturnType<typeof commands>[number] }
  | { kind: "skill"; skill: SkillSummary }
  | { kind: "prompt"; prompt: CustomPrompt }
  | { kind: "document"; document: Document };

type Mention = { start: number; end: number };

export function ChatCommandInput({
  inputRef,
  documents,
  mentionRef,
  documentId,
  sessionId,
  workspaceId,
  value,
  onChange,
  skill,
  showSkillChip = true,
  onSkillChange,
  onNew,
  onExit,
  onSend,
  placeholder,
  suggestion,
  label,
  onFocusChange,
  onChooseSkill,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  documents: Document[];
  mentionRef?: RefObject<(() => void) | null>;
  documentId: string;
  sessionId?: string;
  workspaceId?: string;
  value: string;
  onChange: (value: string) => void;
  skill?: string;
  showSkillChip?: boolean;
  onSkillChange: (name: string | undefined) => void;
  onNew: () => void;
  onExit: () => void;
  onSend: () => void;
  placeholder?: string;
  suggestion?: string;
  label?: string;
  onFocusChange?: (focused: boolean) => void;
  onChooseSkill?: (name: string) => void;
}) {
  const compositionEndedAt = useRef(-Infinity);
  const listId = useId();
  const [mode, setMode] = useState<"commands" | "prompts" | Mention | null>(null);
  const [active, setActive] = useState(0);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [skillDraft, setSkillDraft] = useState<SkillDraft>();
  const [drafting, setDrafting] = useState(false);
  const draftRequest = useRef<AbortController>(null);
  const { prompts, loading, error } = useCustomPrompts();
  const createRequest = createSkillRequest.exec(value)?.[1];
  const commandMode =
    mode === "commands" &&
    (slashQuery.test(value) || createRequest !== undefined);
  const promptMode = mode === "prompts" && value.startsWith(promptPrefix);
  const mention = mode && typeof mode === "object" && value[mode.start] === "@" ? mode : null;
  const replaceText = (start: number, end: number, text: string) => {
    const input = inputRef.current;
    const next = value.slice(0, start) + text + value.slice(end);
    onChange(next);
    input?.focus();
    requestAnimationFrame(() => {
      if (input?.value === next) input.setSelectionRange(start + text.length, start + text.length);
    });
  };
  useImperativeHandle(mentionRef, () => () => {
    const input = inputRef.current;
    if (!input) return;
    const start = input.selectionStart;
    replaceText(start, input.selectionEnd, "@");
    setMode({ start, end: start + 1 });
    setActive(0);
  });
  useEffect(() => () => draftRequest.current?.abort(), []);

  useEffect(() => {
    if (!commandMode) return;
    const controller = new AbortController();
    void api.skills(controller.signal, sessionId, workspaceId).then(
      (result) => {
        if (!controller.signal.aborted) setSkills(result);
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          toast.error(error instanceof Error ? error.message : t("无法加载技能。"));
      },
    );
    return () => {
      controller.abort();
      setSkills([]);
    };
  }, [commandMode, sessionId, workspaceId]);

  const query = promptMode
    ? value.slice(promptPrefix.length).toLowerCase()
    : commandMode
      ? createRequest !== undefined
        ? "create-skill"
        : value.slice(1).toLowerCase()
      : "";
  const options: CommandOption[] = [];
  if (mention) {
    for (const document of matchingDocuments(documents, value.slice(mention.start + 1, mention.end)))
      options.push({ kind: "document", document });
  } else if (promptMode) {
    for (const prompt of prompts) {
      if (prompt.description.toLowerCase().includes(query))
        options.push({ kind: "prompt", prompt });
    }
  } else if (commandMode) {
    for (const command of commands()) {
      if (command.name.startsWith(query))
        options.push({ kind: "command", command });
    }
    if (createRequest === undefined) {
      for (const skill of skills) {
        if (skill.name.toLowerCase().startsWith(query))
          options.push({ kind: "skill", skill });
      }
    }
  }
  const open = !!mention || promptMode || options.length > 0;
  const selected = Math.min(active, options.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;
  const close = () => setMode(null);
  const createSkill = async () => {
    if (draftRequest.current) return;
    const request = createRequest?.trim();
    if (!request) {
      onChange("");
      setSkillDraft({ name: "", description: "", body: "" });
      return;
    }
    const controller = new AbortController();
    draftRequest.current = controller;
    setDrafting(true);
    const notification = toast.loading(t("正在起草技能…"));
    try {
      const draft = await api.draftSkill(
        { documentId, sessionId, request },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (inputRef.current?.value === value) onChange("");
      close();
      setSkillDraft(draft);
    } catch (error) {
      if (!controller.signal.aborted) {
        toast.error(
          error instanceof Error ? error.message : t("无法起草技能。"),
        );
        if (inputRef.current?.value === value) setMode("commands");
      }
    } finally {
      toast.dismiss(notification);
      draftRequest.current = null;
      if (!controller.signal.aborted) setDrafting(false);
    }
  };
  const choose = (option: CommandOption) => {
    if (option.kind === "command" && option.command.name === "prompt") {
      onChange(promptPrefix);
      setMode("prompts");
      setActive(0);
      return;
    }
    close();
    if (option.kind === "document") {
      if (!mention) return;
      const doc = option.document;
      const duplicate = documents.some((other) => !other.deletedAt && other.id !== doc.id && other.title === doc.title);
      const suffix = duplicate ? `（${doc.id.slice(0, 8)}）` : "";
      replaceText(mention.start, mention.end, `@《${doc.title}》${suffix} `);
      return;
    }
    if (option.kind === "prompt") {
      onChange(option.prompt.prompt);
      return;
    }
    if (option.kind === "command" && option.command.name === "create-skill") {
      void createSkill();
      return;
    }
    if (option.kind === "command" && option.command.name === "import") {
      onChange("/import ");
      inputRef.current?.focus();
      return;
    }
    if (option.kind === "skill" && onChooseSkill) {
      onChooseSkill(option.skill.name);
      return;
    }
    onChange("");
    if (option.kind === "skill") onSkillChange(option.skill.name);
    else if (option.command.name === "new") onNew();
    else onExit();
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      {skill && showSkillChip && (
        <div className="quote-chips">
          <div>
            <span>/{skill}</span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("移除技能 {{skill}}", { skill })}
              onClick={() => {
                onSkillChange(undefined);
                inputRef.current?.focus();
              }}
            >
              <X />
            </Button>
          </div>
        </div>
      )}
      <div
        role={mode ? "combobox" : undefined}
        aria-label={mention ? t("提及文档") : mode ? t("命令选择") : undefined}
        aria-expanded={mode ? open : undefined}
        aria-controls={open ? listId : undefined}
      >
        <Textarea
          ref={inputRef}
          aria-label={label ?? t("向 AI 提问")}
          placeholder={suggestion ?? placeholder ?? t("问一个问题，或引用选中的文字…")}
          data-suggesting={suggestion && !skill ? true : undefined}
          rows={2}
          aria-autocomplete={mode ? "list" : undefined}
          aria-haspopup={open ? "listbox" : undefined}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={selected >= 0 ? optionId(selected) : undefined}
          value={value}
          aria-busy={drafting || undefined}
          onFocus={() => onFocusChange?.(true)}
          onBlur={() => {
            close();
            onFocusChange?.(false);
          }}
          onClick={() => { if (mention) close(); }}
          onCompositionEnd={(event) => {
            compositionEndedAt.current = event.timeStamp;
          }}
          onChange={(event) => {
            const next = event.currentTarget.value;
            onChange(next);
            setActive(0);
            if (
              promptMode &&
              next.startsWith(promptPrefix) &&
              !next.includes("\n")
            )
              return;
            const end = event.currentTarget.selectionStart;
            const start = next.lastIndexOf("@", end - 1);
            const newMention = value[start] !== "@" || value[start + 1] === "《";
            if (start >= 0 && start < end && !/[\n《》]/.test(next.slice(start + 1, end)) &&
                (mention?.start === start || (newMention && !/[A-Za-z0-9._+-]/.test(next[start - 1] ?? "")))) {
              setMode({ start, end });
              return;
            }
            const isCommand =
              slashQuery.test(next) || createSkillRequest.test(next);
            setMode(isCommand ? "commands" : null);
          }}
          onKeyDown={(event) => {
            const { key, shiftKey, altKey } = event;
            if (
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            ) {
              if (mode && key === "Escape") event.stopPropagation();
              return;
            }
            if (event.defaultPrevented) return;
            const enter = key === "Enter" && !shiftKey && !altKey;
            if (enter && event.timeStamp - compositionEndedAt.current < 16) return;
            if (suggestion && !value && key === "Tab" && !shiftKey && !altKey &&
                !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              onChange(suggestion);
              return;
            }
            if (drafting && enter) {
              event.preventDefault();
              return;
            }
            if (mention && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) close();
            if (key === "Escape" && mode) {
              event.preventDefault();
              event.stopPropagation();
              close();
              return;
            }
            if (selected >= 0 && (key === "ArrowDown" || key === "ArrowUp")) {
              event.preventDefault();
              event.stopPropagation();
              const step = key === "ArrowDown" ? 1 : -1;
              const index = (selected + step + options.length) % options.length;
              setActive(index);
              document.getElementById(optionId(index))?.scrollIntoView?.({
                block: "nearest",
              });
              return;
            }
            if (selected >= 0 && (enter || (key === "Tab" && !shiftKey))) {
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) choose(options[selected]);
              return;
            }
            if (enter) {
              event.preventDefault();
              if (!event.repeat) {
                close();
                onSend();
              }
            }
          }}
        />
      </div>
      <PopoverListbox
        id={listId}
        anchor={inputRef}
        side="top"
        align="start"
        aria-label={mention ? t("提及文档") : promptMode ? t("常用提示词") : t("聊天命令")}
        onMouseDown={(event) => event.preventDefault()}
      >
        {options.map((option, index) => {
          const item =
            option.kind === "command"
              ? option.command
              : option.kind === "skill"
                ? option.skill
                : option.kind === "document"
                  ? { id: option.document.id, description: option.document.title }
                  : option.prompt;
          const name = "name" in item ? item.name : undefined;
          return (
            <div
              id={optionId(index)}
              key={`${option.kind}:${"id" in item ? item.id : item.name}`}
              role="option"
              aria-selected={selected === index}
              className="flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 py-1 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
              onPointerMove={(event) => {
                if (event.pointerType === "mouse") setActive(index);
              }}
              onClick={() => choose(option)}
            >
              {name && (
                <span
                  className="max-w-1/2 truncate font-medium"
                  title={`/${name}`}
                >
                  /{name}
                </span>
              )}
              <span
                className={
                  name
                    ? "min-w-0 flex-1 truncate text-muted-foreground"
                    : "min-w-0 flex-1 truncate"
                }
                title={item.description}
              >
                {item.description}
              </span>
              {option.kind === "document" && (
                <span className="max-w-1/3 truncate text-muted-foreground">{option.document.author}</span>
              )}
              {option.kind === "command" &&
                option.command.name === "prompt" && (
                  <ChevronRight
                    className="size-3 shrink-0"
                    aria-hidden="true"
                  />
                )}
            </div>
          );
        })}
        {!options.length && (mention || promptMode) && (
          <div
            role="option"
            aria-selected={false}
            aria-disabled="true"
            className="px-2 py-1 text-xs text-muted-foreground"
          >
            {mention
              ? t("没有匹配的文档")
              : loading
                ? t("正在读取…")
                : error || (query ? t("没有匹配的提示词") : t("还没有常用提示词"))}
          </div>
        )}
      </PopoverListbox>
      {skillDraft && (
        <CreateSkillDialog
          draft={skillDraft}
          returnFocus={inputRef}
          onClose={() => setSkillDraft(undefined)}
          onSaved={() => setSkillDraft(undefined)}
        />
      )}
    </Popover>
  );
}
