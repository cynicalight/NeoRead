import { useEffect, useState, type RefObject } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowLeftRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  GitFork,
  Languages,
  LoaderCircle,
  Network,
  Quote,
  Sparkles,
  Square,
} from "lucide-react";
import type { ReadingLink } from "@neoread/api";
import type { PDFBlock, TranslationBlock } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  PopoverTitle,
} from "@neoread/ui/components/popover";
import { t } from "../i18n";
import { mapText } from "./TopicMap";
import { quoteTranslation } from "./reading-levels";
import type { useReadingResult } from "./useReadingLevels";
import "./evidence-chain.css";

import {
  kindLabels,
  type Edge,
  type EvidenceGraph,
  type LinkPosition,
  type Point,
} from "./evidence";

export function ParagraphLinks({
  id,
  links,
  follow,
  explore,
}: {
  id: string;
  links: Edge[];
  follow: (block: PDFBlock) => void;
  explore: (id: string, edge: Edge) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = t("{{count}} 条关联", { count: links.length });
  const kinds = kindLabels();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="ghost"
            className="level-links"
            title={label}
            aria-label={label}
          />
        }
      >
        <GitFork />
        {links.length}
      </PopoverTrigger>
      <PopoverContent
        className="level-link-list w-96 max-w-[90vw] max-h-[55vh] overflow-y-auto p-3"
        finalFocus={false}
      >
        <PopoverTitle>{label}</PopoverTitle>
        {links.map((edge) => {
          const outgoing = edge.from.block.id === id;
          const here = outgoing ? edge.from : edge.to;
          const peer = outgoing ? edge.to : edge.from;
          const Arrow =
            edge.link.kind === "contrast"
              ? ArrowLeftRight
              : outgoing
                ? ArrowRight
                : ArrowLeft;
          return (
            <div key={peer.point.id} data-kind={edge.link.kind}>
              <div>
                <strong>
                  {kinds[edge.link.kind]}
                  <Arrow />
                </strong>
                <Button
                  size="xs"
                  variant="ghost"
                  title={peer.quote}
                  onClick={() => {
                    setOpen(false);
                    follow(peer.block);
                  }}
                >
                  <span>{mapText(peer.point.title)}</span>
                  <small>
                    {t("第 {{page}} 页", { page: peer.block.page })}
                  </small>
                  <ArrowUpRight />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t("在智能导图中查看")}
                  title={t("在智能导图中查看")}
                  onClick={() => {
                    setOpen(false);
                    explore(here.point.id, edge);
                  }}
                >
                  <Network />
                </Button>
              </div>
              <p>{mapText(edge.link.reason)}</p>
            </div>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

export function EvidenceChain({
  request,
  graph,
  translations,
  position,
  onPreview,
  onVisit,
  onExplore,
}: {
  request: ReturnType<typeof useReadingResult<ReadingLink[] | null>>;
  graph: EvidenceGraph;
  translations: Map<string, TranslationBlock>;
  position: RefObject<LinkPosition | undefined>;
  onPreview?: (id: string) => void;
  onVisit: (block: PDFBlock, index: number) => void;
  onExplore: (id: string, edge: Edge) => void;
}) {
  const { result, busy, error, generate, stop } = request;
  const { edges, neighbours, hubs } = graph;
  const [selection, setSelection] = useState(() => position.current);
  const [menu, setMenu] = useState(false);
  const [translated, setTranslated] = useState(false);
  const focus = hubs.find((p) => p.id === selection?.focus) ?? hubs[0];
  const adjacent = neighbours.get(focus) ?? [];
  const picked = edges[selection?.edge ?? -1];
  const active = adjacent.includes(picked) ? picked : adjacent[0];
  useEffect(() => {
    if (!active || !onPreview) return;
    const citation = active.from.point === focus ? active.from : active.to;
    onPreview(citation.block.id);
  }, [active, focus, onPreview]);
  const choose = (point: Point, edge?: Edge) => {
    const next = {
      focus: point.id,
      edge: edge ? edges.indexOf(edge) : undefined,
    };
    setSelection(next);
    position.current = next;
  };
  if (!active) {
    const generating = busy === "generating";
    return (
      <div className="map-prompt">
        {busy ? (
          <LoaderCircle className="animate-spin motion-reduce:animate-none" />
        ) : (
          <GitFork />
        )}
        <strong>{generating ? t("正在核对观点和原句") : t("证据链")}</strong>
        {result ? (
          <p>
            {result.length
              ? t("原句或导图已变更，请重新打开论文。")
              : t("未找到有原句依据的关联。")}
          </p>
        ) : (
          busy !== "loading" && (
            <p>
              {t(
                "将观点标题和原句摘录发送给分层模型。找到候选关系后，会再发送成对原句，独立核对方向和依据。",
              )}
            </p>
          )
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {generating ? (
          <Button variant="outline" size="sm" onClick={stop}>
            <Square />
            {t("停止生成")}
          </Button>
        ) : (
          !busy &&
          !result && (
            <Button size="sm" onClick={generate}>
              <Sparkles />
              {t("生成证据链")}
            </Button>
          )
        )}
      </div>
    );
  }
  const kinds = kindLabels();
  const other = (edge: Edge) =>
    edge.from.point === focus ? edge.to : edge.from;
  const move = (step: number) => {
    const edge =
      edges[(edges.indexOf(active) + step + edges.length) % edges.length];
    choose(adjacent.includes(edge) ? focus : edge.to.point, edge);
  };
  // Keep the order cited in the explanation when the graph changes focus.
  const pair = [active.from, active.to];
  const targets = pair.map(({ block, quote }) =>
    quoteTranslation(quote, translations.get(block.id)),
  );
  const canTranslate = targets.every(Boolean);
  const showTranslation = translated && canTranslate;
  const height = adjacent.length * 76;
  return (
    <div className="evidence-chain">
      <div className="chain-nav">
        <Popover open={menu} onOpenChange={setMenu}>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                aria-label={t("切换中心观点")}
              />
            }
          >
            <GitFork />
            {t("{{count}} 个关联观点", { count: hubs.length })}
            <ChevronDown />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-80 max-h-[55vh] overflow-y-auto p-2"
          >
            <PopoverTitle className="sr-only">{t("切换中心观点")}</PopoverTitle>
            <div className="level-arguments">
              {hubs.map((p) => (
                <Button
                  key={p.id}
                  size="sm"
                  variant="ghost"
                  aria-current={p === focus ? "true" : undefined}
                  onClick={() => {
                    setMenu(false);
                    choose(p);
                  }}
                >
                  <span>{mapText(p.title)}</span>
                  <small>{neighbours.get(p)!.length}</small>
                </Button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <div>
          {canTranslate && (
            <Button
              size="xs"
              variant="ghost"
              aria-pressed={showTranslation}
              onClick={() => setTranslated(!translated)}
            >
              <Languages />
              {showTranslation ? t("查看原句") : t("查看译文")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={edges.length < 2}
            aria-label={t("上一条关联")}
            onClick={() => move(-1)}
          >
            <ChevronLeft />
          </Button>
          <span>
            {edges.indexOf(active) + 1} / {edges.length}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={edges.length < 2}
            aria-label={t("下一条关联")}
            onClick={() => move(1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      {selection && selection.focus !== focus.id && (
        <p className="chain-fallback">
          {t("所选观点暂无直接关联，已展示其他观点。")}
        </p>
      )}
      <div className="chain-graph" key={focus.id}>
        <Button
          className="chain-focus"
          variant="ghost"
          title={t("在智能导图中查看")}
          onClick={() => onExplore(focus.id, active)}
        >
          <small>
            <Network />
            {mapText(focus.branch)}
            <ArrowUpRight />
          </small>
          <strong>{mapText(focus.title)}</strong>
          <span>{mapText(focus.summary)}</span>
        </Button>
        <div className="chain-lines" style={{ height }}>
          <svg
            aria-hidden="true"
            viewBox={"0 0 100 " + height}
            preserveAspectRatio="none"
          >
            {adjacent.map((edge, i) => {
              const y = i * 76 + 38;
              return (
                <path
                  key={i}
                  data-kind={edge.link.kind}
                  data-active={active === edge || undefined}
                  d={[
                    "M",
                    0,
                    height / 2,
                    "C",
                    23,
                    height / 2,
                    20,
                    y,
                    48,
                    y,
                    "H",
                    100,
                  ].join(" ")}
                />
              );
            })}
          </svg>
        </div>
        <div className="chain-neighbours">
          {adjacent.map((edge) => {
            const peer = other(edge),
              kind = edge.link.kind;
            const Arrow =
              kind === "contrast"
                ? ArrowLeftRight
                : edge.from.point === focus
                  ? ArrowRight
                  : ArrowLeft;
            return (
              <Button
                key={peer.point.id}
                className="chain-peer"
                variant="ghost"
                data-kind={kind}
                aria-label={
                  edge.from.point.title +
                  " " +
                  kinds[kind] +
                  " " +
                  edge.to.point.title
                }
                aria-pressed={active === edge}
                onClick={() => choose(focus, edge)}
              >
                <span className="chain-kind">
                  {kinds[kind]}
                  <Arrow />
                </span>
                <small>{mapText(peer.point.branch)}</small>
                <strong>{mapText(peer.point.title)}</strong>
              </Button>
            );
          })}
        </div>
      </div>
      <section
        className="chain-details"
        data-kind={active.link.kind}
        key={edges.indexOf(active)}
        aria-label={t("关联依据")}
      >
        <div className="chain-reason" aria-live="polite">
          <span>
            <Sparkles />
            {t("AI 判断")}
          </span>
          <p>{mapText(active.link.reason)}</p>
        </div>
        <div className="chain-quotes">
          {pair.map(({ point, block, quote, index }, i) => (
            <div
              key={point.id}
              onPointerEnter={() => onPreview?.(block.id)}
              onFocus={() => onPreview?.(block.id)}
            >
              <div className="chain-citation">
                <Quote />
                <strong>{mapText(point.title)}</strong>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => onVisit(block, index)}
                  title={t("回到原句")}
                >
                  {t("第 {{page}} 页", { page: block.page })}
                  <ArrowUpRight />
                </Button>
              </div>
              <blockquote>
                {mapText(showTranslation ? targets[i] : quote)}
              </blockquote>
              {!showTranslation &&
                /[\u0000-\u0008\u000b-\u001f\ufffd]/.test(quote) && (
                  <small className="text-muted-foreground">
                    {t("原句含未识别符号，请对照 PDF")}
                  </small>
                )}
            </div>
          ))}
        </div>
        <div className="chain-follow">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onExplore(focus.id, active)}
          >
            <Network />
            {t("在智能导图中查看")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => choose(other(active).point, active)}
          >
            {t("以另一端为中心")}
            <ArrowRight />
          </Button>
        </div>
      </section>
    </div>
  );
}
