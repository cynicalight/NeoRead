import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  ChevronsDownUp,
  FileImage,
  Focus,
  LocateFixed,
  Minus,
  Network,
  Plus,
  Sigma,
  Table2,
} from "lucide-react";
import type { PDFBlock, TOCItem, TranslationBlock } from "@neoread/core";
import type { ReadingLevel, ReadingLevelParagraph } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@neoread/ui/components/tooltip";
import {
  anchorShift,
  minZoom,
  maxZoom,
  stepZoom,
  wheelZoom,
} from "../chat/mermaid-zoom";
import { t } from "../i18n";
import { translatedText } from "./reflow";
import { paragraphInsight } from "./reading-levels";
import {
  topicLabel,
  topicLayout,
  topicTree,
  type TopicNode,
} from "./topic-tree";
import "./topic-map.css";

export interface TopicPosition {
  open: Set<string>;
  zoom: number;
  left: number;
  top: number;
}

function pathTo(nodes: TopicNode[], id?: string): string[] | undefined {
  if (!id) return;
  for (const node of nodes) {
    if (node.id === id) return [];
    const path = pathTo(node.children, id);
    if (path) return [node.id, ...path];
  }
}

function Topic({
  node,
  paragraph,
  saved,
  translation,
  visit,
  current,
}: {
  node: TopicNode;
  paragraph?: ReadingLevelParagraph;
  saved?: ReadingLevel;
  translation?: TranslationBlock;
  visit: () => void;
  current: boolean;
}) {
  const block = node.block;
  const ai = saved?.source === block.text ? saved : undefined;
  const info = useMemo(
    () => paragraph && paragraphInsight(paragraph.sentences, translation, ai),
    [paragraph, translation, ai],
  );
  const Icon =
    block.label === "table"
      ? Table2
      : block.label === "display_formula"
        ? Sigma
        : FileImage;
  const label =
    ai?.topic ?? (info ? topicLabel(info.subject, info.point) : node.label);
  return (
    <Tooltip>
      <TooltipTrigger
        delay={280}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="map-leaf"
            aria-current={current ? "location" : undefined}
            data-role={info?.role}
            onClick={visit}
          />
        }
      >
        {info ? <i className="level-dot" /> : <Icon />}
        <span>{label}</span>
        <small>{t("第 {{page}} 页", { page: block.page })}</small>
      </TooltipTrigger>
      <TooltipContent className="max-w-80 flex-col items-start gap-1 px-3 py-2 leading-relaxed">
        <strong className="line-clamp-5">{label}</strong>
        {info?.point && info.point !== label && info.subject === label && (
          <span className="line-clamp-6">{info.point}</span>
        )}
        <span className="opacity-75">
          {info && (ai ? "AI" : t("本地摘录"))}{" "}
          {t("第 {{page}} 页", { page: block.page })}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

export function TopicMap({
  blocks,
  outline,
  title,
  paragraphs,
  translations,
  saved,
  current,
  position,
  onClose,
  onVisit,
}: {
  blocks: PDFBlock[];
  outline: TOCItem[];
  title: string;
  paragraphs: Map<string, ReadingLevelParagraph>;
  translations?: Map<string, TranslationBlock>;
  saved?: Map<string, ReadingLevel>;
  current?: string;
  position: RefObject<TopicPosition | undefined>;
  onClose: () => void;
  onVisit: (block: PDFBlock) => void;
}) {
  const roots = useMemo(
    () => topicTree(blocks, outline, paragraphs, translations),
    [blocks, outline, paragraphs, translations],
  );
  const heading = blocks.find((b) => b.label === "doc_title");
  const name =
    (heading &&
      (translatedText(translations?.get(heading.id)) || heading.text)) ||
    title;
  const [open, setOpen] = useState(() => {
    if (position.current) return position.current.open;
    const path = pathTo(roots, current);
    if (path?.length && path[0] !== roots[0]?.id) return new Set(path);
    const opening = roots
      .slice(0, 2)
      .filter((n) => n.children.length > 0 && n.children.length <= 7);
    return new Set([...(path ?? []), ...opening.map((n) => n.id)]);
  });
  const layout = useMemo(() => topicLayout(roots, open), [roots, open]);
  const toggled = useRef<string>(undefined);
  const view = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState(position.current?.zoom ?? 1);
  const width = layout.width + 80,
    height = Math.max(210, layout.height + 80);
  const fit = () =>
    Math.min(
      1,
      view.current!.clientWidth / width,
      view.current!.clientHeight / height,
    );
  const remember = () => {
    const { scrollLeft: left, scrollTop: top } = view.current!;
    position.current = { left, top, open, zoom };
  };
  function resize(next: number, x?: number, y?: number) {
    const host = view.current!,
      box = canvas.current!.getBoundingClientRect(),
      bounds = host.getBoundingClientRect();
    x ??= bounds.left + bounds.width / 2;
    y ??= bounds.top + bounds.height / 2;
    if (!box.width || !box.height) {
      setZoom(next);
      return;
    }
    const anchor = {
      x,
      y,
      fx: (x - box.left) / box.width,
      fy: (y - box.top) / box.height,
    };
    flushSync(() => setZoom(next));
    const shift = anchorShift(anchor, canvas.current!.getBoundingClientRect());
    host.scrollLeft += shift.x;
    host.scrollTop += shift.y;
  }
  useLayoutEffect(() => {
    const host = view.current!;
    host.focus({ preventScroll: true });
    if (position.current) {
      host.scrollLeft = position.current.left;
      host.scrollTop = position.current.top;
    } else {
      // Fit a whole three-column tree on smaller windows. Tall papers can
      // scroll vertically instead of reducing every label to a few pixels.
      setZoom(
        Math.min(Math.max(0.7, host.clientWidth / width), Math.max(0.8, fit())),
      );
      host
        .querySelector<HTMLElement>("[aria-current]")
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      resize(
        wheelZoom(
          canvas.current!.getBoundingClientRect().width /
            canvas.current!.offsetWidth,
          event,
        ),
        event.clientX,
        event.clientY,
      );
    };
    host.addEventListener("wheel", wheel, { passive: false });
    return () => host.removeEventListener("wheel", wheel);
  }, []);
  function toggle(node: TopicNode) {
    const next = new Set(open);
    const expanding = !next.delete(node.id);
    if (expanding) next.add(node.id);
    toggled.current = node.id;
    setOpen(next);
  }
  useLayoutEffect(() => {
    if (!toggled.current) return;
    const slot = layout.nodes.find((n) => n.node.id === toggled.current);
    toggled.current = undefined;
    const host = view.current!;
    if (!slot) return;
    // Keep a deep branch and its new column in reach, including on narrow panes.
    const top = (slot.y + 40) * zoom;
    if (
      top < host.scrollTop + 28 ||
      top > host.scrollTop + host.clientHeight - 28
    )
      host.scrollTop = top - host.clientHeight / 2;
    const left = (slot.x + 40) * zoom;
    const right = left + (open.has(slot.node.id) ? 542 : 228) * zoom;
    if (right > host.scrollLeft + host.clientWidth)
      host.scrollLeft = right - host.clientWidth;
    else if (left < host.scrollLeft) host.scrollLeft = left - 16;
  }, [layout, open, zoom]);
  function locate() {
    const path = pathTo(roots, current);
    if (path) flushSync(() => setOpen(new Set([...open, ...path])));
    const el =
      view.current!.querySelector<HTMLElement>("[aria-current]") ??
      canvas.current!.querySelector<HTMLElement>(".map-title");
    el?.scrollIntoView?.({ block: "center", inline: "center" });
  }
  const close = () => {
    remember();
    onClose();
  };
  const centers = new Map(layout.nodes.map((n) => [n.node, n.y]));
  return (
    <section
      className="paper-map"
      aria-label={t("思维导图")}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <header>
        <Button variant="ghost" size="sm" onClick={close}>
          <ArrowLeft />
          {t("返回正文")}
        </Button>
        <strong>
          <Network />
          {t("思维导图")}
        </strong>
        <div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("定位阅读位置")}
            title={t("定位阅读位置")}
            onClick={locate}
          >
            <LocateFixed />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("收起全部")}
            title={t("收起全部")}
            disabled={!open.size}
            onClick={() => setOpen(new Set())}
          >
            <ChevronsDownUp />
          </Button>
        </div>
      </header>
      <div
        className="map-viewport"
        tabIndex={-1}
        ref={view}
        onPointerDown={(e) => {
          if (
            e.button !== 0 ||
            e.pointerType === "touch" ||
            (e.target as Element).closest("button")
          )
            return;
          const host = e.currentTarget;
          host.setPointerCapture(e.pointerId);
          drag.current = {
            x: e.clientX + host.scrollLeft,
            y: e.clientY + host.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId))
            return;
          e.currentTarget.scrollLeft = drag.current.x - e.clientX;
          e.currentTarget.scrollTop = drag.current.y - e.clientY;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <div
          className="map-space"
          style={{ width: width * zoom, height: height * zoom }}
        >
          <div
            ref={canvas}
            className="map-canvas"
            style={{ width, height, transform: "scale(" + zoom + ")" }}
          >
            <div
              className="map-graph"
              style={{ top: (height - layout.height) / 2 }}
            >
              <svg aria-hidden width={layout.width} height={layout.height}>
                {layout.nodes.map(({ node, x, y, branch, parent }) => {
                  const px = parent ? x - 56 : 212,
                    py = parent ? centers.get(parent)! : layout.center,
                    mid = (px + x) / 2;
                  return (
                    <path
                      key={node.id}
                      data-branch={branch % 6}
                      d={["M", px, py, "C", mid, py, mid, y, x, y].join(" ")}
                    />
                  );
                })}
              </svg>
              <div
                className="map-title"
                style={{ top: layout.center }}
                title={name}
              >
                <BookOpen />
                <span>{name}</span>
              </div>
              {layout.nodes.map(({ node, x, y, branch }) => {
                const expanded = open.has(node.id);
                const visit = () => {
                  remember();
                  onVisit(node.block);
                };
                return (
                  <div
                    className="map-node"
                    key={node.id}
                    data-branch={branch % 6}
                    style={{ transform: "translate(" + x + "px," + y + "px)" }}
                  >
                    {node.kind === "section" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="map-section"
                        title={node.label}
                        aria-expanded={
                          node.children.length ? expanded : undefined
                        }
                        aria-current={
                          current === node.id ? "location" : undefined
                        }
                        onClick={() => {
                          if (!node.children.length) return visit();
                          toggle(node);
                        }}
                      >
                        <span>{node.label}</span>
                        {!!node.children.length && (
                          <>
                            <small>{node.children.length}</small>
                            <ChevronRight />
                          </>
                        )}
                      </Button>
                    ) : (
                      <Topic
                        node={node}
                        current={node.id === current}
                        paragraph={paragraphs.get(node.id)}
                        saved={saved?.get(node.id)}
                        translation={translations?.get(node.id)}
                        visit={visit}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <div className="map-zoom">
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("缩小")}
          aria-label={t("缩小")}
          disabled={zoom <= minZoom}
          onClick={() => resize(stepZoom(zoom, -1))}
        >
          <Minus />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          title={t("恢复原始大小")}
          onClick={() => resize(1)}
        >
          {Math.round(zoom * 100)}%
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("放大")}
          aria-label={t("放大")}
          disabled={zoom >= maxZoom}
          onClick={() => resize(stepZoom(zoom, 1))}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("适应窗口")}
          aria-label={t("适应窗口")}
          onClick={() => setZoom(fit() || 1)}
        >
          <Focus />
        </Button>
      </div>
    </section>
  );
}
