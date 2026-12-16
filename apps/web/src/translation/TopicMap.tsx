import {
  lazy,
  Suspense,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  FileImage,
  Focus,
  GitFork,
  LocateFixed,
  Minus,
  Network,
  Plus,
  Sigma,
  Sparkles,
  Table2,
} from "lucide-react";
import type { PDFBlock, TOCItem, TranslationBlock } from "@neoread/core";
import type {
  ReadingBranch,
  ReadingLevel,
  ReadingLevelParagraph,
} from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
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
  argumentTree,
  topicLabel,
  topicLayout,
  topicPath,
  topicTree,
  type TopicNode,
} from "./topic-tree";
import "./topic-map.css";

const MathFormula = lazy(() => import("../chat/MathFormula"));

// Keep labels plain text apart from inline TeX. Markdown could add links
// inside the node button, or turn an entire branch title into a block.
export function mapText(text?: string) {
  if (!text?.includes("$")) return text;
  return text
    .split(/(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?![\d$])/g)
    .map((part, i) =>
      i % 2 ? (
        <Suspense key={i} fallback={part}>
          <MathFormula value={part} display={false} />
        </Suspense>
      ) : (
        part
      ),
    );
}

export type MapMode = "structure" | "smart" | "links";

export interface TopicPosition {
  open: Map<string, number>;
  selected?: string;
  current?: string;
  focus?: number;
  zoom: number;
  left: number;
  top: number;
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
  const detail =
    info?.point && info.point !== label && info.subject === label
      ? info.point
      : undefined;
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
            data-asset={!info || undefined}
            onClick={visit}
          />
        }
      >
        {info ? <i className="level-dot" /> : <Icon />}
        <span>
          {mapText(label)}
          {detail && <span className="map-takeaway">{mapText(detail)}</span>}
        </span>
        <small>
          {ai && <Sparkles aria-label="AI" />}
          {t("第 {{page}} 页", { page: block.page })}
        </small>
      </TooltipTrigger>
      <TooltipContent className="max-w-80 flex-col items-start gap-1 px-3 py-2 leading-relaxed">
        <strong className="line-clamp-5">{mapText(label)}</strong>
        {detail && <span className="line-clamp-6">{mapText(detail)}</span>}
        <span className="opacity-75">
          {info && (ai ? "AI" : t("本地摘录"))}{" "}
          {t("第 {{page}} 页", { page: block.page })}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

export function TopicMap({
  entry,
  branches,
  mode,
  compareButton,
  onPreview,
  hasLinksTab,
  onMode,
  prompt,
  blocks,
  outline,
  title,
  paragraphs,
  translations,
  saved,
  aiAction,
  current,
  position,
  onClose,
  onVisit,
}: {
  branches?: ReadingBranch[];
  entry?: string;
  mode: MapMode;
  compareButton: ReactNode;
  onPreview?: (id: string) => void;
  hasLinksTab: boolean;
  onMode: (mode: MapMode, focus?: string) => void;
  prompt?: ReactNode;
  blocks: PDFBlock[];
  outline: TOCItem[];
  title: string;
  paragraphs: Map<string, ReadingLevelParagraph>;
  translations?: Map<string, TranslationBlock>;
  saved?: Map<string, ReadingLevel>;
  aiAction?: ReactNode;
  current?: string;
  position: RefObject<TopicPosition | undefined>;
  onClose: () => void;
  onVisit: (block: PDFBlock) => void;
}) {
  const roots = useMemo(
    () =>
      mode === "links"
        ? []
        : branches
          ? argumentTree(blocks, branches)
          : topicTree(blocks, outline, paragraphs, translations),
    [mode, branches, blocks, outline, paragraphs, translations],
  );
  const heading = blocks.find((b) => b.label === "doc_title");
  const name =
    (heading &&
      (translatedText(translations?.get(heading.id)) || heading.text)) ||
    title;
  const resume =
    position.current?.current === current ? position.current : undefined;
  const [open, setOpen] = useState(() => {
    if (resume) return resume.open;
    const path =
      topicPath(roots, entry ?? current) ?? new Map<string, number>();
    if (entry && path.size) return path;
    if (path.size && !path.has(roots[0]?.id)) return path;
    const heading = roots.find((node) => node.id === current);
    if (heading?.children.length) return path.set(heading.id, 0);
    for (const node of roots.slice(0, 2)) {
      if (node.children.length && !path.has(node.id)) path.set(node.id, 0);
    }
    return path;
  });
  const [focus, setFocus] = useState(resume?.focus);
  const [preview, setPreview] = useState<string>();
  const [selected, setSelected] = useState<string | undefined>(
    resume ? resume.selected : entry && "point-" + entry,
  );
  const counts = useMemo(() => {
    if (!branches?.length) return;
    const points = branches.flatMap((b) => b.points);
    return t("{{points}} 个观点 · {{paragraphs}} 段", {
      points: points.length,
      paragraphs: points.reduce((n, p) => n + p.sources.length, 0),
    });
  }, [branches]);
  const layout = useMemo(() => topicLayout(roots, open), [roots, open]);
  const claim =
    branches &&
    layout.nodes.find(
      ({ node }) =>
        node.summary &&
        open.has(node.id) &&
        (selected
          ? node.id === selected
          : node.children.some((child) => child.id === current)),
    )?.node;
  const toggled = useRef<{ id: string; y: number }>(undefined);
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
    if (!roots.length) return;
    const { scrollLeft: left, scrollTop: top } = view.current!;
    position.current = { left, top, open, zoom, current, focus, selected };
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
    if (!roots.length) return;
    if (resume) {
      host.scrollLeft = resume.left;
      host.scrollTop = resume.top;
    } else {
      // Fit a whole three-column tree on smaller windows. Tall papers can
      // scroll vertically instead of reducing every label to a few pixels.
      setZoom(
        position.current?.zoom ??
          Math.min(
            Math.max(0.7, host.clientWidth / width),
            Math.max(0.8, fit()),
          ),
      );
      host
        .querySelector<HTMLElement>(
          entry ? "[data-selected]" : "[aria-current]",
        )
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
  function changeBranch(node: TopicNode, branch: number, page?: number) {
    setSelected(node.summary && page !== undefined ? node.id : undefined);
    const next = new Map(open);
    if (page === undefined) next.delete(node.id);
    else next.set(node.id, page);
    const slot = layout.nodes.find((n) => n.node === node)!;
    toggled.current = {
      id: node.id,
      y: slot.y * zoom - view.current!.scrollTop,
    };
    setFocus(next.has(roots[branch].id) ? branch : undefined);
    setOpen(next);
  }
  useLayoutEffect(() => {
    const anchor = toggled.current;
    if (!anchor) return;
    const slot = layout.nodes.find((n) => n.node.id === anchor.id);
    toggled.current = undefined;
    const host = view.current!;
    if (!slot) return;
    // Pin the clicked heading while the rest of a long tree moves around it.
    host.scrollTop = slot.y * zoom - anchor.y;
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
    setSelected(undefined);
    const path = topicPath(roots, current);
    if (path)
      flushSync(() => {
        setOpen(new Map([...open, ...path]));
        const branch = roots.findIndex(
          (n) => path.has(n.id) || n.id === current,
        );
        setFocus(branch < 0 ? undefined : branch);
      });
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
      data-mode={mode}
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
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={close}
            aria-label={t("返回正文")}
          >
            <ArrowLeft />
            <span>{t("返回正文")}</span>
          </Button>
          {compareButton}
        </div>
        <ToggleGroup
          className="map-modes"
          aria-label={t("思维导图")}
          size="sm"
          value={[mode]}
          onValueChange={([next]) => {
            if (!next) return;
            remember();
            onMode(next as MapMode, claim?.block.id);
          }}
        >
          <ToggleGroupItem value="structure" aria-label={t("结构导图")}>
            <Network />
            {t("结构")}
          </ToggleGroupItem>
          <ToggleGroupItem value="smart" aria-label={t("智能导图")}>
            <Sparkles />
            {t("智能")}
          </ToggleGroupItem>
          {hasLinksTab && (
            <ToggleGroupItem value="links" aria-label={t("证据链")}>
              <GitFork />
              {t("证据链")}
            </ToggleGroupItem>
          )}
        </ToggleGroup>
        <div>
          {aiAction}
          {mode !== "links" && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("定位阅读位置")}
              title={t("定位阅读位置")}
              disabled={!roots.length}
              onClick={locate}
            >
              <LocateFixed />
            </Button>
          )}
          {mode !== "links" && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("收起全部")}
              title={t("收起全部")}
              disabled={!open.size}
              onClick={() => {
                setSelected(undefined);
                setOpen(new Map());
                setFocus(undefined);
              }}
            >
              <ChevronsDownUp />
            </Button>
          )}
        </div>
      </header>
      <div
        className="map-viewport"
        tabIndex={-1}
        ref={view}
        onPointerDown={(e) => {
          if (
            mode === "links" ||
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
        {!roots.length ? (
          prompt
        ) : (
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
                data-density={
                  zoom < 0.75 ? "overview" : zoom >= 1.15 ? "detail" : undefined
                }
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
                        data-muted={
                          (focus !== undefined && focus !== branch) || undefined
                        }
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
                  <span>{mapText(name)}</span>
                  {counts && <small>{counts}</small>}
                </div>
                {layout.nodes.map(({ node, x, y, branch }) => {
                  const expanded = open.has(node.id);
                  const inspect =
                    onPreview &&
                    (() => {
                      setPreview(node.id);
                      onPreview(node.block.id);
                    });
                  const visit = () => {
                    if (inspect) return inspect();
                    remember();
                    onVisit(node.block);
                  };
                  return (
                    <div
                      className="map-node"
                      key={node.id}
                      data-preview={
                        (!!inspect && preview === node.id) || undefined
                      }
                      onPointerEnter={inspect}
                      onFocus={inspect}
                      data-branch={branch % 6}
                      data-muted={
                        (focus !== undefined && focus !== branch) || undefined
                      }
                      style={{
                        transform: "translate(" + x + "px," + y + "px)",
                      }}
                    >
                      {node.kind === "section" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="map-section"
                          title={node.summary ?? node.label}
                          data-claim={node.summary ? true : undefined}
                          data-selected={claim === node || undefined}
                          aria-expanded={
                            node.children.length ? expanded : undefined
                          }
                          aria-current={
                            current === node.id ? "location" : undefined
                          }
                          onClick={() => {
                            if (!node.children.length) return visit();
                            changeBranch(
                              node,
                              branch,
                              expanded ? undefined : 0,
                            );
                          }}
                        >
                          <span>{mapText(node.label)}</span>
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
                {layout.pagers.map(({ node, branch, x, y, page, total }) => (
                  <div
                    className="map-pager"
                    key={node.id}
                    data-muted={
                      (focus !== undefined && focus !== branch) || undefined
                    }
                    style={{ left: x, top: y }}
                    role="group"
                    aria-label={node.label}
                  >
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      disabled={page === 0}
                      aria-label={t("上一组")}
                      onClick={() => changeBranch(node, branch, page - 1)}
                    >
                      <ChevronLeft />
                    </Button>
                    <span aria-live="polite">
                      {page + 1} / {total}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      disabled={page + 1 >= total}
                      aria-label={t("下一组")}
                      onClick={() => changeBranch(node, branch, page + 1)}
                    >
                      <ChevronRight />
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
      {claim && (
        <div className="map-claim" role="status">
          <Sparkles />
          <span>{mapText(claim.summary)}</span>
        </div>
      )}
      {!!roots.length && (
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
      )}
    </section>
  );
}
