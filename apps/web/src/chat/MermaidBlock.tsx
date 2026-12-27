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
  const [font, setFont] = useState<string>();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => {
      const style = getComputedStyle(element);
      setFont(image ? svgPalette(style) : style.fontFamily);
    };
    read();
    const observer = new MutationObserver(read);
    for (let node = element.parentElement; node; node = node.parentElement)
      observer.observe(node, {
        attributes: true,
        attributeFilter: ["style", "class", "data-theme"],
      });
    return () => observer.disconnect();
  }, [ref, image]);
  return font;
}

function useMermaid(source: string, font: string | undefined) {
  const theme = useSyncExternalStore(subscribeTheme, documentTheme);
  const [result, setResult] = useState<{
    key: string;
    value: MermaidResult;
  }>();
  const key = mermaidKey(source, theme, font ?? "");
  const current =
    font === undefined
      ? undefined
      : (cachedMermaid(source, theme, font) ??
        (result?.key === key ? result.value : undefined));
  useEffect(() => {
    if (font === undefined || cachedMermaid(source, theme, font)) return;
    let alive = true;
    const done = (value: MermaidResult) => {
      if (alive) setResult({ key: mermaidKey(source, theme, font), value });
    };
    void renderMermaid(source, theme, font)
      .then(done)
      .catch(() => done({ ok: false, reason: "invalid" }));
    return () => {
      alive = false;
    };
  }, [source, theme, font]);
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
    () => (image && style ? staticSvg(source, style) : mermaid),
    [image, source, style, mermaid],
  );
  const [showCode, setShowCode] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const onQuoteAnswer = useAnswerQuote();
  const quoteDiagram =
    onQuoteAnswer && source.trim()
      ? () => onQuoteAnswer(formatDiagramQuote(language, source))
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
  // Until the first render finishes the received source stays visible.
  else if (!current || showCode)
    body = (
      <CodeBlock
        content={content}
        language={language}
        actions={
          (current || quoteButton) && (
            <>
              {current && (
                <ViewToggle showCode onToggle={() => setShowCode(false)} />
              )}
              {quoteButton}
            </>
          )
        }
      />
    );
  else
    body = (
      <div className="markdown-code markdown-mermaid">
        <div className="code-toolbar">
          <span>{language}</span>
          <span className="code-toolbar-actions">
            <ZoomControls zoom={zoom} onZoom={setZoom} />
            <FullscreenButton onOpen={() => setFullscreen(true)} />
            <ViewToggle showCode={false} onToggle={() => setShowCode(true)} />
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
          </span>
        </div>
        <ZoomableDiagram svg={current.svg} zoom={zoom} onZoom={setZoom} />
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
