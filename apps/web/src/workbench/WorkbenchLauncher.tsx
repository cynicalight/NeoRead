import { t } from "../i18n";
import {
  use,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@neoread/ui/components/popover";
import { ActivityContext } from "./workbench-activity";
import { WorkbenchTaskList } from "./WorkbenchActivity";
import { Button } from "@neoread/ui/components/button";
import { cn } from "@neoread/ui/lib/utils";
import { WorkbenchMascot, type WorkbenchMascotStatus } from "./WorkbenchMascot";

const dragThreshold = 5;
const edgeInset = 8;
const moveKeys: Record<string, [number, number]> = {
  ArrowLeft: [-16, 0],
  ArrowRight: [16, 0],
  ArrowUp: [0, -16],
  ArrowDown: [0, 16],
};

type Point = { x: number; y: number };

function clampAxis(value: number, available: number) {
  const inset = Math.min(edgeInset, Math.max(0, available / 2));
  return Math.max(inset, Math.min(value, available - inset));
}

function place(x: number, y: number, width: number, height: number): Point {
  return {
    x: clampAxis(x, window.innerWidth - width),
    y: clampAxis(y, window.innerHeight - height),
  };
}

export function WorkbenchLauncher({
  onOpen,
  status,
  message = t("双击打开工作台"),
  className,
}: {
  onOpen: () => void;
  status?: WorkbenchMascotStatus;
  message?: string;
  className?: string;
}) {
  const [hint, setHint] = useState(false);
  const activity = use(ActivityContext);
  const running = activity?.data?.some((item) => !item.completed);
  const unseen = activity?.data?.some((item) => item.completed);
  const face = status ?? (running ? "thinking" : unseen ? "notify" : "idle");
  const description = [
    running && t("正在运行"),
    unseen && t("已完成未查看"),
    t("拖动或按方向键移动，双击打开工作台"),
  ]
    .filter(Boolean)
    .join(" · ");
  const [panel, setPanel] = useState(false);
  const [position, setPosition] = useState<Point>();
  const [dragging, setDragging] = useState(false);
  const launcher = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ id: number; start: Point; rect: DOMRect } | null>(
    null,
  );
  const suppressPointerClick = useRef(false);
  const firstPointerClick = useRef(false);
  const timer = useRef(0);
  useEffect(() => {
    function onResize() {
      const rect = launcher.current?.getBoundingClientRect();
      if (!rect) return;
      setPosition(
        (current) =>
          current && place(current.x, current.y, rect.width, rect.height),
      );
    }
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.clearTimeout(timer.current);
    };
  }, []);
  const hideHint = () => {
    window.clearTimeout(timer.current);
    setHint(false);
    setPanel(false);
  };
  const open = () => {
    firstPointerClick.current = false;
    hideHint();
    onOpen();
  };

  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (
      event.button !== 0 ||
      ("isPrimary" in event.nativeEvent && !event.isPrimary) ||
      gesture.current
    )
      return;
    const rect = launcher.current?.getBoundingClientRect();
    if (!rect) return;
    suppressPointerClick.current = false;
    gesture.current = {
      id: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      rect,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    const dx = event.clientX - active.start.x;
    const dy = event.clientY - active.start.y;
    if (!suppressPointerClick.current) {
      if (dx * dx + dy * dy < dragThreshold * dragThreshold) return;
      suppressPointerClick.current = true;
      firstPointerClick.current = false;
      hideHint();
      setDragging(true);
    }
    const { left, top, width, height } = active.rect;
    setPosition(place(left + dx, top + dy, width, height));
  }

  function stopDrag(event: PointerEvent<HTMLButtonElement>) {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = null;
    if (suppressPointerClick.current) setDragging(false);
  }
  return (
    <div
      ref={launcher}
      className={cn("fixed right-6 bottom-6 z-40 size-16", className)}
      style={
        position && {
          left: position.x,
          top: position.y,
          right: "auto",
          bottom: "auto",
        }
      }
    >
      <Popover
        open={(panel || hint) && !dragging}
        onOpenChange={(next, details) => {
          if (details.reason === "trigger-press" || dragging) return;
          if (next) setPanel(true);
          else hideHint();
        }}
      >
        <PopoverTrigger
          openOnHover
          delay={180}
          closeDelay={220}
          render={
            <Button
              type="button"
              variant="ghost"
              className={cn(
                "size-16 touch-none select-none rounded-2xl p-0 hover:bg-transparent [-webkit-app-region:no-drag]",
                dragging
                  ? "cursor-grabbing"
                  : "cursor-grab motion-safe:transition-transform motion-safe:hover:-translate-y-0.5 motion-safe:active:scale-95",
              )}
              aria-label={t("工作台快捷入口")}
              aria-description={description}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible"))
                  setPanel(true);
              }}
              onPointerDown={startDrag}
              onPointerMove={moveDrag}
              onPointerUp={(event) => {
                moveDrag(event);
                stopDrag(event);
              }}
              onPointerCancel={stopDrag}
              onLostPointerCapture={stopDrag}
              onKeyDown={(event) => {
                const direction = moveKeys[event.key];
                if (
                  !direction ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey
                )
                  return;
                const rect = launcher.current?.getBoundingClientRect();
                if (!rect) return;
                event.preventDefault();
                hideHint();
                setPosition(
                  place(
                    rect.left + direction[0],
                    rect.top + direction[1],
                    rect.width,
                    rect.height,
                  ),
                );
              }}
              onClick={(event) => {
                if (!event.detail)
                  open(); // Keyboard or assistive technology.
                else if (!suppressPointerClick.current && event.detail === 1) {
                  firstPointerClick.current = true;
                  window.clearTimeout(timer.current);
                  timer.current = window.setTimeout(
                    () => setHint((visible) => !visible),
                    220,
                  );
                }
              }}
              onDoubleClick={() => {
                if (!suppressPointerClick.current && firstPointerClick.current)
                  open();
              }}
            >
              <WorkbenchMascot className="size-16" status={face} />
              {unseen && face === "thinking" && (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 size-2.5 rounded-full bg-primary ring-2 ring-background"
                />
              )}
            </Button>
          }
        />
        <PopoverContent
          side="top"
          align="end"
          initialFocus={false}
          finalFocus={false}
          aria-label={t("任务列表")}
          className="w-80 max-w-[calc(100vw-1rem)] max-h-[min(24rem,var(--available-height))] overflow-y-auto p-1.5"
        >
          <WorkbenchTaskList onOpen={open} />
          {hint && (
            <p
              role="status"
              className="border-t px-2 pt-2 pb-1 text-xs text-muted-foreground"
            >
              {message}
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
