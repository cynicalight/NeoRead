import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  LoaderCircle,
  Quote,
  Sparkles,
  Square,
  TriangleAlert,
  Languages,
  Columns2,
} from "lucide-react";
import {
  api,
  type ReadingBranch,
  type ReadingLevel,
  type ReadingLevelParagraph,
} from "@neoread/api";
import type {
  PDFBlock,
  TranslationBlock,
  SearchResult,
  TOCItem,
} from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverTitle,
  PopoverDescription,
} from "@neoread/ui/components/popover";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@neoread/ui/components/toggle-group";
import { markdownSource, sourceText } from "./TranslationText";

import { currentLanguage, t } from "../i18n";
import {
  hasReadableTranslation,
  paragraphInsight,
  withoutPreprintStamp,
  type Detail,
} from "./reading-levels";
import {
  mapText,
  TopicMap,
  type MapMode,
  type TopicPosition,
} from "./TopicMap";
import { EvidenceChain, ParagraphLinks } from "./EvidenceChain";
import { connect, type Edge, type LinkPosition } from "./evidence";
import { useReadingLevels, useReadingResult } from "./useReadingLevels";
import { prepareLevelChange, stopLevelMotion } from "./level-motion";
import "./reading-levels.css";

const roleNames = () => ({
  background: t("背景"),
  question: t("研究问题"),
  method: t("方法"),
  result: t("结果"),
  limitation: t("局限"),
  other: t("其他"),
});
const steps: Detail[] = ["full", "brief", "key", "point", "topic"];
type Side = "source" | "target";
export type LevelJump = {
  detail: Detail;
  side: Side;
  blockIds: Set<string>;
  expanded?: Map<string, Side | "quotes">;
};
type Pane = RefObject<HTMLDivElement | null>;

function transition(pane: Pane, update: () => void, focus?: HTMLElement) {
  const play = pane.current && prepareLevelChange(pane.current, focus);
  flushSync(update);
  play?.();
}

// Keep stable PDF anchors for navigation, but only typeset paragraphs near
// the viewport. Remember the outgoing row height so scrolling stays put.
function useNearbyRows(pane: Pane, blocks: PDFBlock[]) {
  const [near, setNear] = useState<Set<string> | null>(() =>
    typeof IntersectionObserver === "undefined" ? null : new Set(),
  );
  const [selected, setSelected] = useState({ start: -1, end: -1 });
  const heights = useRef(new Map<string, number>());
  const restore = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    restore.current?.();
    restore.current = undefined;
  }, [near, selected]);
  const updateSelection = useEffectEvent(
    (host: HTMLElement, start: number, end: number) => {
      if (selected.start === start && selected.end === end) return;
      restore.current = prepareLevelChange(host, undefined, false);
      flushSync(() => setSelected({ start, end }));
    },
  );
  useEffect(() => {
    const host = pane.current;
    const article = host?.querySelector(".level-paper");
    if (!host || !article || typeof IntersectionObserver === "undefined")
      return;
    // Each block keeps its section even when the paragraph is virtualized.
    // Resolve only the two endpoints as the user extends or shrinks a range.
    const indices = new Map(Array.from(article.children, (row, i) => [row, i]));
    const boundary = (node: Node, offset: number, end: boolean) => {
      if (node === article) return end ? offset - 1 : offset;
      const el = node instanceof Element ? node : node.parentElement;
      const row = el?.closest("[data-reflow-block]");
      return (row && indices.get(row)) ?? (end ? blocks.length - 1 : 0);
    };
    const syncSelection = () => {
      const selection = window.getSelection();
      const range =
        selection?.rangeCount && !selection.isCollapsed
          ? selection.getRangeAt(0)
          : undefined;
      if (!range?.intersectsNode(article)) {
        updateSelection(host, -1, -1);
        return;
      }
      updateSelection(
        host,
        boundary(range.startContainer, range.startOffset, false),
        boundary(range.endContainer, range.endOffset, true),
      );
    };
    const selectAll = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "a" ||
        (event.target instanceof Element &&
          event.target.closest("input, textarea, [contenteditable]"))
      )
        return;
      const selection = window.getSelection();
      if (!selection) return;
      event.preventDefault();
      selection.selectAllChildren(article);
      syncSelection();
    };
    host.addEventListener("keydown", selectAll);
    document.addEventListener("selectionchange", syncSelection);
    // The reader can capture the selection before selectionchange fires.
    host.addEventListener("pointerup", syncSelection, true);
    host.addEventListener("keyup", syncSelection, true);
    host.addEventListener("copy", syncSelection, true);
    const observer = new IntersectionObserver(
      (entries) => {
        syncSelection();
        const changes = entries.map((entry) => {
          const row = entry.target as HTMLElement;
          const id = row.dataset.reflowBlock!;
          if (!entry.isIntersecting && row.firstElementChild)
            heights.current.set(id, entry.boundingClientRect.height);
          const keep =
            entry.isIntersecting ||
            !!row.querySelector("[data-open],[data-quotes],:focus");
          return { id, visible: keep };
        });
        restore.current = prepareLevelChange(host, undefined, false);
        setNear((previous) => {
          const next = new Set(previous);
          for (const { id, visible } of changes) {
            if (visible) next.add(id);
            else next.delete(id);
          }
          return next;
        });
      },
      { root: host, rootMargin: "100% 0px" },
    );
    for (const el of host.querySelectorAll("[data-level-row]"))
      observer.observe(el);
    return () => {
      host.removeEventListener("keydown", selectAll);
      document.removeEventListener("selectionchange", syncSelection);
      host.removeEventListener("pointerup", syncSelection, true);
      host.removeEventListener("keyup", syncSelection, true);
      host.removeEventListener("copy", syncSelection, true);
      observer.disconnect();
      stopLevelMotion(host);
    };
  }, [blocks, pane]);
  return { near, heights, selected };
}

/** This article has its own layout and controls. The PDF adapter continues to
 * navigate the same section ids, including in a one-paragraph expansion. */
export function PaperLevelsView({
  documentId,
  title,
  outline,
  mapOpen,
  setMapOpen,
  currentBlock,
  visitBlock,
  revision,
  primary = currentLanguage(),
  nativeLanguage,
  pane,
  toolbar,
  guideHost,
  jump,
  revealEvidence,
  comparing,
  toggleCompare,
  onCompare,
  blocks,
  translations,
  sourceMarks,
  targetMarks,
  levelMarks,
  searchResults,
  focusedHit,
  clearHit,
  onCitation,
  renderBlock,
}: {
  documentId: string;
  title: string;
  outline: TOCItem[];
  mapOpen: boolean;
  setMapOpen: (open: boolean) => void;
  currentBlock: () => string | undefined;
  visitBlock: (block: PDFBlock) => void;
  revision?: string;
  primary?: "zh" | "en";
  nativeLanguage: boolean;
  pane: Pane;
  toolbar: HTMLDivElement | null;
  guideHost?: HTMLElement | null;
  comparing: boolean;
  toggleCompare: () => void;
  onCompare: (id: string) => void;
  jump?: LevelJump;
  revealEvidence: (id: string) => void;
  blocks: PDFBlock[];
  translations: Map<string, TranslationBlock>;
  sourceMarks: Set<string>;
  targetMarks: Set<string>;
  levelMarks: Set<string>;
  searchResults: SearchResult[];
  focusedHit?: SearchResult;
  clearHit: () => void;
  onCitation: (blockId: string, label: string) => void;
  renderBlock: (block: PDFBlock, side: Side) => ReactNode;
}) {
  const levels = useReadingLevels(documentId, revision, blocks, primary, pane);
  const { near, heights, selected } = useNearbyRows(pane, blocks);
  const [original, setOriginal] = useState(false);
  const { extras } = levels;
  const mapPosition = useRef<TopicPosition>(undefined);
  const smartPosition = useRef<TopicPosition>(undefined);
  const [mode, setMode] = useState<MapMode>("structure");
  const smart = mode !== "structure";
  const linkPosition = useRef<LinkPosition>(undefined);
  const [entry, setEntry] = useState<LinkPosition>();
  useLayoutEffect(() => {
    mapPosition.current = undefined;
    smartPosition.current = undefined;
    setMode("structure");
    linkPosition.current = undefined;
    setEntry(undefined);
  }, [documentId, revision, primary]);
  useEffect(() => {
    if (!mapOpen) setEntry(undefined);
  }, [mapOpen]);
  const closeMap = () => {
    flushSync(() => setMapOpen(false));
    (
      guideHost?.querySelector<HTMLElement>(
        ".paper-guide-action[aria-pressed=true]",
      ) ?? pane.current
    )?.focus({ preventScroll: true });
  };
  const [destination, setDestination] = useState<{
    blockId: string;
    fromMap?: boolean;
    evidenceIndex?: number;
  }>();
  useEffect(() => {
    if (!destination) return;
    const timer = setTimeout(
      () => setDestination(undefined),
      destination.fromMap ? 1800 : 2600,
    );
    return () => clearTimeout(timer);
  }, [destination]);
  const visitTopic = useCallback(
    (block: PDFBlock) => {
      // Materialize a distant row before the reader measures it for centering.
      flushSync(() => setDestination({ blockId: block.id }));
      visitBlock(block);
    },
    [visitBlock],
  );
  const [revealed, setRevealed] = useState(new Set<string>());
  useLayoutEffect(() => {
    if (jump) {
      levels.change(jump.detail);
      setOriginal(jump.side === "source");
    }
  }, [jump, levels.change]);
  const translated = useMemo(
    () => Array.from(translations.values()).some(hasReadableTranslation),
    [translations],
  );
  const canSwitch = !nativeLanguage && (translated || levels.saved.size > 0);
  const target = canSwitch && !original;
  const aiAction = ((mapOpen && smart && levels.paragraphs.size > 0) ||
    levels.busy === "generating" ||
    (levels.paragraphs.size > 0 && (target || !canSwitch))) && (
    <LevelAI levels={levels} currentBlock={currentBlock} inMap={mapOpen} />
  );
  const matches = useMemo(() => {
    const preferred = target ? "translation" : "source";
    const sides = new Map<string, SearchResult["side"]>();
    for (const { blockId, side } of searchResults) {
      if (blockId && (!sides.has(blockId) || side === preferred))
        sides.set(blockId, side);
    }
    if (focusedHit?.blockId && searchResults.includes(focusedHit))
      sides.set(focusedHit.blockId, focusedHit.side);
    return sides;
  }, [searchResults, target, focusedHit]);
  const change = (next: Detail) => {
    if (levels.detail !== next) transition(pane, () => levels.change(next));
  };
  const visitSource = (block: PDFBlock, index?: number) => {
    flushSync(() => {
      setMapOpen(false);
      if (mapOpen) levels.change("key");
      if (index !== undefined) {
        setOriginal(false);
        // Like an annotation, a citation takes precedence until search resumes.
        revealEvidence(block.id);
      }
      setDestination({
        blockId: block.id,
        fromMap: true,
        evidenceIndex: index,
      });
    });
    visitBlock(block);
  };
  const hasMap = levels.map.branches.length > 0;
  const withLinks = levels.detail === "topic" || levels.detail === "point";
  const links = useReadingResult(
    documentId,
    primary,
    revision,
    hasMap && (mapOpen ? smart : withLinks),
    api.readingLinks,
  );
  const graph = useMemo(
    () =>
      connect(blocks, levels.map.branches, levels.saved, links.result ?? []),
    [blocks, levels.map.branches, levels.saved, links.result],
  );
  useEffect(() => {
    if ((!mapOpen || mode !== "links") && links.busy === "generating")
      links.stop();
  }, [mapOpen, mode, links.busy]);
  const explore = (focus: string, edge?: Edge) => {
    smartPosition.current = undefined;
    setEntry({ focus, edge: edge && graph.edges.indexOf(edge) });
    setMode("smart");
    setMapOpen(true);
  };
  const compareLabel = comparing ? t("关闭原文对照") : t("对照原文");
  const compareButton = (
    <Button
      className="level-compare"
      variant="ghost"
      size="sm"
      title={compareLabel}
      aria-label={compareLabel}
      aria-pressed={comparing}
      onClick={toggleCompare}
    >
      <Columns2 />
      <span>{t("对照原文")}</span>
    </Button>
  );
  const preview = comparing ? onCompare : undefined;
  return (
    <>
      {mapOpen &&
        blocks.length > 0 &&
        pane.current?.parentElement &&
        createPortal(
          <TopicMap
            key={smart && !hasMap ? "prepare" : mode}
            branches={smart ? levels.map.branches : undefined}
            mode={mode}
            compareButton={compareButton}
            onPreview={preview}
            hasLinksTab={hasMap}
            graph={mode === "smart" ? graph : undefined}
            onMode={(next, selection) => {
              if (next === "links" && selection)
                linkPosition.current = selection;
              setMode(next);
            }}
            entry={smart ? entry : undefined}
            prompt={
              mode === "links" && hasMap ? (
                <EvidenceChain
                  key={documentId + "|" + primary + "|" + revision}
                  request={links}
                  graph={graph}
                  translations={translations}
                  position={linkPosition}
                  onPreview={preview}
                  onVisit={visitSource}
                  onExplore={explore}
                />
              ) : (
                smart && <SmartMapPrompt levels={levels} />
              )
            }
            blocks={blocks}
            title={title}
            outline={outline}
            paragraphs={levels.paragraphs}
            translations={target ? translations : undefined}
            saved={
              smart || !original || nativeLanguage ? levels.saved : undefined
            }
            current={currentBlock() ?? blocks[0].id}
            position={smart ? smartPosition : mapPosition}
            aiAction={aiAction}
            onClose={closeMap}
            onVisit={visitSource}
          />,
          pane.current.parentElement,
        )}
      {toolbar &&
        !mapOpen &&
        createPortal(
          <ReadingLevels
            levels={levels}
            explore={!original && hasMap ? explore : undefined}
            aiAction={aiAction}
            change={change}
            target={target}
            compareButton={compareButton}
            toggleLanguage={
              canSwitch
                ? () =>
                    transition(pane, () => {
                      clearHit();
                      setOriginal(!original);
                    })
                : undefined
            }
          />,
          toolbar,
        )}
      {guideHost &&
        levels.saved.size > 0 &&
        createPortal(
          <PaperTopics
            blocks={blocks}
            saved={levels.saved}
            current={destination?.blockId}
            visit={visitTopic}
          />,
          guideHost,
        )}
      <article
        className="level-paper"
        data-detail={levels.detail}
        data-side={target ? "target" : "source"}
      >
        {blocks.map((block, index) => {
          const id = block.id;
          const tr = translations.get(id);
          // A search hit expands the row, hiding selected excerpts.
          // Wait for the requested detail and language before opening a row.
          // Otherwise the change of view immediately closes it again.
          const rowJump =
            jump?.blockIds.has(id) &&
            (!jump.expanded?.has(id) ||
              (jump.detail === levels.detail &&
                (jump.side === "target") === target))
              ? jump
              : undefined;
          const reveal = rowJump?.expanded?.get(id);
          const hit = !rowJump && matches.has(id);
          const translatedBlock = hasReadableTranslation(tr);
          const showTarget = hit
            ? matches.get(id) === "translation"
            : reveal && reveal !== "quotes"
              ? reveal === "target"
              : target;
          const side = translatedBlock && showTarget ? "target" : "source";
          const marked =
            side === "target" ? targetMarks.has(id) : sourceMarks.has(id);
          const p = levels.paragraphs.get(id);
          const related = withLinks && graph.byBlock.get(id);
          const landed = destination?.blockId === id;
          if (
            p &&
            near &&
            !near.has(id) &&
            (index < selected.start || index > selected.end) &&
            !rowJump &&
            !hit &&
            !marked &&
            !levelMarks.has(id) &&
            !landed
          )
            return (
              <section
                key={id}
                data-reflow-block={id}
                data-label={block.label}
                data-block-kind="text"
                data-level-row=""
                style={
                  levels.detail === "topic"
                    ? { width: "7em", height: "1.85em" }
                    : { height: heights.current.get(id) ?? "5em" }
                }
              />
            );
          const saved =
            !original || nativeLanguage ? levels.saved.get(id) : undefined;
          const ai = saved?.source === block.text ? saved : undefined;
          const missing = target && !translatedBlock && !hit && !!p;
          const full = renderBlock(block, side);
          const compact = levels.detail !== "full" && levels.detail !== "brief";
          const extra = compact ? extras.get(id) : undefined;
          const asset =
            levels.detail === "topic" &&
            (block.image ||
              ["image", "chart", "table", "display_formula"].includes(
                block.label,
              ));
          const group = extra?.first ?? id;
          const collapsible = (extra || asset) && !hit && !marked;
          // A pinned first note still controls the remaining notes in its group.
          const hasSiblings =
            extra && extras.get(blocks[index + 1]?.id)?.first === id;
          const expanded = revealed.has(group);
          const shown = !collapsible || expanded;
          const caption =
            asset &&
            (side === "target" ? tr?.sentences[0]?.target : block.text);
          return (
            <section
              key={id}
              data-reflow-block={id}
              data-label={block.label}
              data-map-destination={
                (landed && destination.fromMap) || undefined
              }
              data-topic-destination={
                (landed && !destination.fromMap) || undefined
              }
              data-role={landed ? levels.saved.get(id)?.role : undefined}
              data-level-extra={collapsible || undefined}
              data-level-row={p ? "" : undefined}
              data-level-meta={
                (!p && block.label === "text" && block.text.includes("@")) ||
                undefined
              }
              data-block-kind={block.image ? "image" : "text"}
              data-search-hit={hit || undefined}
              onPointerEnter={comparing ? () => onCompare(id) : undefined}
              onFocus={comparing ? () => onCompare(id) : undefined}
              onClickCapture={comparing ? () => onCompare(id) : undefined}
            >
              {group === id && (collapsible || hasSiblings) && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="level-supplement"
                  aria-expanded={expanded}
                  onClick={(e) =>
                    transition(
                      pane,
                      () =>
                        setRevealed((prev) => {
                          const next = new Set(prev);
                          if (expanded) next.delete(group);
                          else next.add(group);
                          return next;
                        }),
                      e.currentTarget.closest("section")!,
                    )
                  }
                >
                  {expanded ? <ChevronDown /> : <ChevronRight />}
                  <span>
                    {extra
                      ? extra.kind === "authors"
                        ? t("作者")
                        : extra.kind === "publication"
                          ? t("出版信息")
                          : t("脚注")
                      : block.label === "display_formula"
                        ? t("公式")
                        : caption ||
                          (block.label === "table" ? t("表格") : t("图表"))}
                  </span>
                </Button>
              )}
              {shown && (
                <div className="translation-body">
                  {p && !hit ? (
                    <FoldedParagraph
                      related={
                        related && (
                          <ParagraphLinks
                            id={id}
                            links={related}
                            follow={visitSource}
                            explore={explore}
                          />
                        )
                      }
                      evidenceIndex={
                        landed ? destination.evidenceIndex : undefined
                      }
                      openOnJump={
                        reveal === "quotes" ? "quotes" : reveal && "full"
                      }
                      jump={
                        rowJump ??
                        (landed && destination.fromMap
                          ? destination
                          : undefined)
                      }
                      pane={pane}
                      paragraph={p}
                      detail={levels.detail}
                      ai={ai}
                      missing={missing}
                      translation={side === "target" ? tr : undefined}
                      onCitation={onCitation}
                    >
                      {full}
                    </FoldedParagraph>
                  ) : (
                    full
                  )}
                </div>
              )}
            </section>
          );
        })}
      </article>
    </>
  );
}

function SmartMapPrompt({
  levels,
}: {
  levels: ReturnType<typeof useReadingLevels>;
}) {
  const { map, paragraphs, remaining, busy } = levels;
  const loading = map.busy === "loading" || busy === "loading";
  const generating = map.busy === "generating";
  return (
    <div className="map-prompt">
      {loading || generating ? (
        <LoaderCircle className="animate-spin motion-reduce:animate-none" />
      ) : (
        <Sparkles />
      )}
      <strong>{generating ? t("正在归纳跨章节观点") : t("智能导图")}</strong>
      {!loading && (
        <p>
          {!paragraphs.size
            ? t("暂无可归纳的正文")
            : remaining
              ? t("先在右上角完成 AI 提炼，再按观点归纳全文。")
              : t(
                  "将主题、要点和分类发送给分层模型，合并相近观点并关联原段。若漏掉少量段落，会再请求一次补全归类。",
                )}
        </p>
      )}
      {map.error && (
        <p role="alert" className="text-destructive">
          {map.error}
        </p>
      )}
      {generating ? (
        <Button size="sm" variant="outline" onClick={map.stop}>
          <Square />
          {t("停止生成")}
        </Button>
      ) : (
        !!paragraphs.size &&
        !remaining &&
        !busy &&
        !loading && (
          <Button size="sm" onClick={map.generate}>
            {t("生成智能导图")}
          </Button>
        )
      )}
    </div>
  );
}

function LevelAI({
  levels,
  currentBlock,
  inMap,
}: {
  levels: ReturnType<typeof useReadingLevels>;
  currentBlock: () => string | undefined;
  inMap: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { paragraphs, remaining, busy, error } = levels;
  const count = paragraphs.size - remaining;
  const generating = busy === "generating";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="ghost"
            className="level-ai"
            aria-label={t("AI 提炼")}
          />
        }
      >
        {generating ? (
          <LoaderCircle className="animate-spin motion-reduce:animate-none" />
        ) : error ? (
          <TriangleAlert />
        ) : !remaining ? (
          <Check />
        ) : (
          <Sparkles />
        )}
        <span>
          {(generating || (inMap && count > 0)) && paragraphs.size
            ? (inMap ? "AI " : "") + count + "/" + paragraphs.size
            : t("AI 提炼")}
        </span>
      </PopoverTrigger>
      <PopoverContent side="bottom" sideOffset={12} className="p-4" align="end">
        <PopoverTitle>
          {t("AI 提炼")} ·{" "}
          {t("{{count}} / {{total}} 段", {
            count,
            total: paragraphs.size,
          })}
        </PopoverTitle>
        <PopoverDescription>
          {remaining
            ? t(
                "本地摘录可离线阅读。开始后会分批将正文发送给已配置的文字模型，提炼要点并标出依据。",
              )
            : t("所有段落均已提炼，可随时展开核对原句")}
        </PopoverDescription>
        {!!error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {generating ? (
          <Button size="sm" variant="outline" onClick={levels.stop}>
            <Square />
            {t("停止提炼")}
          </Button>
        ) : (
          !!remaining && (
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() => {
                setOpen(false);
                void levels.generate(currentBlock());
              }}
            >
              <Sparkles />
              {count ? t("继续提炼") : t("开始提炼")}
            </Button>
          )
        )}
      </PopoverContent>
    </Popover>
  );
}

function ArgumentIndex({
  branches,
  topics,
  explore,
}: {
  branches: ReadingBranch[];
  topics: boolean;
  explore: (blockId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button variant="ghost" size="xs" className="level-index" />}
      >
        <Sparkles />
        {t("跨段归纳")}
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        className="w-96 max-w-[90vw] max-h-[65vh] overflow-y-auto p-3"
      >
        <PopoverTitle className="sr-only">{t("跨段归纳")}</PopoverTitle>
        {branches.map((branch) => (
          <div key={branch.points[0].sources[0]} className="level-arguments">
            <strong>{mapText(branch.title)}</strong>
            {branch.points.map((point) => (
              <Button
                key={point.sources[0]}
                size="sm"
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  explore(point.sources[0]);
                }}
              >
                <span>{mapText(topics ? point.title : point.summary)}</span>
                <small>
                  {t("{{count}} 段", { count: point.sources.length })}
                </small>
                <ChevronRight />
              </Button>
            ))}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function RoleLegend() {
  return Object.entries(roleNames()).map(([role, name]) => (
    <span data-role={role} key={role}>
      <i className="level-dot" />
      {name}
    </span>
  ));
}

const PaperTopics = memo(function PaperTopics({
  blocks,
  saved,
  current,
  visit,
}: {
  blocks: PDFBlock[];
  saved: Map<string, ReadingLevel>;
  current?: string;
  visit: (block: PDFBlock) => void;
}) {
  const topics = blocks.flatMap((block) => {
    const level = saved.get(block.id);
    return level?.topic && level.source === block.text
      ? [{ block, level }]
      : [];
  });
  if (!topics.length) return null;
  const roles = roleNames();
  return (
    <nav
      className="paper-topics flex min-h-0 flex-col"
      aria-label={t("段落主题")}
    >
      <div className="text-muted-foreground flex items-center justify-between pt-3 pb-1 pl-2 text-xs">
        <h3>{t("段落主题")}</h3>
        <Popover>
          <PopoverTrigger render={<Button variant="ghost" size="xs" />}>
            <CircleHelp className="size-3.5" />
            {t("颜色说明")}
          </PopoverTrigger>
          <PopoverContent side="right" align="start" className="w-60 p-3">
            <PopoverTitle>{t("段落分类")}</PopoverTitle>
            <PopoverDescription>
              {t("颜色表示段落在论文中的作用，五种阅读层级通用。")}
            </PopoverDescription>
            <div className="topic-legend grid grid-cols-2 gap-2 text-xs">
              <RoleLegend />
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <div className="min-h-0 overflow-y-auto">
        {topics.map(({ block, level }) => (
          <Button
            key={block.id}
            variant="ghost"
            size="sm"
            className="w-full justify-start font-normal"
            title={roles[level.role] + " · " + level.takeaway}
            aria-current={current === block.id ? "location" : undefined}
            data-role={level.role}
            onClick={() => visit(block)}
          >
            <i className="level-dot shrink-0" />
            <span className="sr-only">{roles[level.role]} </span>
            <span className="truncate">{level.topic}</span>
            <small className="text-muted-foreground ml-auto tabular-nums">
              {block.page}
            </small>
          </Button>
        ))}
      </div>
    </nav>
  );
});

function ReadingLevels({
  levels,
  explore,
  aiAction,
  target,
  change,
  toggleLanguage,
  compareButton,
}: {
  compareButton: ReactNode;
  levels: ReturnType<typeof useReadingLevels>;
  explore?: (blockId: string) => void;
  aiAction: ReactNode;
  target: boolean;
  change: (detail: Detail) => void;
  toggleLanguage?: () => void;
}) {
  const { detail } = levels;
  const labels = {
    full: t("全文"),
    brief: t("简述"),
    key: t("关键句"),
    point: t("要点"),
    topic: t("主题"),
  };
  const drag = useRef<number | null>(null);
  return (
    <div className="reading-levels">
      <div className="level-tools">
        {compareButton}
        {toggleLanguage && (
          <Button
            size="sm"
            variant="ghost"
            className="level-language"
            aria-label={target ? t("切换到原文") : t("切换到译文")}
            title={target ? t("切换到原文") : t("切换到译文")}
            onClick={toggleLanguage}
          >
            <Languages />
            {target ? t("译文") : t("原文")}
          </Button>
        )}
      </div>
      <div
        className="level-track"
        onPointerDown={(event) => {
          if (event.isPrimary && event.button === 0)
            drag.current = event.clientX;
        }}
        onPointerMove={(event) => {
          const el = event.currentTarget;
          if (
            drag.current === null ||
            !event.isPrimary ||
            !event.buttons ||
            (Math.abs(event.clientX - drag.current) < 5 &&
              !el.hasPointerCapture(event.pointerId))
          )
            return;
          el.setPointerCapture(event.pointerId);
          const rect = el.getBoundingClientRect();
          change(
            steps[
              Math.max(
                0,
                Math.min(
                  4,
                  Math.floor((5 * (event.clientX - rect.left)) / rect.width),
                ),
              )
            ],
          );
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        <span
          aria-hidden
          className="level-thumb"
          style={{
            transform: "translateX(" + steps.indexOf(detail) * 100 + "%)",
          }}
        />
        <ToggleGroup
          aria-label={t("分层阅读")}
          value={[detail]}
          spacing={0}
          size="sm"
          onValueChange={(values) => {
            if (values[0]) change(values[0] as Detail);
          }}
        >
          {steps.map((value) => (
            <ToggleGroupItem key={value} value={value} title={labels[value]}>
              {labels[value]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div className="level-actions">{aiAction}</div>
      {detail !== "full" && detail !== "brief" && (
        <div className="level-legend">
          <RoleLegend />
          {explore && (detail === "topic" || detail === "point") && (
            <ArgumentIndex
              branches={levels.map.branches}
              topics={detail === "topic"}
              explore={explore}
            />
          )}
        </div>
      )}
    </div>
  );
}

function FoldedParagraph({
  related,
  evidenceIndex,
  paragraph,
  detail,
  ai,
  translation,
  onCitation,
  children,
  pane,
  missing,
  jump,
  openOnJump,
}: {
  related?: ReactNode;
  evidenceIndex?: number;
  jump?: object;
  openOnJump?: "full" | "quotes";
  paragraph: ReadingLevelParagraph;
  missing: boolean;
  detail: Detail;
  ai?: ReadingLevel;
  translation?: TranslationBlock;
  onCitation: (blockId: string, label: string) => void;
  children: ReactNode;
  pane: Pane;
}) {
  const initial =
    openOnJump ?? (evidenceIndex !== undefined ? "quotes" : "closed");
  const [view, setView] = useState<"closed" | "quotes" | "full">(initial);
  const stateKey = detail + String(!!translation) + String(missing);
  const [openedAt, setOpenedAt] = useState(stateKey);
  const [lastJump, setLastJump] = useState(jump);
  if (lastJump !== jump) {
    setLastJump(jump);
    if (jump) {
      setOpenedAt(stateKey);
      setView(initial);
    }
  } else if (openedAt !== stateKey && view !== "closed") setView("closed");
  const { evidence, evidenceIndexes, point, subject, role, excerpts } = useMemo(
    () => paragraphInsight(paragraph.sentences, translation, ai),
    [ai, paragraph, translation],
  );
  const render = (value: string) =>
    sourceText(value, paragraph.blockId, onCitation);
  const expanded = view === "full";
  const brief = detail === "brief";
  const roles = roleNames();
  const label = expanded ? t("收起此段") : t("展开此段");
  const sourceLabel =
    ai && !brief
      ? ["AI", roles[ai.role]].filter(Boolean).join(" · ")
      : brief
        ? t("原句摘录")
        : t("本地摘录");
  const open = (el: HTMLElement, next: typeof view) =>
    transition(
      pane,
      () => {
        setOpenedAt(stateKey);
        setView(next);
      },
      el.closest("section")!,
    );
  if (detail === "full" && !missing)
    return <div data-level-text>{children}</div>;
  const absent = missing
    ? !ai || brief || detail === "full" || expanded
    : brief
      ? !excerpts.length
      : !point;
  const sourceExcerpts = () => (
    <div
      className="reflow-source"
      data-reflow-source={paragraph.blockId}
      data-excerpts
    >
      {evidence.map((q, i) => {
        const { sentences } = paragraph;
        const saved = evidenceIndexes?.[i];
        // A cached result may predate sentence indexes or use an older split.
        const index =
          saved !== undefined && sentences[saved]?.trim() === q
            ? saved
            : sentences.findIndex((s) => s.trim() === q.trim());
        const start =
          index < 0
            ? sentences.join("").indexOf(q)
            : sentences.slice(0, index).join("").length +
              sentences[index].indexOf(q);
        return (
          <div
            key={i}
            data-link-quote={i === evidenceIndex || undefined}
            data-source-sentence={index}
            data-anchor={markdownSource.test(q) ? q : undefined}
            data-source-start={start >= 0 ? start : undefined}
          >
            {render(q)}{" "}
          </div>
        );
      })}
    </div>
  );
  if (absent)
    return (
      <div className="level-missing" data-open={expanded || undefined}>
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={expanded}
          onClick={(e) => open(e.currentTarget, expanded ? "closed" : "full")}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
          {expanded ? t("收起原文") : t("暂无对应译文，查看原文")}
        </Button>
        {expanded && (missing ? children : sourceExcerpts())}
      </div>
    );
  const reason = ai
    ? ai.reason
    : excerpts.map(withoutPreprintStamp).find((q) => q !== point);
  return (
    <div
      className="level-paragraph"
      data-role={role}
      data-open={expanded || undefined}
      data-ai={(ai && !brief) || undefined}
      data-quotes={view === "quotes" || undefined}
      onClick={(event) => {
        if (
          expanded ||
          (event.target as Element).closest(
            "button,a,[data-slot=button],.level-quotes",
          ) ||
          window.getSelection()?.toString().trim()
        )
          return;
        event.stopPropagation();
        open(event.currentTarget, "full");
      }}
    >
      {!expanded && !brief && (
        <span
          role="img"
          aria-label={roles[role]}
          title={roles[role]}
          className="level-dot"
        />
      )}
      <Button
        className="level-fold"
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        aria-expanded={expanded}
        title={label}
        onClick={(e) => open(e.currentTarget, expanded ? "closed" : "full")}
      >
        {expanded ? <ChevronDown /> : <ChevronRight />}
      </Button>
      <div
        data-level-text
        data-level-excerpt={!expanded ? paragraph.blockId : undefined}
      >
        {expanded ? (
          children
        ) : brief ? (
          <div className="level-brief">
            {excerpts.map((q, i) => (
              <span key={i}>{render(q)} </span>
            ))}
          </div>
        ) : (
          <>
            <div className="level-takeaway">
              {detail === "topic"
                ? subject
                : ai
                  ? sourceText(point, paragraph.blockId)
                  : render(point)}
            </div>
            {detail === "key" && reason && reason.trim() !== point.trim() && (
              <div className="level-reason">
                {" "}
                {ai ? sourceText(reason, paragraph.blockId) : render(reason)}
              </div>
            )}
          </>
        )}
      </div>
      {!expanded && related}
      {!expanded && (
        <Button
          className="level-evidence"
          variant="ghost"
          size="icon-xs"
          aria-expanded={view === "quotes"}
          title={
            sourceLabel +
            " · " +
            (view === "quotes" ? t("收起原句") : t("看原句"))
          }
          aria-label={view === "quotes" ? t("收起原句") : t("看原句")}
          onClick={(e) =>
            open(e.currentTarget, view === "quotes" ? "closed" : "quotes")
          }
        >
          <Quote />
        </Button>
      )}
      {view === "quotes" && (
        <div className="level-quotes">
          <div className="level-origin">{sourceLabel}</div>
          {sourceExcerpts()}
        </div>
      )}
    </div>
  );
}
