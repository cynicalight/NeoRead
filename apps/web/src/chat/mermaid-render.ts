import { renderMermaidSVG } from "beautiful-mermaid";
import type { MermaidConfig } from "mermaid";

/** Larger diagrams stay as source so one reply cannot stall the panel. */
const MERMAID_MAX_SOURCE = 12_000;
const MERMAID_MAX_EDGES = 300;

export type MermaidTheme = "light" | "dark";
export interface DiagramStyle {
  font: string;
  bg: string;
  fg: string;
  accent: string;
  compact: boolean;
}
export type MermaidResult =
  { ok: true; svg: string } | { ok: false; reason: "too-large" | "invalid" };

const cache = new Map<string, MermaidResult>();
const CACHE_LIMIT = 64;
let queue: Promise<unknown> = Promise.resolve();
let sequence = 0;

function remember(key: string, result: MermaidResult) {
  cache.delete(key);
  cache.set(key, result);
  const oldest = cache.keys().next().value;
  if (cache.size > CACHE_LIMIT && oldest !== undefined) cache.delete(oldest);
  return result;
}

export const mermaidKey = (
  source: string,
  theme: MermaidTheme,
  style: DiagramStyle,
) => `${theme}\0${JSON.stringify(style)}\0${source}`;

export function cachedMermaid(
  source: string,
  theme: MermaidTheme,
  style: DiagramStyle,
) {
  return cache.get(mermaidKey(source, theme, style));
}

/**
 * Renders one diagram to SVG. Mermaid keeps global configuration, so renders
 * run one at a time; results are cached by theme, font and source so remounts while
 * a reply streams do not render again.
 */
export function renderMermaid(
  source: string,
  theme: MermaidTheme,
  style: DiagramStyle,
): Promise<MermaidResult> {
  const key = mermaidKey(source, theme, style);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  if (source.length > MERMAID_MAX_SOURCE)
    return Promise.resolve(remember(key, { ok: false, reason: "too-large" }));
  const task = queue.then(async (): Promise<MermaidResult> => {
    const again = cache.get(key);
    if (again) return again;
    const { default: mermaid } = await import("mermaid");
    const config: MermaidConfig = {
      startOnLoad: false,
      securityLevel: "strict",
      theme: theme === "dark" ? "dark" : "neutral",
      darkMode: theme === "dark",
      fontFamily: style.font,
      // Plain SVG text keeps labels sized the same inside the chat's own CSS.
      htmlLabels: false,
      maxTextSize: MERMAID_MAX_SOURCE,
      maxEdges: MERMAID_MAX_EDGES,
      suppressErrorRendering: true,
    };
    mermaid.initialize(config);
    const id = `neoread-mermaid-${++sequence}`;
    try {
      // Validate first: the illustration parser silently skips some malformed statements.
      await mermaid.parse(source);
      const illustration = renderIllustration(source, style);
      if (illustration) return remember(key, { ok: true, svg: illustration });
      const { svg } = await mermaid.render(id, source);
      return remember(key, { ok: true, svg });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return remember(key, {
        ok: false,
        reason: /maximum|too many|exceed/i.test(message)
          ? "too-large"
          : "invalid",
      });
    } finally {
      // A failed render can leave its measuring container in the document.
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
    }
  });
  queue = task.catch(() => {});
  return task;
}

// Break descriptive suffixes onto a second line without changing the text
// users see when they copy the original source.
function compactLabels(source: string) {
  return source.replace(/\["([^"\n]+)"\]/g, (node: string, label: string) => {
    if (label.length < 9 || label.includes("<br")) return node;
    const wrapped = label
      .replace(/^(.{1,6}：)(?=.{4})/u, "$1<br/>")
      .replace(/\s+([（(][^()（）]+[)）])$/u, "<br/>$1");
    return `["${wrapped}"]`;
  });
}

// The compact parser only accepts ASCII identifiers, and stops at the
// first closing delimiter even inside a quoted label. Mask simple labels
// before checking the whole statement, including all edge destinations.
function needsFullFlowGrammar(text: string) {
  const structural = text.replace(
    /\[[^[\]\n]*\]|\([^()\n]*\)|\{[^{}\n]*\}|\|[^|\n]*\|/g,
    "",
  );
  return (
    /[^\p{ASCII}]|[[\](){}]|;|:::|@|&/u.test(structural) ||
    /^\s*(?:click|classDef|class|style|linkStyle)\s|%%\{/im.test(text)
  );
}

function renderIllustration(source: string, style: DiagramStyle) {
  const text = source.trim().replace(/;[ \t]*$/gm, "");
  const flow = /^(graph|flowchart)[ \t]+(TD|TB|BT|LR|RL)[ \t]*$/i.exec(
    text.split("\n", 1)[0]?.trim() ?? "",
  );
  if (
    !flow &&
    !/^(?:stateDiagram(?:-v2)?|sequenceDiagram|classDiagram|erDiagram|xychart(?:-beta)?)\b/i.test(text)
  )
    return;
  if (flow && needsFullFlowGrammar(text)) return;
  try {
    const options = {
      bg: style.bg,
      fg: style.fg,
      accent: style.accent,
      padding: style.compact ? 6 : 12,
      nodeSpacing: style.compact ? 14 : 22,
      layerSpacing: style.compact ? 28 : 36,
      transparent: true,
    };
    const render = (input: string) => {
      const svg = renderMermaidSVG(input, options);
      const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
      const root = doc.documentElement;
      if (
        root.localName !== "svg" ||
        !root.querySelector("text") ||
        root.querySelector("script, image, foreignObject, a")
      )
        return;
      return root;
    };
    // The bare ID matcher consumes the hyphens in A-->B. Separate the
    // operator, leaving labels (including quoted arrow examples) intact.
    let input = text;
    if (flow) {
      input = text.replace(/"[^"\n]*"|\[[^\]\n]*\]|(?<=\w)-->/g, (token) =>
        token === "-->" ? " -->" : token,
      );
      if (style.compact) input = compactLabels(input);
    }
    let root = render(input);
    if (!root) return;
    if (
      style.compact &&
      flow &&
      /^(?:LR|RL)$/i.test(flow[2] ?? "") &&
      Number(root.getAttribute("width")) > 340
    ) {
      const vertical = render(input.replace(flow[0], `${flow[1]} TD`));
      if (
        vertical &&
        Number(vertical.getAttribute("width")) < Number(root.getAttribute("width"))
      )
        root = vertical;
    }

    // The library embeds Google Fonts imports. Keep the local reading font
    // and theme in the image, including when iOS rasterizes it offline.
    const sheet = root.querySelector("style");
    if (!sheet) return;
    sheet.textContent = sheet.textContent.replace(/@import[^\n]*/g, "");
    const font = style.font.replace(/[{};<>]/g, "");
    sheet.textContent += `
      svg { ${root.getAttribute("style") ?? ""} }
      text { font-family: ${font || "system-ui, sans-serif"} }
      .node[data-shape="rectangle"] > rect { rx: 8px; ry: 8px; }
      .edge { stroke-linejoin: round; stroke-linecap: round; }
    `;
    root.removeAttribute("style");
    return new XMLSerializer().serializeToString(root);
  } catch {
    // Unsupported diagrams still have the validated strict Mermaid renderer.
    return;
  }
}
