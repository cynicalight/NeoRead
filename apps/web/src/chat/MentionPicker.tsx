import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEventHandler,
  type RefObject,
} from "react";
import type {
  ChatMention,
  Document,
  PaperLibraryPreferences,
} from "@neoread/core";
import { Popover } from "@neoread/ui/components/popover";
import { PopoverListbox } from "@neoread/ui/components/popover-listbox";
import { authorsShort, paperYear } from "../papers/format";
import { paperCategories, paperTags } from "../papers/model";

const headings = {
  document: "论文",
  folder: "分类",
  smart_category: "智能分类",
  tag: "标签",
} satisfies Record<ChatMention["kind"], string>;

// Keep this in sync with validChatMentions on the server.
const mentionLimit = 32;

export function parseMentionTrigger(value: string, caret = value.length) {
  if (value.startsWith("/")) return;
  const match = /(?:^|\s)([@#])([^\s@#]*)$/u.exec(value.slice(0, caret));
  if (!match) return;
  const query = match[2];
  return {
    prefix: match[1],
    query,
    start: caret - query.length - 1,
    end: caret + /^[^\s@#]*/u.exec(value.slice(caret))![0].length,
  };
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
const mentionKey = (m: ChatMention) =>
  `${m.kind}:${m.id ?? (m.value ?? m.label).trim().toLowerCase()}`;

interface Candidate {
  mention: ChatMention;
  fields: string[];
  detail?: string;
}

function candidates(
  documents: Document[],
  prefs: PaperLibraryPreferences,
): Candidate[] {
  const papers = documents.filter(
    (doc) => doc.library === "papers" && !doc.deletedAt,
  );
  const items: Candidate[] = [];
  function add(mention: ChatMention, extra: string[] = [], detail?: string) {
    const label = mention.label
      .replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
      .trim();
    if (!label) return;
    items.push({
      mention: { ...mention, label: [...label].slice(0, 256).join("") },
      fields: [label, ...extra].map(normalize),
      detail,
    });
  }
  for (const doc of papers) {
    const authors = authorsShort(doc, Infinity);
    const year = paperYear(doc.metadata);
    add(
      { kind: "document", id: doc.id, label: doc.title || doc.id },
      [doc.metadata.translatedTitle || "", doc.author, authors, year],
      [authors, year].filter(Boolean).join(" · "),
    );
  }
  for (const name of paperCategories(prefs, papers))
    add({ kind: "folder", value: name, label: name });
  for (const smart of prefs.smartCategories ?? [])
    add(
      { kind: "smart_category", id: smart.id, label: smart.name },
      smart.tags,
    );
  const tags = paperTags(
    papers.map((doc) => ({
      tags: doc.tags.map((tag) => tag.trim()).filter(Boolean),
    })),
  );
  for (const name of tags) add({ kind: "tag", value: name, label: name });
  return items;
}

/** Prefer a prefix, then a substring, then a subsequence (e.g. "gnn" in "Graph Neural Networks"). */
function matchRank(fields: string[], query: string) {
  if (fields.some((field) => field.startsWith(query))) return 0;
  if (fields.some((field) => field.includes(query))) return 1;
  for (const field of fields) {
    let index = -1;
    for (const char of query) {
      index = field.indexOf(char, index + 1);
      if (index < 0) break;
    }
    if (index >= 0) return 2;
  }
  return Infinity;
}

interface PickerProps {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  mentions: ChatMention[];
  onMentionsChange: (mentions: ChatMention[]) => void;
  documents: Document[];
  preferences?: PaperLibraryPreferences;
}

const emptyPreferences: PaperLibraryPreferences = {};

/** Bind a library picker to the same textarea that handles slash commands and sending. */
export function useMentionPicker({
  inputRef,
  value,
  onChange,
  mentions,
  onMentionsChange,
  documents,
  preferences = emptyPreferences,
}: PickerProps) {
  const id = useId();
  const [cursor, setCursor] = useState<{
    text: string;
    caret: number;
    active: number;
    closed?: boolean;
  }>();
  const restoreCaret = useRef<number | null>(null);
  const trigger =
    cursor && !cursor.closed && cursor.text === value
      ? parseMentionTrigger(value, cursor.caret)
      : undefined;
  const open = !!trigger;
  const catalog = useMemo(
    () => (open ? candidates(documents, preferences) : []),
    [open, documents, preferences],
  );
  const query = normalize(trigger?.query ?? "");
  const prefix = trigger?.prefix;
  const options = useMemo(() => {
    const results = catalog
      .filter(({ mention }) => prefix !== "#" || mention.kind === "tag")
      .map((item) => ({ item, rank: matchRank(item.fields, query) }))
      .filter(({ rank }) => Number.isFinite(rank))
      .sort((a, b) => a.rank - b.rank);
    return Object.keys(headings).flatMap((kind) =>
      results
        .filter(({ item }) => item.mention.kind === kind)
        .map(({ item }) => item),
    );
  }, [catalog, prefix, query]);
  const active = Math.min(cursor?.active ?? 0, options.length - 1);
  const optionId = (index: number) => `${id}-${index}`;
  const full = mentions.length >= mentionLimit;
  const dismiss = () => setCursor((prev) => prev && { ...prev, closed: true });
  const setActive = (active: number) =>
    setCursor((prev) => prev && { ...prev, active });
  useLayoutEffect(() => {
    if (restoreCaret.current === null || !inputRef.current) return;
    inputRef.current.focus();
    inputRef.current.setSelectionRange(
      restoreCaret.current,
      restoreCaret.current,
    );
    restoreCaret.current = null;
  }, [value, inputRef]);

  function choose(mention: ChatMention) {
    if (!trigger || full) return;
    if (!mentions.some((m) => mentionKey(m) === mentionKey(mention)))
      onMentionsChange([...mentions, mention]);
    dismiss();
    restoreCaret.current = trigger.start;
    onChange(value.slice(0, trigger.start) + value.slice(trigger.end));
  }

  const onMentionKeyDown: KeyboardEventHandler<HTMLTextAreaElement> = (
    event,
  ) => {
    if (
      !trigger ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    const { key } = event;
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return;
    }
    if (active < 0 || full) return;
    if (key === "ArrowUp" || key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      const next =
        (active + (key === "ArrowDown" ? 1 : -1) + options.length) %
        options.length;
      setActive(next);
      document
        .getElementById(optionId(next))
        ?.scrollIntoView?.({ block: "nearest" });
    } else if (
      !event.shiftKey &&
      !event.altKey &&
      (key === "Tab" || key === "Enter")
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) choose(options[active].mention);
    }
  };
  return {
    mentions,
    onRemoveMention: (index: number) =>
      onMentionsChange(mentions.filter((_, i) => i !== index)),
    onMentionCaretChange: (input: HTMLTextAreaElement | null) => {
      if (!input || input.selectionStart !== input.selectionEnd) {
        setCursor(undefined);
        return;
      }
      const text = input.value,
        caret = input.selectionStart;
      setCursor((prev) =>
        prev?.text === text && prev.caret === caret
          ? prev
          : { text, caret, active: 0 },
      );
    },
    onMentionKeyDown,
    mentionListbox: open
      ? {
          id,
          activeDescendant: active >= 0 && !full ? optionId(active) : undefined,
        }
      : undefined,
    mentionPopover: open && (
      <Popover
        open
        onOpenChange={(next) => {
          if (!next) dismiss();
        }}
      >
        <PopoverListbox
          id={id}
          anchor={inputRef}
          side="top"
          align="start"
          aria-label="提及候选"
          onMouseDown={(event) => event.preventDefault()}
        >
          {!full &&
            options.map(({ mention, detail }, index) => (
              <div key={mentionKey(mention)}>
                {options[index - 1]?.mention.kind !== mention.kind && (
                  <div className="px-2 pt-1.5 pb-0.5 text-xs text-muted-foreground">
                    {headings[mention.kind]}
                  </div>
                )}
                <div
                  role="option"
                  id={optionId(index)}
                  aria-selected={active === index}
                  aria-label={`${headings[mention.kind]} ${mention.label}`}
                  className="flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 py-1 text-xs aria-selected:bg-accent aria-selected:text-accent-foreground"
                  onPointerMove={(event) => {
                    if (event.pointerType === "mouse") setActive(index);
                  }}
                  onClick={() => choose(mention)}
                >
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={mention.label}
                  >
                    {mention.label}
                  </span>
                  {detail && (
                    <span
                      className="max-w-1/2 truncate text-muted-foreground"
                      title={detail}
                    >
                      {detail}
                    </span>
                  )}
                </div>
              </div>
            ))}
          {(full || !options.length) && (
            <div
              role="option"
              aria-disabled="true"
              className="px-2 py-1 text-xs text-muted-foreground"
            >
              {full ? `每次最多可提及 ${mentionLimit} 项` : "没有匹配的提及"}
            </div>
          )}
        </PopoverListbox>
      </Popover>
    ),
  };
}
