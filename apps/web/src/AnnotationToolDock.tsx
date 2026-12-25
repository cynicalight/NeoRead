import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import {
  Highlighter,
  MousePointer2,
  PenLine,
  Undo2,
  StickyNote,
  Underline,
} from "lucide-react";
import type { AnnotationTool, AnnotationToolbarPosition } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { Slider } from "@neoread/ui/components/slider";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { ColorSwatches } from "./ColorSwatches";
import { t } from "./i18n";

const tools: {
  value: AnnotationTool;
  label: () => string;
  icon: typeof Highlighter;
}[] = [
  { value: "select", label: () => t("选择"), icon: MousePointer2 },
  { value: "highlight", label: () => t("高亮"), icon: Highlighter },
  { value: "underline", label: () => t("下划线"), icon: Underline },
  { value: "note", label: () => t("批注"), icon: StickyNote },
  { value: "ink", label: () => t("画笔"), icon: PenLine },
];

/** Tooltips and the color popover open away from the docked edge. */
const awayFrom = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
} as const;

const inset = 12;

/**
 * Where the dock sits in the reading pane. In parallel reading it floats over
 * the source side only.
 */
function dockStyle(
  pane: HTMLElement,
  position: AnnotationToolbarPosition,
): CSSProperties {
  const bounds = pane.getBoundingClientRect();
  const source = pane
    .querySelector(
      '.translation-panes[data-mode="parallel"] .translation-source',
    )
    ?.getBoundingClientRect();
  const area =
    source && source.width > 0 && source.height > 0
      ? {
          left: source.left - bounds.left,
          top: source.top - bounds.top,
          width: source.width,
          height: source.height,
        }
      : { left: 0, top: 0, width: bounds.width, height: bounds.height };
  switch (position) {
    case "bottom": {
      // Sit above the page navigation that floats at the bottom of PDFs.
      const center = bounds.left + area.left + area.width / 2;
      const navigation = [...pane.querySelectorAll(".page-navigation")].map(
        (element) => element.getBoundingClientRect(),
      );
      const floor = Math.min(
        bounds.top + area.top + area.height - inset,
        ...navigation
          .filter((r) => r.width > 0 && r.left < center && r.right > center)
          .map((r) => r.top - 8),
      );
      return {
        left: area.left + area.width / 2,
        bottom: bounds.bottom - floor,
      };
    }
    case "left":
      return { left: area.left + inset, top: area.top + area.height / 2 };
    case "right":
      return {
        right: bounds.width - area.left - area.width + inset,
        top: area.top + area.height / 2,
      };
    default:
      return { left: area.left + area.width / 2, top: area.top + inset };
  }
}

export function AnnotationToolDock({
  pane,
  position,
  tool,
  color,
  onTool,
  onColor,
  canDraw,
  width,
  onWidth,
  onUndo,
}: {
  pane: RefObject<HTMLDivElement | null>;
  position: AnnotationToolbarPosition;
  tool: AnnotationTool;
  color: string;
  onTool: (tool: AnnotationTool) => void;
  onColor: (color: string) => void;
  canDraw: boolean;
  width: number;
  onWidth: (value: number) => void;
  onUndo: () => void;
}) {
  const [style, setStyle] = useState<CSSProperties>();
  const [colorsOpen, setColorsOpen] = useState(false);
  const vertical = position === "left" || position === "right";
  const side = awayFrom[position];
  useLayoutEffect(() => {
    const root = pane.current;
    if (!root) return;
    let observed: Element | null = null;
    let placed = "";
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = dockStyle(root, position);
      const key = JSON.stringify(next);
      if (key !== placed) {
        placed = key;
        setStyle(next);
      }
      const source = root.querySelector(".translation-source");
      if (source !== observed) {
        if (observed) resize.unobserve(observed);
        if (source) resize.observe(source);
        observed = source;
      }
    };
    // Reader content changes often; place the dock at most once a frame.
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    // Reading mode and side changes move the source without resizing it, and
    // the page navigation comes and goes with the reading mode.
    const mutations = new MutationObserver(schedule);
    mutations.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-mode", "data-swapped", "data-stacked"],
    });
    update();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
    };
  }, [pane, position]);
  return (
    <div
      className="annotation-tool-dock"
      role="toolbar"
      aria-label={t("标注工具")}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      data-position={position}
      style={{ ...style, visibility: style ? "visible" : "hidden" }}
    >
      <ToggleGroup
        aria-label={t("标注工具")}
        orientation={vertical ? "vertical" : "horizontal"}
        spacing={1}
        value={[tool]}
        onValueChange={(value) =>
          onTool(
            tools.find((item) => item.value === value[0])?.value ?? "select",
          )
        }
      >
        {tools
          .filter((item) => canDraw || item.value !== "ink")
          .map(({ value, label, icon: Icon }) => (
            <Tooltip key={value}>
              <TooltipTrigger
                render={
                  <ToggleGroupItem
                    value={value}
                    aria-label={label()}
                    className="annotation-tool"
                  />
                }
              >
                <Icon />
              </TooltipTrigger>
              <TooltipContent side={side}>{label()}</TooltipContent>
            </Tooltip>
          ))}
      </ToggleGroup>
      <span className="annotation-tool-divider" aria-hidden />
      {tool === "ink" && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                className="annotation-tool"
                aria-label={t("撤销上一笔")}
                onClick={onUndo}
              />
            }
          >
            <Undo2 />
          </TooltipTrigger>
          <TooltipContent side={side}>{t("撤销上一笔")}</TooltipContent>
        </Tooltip>
      )}
      <Popover open={colorsOpen} onOpenChange={setColorsOpen}>
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("标注颜色")}
                    className="annotation-tool"
                  />
                }
              />
            }
          >
            <span
              className="annotation-tool-color"
              style={{ background: color }}
            />
          </TooltipTrigger>
          <TooltipContent side={side}>{t("标注颜色")}</TooltipContent>
        </Tooltip>
        <PopoverContent side={side} className="w-auto p-1.5">
          <ColorSwatches
            action={t("标注颜色")}
            current={color}
            onPick={(value) => {
              onColor(value);
              if (tool !== "ink") setColorsOpen(false);
            }}
          />
          {tool === "ink" && (
            <div className="w-40 space-y-2 px-1 pb-2">
              <div className="flex h-6 items-center gap-3">
                <span
                  aria-hidden
                  className="flex-1 rounded-full"
                  style={{ background: color, height: width + "pt" }}
                />
                <span className="text-xs tabular-nums text-muted-foreground">
                  {width} pt
                </span>
              </div>
              <Slider
                thumbLabel={t("画笔粗细")}
                getAriaValueText={(_, value) => value + " pt"}
                thumbAlignment="center"
                min={0.5}
                max={12}
                step={0.1}
                value={[width]}
                onValueChange={(value) => {
                  const next = typeof value === "number" ? value : value[0];
                  if (next !== undefined) onWidth(next);
                }}
              />
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
