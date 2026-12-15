import type { MermaidConfig } from "mermaid";

/** Larger diagrams stay as source so one reply cannot stall the panel. */
const MERMAID_MAX_SOURCE = 12_000;
const MERMAID_MAX_EDGES = 300;

export type MermaidTheme = "light" | "dark";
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
  fontFamily: string,
) => `${theme}\0${fontFamily}\0${source}`;

export function cachedMermaid(
  source: string,
  theme: MermaidTheme,
  fontFamily: string,
) {
  return cache.get(mermaidKey(source, theme, fontFamily));
}

/**
 * Renders one diagram to SVG. Mermaid keeps global configuration, so renders
 * run one at a time; results are cached by theme, font and source so remounts while
 * a reply streams do not render again.
 */
export function renderMermaid(
  source: string,
  theme: MermaidTheme,
  fontFamily: string,
): Promise<MermaidResult> {
  const key = mermaidKey(source, theme, fontFamily);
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
      fontFamily,
      // Plain SVG text keeps labels sized the same inside the chat's own CSS.
      htmlLabels: false,
      maxTextSize: MERMAID_MAX_SOURCE,
      maxEdges: MERMAID_MAX_EDGES,
      suppressErrorRendering: true,
    };
    mermaid.initialize(config);
    const id = `neoread-mermaid-${++sequence}`;
    try {
      await mermaid.parse(source);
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
