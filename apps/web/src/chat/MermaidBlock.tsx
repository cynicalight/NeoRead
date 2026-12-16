import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { CodeXml, Workflow } from "lucide-react";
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
import {
  FullscreenButton,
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
function useInheritedFont(ref: RefObject<HTMLElement | null>) {
  const [font, setFont] = useState<string>();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => setFont(getComputedStyle(element).fontFamily);
    read();
    const observer = new MutationObserver(read);
    for (let node = element.parentElement; node; node = node.parentElement)
      observer.observe(node, {
        attributes: true,
        attributeFilter: ["style", "class"],
      });
    return () => observer.disconnect();
  }, [ref]);
  return font;
}

/** A closed ```mermaid fence: renders the diagram, falling back to its source. */
export default memo(function MermaidBlock({ content }: { content: string }) {
  const source = content.replace(/\n$/, "");
  const theme = useSyncExternalStore(subscribeTheme, documentTheme);
  const host = useRef<HTMLDivElement>(null);
  const font = useInheritedFont(host);
  const [result, setResult] = useState<{
    key: string;
    value: MermaidResult;
  }>();
  const [showCode, setShowCode] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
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
  let body;
  if (current && !current.ok)
    body = (
      <CodeBlock
        content={content}
        language="mermaid"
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
        language="mermaid"
        actions={
          current && <ViewToggle showCode onToggle={() => setShowCode(false)} />
        }
      />
    );
  else
    body = (
      <div className="markdown-code markdown-mermaid">
        <div className="code-toolbar">
          <span>mermaid</span>
          <span className="code-toolbar-actions">
            <ZoomControls zoom={zoom} onZoom={setZoom} />
            <FullscreenButton onOpen={() => setFullscreen(true)} />
            <ViewToggle showCode={false} onToggle={() => setShowCode(true)} />
            <CopyButton label={t("复制代码")} onCopy={() => copyText(source)} />
          </span>
        </div>
        <ZoomableDiagram svg={current.svg} zoom={zoom} onZoom={setZoom} />
        {fullscreen && (
          <MermaidViewer
            svg={current.svg}
            onClose={() => setFullscreen(false)}
          />
        )}
      </div>
    );
  return <div ref={host}>{body}</div>;
});
