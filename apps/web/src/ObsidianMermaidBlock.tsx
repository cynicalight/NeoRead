import { memo, useEffect, useState } from "react";
import { Code2, GitBranch } from "lucide-react";
import { CopyButton } from "./CopyButton";
import { copyText } from "./chat/clipboard";
import { useReaderStore } from "./store";

let mermaidRenderSeq = 0;

export const ObsidianMermaidBlock = memo(function ObsidianMermaidBlock({
  code,
}: {
  code: string;
}) {
  const theme = useReaderStore((s) => s.theme);
  const isDark =
    theme.mode === "dark" ||
    (typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark"));
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg(null);
      setFailed(true);
      return;
    }

    let cancelled = false;
    const renderId = `neoread-mermaid-${++mermaidRenderSeq}`;
    setFailed(false);

    void import("mermaid")
      .then(async (mod) => {
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: isDark ? "dark" : "neutral",
          fontFamily: "inherit",
        });
        const rendered = await mermaid.render(renderId, trimmed);
        if (!cancelled) {
          setSvg(rendered.svg);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSvg(null);
          setFailed(true);
        }
      })
      .finally(() => {
        // Mermaid can leave a temporary error container in document.body on failure.
        document.getElementById(`d${renderId}`)?.remove();
      });

    return () => {
      cancelled = true;
    };
  }, [code, isDark]);

  const cleanCode = code.replace(/\n$/, "");

  return (
    <div className="obsidian-mermaid" data-failed={failed ? "true" : undefined}>
      <div className="obsidian-mermaid-toolbar">
        <span className="obsidian-mermaid-label">
          <GitBranch className="size-3" aria-hidden="true" />
          <span>mermaid</span>
        </span>
        <div className="obsidian-mermaid-actions">
          {svg && !failed && (
            <button
              type="button"
              className="obsidian-mermaid-toggle"
              onClick={() => setShowSource((prev) => !prev)}
              title={showSource ? "查看图表" : "查看源码"}
            >
              <Code2 className="size-3" aria-hidden="true" />
              <span>{showSource ? "图表" : "代码"}</span>
            </button>
          )}
          <CopyButton
            label="复制 Mermaid 源码"
            onCopy={() => copyText(cleanCode)}
          />
        </div>
      </div>

      {failed ? (
        <div className="obsidian-mermaid-fallback">
          <p className="obsidian-mermaid-error" role="status">
            Mermaid 图表渲染失败，已显示源码
          </p>
          <pre>
            <code>{cleanCode}</code>
          </pre>
        </div>
      ) : showSource || !svg ? (
        <pre className="obsidian-mermaid-source">
          <code>{cleanCode}</code>
        </pre>
      ) : (
        <div
          className="obsidian-mermaid-canvas"
          // SVG is produced by Mermaid with securityLevel: 'strict' (DOMPurify-sanitized, no bindFunctions).
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}
    </div>
  );
});
