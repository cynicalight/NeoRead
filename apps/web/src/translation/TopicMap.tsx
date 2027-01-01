import {
  lazy,
  Suspense,
  useEffect,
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
  ArrowLeftRight,
  ArrowRight,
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
  X,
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
  kindLabels,
  type EvidenceGraph,
  type LinkPosition,
  type Edge,
} from "./evidence";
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
  link?: LinkPosition;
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

function MapLink({
  edge,
  adjacent,
  move,
  preview,
  visit,
  details,
  close,
}: {
  edge: Edge;
  adjacent: Edge[];
  move: (edge: Edge) => void;
  preview?: (id: string) => void;
  visit: (block: PDFBlock, index: number) => void;
  details: () => void;
  close: () => void;
}) {
  const kind = edge.link.kind;
  const Arrow = kind === "contrast" ? ArrowLeftRight : ArrowRight;
  const i = adjacent.indexOf(edge);
  const end = ({ point, block, index, quote }: Edge["from"]) => (
    <Button
      variant="ghost"
      size="xs"
      title={quote}
      onFocus={() => preview?.(block.id)}
      onPointerEnter={() => preview?.(block.id)}
      onClick={() => (preview ? preview(block.id) : visit(block, index))}
    >
      <span>{mapText(point.title)}</span>
      <small>{t("第 {{page}} 页", { page: block.page })}</small>
    </Button>
  );
  return (
    <div className="map-link-preview" data-kind={kind}>
      <div className="map-link-pair">
        {end(edge.from)}
        <strong>
          {kindLabels()[kind]}
          <Arrow />
        </strong>
        {end(edge.to)}
      </div>
      <p aria-live="polite">{mapText(edge.link.reason)}</p>
      <div className="map-link-actions">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("关闭关联")}
          title={t("关闭关联")}
          onClick={close}
        >
          <X />
        </Button>
        <Button size="xs" variant="ghost" onClick={details}>
          <GitFork />
          {t("关联依据")}
        </Button>
        {adjacent.length > 1 && (
          <>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("上一条关联")}
              onClick={() =>
                move(adjacent[(i + adjacent.length - 1) % adjacent.length])
              }
            >
              <ChevronLeft />
            </Button>
            <span>
              {i + 1} / {adjacent.length}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("下一条关联")}
              onClick={() => move(adjacent[(i + 1) % adjacent.length])}
            >
              <ChevronRight />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export function TopicMap({
  entry,
  graph,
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
  entry?: LinkPosition;
  graph?: EvidenceGraph;
  mode: MapMode;
  compareButton: ReactNode;
  onPreview?: (id: string) => void;
  hasLinksTab: boolean;
  onMode: (mode: MapMode, selection?: LinkPosition) => void;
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
  onVisit: (block: PDFBlock, index?: number) => void;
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
      topicPath(roots, entry?.focus ?? current) ?? new Map<string, number>();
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
    resume ? resume.selected : entry && "point-" + entry.focus,
  );
  const [link, setLink] = useState(resume ? resume.link : entry);
  const [hovered, setHovered] = useState<string>();
  const origin = link && graph?.points.get(link.focus);
  const nearby = origin && graph?.neighbours.get(origin);
  const candidate = graph?.edges[link?.edge ?? -1];
  const active =
    candidate && nearby?.includes(candidate) ? candidate : undefined;
  const show = (edge: Edge, focus = edge.from.point.id) => {
    if (graph) setLink({ focus, edge: graph.edges.indexOf(edge) });
  };
  const previewId =
    active && (active.from.point === origin ? active.from : active.to).block.id;
  useEffect(() => {
    if (previewId) onPreview?.(previewId);
  }, [previewId, onPreview]);
  // Reveal the two paths without replacing the reader's expanded tree.
  const visible = useMemo(() => {
    if (!active) return open;
    const paths = new Map<string, number>();
    for (const end of [active.from, active.to]) {
      topicPath(roots, "point-" + end.point.id)?.forEach((page, id) =>
        paths.set(id, page),
      );
    }
    return paths;
  }, [open, roots, active]);
  const counts = useMemo(() => {
    if (!branches?.length) return;
    const points = branches.flatMap((b) => b.points);
    return t("{{points}} 个观点 · {{paragraphs}} 段", {
      points: points.length,
      paragraphs: points.reduce((n, p) => n + p.sources.length, 0),
    });
  }, [branches]);
  const linkSpace = graph?.edges.length ? 120 : 0;
  const layout = useMemo(
    () => topicLayout(roots, visible, linkSpace),
    [roots, visible, linkSpace],
  );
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
  const [treeZoom, setTreeZoom] = useState(position.current?.zoom ?? 1);
  const [pairZoom, setPairZoom] = useState<number>();
  const [pairFit, setPairFit] = useState(1);
  const zoom = active ? (pairZoom ?? Math.min(treeZoom, pairFit)) : treeZoom;
  const setZoom = active ? setPairZoom : setTreeZoom;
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
    position.current = {
      left,
      top,
      open,
      zoom: treeZoom,
      current,
      focus,
      selected,
      link,
    };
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
      setTreeZoom(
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
  }, []);
  useLayoutEffect(() => {
    const host = view.current!;
    if (!roots.length) return;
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
  }, [setZoom]);
  function changeBranch(node: TopicNode, branch: number, page?: number) {
    beforeLink.current = undefined;
    setLink(undefined);
    setSelected(node.summary && page !== undefined ? node.id : undefined);
    const next = new Map(visible);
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
    const right =
      left + ((open.has(slot.node.id) ? 542 : 228) + linkSpace) * zoom;
    if (right > host.scrollLeft + host.clientWidth)
      host.scrollLeft = right - host.clientWidth;
    else if (left < host.scrollLeft) host.scrollLeft = left - 16;
  }, [layout, open, zoom]);
  function locate() {
    setLink(undefined);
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
  const slots = useMemo(
    () => new Map(layout.nodes.map((n) => [n.node.id, n])),
    [layout],
  );
  const ends = (edge: Edge) => [
    slots.get("point-" + edge.from.point.id),
    slots.get("point-" + edge.to.point.id),
  ];
  const beforeLink = useRef<{ left: number; top: number }>(undefined);
  useLayoutEffect(() => {
    const host = view.current!;
    if (!active) {
      setPairZoom(undefined);
      if (beforeLink.current) {
        host.scrollLeft = beforeLink.current.left;
        host.scrollTop = beforeLink.current.top;
        beforeLink.current = undefined;
      }
      return;
    }
    beforeLink.current ??= { left: host.scrollLeft, top: host.scrollTop };
    const [a, b] = ends(active);
    if (!a || !b) return;
    const center = () => {
      // The divider moves after the comparison toggle. Fit both claim
      // columns and the arc, keeping manual zoom separate from tree zoom.
      if (host.clientWidth)
        setPairFit(Math.max(0.7, Math.min(1, host.clientWidth / 672)));
      host.scrollTop = ((a.y + b.y) / 2 + 40) * zoom - host.clientHeight / 2;
      host.scrollLeft = (a.x + 40 + 344) * zoom - host.clientWidth + 16;
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(host);
    return () => observer.disconnect();
  }, [active, layout, zoom]);
  const connected = (node: TopicNode) =>
    !!node.summary &&
    active &&
    [active.from, active.to].some((end) => end.point.id === node.block.id);
  const muted = (node: TopicNode, branch: number) =>
    (active
      ? !visible.has(node.id) && !connected(node)
      : focus !== undefined && focus !== branch) || undefined;
  return (
    <section
      className="paper-map"
      data-mode={mode}
      aria-label={t("思维导图")}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (active) setLink(undefined);
          else close();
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
            onMode(
              next as MapMode,
              active ? link : claim && { focus: claim.block.id },
            );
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
                setLink(undefined);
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
            (e.target as Element).closest("button, .map-arc")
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
                    const px = parent ? slots.get(parent.id)!.x + 212 : 212,
                      py = parent ? slots.get(parent.id)!.y : layout.center,
                      mid = (px + x) / 2;
                    return (
                      <path
                        key={node.id}
                        data-branch={branch % 6}
                        data-muted={muted(node, branch)}
                        d={["M", px, py, "C", mid, py, mid, y, x, y].join(" ")}
                      />
                    );
                  })}
                  {graph?.edges.map((edge, i) => {
                    const [a, b] = ends(edge);
                    if (!a || !b || (active && active !== edge)) return null;
                    const x = a.x + 247;
                    const bend =
                      x +
                      (active
                        ? 88
                        : Math.min(108, 24 + Math.abs(b.y - a.y) * 0.25));
                    const path = [
                      "M",
                      x,
                      a.y,
                      "C",
                      bend,
                      a.y,
                      bend,
                      b.y,
                      x,
                      b.y,
                    ].join(" ");
                    const lit =
                      active === edge ||
                      hovered === a.node.id ||
                      hovered === b.node.id;
                    return (
                      <g
                        key={i}
                        className="map-arc"
                        data-kind={edge.link.kind}
                        data-lit={lit || undefined}
                        onClick={() =>
                          active ? setLink(undefined) : show(edge)
                        }
                      >
                        <title>{edge.link.reason}</title>
                        <path d={path} />
                        <path d={path} className="map-arc-hit" />
                        {active && (
                          <g
                            className="map-arc-label"
                            transform={
                              "translate(" +
                              (x + 66) +
                              " " +
                              (a.y + b.y) / 2 +
                              ")"
                            }
                          >
                            <rect
                              x="-39"
                              y="-13"
                              width="78"
                              height="26"
                              rx="13"
                            />
                            <text textAnchor="middle" y="4">
                              {kindLabels()[edge.link.kind]}{" "}
                              {edge.link.kind === "contrast"
                                ? "↕"
                                : a.y < b.y
                                  ? "↓"
                                  : "↑"}
                            </text>
                          </g>
                        )}
                      </g>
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
                  const expanded = visible.has(node.id);
                  const point =
                    node.summary && graph?.points.get(node.block.id);
                  const links = point && graph?.neighbours.get(point);
                  const linked = connected(node);
                  const inspect =
                    onPreview &&
                    (() => {
                      setPreview(node.id);
                      const end =
                        linked &&
                        active &&
                        (active.from.point === point ? active.from : active.to);
                      onPreview(end ? end.block.id : node.block.id);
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
                      onPointerEnter={() => {
                        if (links) setHovered(node.id);
                        inspect?.();
                      }}
                      onPointerLeave={() => links && setHovered(undefined)}
                      onFocus={inspect}
                      data-branch={branch % 6}
                      data-linked={linked || undefined}
                      data-kind={linked ? active?.link.kind : undefined}
                      data-muted={muted(node, branch)}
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
                      {point && links && (
                        <Button
                          size="xs"
                          variant="ghost"
                          className="map-link-count"
                          title={t("{{count}} 条关联", { count: links.length })}
                          aria-label={
                            point.title +
                            " · " +
                            t("{{count}} 条关联", { count: links.length })
                          }
                          aria-pressed={linked || false}
                          onClick={() => {
                            if (linked && origin === point)
                              return setLink(undefined);
                            const edge =
                              linked && active
                                ? active
                                : (links.find((e) => ends(e).every(Boolean)) ??
                                  links[0]);
                            show(edge, point.id);
                          }}
                        >
                          <GitFork />
                          {links.length}
                        </Button>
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
      {active && nearby && origin ? (
        <MapLink
          edge={active}
          adjacent={nearby}
          move={(edge) => show(edge, origin.id)}
          preview={onPreview}
          visit={onVisit}
          details={() => {
            remember();
            onMode("links", link);
          }}
          close={() => setLink(undefined)}
        />
      ) : (
        claim && (
          <div className="map-claim" role="status">
            <Sparkles />
            <span>{mapText(claim.summary)}</span>
          </div>
        )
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
