// Adapted from Orca (MIT), see public/orca-rail-LICENSE.txt.
import { useCallback, useEffect, useState, type Ref } from "react";
import { locale, t } from "../../i18n";
import { Button } from "@neoread/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { cn } from "@neoread/ui/lib/utils";
import type { NativeChatRailItem } from "./native-chat-message-rail-items";
import { nativeChatRailItemLabel } from "./native-chat-rail-item-label";
import { NativeChatRailSearch, type RailSearch } from "./NativeChatRailSearch";
import {
  nativeChatRailRowDisplay,
  type NativeChatRailResult,
} from "./native-chat-rail-filter";

import {
  NEIGHBORS,
  ROW,
  MAX_HALF_FOCUS,
  INSET,
  SEARCH_HEIGHT,
  SEARCH_NEIGHBORS,
  SEARCH_ROW,
  searchRows,
  searchTop,
} from "./rail-preview";
export function NativeChatRailPreview({
  items,
  index,
  offset,
  reply,
  open,
  search,
  matches,
  onPick,
}: {
  items: readonly NativeChatRailItem[];
  index: number;
  offset: number;
  reply: string;
  open: boolean;
  search: RailSearch | null;
  matches: readonly NativeChatRailResult[] | null;
  onPick: (item: NativeChatRailItem) => void;
}): React.JSX.Element | null {
  // At either end of a search, use the spare space for results on the other side.
  const rowHeight = search ? SEARCH_ROW : ROW;
  const available = Math.max(0, items.length - 1);
  const before = Math.max(0, index);
  const after = available - before;
  const count = searchRows(items.length);
  const above = search
    ? Math.min(before, Math.max(SEARCH_NEIGHBORS / 2, count - after))
    : Math.min(before, NEIGHBORS);
  const below = search ? count - above : Math.min(after, NEIGHBORS);
  const [measured, setMeasured] = useState(0);
  const measure = useCallback((node: HTMLSpanElement | null) => {
    if (!node) return;
    const update = () => setMeasured(node.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(() => setMounted(false), 200);
    return () => window.clearTimeout(timer);
  }, [open]);
  if (!open && !mounted) return null;
  // Measure the text independently of the animated frame so wrapping never feeds back into its height.
  const half = measured
    ? `${measured / 2}px`
    : `calc(var(--spacing) * ${MAX_HALF_FOCUS})`;
  const extent = (rows: number): string =>
    `calc(${half} + var(--spacing) * ${INSET + rows * rowHeight})`;
  const center = extent(above);
  const tail = extent(below);
  const height = `calc(${center} + ${tail} + var(--spacing) * ${search ? SEARCH_HEIGHT : 0})`;
  // Keep the input still while filtering and clip the outer rows first in short panes.
  const top = search
    ? searchTop(search.positions.size)
    : `clamp(0px, calc(50% + ${offset}px - ${center}), max(0px, 100% - ${height}))`;
  const anchor = search ? `clamp(100% - ${tail}, 50%, ${center})` : center;
  return (
    <div
      data-native-chat-rail-preview
      id={search?.panelId}
      role={search ? "dialog" : undefined}
      aria-label={search ? t("我的提问") : undefined}
      data-native-chat-rail-panel={search ? true : undefined}
      data-native-chat-typing-redirect-ignore="true"
      inert={!open}
      className={cn(
        "absolute right-8.5 z-20 w-100 max-w-[calc(100%-var(--spacing)*12)] pr-2.5 [@container(height<320px)]:pr-8.5 duration-200 motion-safe:transition-[top,height] motion-safe:ease-out motion-reduce:animate-none",
        open
          ? "pointer-events-auto animate-in fade-in-0 motion-safe:slide-in-from-right-1"
          : "pointer-events-none animate-out fade-out-0 motion-safe:slide-out-to-right-1",
      )}
      style={{ top, height: `min(100%, ${height})` }}
      onPointerDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) {
          event.preventDefault();
        }
      }}
    >
      <div
        className={cn(
          "rounded-[12px] border border-border bg-popover text-popover-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.08)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]",
          "flex h-full flex-col overflow-hidden p-0",
          !search && "border-0",
        )}
      >
        {search && (
          <NativeChatRailSearch
            search={search}
            count={items.length}
            index={index}
            onEnter={() => {
              const item = items[index];
              if (item) {
                onPick(item);
              }
            }}
          />
        )}
        <div
          className="relative min-h-0 flex-1 overflow-hidden"
          id={search ? `${search.panelId}-list` : undefined}
          role={search ? "listbox" : undefined}
          aria-label={search ? t("我的提问") : undefined}
        >
          {items.length ? (
            <div
              className="absolute inset-x-1.5 -translate-y-1/2 motion-safe:transition-[top,height] motion-safe:duration-200 motion-safe:ease-out"
              style={{
                top: `clamp(min(50%, ${half}), ${anchor}, max(50%, 100% - ${half}))`,
                height: `calc(2 * ${half})`,
              }}
            >
              <PreviewReel
                key={search?.query.trim() ?? ""}
                search={search}
                measure={measure}
                above={above}
                below={below}
                matches={matches}
                items={items}
                index={index}
                reply={reply}
                onPick={onPick}
              />
            </div>
          ) : (
            <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
              {t("没有匹配的提问")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function PromptAge({ date }: { date: Date }): React.JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);
  const minutes = Math.max(0, Math.floor((now - date.getTime()) / 60000));
  const unit =
    minutes >= 1440
      ? "day"
      : minutes >= 60
        ? "hour"
        : minutes
          ? "minute"
          : "second";
  const value = Math.floor(
    minutes / (unit === "day" ? 1440 : unit === "hour" ? 60 : 1),
  );
  return (
    <time dateTime={date.toISOString()}>
      {new Intl.RelativeTimeFormat(locale(), {
        style: "narrow",
        numeric: "auto",
      }).format(-value, unit)}
    </time>
  );
}
type Slide = {
  item: NativeChatRailItem;
  index: number;
  reply: string;
  position: number;
};
const REEL_MOTION =
  "motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out";
const TRAIL_SIZE = 8;

// Retarget one moving strip. Restarting an entrance animation per prompt blanks fast scrolls.
function PreviewReel({
  items,
  index,
  search,
  measure,
  above,
  below,
  reply,
  matches,
  onPick,
}: {
  items: readonly NativeChatRailItem[];
  index: number;
  search: RailSearch | null;
  measure: Ref<HTMLSpanElement>;
  above: number;
  below: number;
  reply: string;
  matches: readonly NativeChatRailResult[] | null;
  onPick: (item: NativeChatRailItem) => void;
}): React.JSX.Element {
  const panelId = search?.panelId;
  const item = items[index];
  if (!item) throw new RangeError("Missing selected prompt");
  const date = item.timestamp == null ? null : new Date(item.timestamp);
  const [slides, setSlides] = useState<Slide[]>(() => [
    { item, index, reply, position: 0 },
  ]);
  const current = slides.at(-1) ?? { item, index, reply, position: 0 };
  if (current.item.id !== item.id) {
    const position = current.position + Math.sign(index - current.index);
    // Keep enough trailing frames to cover a fling, replacing the destination on reversal.
    const trail = slides
      .slice(-TRAIL_SIZE)
      .filter((slide) => slide.position !== position);
    setSlides([...trail, { item, index, reply, position }]);
  }
  const label = (
    row: NativeChatRailItem,
    rowIndex: number,
  ): React.ReactNode => {
    const text = nativeChatRailItemLabel(row);
    const result = matches?.[rowIndex];
    if (!result?.match || result.item.id !== row.id) {
      return text;
    }
    const display = nativeChatRailRowDisplay(
      text,
      result.match,
      rowIndex === index ? 42 : 24,
    );
    const mark = display.mark;
    if (!mark) {
      return text;
    }
    return (
      <>
        {display.text.slice(0, mark.start)}
        <mark className="bg-transparent p-0 font-semibold text-primary">
          {display.text.slice(mark.start, mark.end)}
        </mark>
        {display.text.slice(mark.end)}
      </>
    );
  };
  const position = current.position;
  const transform = `translateY(${-position * 100}%)`;
  const positions = slides.map((slide) => slide.position);
  const start = Math.max(0, index + Math.min(...positions) - position - above);
  const end = index + Math.max(...positions) - position + below + 1;
  const neighbors = items.slice(start, end);
  return (
    <>
      {[-1, 1].map((direction) => {
        const upper = direction < 0;
        const rows = upper ? above : below;
        const fade = upper ? index > above : items.length - index - 1 > below;
        return (
          <div
            key={direction}
            className={cn(
              "absolute inset-x-0 overflow-hidden",
              upper ? "bottom-full" : "top-full",
              search
                ? fade &&
                    (upper
                      ? "[mask-image:linear-gradient(to_bottom,transparent,var(--foreground)_3rem)]"
                      : "[mask-image:linear-gradient(to_top,transparent,var(--foreground)_3rem)]")
                : upper
                  ? "[mask-image:linear-gradient(to_bottom,transparent_-32%,var(--foreground)_80%,transparent_100%)]"
                  : "[mask-image:linear-gradient(to_top,transparent_-32%,var(--foreground)_80%,transparent_100%)]",
            )}
            style={{
              height: `calc(var(--spacing) * ${rows * (search ? SEARCH_ROW : ROW)})`,
            }}
          >
            <div
              className={cn(
                "absolute inset-x-0",
                upper ? "bottom-0" : "top-0",
                search ? "h-7" : "h-6",
                REEL_MOTION,
              )}
              style={{ transform }}
            >
              {neighbors.map((row, i) => {
                const distance = start + i - index;
                const visible = upper
                  ? distance < 0 && distance >= -above
                  : distance > 0 && distance <= below;
                return (
                  <Button
                    variant={null}
                    size={null}
                    type="button"
                    key={row.id}
                    role={panelId ? "option" : undefined}
                    aria-selected={panelId ? false : undefined}
                    aria-setsize={panelId ? items.length : undefined}
                    aria-posinset={panelId ? start + i + 1 : undefined}
                    tabIndex={-1}
                    aria-hidden={!visible}
                    onClick={() => onPick(row)}
                    className="absolute inset-x-0 flex h-full cursor-pointer justify-start rounded-md border-0 px-3 text-left text-xs font-normal text-muted-foreground transition-none hover:bg-accent hover:text-accent-foreground active:not-aria-[haspopup]:translate-y-0"
                    style={{
                      top: `${(position + distance - direction) * 100}%`,
                    }}
                  >
                    <span className="truncate">{label(row, start + i)}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        );
      })}
      <Tooltip>
        <TooltipTrigger
          delay={450}
          type="button"
          tabIndex={-1}
          role={panelId ? "option" : undefined}
          id={panelId ? `${panelId}-option-${index}` : undefined}
          aria-selected={panelId ? true : undefined}
          aria-setsize={panelId ? items.length : undefined}
          aria-posinset={panelId ? index + 1 : undefined}
          onClick={() => onPick(item)}
          className="absolute inset-0 size-full cursor-pointer overflow-hidden rounded-md bg-accent/60 text-left text-foreground hover:bg-accent [mask-image:linear-gradient(to_bottom,transparent,var(--foreground)_10%,var(--foreground)_90%,transparent)]"
        >
          <span
            className={cn("absolute inset-0", REEL_MOTION)}
            style={{ transform }}
          >
            {slides.map((slide) => {
              const active = slide === current;
              const message = active ? item : slide.item;
              const excerpt = active ? reply : slide.reply;
              const original = search?.positions.get(message.id);
              return (
                <span
                  key={slide.position}
                  aria-hidden={!active}
                  style={{ top: `${slide.position * 100}%` }}
                  className="absolute inset-x-0 flex h-full items-center overflow-hidden"
                >
                  <span
                    ref={active ? measure : undefined}
                    className="flex w-full min-w-0 flex-col gap-1 p-3"
                  >
                    <span className="line-clamp-2 text-sm leading-snug font-medium">
                      {label(message, active ? index : slide.index)}
                    </span>
                    {(excerpt || search) && (
                      <span className="flex items-end gap-2 text-xs text-muted-foreground">
                        <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
                          {excerpt}
                        </span>
                        {search && original != null && (
                          <span
                            dir="ltr"
                            className="shrink-0 text-[10px] tabular-nums"
                          >
                            {original + 1}/{search.positions.size}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </span>
              );
            })}
          </span>
        </TooltipTrigger>
        {date && Number.isFinite(date.getTime()) && (
          <TooltipContent side="left" sideOffset={12}>
            <PromptAge date={date} />
          </TooltipContent>
        )}
      </Tooltip>
    </>
  );
}
