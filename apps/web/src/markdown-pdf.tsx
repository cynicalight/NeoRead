import { t, locale } from "./i18n";
import type { CSSProperties } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import katex from "katex";
import { remarkLatex } from "./chat/remark-latex";
import { remarkNoteHtml } from "./note-editor/remark-note-html";
import { noteColorName } from "./note-editor/note-html";

// A self-contained print document: no app theme, reader zoom, scripts or remote assets.
const embeddedImage =
  /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
// The translation export writes marks on translated text as fragment links.
const translationMark =
  /^#neoread-mark-(\d+)-(highlight|underline|note|question)-([0-9a-f]{6})$/;
// Note colors print as their palette hex; the app's theme tokens are absent.
const paletteCSS = ["#e6b94c", "#6cc58c", "#5b9fe8", "#e8746b"]
  .map((hex) => {
    const name = noteColorName(hex);
    return `mark[data-note-color="${name}"] { background: color-mix(in srgb, ${hex} 38%, transparent); } span[data-note-color="${name}"] { color: ${hex}; }`;
  })
  .join("\n");
export function markdownPrintHTML(markdown: string, title = t("导出")): string {
  const body = renderToStaticMarkup(
    <ReactMarkdown
      skipHtml
      remarkPlugins={[remarkGfm, remarkMath, remarkLatex, remarkNoteHtml]}
      urlTransform={(url) =>
        /^(https?:\/\/|mailto:|#)/i.test(url) || embeddedImage.test(url)
          ? url
          : ""
      }
      components={{
        a: ({ node: _node, ...props }) => {
          const mark =
            typeof props.href === "string" && translationMark.exec(props.href);
          if (!mark) return <a {...props} />;
          // An empty mark link only carries the note number.
          const text = props.children;
          const empty =
            text == null || (Array.isArray(text) && text.length === 0);
          return (
            <>
              {!empty && (
                <mark
                  className={mark[2] === "underline" ? "underline" : undefined}
                  style={{ "--mark": `#${mark[3]}` } as CSSProperties}
                >
                  {text}
                </mark>
              )}
              {mark[1] !== "0" && <sup>{mark[1]}</sup>}
            </>
          );
        },
        img: ({ alt, src }) =>
          typeof src === "string" && embeddedImage.test(src) ? (
            <img src={src} alt={alt || ""} />
          ) : (
            <span>{t("[图片：{{alt}}]", { alt: alt || t("未包含") })}</span>
          ),
        code: ({ className, children }) => {
          if (
            className?.includes("math-inline") ||
            className?.includes("math-display")
          ) {
            return (
              <span
                dangerouslySetInnerHTML={{
                  __html: katex.renderToString(String(children).trimEnd(), {
                    output: "mathml",
                    displayMode: className.includes("math-display"),
                    throwOnError: false,
                    trust: false,
                    maxExpand: 1000,
                  }),
                }}
              />
            );
          }
          return <code>{children}</code>;
        },
      }}
    >
      {markdown}
    </ReactMarkdown>,
  );
  return `<!doctype html><html lang="${locale()}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
${renderToStaticMarkup(<title>{title}</title>)}<style>
@page { size: A4; margin: 20mm; }
body { font-family: system-ui, sans-serif; font-size: 16px; line-height: 1.6; color: #111; background: white; overflow-wrap: anywhere; }
h1,h2,h3,h4,h5,h6 { line-height: 1.4; break-after: avoid; }
h1 { font-size: 1.4em; } h2 { font-size: 1.25em; } h3 { font-size: 1.1em; }
img { max-width: 100%; height: auto; break-inside: avoid; }
p { margin: .65em 0; orphans: 3; widows: 3; }
blockquote { margin-left: 0; padding-left: 1em; border-left: 2px solid #ccc; color: #555; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
code { font-family: ui-monospace, monospace; font-size: .95em; }
a { color: inherit; } math[display="block"] { margin: 1em 0; }
mark { color: inherit; background: color-mix(in srgb, var(--mark) 35%, transparent); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
mark.note-highlight { background: color-mix(in srgb, #e6b94c 38%, transparent); }
${paletteCSS}
mark.underline { background: none; text-decoration: underline 2px var(--mark); text-underline-offset: .2em; }
sup { font-size: .7em; line-height: 0; color: #555; }
table { border-collapse: collapse; width: 100%; table-layout: fixed; }
th,td { border: 1px solid #ccc; padding: .4em; vertical-align: top; }
thead { display: table-header-group; } tr { break-inside: avoid; }
a { color: inherit; } math[display="block"] { margin: 1em 0; }
</style></head><body>${body}</body></html>`;
}

export async function printMarkdownInBrowser(
  html: string,
  signal: AbortSignal,
  filename = t("导出"),
): Promise<void> {
  signal.throwIfAborted();
  const frame = document.createElement("iframe");
  frame.title = filename;
  const previousTitle = document.title;
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.style.cssText =
    "position:fixed;left:-10000px;width:800px;height:600px;border:0";
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () =>
        finish(new DOMException(t("已取消导出"), "AbortError"));
      const timer = setTimeout(
        () => finish(new Error(t("打印页面加载超时"))),
        30_000,
      );
      const finish = (error?: Error) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        error ? reject(error) : resolve();
      };
      frame.onload = () => finish();
      signal.addEventListener("abort", abort, { once: true });
      frame.srcdoc = html;
      document.body.append(frame);
    });
    signal.throwIfAborted();
    if (!frame.contentWindow) throw new Error(t("无法打开打印页面"));
    await frame.contentDocument?.fonts.ready;
    signal.throwIfAborted();
    // afterprint closes preview; it does not prove that a file was saved.
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        signal.removeEventListener("abort", abort);
        reject(new DOMException(t("已取消导出"), "AbortError"));
      };
      frame.contentWindow!.addEventListener("afterprint", cleanup, {
        once: true,
      });
      signal.addEventListener("abort", abort, { once: true });
      try {
        document.title = filename;
        frame.contentWindow!.print();
      } catch (error) {
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    });
  } finally {
    if (document.title === filename) document.title = previousTitle;
    frame.remove();
  }
}
