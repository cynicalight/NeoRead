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

/** Shows a diagram at its natural size; wider diagrams scroll inside the block. */
function Diagram({ svg }: { svg: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current?.querySelector("svg");
    const width = element?.viewBox.baseVal.width;
    if (!element || !width) return;
    element.style.maxWidth = "none";
    element.setAttribute("width", String(Math.ceil(width)));
    element.removeAttribute("height");
  }, [svg]);
  return (
    // Mermaid's strict security level sanitizes the SVG it returns.
    <div
      ref={ref}
      className="mermaid-diagram"
      role="img"
      aria-label={t("Mermaid 图表")}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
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
            <ViewToggle showCode={false} onToggle={() => setShowCode(true)} />
            <CopyButton label={t("复制代码")} onCopy={() => copyText(source)} />
          </span>
        </div>
        <Diagram svg={current.svg} />
      </div>
    );
  return <div ref={host}>{body}</div>;
});
