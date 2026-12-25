// Adapted from Orca (MIT), see public/orca-rail-LICENSE.txt.
import { useLayoutEffect, useRef } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import { t } from "../../i18n";

export type RailSearch = {
  panelId: string;
  query: string;
  positions: ReadonlyMap<string, number>;
  onQuery: (value: string) => void;
  onMove: (index: number) => void;
  onClose: () => void;
  onFocusLeave: () => void;
};

export function NativeChatRailSearch({
  search,
  index,
  count,
  onEnter,
}: {
  search: RailSearch;
  index: number;
  count: number;
  onEnter: () => void;
}): React.JSX.Element {
  const input = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  const label = t("筛选我的提问");
  const previous = t("上一个匹配项");
  const next = t("下一个匹配项");
  const close = t("关闭");
  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pr-2 pl-3 animate-in fade-in-0 motion-reduce:animate-none">
      <Search className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        ref={input}
        className="min-w-0 flex-1 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0 dark:bg-transparent"
        autoComplete="off"
        value={search.query}
        placeholder={label}
        aria-label={label}
        role="combobox"
        aria-controls={`${search.panelId}-list`}
        aria-expanded={true}
        aria-autocomplete="list"
        aria-activedescendant={
          count ? `${search.panelId}-option-${index}` : undefined
        }
        onChange={(event) => search.onQuery(event.target.value)}
        onBlur={(event) => {
          if (event.relatedTarget !== null || document.hasFocus()) {
            search.onFocusLeave();
          }
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (search.query) {
              search.onQuery("");
            } else {
              search.onClose();
            }
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            search.onMove(index + (event.key === "ArrowDown" ? 1 : -1));
          } else if (event.key === "Enter") {
            event.preventDefault();
            onEnter();
          }
        }}
      />
      {search.query.trim() && (
        <span
          role="status"
          className="pr-1 text-xs text-muted-foreground tabular-nums"
        >
          <span aria-hidden>{count}</span>
          <span className="sr-only">
            {t("共 {{total}} 条，匹配 {{count}} 条", {
              count,
              total: search.positions.size,
            })}
          </span>
        </span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        tabIndex={-1}
        aria-label={previous}
        title={previous}
        disabled={index <= 0}
        onClick={() => search.onMove(index - 1)}
      >
        <ChevronUp className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        tabIndex={-1}
        aria-label={next}
        title={next}
        disabled={index >= count - 1}
        onClick={() => search.onMove(index + 1)}
      >
        <ChevronDown className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        tabIndex={-1}
        aria-label={close}
        title={close}
        onClick={search.onClose}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}
