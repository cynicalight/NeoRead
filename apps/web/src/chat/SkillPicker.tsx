import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Check, ChevronDown, Plus, Sparkles, X } from "lucide-react";
import { api, type SkillSummary } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import { cn } from "@neoread/ui/lib/utils";
import { SearchInput } from "../SearchInput";
import { CreateSkillDialog } from "./CreateSkillDialog";
import { t } from "../i18n";

export function SkillPicker({
  value,
  sessionId,
  workspaceId,
  disabled = false,
  returnFocus,
  className,
  onChange,
}: {
  value?: string;
  sessionId?: string;
  workspaceId?: string;
  disabled?: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
  className?: string;
  onChange: (name: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef(false);
  const compositionEndedAt = useRef(-Infinity);
  const requestSerial = useRef(0);

  const isOpen = open && !disabled;
  const showSearch = !loaded || skills.length > 0 || !!query;

  useEffect(() => {
    requestSerial.current++;
    setSkills([]);
    setLoaded(false);
    setError(false);
  }, [sessionId, workspaceId]);

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    const serial = ++requestSerial.current;
    setLoading(true);
    setError(false);
    void api
      .skills(controller.signal, sessionId, workspaceId)
      .then(
        (result) => {
          if (controller.signal.aborted || serial !== requestSerial.current)
            return;
          setSkills(result);
        },
        () => {
          if (controller.signal.aborted || serial !== requestSerial.current)
            return;
          setError(true);
        },
      )
      .finally(() => {
        if (!controller.signal.aborted && serial === requestSerial.current) {
          setLoaded(true);
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [isOpen, sessionId, workspaceId]);

  const attachSearch = useCallback((node: HTMLInputElement | null) => {
    search.current = node;
    if (node && pendingFocus.current) {
      pendingFocus.current = false;
      node.focus();
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      pendingFocus.current = false;
      return;
    }
    if (!pendingFocus.current || !showSearch) return;
    const input = search.current;
    if (!input) return;
    pendingFocus.current = false;
    input.focus();
  }, [isOpen, showSearch, skills.length]);

  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const visible = terms.length
    ? skills.filter((item) => {
        const text = `${item.name} ${item.description}`.toLocaleLowerCase();
        return terms.every((term) => text.includes(term));
      })
    : skills;
  const current = value
    ? skills.find((item) => item.name === value)
    : undefined;
  const triggerTitle = value
    ? current?.description
      ? `${value} — ${current.description}`
      : value
    : t("选择技能");

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const selectSkill = (name: string) => {
    const next = name === value ? undefined : name;
    close();
    onChange(next);
  };

  return (
    <>
      <Popover
        open={isOpen}
        onOpenChange={(next) => {
          if (disabled) return;
          if (next) pendingFocus.current = true;
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        {value ? (
          <div
            className={cn(
              "skill-picker-pill inline-flex h-7 min-w-0 max-w-48 shrink items-center rounded-full border border-emerald-300 bg-emerald-100 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/20 dark:text-emerald-200",
              disabled && "opacity-50",
              className,
            )}
          >
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-full min-w-0 flex-1 rounded-l-full rounded-r-none border-0 bg-transparent pl-2.5 pr-1 text-xs font-medium text-inherit hover:bg-black/5 hover:text-inherit aria-expanded:bg-black/5 aria-expanded:text-inherit dark:hover:bg-white/10 dark:aria-expanded:bg-white/10"
                  aria-label={t("切换技能，当前为 {{skill}}", { skill: value })}
                  title={triggerTitle}
                  disabled={disabled}
                />
              }
            >
              <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{value}</span>
            </PopoverTrigger>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="mr-0.5 size-5 shrink-0 rounded-full text-inherit hover:bg-black/10 hover:text-inherit dark:hover:bg-white/15"
              aria-label={t("移除技能 {{skill}}", { skill: value })}
              title={t("移除技能 {{skill}}", { skill: value })}
              disabled={disabled}
              onClick={() => {
                close();
                onChange(undefined);
              }}
            >
              <X className="size-3" />
            </Button>
          </div>
        ) : (
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={cn(
                  "skill-picker-trigger h-7 min-w-0 max-w-44 shrink rounded-full border-border/75 bg-background/70 px-2.5 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-foreground dark:bg-background/40",
                  className,
                )}
                aria-label={t("选择技能")}
                title={triggerTitle}
                disabled={disabled}
              />
            }
          >
            <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{t("技能")}</span>
            <ChevronDown
              className="size-3 shrink-0 opacity-60"
              aria-hidden="true"
            />
          </PopoverTrigger>
        )}
        <PopoverContent
          side="top"
          align="start"
          sideOffset={8}
          initialFocus={showSearch ? search : undefined}
          className="w-[22rem] max-w-[calc(100vw-1.5rem)] gap-1.5 p-1.5"
        >
          <div className="flex items-center justify-between gap-2 px-2 pt-1">
            <PopoverTitle className="text-xs text-muted-foreground">
              {t("选择技能")}
            </PopoverTitle>
            <div className="flex items-center gap-2">
              {skills.length > 0 && (
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {terms.length
                    ? `${visible.length}/${skills.length}`
                    : skills.length}
                </span>
              )}
              {value && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
                  disabled={disabled}
                  onClick={() => {
                    close();
                    onChange(undefined);
                  }}
                >
                  {t("清除")}
                </Button>
              )}
            </div>
          </div>
          {showSearch && (
            <SearchInput
              ref={attachSearch}
              icon
              aria-label={t("搜索技能")}
              placeholder={t("搜索技能名称或简介")}
              value={query}
              onClear={() => setQuery("")}
              onChange={(event) => setQuery(event.target.value)}
              onCompositionEnd={(event) => {
                compositionEndedAt.current = event.timeStamp;
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229 &&
                  event.timeStamp - compositionEndedAt.current >= 16 &&
                  visible[0] &&
                  !disabled
                ) {
                  event.preventDefault();
                  selectSkill(visible[0].name);
                }
              }}
            />
          )}
          {loading && skills.length === 0 ? (
            <p
              className="px-2 py-2 text-xs text-muted-foreground"
              role="status"
            >
              {t("正在读取…")}
            </p>
          ) : error && skills.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground" role="alert">
              {t("无法读取技能列表，关闭后重新打开可重试。")}
            </p>
          ) : visible.length > 0 ? (
            <div
              className="grid max-h-72 gap-0.5 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              role="group"
              aria-label={t("可用技能")}
            >
              {visible.map((item) => {
                const selected = item.name === value;
                return (
                  <Button
                    key={item.name}
                    type="button"
                    variant={selected ? "secondary" : "ghost"}
                    className="h-auto min-w-0 justify-start gap-2 rounded-md px-2 py-1.5 text-left font-normal whitespace-normal"
                    aria-pressed={selected}
                    disabled={disabled}
                    title={
                      item.description
                        ? `${item.name}\n${item.description}`
                        : item.name
                    }
                    onClick={() => selectSkill(item.name)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-foreground">
                        {item.name}
                      </span>
                      <span
                        className={cn(
                          "mt-0.5 line-clamp-2 block text-xs leading-snug",
                          item.description
                            ? "text-muted-foreground"
                            : "text-muted-foreground/70",
                        )}
                      >
                        {item.description || t("暂无简介")}
                      </span>
                    </span>
                    {selected && (
                      <Check className="mt-0.5 size-3.5 shrink-0 self-start text-picked!" />
                    )}
                  </Button>
                );
              })}
            </div>
          ) : (
            <p
              className="px-2 py-2 text-xs text-muted-foreground"
              role="status"
            >
              {terms.length ? t("没有匹配的技能") : t("还没有可用技能")}
            </p>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 justify-start rounded-md border-t border-border/70 px-2 text-xs font-normal text-muted-foreground"
            disabled={disabled}
            onClick={() => {
              close();
              setCreating(true);
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {t("创建技能")}
          </Button>
        </PopoverContent>
      </Popover>
      {creating && (
        <CreateSkillDialog
          draft={{ name: "", description: "", body: "" }}
          returnFocus={returnFocus}
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            setSkills((currentSkills) => [
              ...currentSkills.filter((item) => item.name !== saved.name),
              saved,
            ]);
            setCreating(false);
          }}
        />
      )}
    </>
  );
}
