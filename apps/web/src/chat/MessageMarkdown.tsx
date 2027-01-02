import { useReducedMotion } from "../motion";
import { Button } from "@neoread/ui/components/button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@neoread/ui/components/tooltip";
import { copyText } from "./clipboard";
import { ArrowUpLeft, FileText } from "lucide-react";
import { parseNeoReadLink } from "@neoread/core";
import { CopyButton } from "../CopyButton";
import { CachedMarkdown, Streamdown } from "@lobehub/streamdown";
import {
  memo,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
  useContext,
  createContext,
  type ReactNode,
  type ComponentProps,
} from "react";
import type { Components } from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { ErrorBoundary } from "../ErrorBoundary";
import remend from "remend";
import { marked } from "marked";
import {
  ReadingLinkNavigation,
  openExternalLink,
  remarkReadingCitations,
} from "../reading-links";
import "./markdown.css";
import { remarkLatex } from "./remark-latex";
import { remarkNoteHtml } from "../note-editor/remark-note-html";
import { remarkDiagramFence } from "./mermaid-fence";
import { useConversationCitations, remarkChatCitations } from "./citations";
import { isNoteImagePath } from "@neoread/api";
import { NoteImage } from "../NoteImage";
import { AnswerImage } from "./ChatMedia";
import { ResizableTable } from "./ResizableTable";
import { t } from "../i18n";

const Code = lazy(() => import("./CodeBlock"));
const MathFormula = lazy(() => import("./MathFormula"));
const DiagramBlock = lazy(() => import("./MermaidBlock"));
const plugins = [
  remarkCjkFriendly,
  remarkGfm,
  remarkMath,
  remarkLatex,
  remarkDiagramFence,
];
// Notes render their whitelisted color tags and `==highlight==`; any other
// HTML stays visible as text, never raw HTML, and stored Markdown is unchanged.

export const safeMarkdownURL = (url: string) =>
  /^(https?:\/\/|mailto:|#)/i.test(url)
    ? url.replace(/(?:[。，；！？]|%E3%80%82|%EF%BC%8C)+$/gi, "")
    : parseNeoReadLink(url)
      ? url
      : "";
// A basename is only a lookup key, never an image URL or a filesystem path.
function imageName(url: string) {
  try {
    const name = decodeURIComponent(url);
    return /^[\p{L}\p{N}_-][\p{L}\p{N}\p{M}_. ()-]*$/u.test(name) ? name : "";
  } catch {
    return "";
  }
}
const ImageMode = createContext<"notes" | "answer" | "inert">("inert");
function MarkdownImage({ src, alt, title }: ComponentProps<"img">) {
  const mode = useContext(ImageMode);
  return mode === "notes" && typeof src === "string" ? (
    <NoteImage src={src} alt={alt} title={title} />
  ) : (
    <AnswerImage
      filename={
        mode === "answer" && typeof src === "string" ? imageName(src) : ""
      }
      alt={alt}
    />
  );
}
// Converted PDF tables let readers adjust column widths.
const ResizableTables = createContext(false);
function MarkdownTable({ children }: { children?: ReactNode }) {
  return useContext(ResizableTables) ? (
    <ResizableTable>{children}</ResizableTable>
  ) : (
    <div className="markdown-table">
      <table>{children}</table>
    </div>
  );
}
function MarkdownLink({
  href,
  children,
}: {
  href?: string;
  children?: ReactNode;
}) {
  const navigate = useContext(ReadingLinkNavigation);
  const noteContext = useContext(ImageMode) === "notes";
  const evidence = useConversationCitations();
  const [previewOpen, setPreviewOpen] = useState(false);
  if (href && parseNeoReadLink(href)) {
    // Library links open only from notes; elsewhere they stay plain text.
    if (!noteContext) return <span>{children}</span>;
    const cite = !!parseNeoReadLink(href)?.annotation;
    return (
      <a
        href={href}
        className={cite ? "note-cite-link" : undefined}
        onClick={(event) => {
          event.preventDefault();
          // Loaded on use: the library store stays out of chat rendering.
          void import("../note-editor/note-links").then(({ openNoteLink }) =>
            openNoteLink(href),
          );
        }}
      >
        {cite && <FileText aria-hidden="true" />}
        {children}
      </a>
    );
  }
  if (href?.startsWith("#neoread-evidence?")) {
    const sourceIds = [
      ...new Set(new URLSearchParams(href.split("?")[1]).getAll("source")),
    ];
    if (
      !sourceIds.length ||
      !evidence ||
      sourceIds.some((id) => !evidence.sourceIds.includes(id))
    )
      return <span>{children}</span>;
    const multiple = sourceIds.length > 1;
    return (
      <Tooltip open={previewOpen} onOpenChange={setPreviewOpen}>
        <TooltipTrigger
          delay={0}
          closeOnClick={!multiple}
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              className="chat-source-jump"
              aria-label={
                multiple
                  ? sourceIds.some((id) => id.startsWith("R"))
                    ? t("查看 {{count}} 处引用", { count: sourceIds.length })
                    : t("查看 {{count}} 处原文引用", {
                        count: sourceIds.length,
                      })
                  : /^R[1-9][0-9]*$/.test(sourceIds[0])
                    ? t("打开书库资源 {{id}}", { id: sourceIds[0] })
                    : t("跳转到原文段落 {{id}}", { id: sourceIds[0] })
              }
              onClick={() =>
                multiple
                  ? setPreviewOpen(true)
                  : evidence.navigate(sourceIds[0])
              }
            />
          }
        >
          <ArrowUpLeft className="size-3" aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent
          side="top"
          sideOffset={8}
          className="chat-source-preview motion-reduce:animate-none"
        >
          <span
            className="chat-source-preview-list"
            role="list"
            aria-label={t("原文引用")}
          >
            {sourceIds.map((sourceId) => {
              const preview = evidence.previews?.[sourceId];
              return (
                <span key={sourceId} role="listitem">
                  <Button
                    variant="ghost"
                    className="chat-source-preview-card"
                    aria-label={
                      sourceId.startsWith("R")
                        ? t("打开书库资源 {{id}}", { id: sourceId })
                        : t("跳转到原文段落 {{id}}", { id: sourceId })
                    }
                    onClick={() => {
                      setPreviewOpen(false);
                      evidence.navigate(sourceId);
                    }}
                  >
                    {preview?.text && (
                      <span className="chat-source-preview-excerpt">
                        {preview.text}
                      </span>
                    )}
                    <span className="chat-source-preview-location">
                      {preview?.label
                        ? t("跳转到{{label}}", { label: preview.label })
                        : t("跳转到原文段落 {{id}}", { id: sourceId })}
                    </span>
                  </Button>
                </span>
              );
            })}
          </span>
        </TooltipContent>
      </Tooltip>
    );
  }
  if (href?.startsWith("#"))
    return (
      <a
        href={href}
        onClick={(event) => {
          event.preventDefault();
          if (href.startsWith("#neoread-citation?")) {
            const params = new URLSearchParams(
              href.slice(href.indexOf("?") + 1),
            );
            navigate?.(params.get("block") ?? "", params.get("label") ?? "");
            return;
          }
          const root = event.currentTarget.closest(".message-markdown");
          const target = Array.from(root?.querySelectorAll("[id]") || []).find(
            (element) => element.id === href.slice(1),
          );
          const viewport = root?.closest('[data-slot="scroll-area-viewport"]');
          if (target && viewport)
            viewport.scrollTop +=
              target.getBoundingClientRect().top -
              viewport.getBoundingClientRect().top;
        }}
      >
        {children}
      </a>
    );
  if (!href) return <span>{children}</span>;
  return (
    <span className="markdown-link">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (/^https?:\/\//i.test(href)) {
            event.preventDefault();
            openExternalLink(href);
          }
        }}
      >
        {children}
      </a>
      {!navigate && (
        <CopyButton
          label={t("复制链接 {{url}}", { url: href })}
          iconClassName="size-3"
          onCopy={() => copyText(href)}
        />
      )}
    </span>
  );
}
function textContent(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (node && typeof node === "object" && "props" in node)
    return textContent((node.props as { children?: ReactNode }).children);
  return "";
}
const components: Components = {
  img: MarkdownImage,
  a: MarkdownLink,
  pre: ({ children }) => <div className="markdown-pre">{children}</div>,
  code: ({ className, children, node }) => {
    const value = textContent(children);
    if (
      className?.includes("math-inline") ||
      className?.includes("math-display")
    ) {
      const display = className.includes("math-display");
      return (
        <Suspense fallback={<code>{value}</code>}>
          <MathFormula value={value} display={display} />
        </Suspense>
      );
    }
    // remark emits a trailing newline for fenced/indented code, including unlabelled fences.
    const block = Boolean(
      className?.startsWith("language-") ||
      value.endsWith("\n") ||
      (node?.position && node.position.start.line !== node.position.end.line),
    );
    const language = className?.replace("language-", "") || "text";
    const diagram = language.toLowerCase();
    if (block && (diagram === "mermaid" || diagram === "svg")) {
      if (!node?.properties.dataDiagramClosed)
        return (
          <pre className="diagram-source">
            <code>{value}</code>
          </pre>
        );
      return (
        <Suspense
          fallback={<div className="diagram-pending" aria-busy="true" />}
        >
          <DiagramBlock content={value} language={diagram} />
        </Suspense>
      );
    }
    return block ? (
      <Suspense
        fallback={
          <pre>
            <code>{value}</code>
          </pre>
        }
      >
        <Code content={value} language={language} />
      </Suspense>
    ) : (
      <code>{children}</code>
    );
  },
  table: MarkdownTable,
};
export const useMotionPreference = useReducedMotion;
const markdownOptions = {
  remarkPlugins: plugins,
  components,
  skipHtml: true,
  urlTransform: (url: string, key: string) =>
    key === "src" && (isNoteImagePath(url) || imageName(url))
      ? url
      : safeMarkdownURL(url),
};
const StaticBlock = memo(function StaticBlock({
  text,
  citationBlockId,
  generating,
  literalHtml,
}: {
  text: string;
  citationBlockId?: string;
  generating: boolean;
  literalHtml: boolean;
}) {
  const evidence = useConversationCitations();
  const options = useMemo<
    Pick<ComponentProps<typeof CachedMarkdown>, "remarkPlugins">
  >(
    () => ({
      remarkPlugins: [
        ...plugins,
        // Notes: whitelisted color tags and `==highlight==` render; any other
        // HTML stays visible as text, never raw HTML.
        ...(literalHtml ? [remarkNoteHtml] : []),
        [remarkChatCitations, { sourceIds: evidence?.sourceIds, generating }],
        [remarkReadingCitations, { blockId: citationBlockId }],
      ],
    }),
    [citationBlockId, evidence?.sourceIds, generating, literalHtml],
  );
  return (
    <CachedMarkdown {...markdownOptions} {...options}>
      {text}
    </CachedMarkdown>
  );
});
function StaticMarkdown({
  content,
  generating,
  global,
  citationBlockId,
  literalHtml,
}: {
  content: string;
  generating: boolean;
  global: boolean;
  citationBlockId?: string;
  literalHtml: boolean;
}) {
  const blocks = useMemo(() => {
    const text = generating ? remend(content) : content;
    // Keep global definitions and math in one parser. Other long responses reuse
    // completed groups of top-level tokens, never splitting a fence/list/table.
    if (
      text.length <= 32_768 ||
      global ||
      text.includes("$") ||
      /\\[([]/.test(text)
    )
      return [text];
    const result: string[] = [];
    let group = "";
    for (const token of marked.lexer(text)) {
      group += token.raw;
      if (group.length >= 8192) {
        result.push(group);
        group = "";
      }
    }
    if (group) result.push(group);
    return result;
  }, [content, generating, global]);
  return (
    <>
      {blocks.map((text, index) => (
        <StaticBlock
          key={index}
          text={text}
          citationBlockId={citationBlockId}
          generating={generating}
          literalHtml={literalHtml}
        />
      ))}
    </>
  );
}
export const MessageMarkdown = memo(function MessageMarkdown({
  content,
  generating = false,
  reducedMotion = false,
  animated = true,
  citationBlockId,
  literalHtml = false,
  noteImages = false,
  resizableTables = false,
}: {
  content: string;
  generating?: boolean;
  reducedMotion?: boolean;
  animated?: boolean;
  citationBlockId?: string;
  literalHtml?: boolean;
  /** Render managed `assets/…` images from paper notes and annotations. */
  noteImages?: boolean;
  /** Let readers drag each table column's width. */
  resizableTables?: boolean;
}) {
  const reduced = useMotionPreference();
  const evidence = useConversationCitations();
  const streamingPlugins = useMemo<
    ComponentProps<typeof CachedMarkdown>["remarkPlugins"]
  >(
    () => [
      ...plugins,
      ...(literalHtml ? [remarkNoteHtml] : []),
      [remarkChatCitations, { sourceIds: evidence?.sourceIds, generating }],
    ],
    [evidence?.sourceIds, generating, literalHtml],
  );
  const [backgrounded, setBackgrounded] = useState(false);
  useEffect(() => {
    // Once backgrounded, this message stays immediate through completion: no backlog replay.
    const change = () => {
      if (document.hidden) setBackgrounded(true);
    };
    change();
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  // Bound DOM animation cost. Global references use one parser throughout the stream.
  const globalDefinitions =
    /^ {0,3}\[(?:\^)?[^\]]+\]:/m.test(content) ||
    /\[[^\]]+\]\[[^\]]*\]|\[\^/.test(content);
  const animate =
    generating &&
    animated &&
    !reducedMotion &&
    !reduced &&
    !backgrounded &&
    content.length <= 32_768 &&
    !globalDefinitions;
  return (
    <div
      className="message-markdown"
      data-animated={animate}
      data-generating={generating}
    >
      <ImageMode.Provider
        value={noteImages ? "notes" : generating ? "inert" : "answer"}
      >
        <ResizableTables.Provider value={resizableTables}>
          {/* A Markdown failure falls back to the raw text of this message only. */}
          <ErrorBoundary
            resetKey={content}
            fallback={<div style={{ whiteSpace: "pre-wrap" }}>{content}</div>}
          >
            {animate ? (
              <Streamdown
                {...markdownOptions}
                remarkPlugins={streamingPlugins}
                content={content}
                smoothing="realtime"
                granularity="word"
              />
            ) : (
              <StaticMarkdown
                content={content}
                generating={generating}
                global={globalDefinitions}
                citationBlockId={citationBlockId}
                literalHtml={literalHtml}
              />
            )}
          </ErrorBoundary>
        </ResizableTables.Provider>
      </ImageMode.Provider>
    </div>
  );
});
