import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { CodeXml, Download, Quote, Workflow } from "lucide-react";
import { staticSvg, svgPalette } from "./static-svg";
import { Button } from "@neoread/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@neoread/ui/components/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@neoread/ui/components/tooltip";
import { CopyButton } from "../CopyButton";
import { copyText } from "./clipboard";
import CodeBlock from "./CodeBlock";
import {
  cachedMermaid,
  mermaidKey,
  renderMermaid,
  type MermaidResult,
  type DiagramStyle,
  type MermaidTheme,
} from "./mermaid-render";
import { t } from "../i18n";
import { useAnswerQuote } from "./answer-quote-context";
import { formatDiagramQuote } from "./answer-selection";
import {
  FullscreenButton,
  IconAction,
  MermaidViewer,
  ZoomableDiagram,
  ZoomControls,
} from "./MermaidZoom";

function subscribeTheme(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}
const documentTheme = (): MermaidTheme =>
  document.documentElement.classList.contains("dark") ? "dark" : "light";

function ViewToggle({
  showCode,
  onToggle,
}: {
  showCode: boolean;
  onToggle: () => void;
}) {
  const label = showCode ? t("查看图表") : t("查看代码");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            aria-pressed={showCode}
            onClick={onToggle}
          />
        }
      >
        {showCode ? (
          <Workflow aria-hidden="true" />
        ) : (
          <CodeXml aria-hidden="true" />
        )}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The font the surrounding message uses. The Agent panel sets its own font on
 * an ancestor, so read it from the block and follow ancestor style changes.
 */
function useDiagramStyle(ref: RefObject<HTMLElement | null>, image: boolean) {
  const [appearance, setAppearance] = useState<DiagramStyle>();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => {
      const style = getComputedStyle(element);
      const next = {
        font: image ? svgPalette(style) : style.fontFamily,
        bg: style.getPropertyValue("--background").trim(),
        fg: style.color,
        accent: style.getPropertyValue("--picked").trim(),
        compact: element.clientWidth > 0 && element.clientWidth < 480,
      };
      setAppearance((old) =>
        old?.font === next.font &&
        old.bg === next.bg &&
        old.fg === next.fg &&
        old.accent === next.accent &&
        old.compact === next.compact
          ? old
          : next,
      );
    };
    read();
    const observer = new MutationObserver(read);
    for (let node = element.parentElement; node; node = node.parentElement)
      observer.observe(node, {
        attributes: true,
        attributeFilter: ["style", "class", "data-theme", "data-dark-contrast"],
      });
    const resize =
      !image && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(read)
        : undefined;
    resize?.observe(element);
    return () => {
      observer.disconnect();
      resize?.disconnect();
    };
  }, [ref, image]);
  return appearance;
}

function useMermaid(source: string, style: DiagramStyle | undefined) {
  const theme = useSyncExternalStore(subscribeTheme, documentTheme);
  const [result, setResult] = useState<{
    key: string;
    value: MermaidResult;
  }>();
  const key = style && mermaidKey(source, theme, style);
  const current =
    style &&
    (cachedMermaid(source, theme, style) ??
      (result?.key === key ? result?.value : undefined));
  useEffect(() => {
    if (!style || !key || cachedMermaid(source, theme, style)) return;
    let alive = true;
    const done = (value: MermaidResult) => {
      if (alive) setResult({ key, value });
    };
    void renderMermaid(source, theme, style)
      .then(done)
      .catch(() => done({ ok: false, reason: "invalid" }));
    return () => {
      alive = false;
    };
  }, [source, theme, style, key]);
  return current;
}

export default memo(function DiagramBlock({
  content,
  language,
}: {
  content: string;
  language: "mermaid" | "svg";
}) {
  const source = content.replace(/\n$/, "");
  const host = useRef<HTMLDivElement>(null);
  const image = language === "svg";
  const style = useDiagramStyle(host, image);
  const mermaid = useMermaid(source, image ? undefined : style);
  const current = useMemo(
    () => (image && style ? staticSvg(source, style.font) : mermaid),
    [image, source, style, mermaid],
  );
  const [showCode, setShowCode] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [active, setActive] = useState(false);
  const label = image ? t("SVG 图表") : t("Mermaid 图表");
  const onQuoteAnswer = useAnswerQuote();
  const quoteDiagram =
    onQuoteAnswer && source.trim()
      ? () => {
          setActive(false);
          onQuoteAnswer(formatDiagramQuote(language, source));
        }
      : undefined;
  const quoteButton = quoteDiagram ? (
    <IconAction label={t("引用图表")} onClick={quoteDiagram}>
      <Quote aria-hidden="true" />
    </IconAction>
  ) : null;
  let body;
  if (current && !current.ok)
    body = (
      <CodeBlock
        content={content}
        language={language}
        actions={quoteButton}
        notice={
          current.reason === "too-large"
            ? t("图表过大，已显示源码")
            : t("图表无法渲染，已显示源码")
        }
      />
    );
  else if (!current) body = <div className="diagram-pending" aria-busy="true" />;
  else if (showCode)
    body = (
      <CodeBlock
        content={content}
        language={language}
        actions={
          <>
            <ViewToggle showCode onToggle={() => setShowCode(false)} />
            {quoteButton}
          </>
        }
      />
    );
  else
    body = (
      <div className="markdown-mermaid">
        <Popover open={active} onOpenChange={setActive}>
          <PopoverTrigger
            nativeButton={false}
            render={<div className="diagram-trigger" />}
            aria-label={label}
          >
            <ZoomableDiagram svg={current.svg} zoom={zoom} onZoom={setZoom} />
          </PopoverTrigger>
          <PopoverContent
            aria-label={label}
            side="top"
            sideOffset={6}
            className="w-fit max-w-[calc(100vw-1rem)] flex-row flex-wrap items-center gap-0.5 p-1 text-muted-foreground"
          >
            <span className="px-1.5 text-xs">{language}</span>
            <ZoomControls zoom={zoom} onZoom={setZoom} />
            <FullscreenButton
              onOpen={() => {
                setActive(false);
                setFullscreen(true);
              }}
            />
            <ViewToggle
              showCode={false}
              onToggle={() => {
                setActive(false);
                setShowCode(true);
              }}
            />
            {image && (
              <IconAction
                label={t("下载 SVG")}
                onClick={() => {
                  const link = document.createElement("a");
                  link.href = current.svg;
                  link.download = "diagram.svg";
                  link.click();
                }}
              >
                <Download aria-hidden="true" />
              </IconAction>
            )}
            {quoteButton}
            <CopyButton label={t("复制代码")} onCopy={() => copyText(source)} />
          </PopoverContent>
        </Popover>
        {fullscreen && (
          <MermaidViewer
            svg={current.svg}
            onQuote={quoteDiagram}
            onClose={() => setFullscreen(false)}
          />
        )}
      </div>
    );
  return <div ref={host}>{body}</div>;
});
