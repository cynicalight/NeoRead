import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronRight, X } from "lucide-react";
import type { Document, LibraryPreferences } from "@neoread/core";
import { scopeOptions, workbenchDocumentLimit, type ScopeOption } from "../workbench/mentions";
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
  | { kind: "document"; document: Document }
  | ScopeOption;

type Mention = { start: number; end: number; hidden?: boolean };

function editedMention(value: string, next: string, caret: number, range: Mention | null, workbench: boolean) {
  if (workbench && (/^\/import\s/i.test(next) || createSkillRequest.test(next))) return;
  const at = next.lastIndexOf("@", caret - 1);
  const hash = workbench ? next.lastIndexOf("#", caret - 1) : -1;
  const tag = hash > at && /(?:^|[\s\p{Script=Han}，。；：、])$/u.test(next.slice(0, hash));
  const start = tag ? hash : at;
  if (start < 0 || start >= caret) return;
  const continuing = range?.start === start && next[start] === value[start];
  let end = caret;
  if (continuing && workbench) {
    // A correction can leave part of the query to the right of the caret.
    // Preserve the text that was already there before the mention started.
    const suffix = value.slice(range.end);
    if (!next.endsWith(suffix)) return;
    end = next.length - suffix.length;
    if (caret > end) return;
  } else if (!continuing) {
    if (value[start] === next[start] && value[start + 1] !== "《") return;
    if (!tag && /[A-Za-z0-9._+-]/.test(next[start - 1] ?? "")) return;
  }
  const invalid = tag ? /[\s，。；：、]/ : /[\n《》]/;
  if (!invalid.test(next.slice(start + 1, end))) return { start, end };
}

export function ChatCommandInput({
  inputRef,
  documents,
  mentionRef,
  scope,
  documentId,
  sessionId,
  workspaceId,
  value,
  onChange,
  skill,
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
  scope?: {
    preferences: LibraryPreferences;
    documentIds?: string[];
    choose: (prompt: string, documentIds: string[]) => void;
  };
  documentId: string;
  sessionId?: string;
  workspaceId?: string;
  value: string;
  onChange: (value: string) => void;
  skill?: string;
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
  const [menu, setMode] = useState<"commands" | "prompts" | Mention | null>(null);
  const [active, setActive] = useState(0);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [skillDraft, setSkillDraft] = useState<SkillDraft>();
  const [drafting, setDrafting] = useState(false);
  const draftRequest = useRef<AbortController>(null);
  const { prompts, loading, error } = useCustomPrompts();
  const createRequest = createSkillRequest.exec(value)?.[1];
  const range = menu && typeof menu === "object" ? menu : null;
  const mode = range?.hidden ? null : menu;
  const commandMode =
    mode === "commands" &&
    (slashQuery.test(value) || createRequest !== undefined);
  const promptMode = mode === "prompts" && value.startsWith(promptPrefix);
  const mention = mode && range &&
    (value[range.start] === "@" || (scope && value[range.start] === "#")) ? range : null;
  const mentionLabel = scope ? t("选择提及的资料") : t("提及文档");
  const replaceText = (start: number, end: number, text: string, documentIds?: string[]) => {
    const input = inputRef.current;
    const next = value.slice(0, start) + text + value.slice(end);
    if (documentIds && scope) scope.choose(next, documentIds);
    else onChange(next);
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
  const mentionQuery = mention && value.slice(mention.start + 1, mention.end);
  const tags = !!mention && value[mention.start] === "#";
  const preferences = scope?.preferences;
  const mentions = useMemo<CommandOption[]>(() => {
    if (mentionQuery === null) return [];
    const groups = preferences ? scopeOptions(documents, preferences, tags, mentionQuery) : [];
    if (tags) return groups;
    const matches = matchingDocuments(documents, mentionQuery).map((document) => ({
      kind: "document" as const, document,
    }));
    // Keep the first document selected for a bare @ or the toolbar button.
    if (!mentionQuery && matches.length) return [matches[0], ...groups, ...matches.slice(1)];
    return [...groups, ...matches];
  }, [documents, preferences, tags, mentionQuery]);
  const options: CommandOption[] = mention ? mentions : [];
  if (promptMode) {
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
  const moveCaret = () => {
    if (mention) setMode(scope ? { ...mention, hidden: true } : null);
  };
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
  const exceedsLimit = (option: ScopeOption) =>
    option.ids.size + (scope?.documentIds?.filter((id) => !option.ids.has(id)).length ?? 0) > workbenchDocumentLimit;
  const choose = (option: CommandOption) => {
    if ("ids" in option) {
      if (!scope || !mention || exceedsLimit(option)) return;
      close();
      const ids = new Set([...(scope.documentIds ?? []), ...option.ids]);
      replaceText(mention.start, mention.end, "", [...ids]);
      return;
    }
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
      {skill && (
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
        aria-label={mention ? mentionLabel : mode ? t("命令选择") : undefined}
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
          onClick={moveCaret}
          onSelect={({ currentTarget }) => {
            if (!scope || !range) return;
            if (currentTarget.selectionStart <= range.start || currentTarget.selectionEnd > range.end) close();
            else if (currentTarget.selectionStart !== currentTarget.selectionEnd) moveCaret();
          }}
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
            const edited = editedMention(value, next, event.currentTarget.selectionStart, range, !!scope);
            const isCommand = slashQuery.test(next) || createSkillRequest.test(next);
            setMode(edited ?? (isCommand ? "commands" : null));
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
            if (mention && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(key))
              moveCaret();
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
              if (scope && mention) return;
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
        aria-label={mention ? mentionLabel : promptMode ? t("常用提示词") : t("聊天命令")}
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
                  : option.kind === "prompt" ? option.prompt : option;
          const group = "ids" in option ? option : undefined;
          const disabled = group && exceedsLimit(group);
          const name = "name" in item ? item.name : undefined;
          return (
            <div
              id={optionId(index)}
              key={`${option.kind}:${"id" in item ? item.id : item.name}`}
              role="option"
              aria-selected={selected === index}
              aria-disabled={disabled}
              className="flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 py-1 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground aria-disabled:text-muted-foreground"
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
                title={group?.rule ?? item.description}
              >
                {item.description}
                {group?.rule && <span className="ml-2 text-muted-foreground">{group.rule}</span>}
              </span>
              {group && (
                <span className="shrink-0 text-muted-foreground">
                  {group.kind === "tag" ? t("标签") : group.kind === "smart" ? t("智能分类") : t("分类")}
                  {" · "}{t("{{count}} 份文档", { count: group.ids.size })}
                  {disabled && " · " + t("最多选 {{limit}} 份", { limit: workbenchDocumentLimit })}
                </span>
              )}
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
              ? scope ? t("没有匹配的资料，按 Esc 继续输入") : t("没有匹配的文档")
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
