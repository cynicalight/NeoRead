import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Flame,
  HelpCircle,
  ImageOff,
  Info,
  Lightbulb,
  Link2,
  List,
  Quote,
  StickyNote,
} from "lucide-react";
import { isNoteImagePath } from "@neoread/api";
import { ErrorBoundary } from "./ErrorBoundary";
import { ImagePreview } from "./ImagePreview";
import { NoteImage } from "./NoteImage";
import { ObsidianFrontmatterCard } from "./ObsidianFrontmatterCard";
import { ObsidianMermaidBlock } from "./ObsidianMermaidBlock";
import { acquireNoteAsset } from "./obsidian-note-api";
import {
  defaultCalloutTitle,
  normalizeCalloutCategory,
  normalizeMarkdownTables,
  parseObsidianFrontmatter,
  remarkObsidianCallouts,
  remarkObsidianWikilinks,
  remarkSafeLineBreaks,
  sanitizeNoteAssetPath,
  splitDetailsBlocks,
  type CalloutCategory,
  type ObsidianBlock,
} from "./obsidian-note";
import { remarkLatex } from "./chat/remark-latex";
import { openExternalLink } from "./reading-links";
import "./chat/markdown.css";
import "./obsidian-note.css";

const CodeBlock = lazy(() => import("./chat/CodeBlock"));
const MathFormula = lazy(() => import("./chat/MathFormula"));

const REMARK_PLUGINS = [
  remarkCjkFriendly,
  remarkGfm,
  remarkMath,
  remarkLatex,
  remarkObsidianCallouts,
  remarkObsidianWikilinks,
  remarkSafeLineBreaks,
];

const isLibraryNoteImage = (url: string) =>
  typeof isNoteImagePath === "function"
    ? isNoteImagePath(url)
    : /^assets\/[0-9a-f]{64}\.(png|jpg|gif|webp)$/.test(url);

function safePreviewUrl(url: string, key: string): string {
  if (key === "src") {
    if (isLibraryNoteImage(url)) return url;
    if (sanitizeNoteAssetPath(url) !== null) return url;
    return "";
  }
  return /^(https?:\/\/|mailto:|#)/i.test(url)
    ? url.replace(/(?:[。，；！？]|%E3%80%82|%EF%BC%8C)+$/gi, "")
    : "";
}

function textContent(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (node && typeof node === "object" && "props" in node) {
    return textContent((node.props as { children?: ReactNode }).children);
  }
  return "";
}

function CalloutIcon({ category }: { category: CalloutCategory }) {
  const props = {
    className: "size-3.5 shrink-0",
    "aria-hidden": true as const,
  };
  switch (category) {
    case "abstract":
      return <FileText {...props} />;
    case "info":
      return <Info {...props} />;
    case "tip":
      return <Lightbulb {...props} />;
    case "success":
      return <CheckCircle2 {...props} />;
    case "question":
      return <HelpCircle {...props} />;
    case "warning":
      return <AlertTriangle {...props} />;
    case "danger":
      return <Flame {...props} />;
    case "example":
      return <List {...props} />;
    case "quote":
      return <Quote {...props} />;
    case "note":
    default:
      return <StickyNote {...props} />;
  }
}

function ObsidianCallout({
  category,
  title,
  fold,
  children,
}: {
  category: CalloutCategory;
  title: string;
  fold?: string;
  children?: ReactNode;
}) {
  const collapsible = fold === "+" || fold === "-";
  const [open, setOpen] = useState(fold !== "-");

  return (
    <div
      className="obsidian-callout"
      data-callout={category}
      data-collapsible={collapsible ? "true" : undefined}
      data-open={open ? "true" : "false"}
    >
      {collapsible ? (
        <button
          type="button"
          className="obsidian-callout-header obsidian-callout-toggle"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span className="obsidian-callout-title-group">
            <CalloutIcon category={category} />
            <span className="obsidian-callout-title">{title}</span>
          </span>
          {open ? (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
          )}
        </button>
      ) : (
        <div className="obsidian-callout-header">
          <span className="obsidian-callout-title-group">
            <CalloutIcon category={category} />
            <span className="obsidian-callout-title">{title}</span>
          </span>
        </div>
      )}
      {open && <div className="obsidian-callout-body">{children}</div>}
    </div>
  );
}

function ObsidianNoteImage({
  documentId,
  rawPath,
  alt = "",
  title,
  width,
  height,
  assetVersion = 0,
}: {
  documentId?: string;
  rawPath: string;
  alt?: string;
  title?: string;
  width?: number;
  height?: number;
  assetVersion?: number;
}) {
  const managedLibraryImage = isLibraryNoteImage(rawPath);
  const cleanPath = useMemo(
    () => (managedLibraryImage ? null : sanitizeNoteAssetPath(rawPath)),
    [managedLibraryImage, rawPath],
  );
  const [state, setState] = useState<{
    key: string;
    url?: string;
    failed?: boolean;
  }>();
  const [previewOpen, setPreviewOpen] = useState(false);

  const loadKey = `${documentId ?? ""}\0${cleanPath ?? ""}\0${assetVersion}`;

  useEffect(() => {
    if (managedLibraryImage || !documentId || !cleanPath) return;
    const asset = acquireNoteAsset(documentId, rawPath);
    let active = true;
    asset.url.then(
      (url) => {
        if (active) setState({ key: loadKey, url });
      },
      () => {
        if (active) setState({ key: loadKey, failed: true });
      },
    );
    return () => {
      active = false;
      asset.release();
    };
  }, [managedLibraryImage, documentId, cleanPath, loadKey, rawPath]);

  if (managedLibraryImage) {
    return <NoteImage src={rawPath} alt={alt} title={title} />;
  }

  const label = alt || cleanPath?.split("/").at(-1) || rawPath;

  if (!cleanPath || !documentId) {
    return (
      <span className="obsidian-image-fallback" role="img" aria-label={label}>
        <ImageOff className="size-3.5 shrink-0" aria-hidden="true" />
        <span>图片不可用：{rawPath || alt || "无效路径"}</span>
      </span>
    );
  }

  const current = state?.key === loadKey ? state : undefined;

  if (current?.failed) {
    return (
      <span className="obsidian-image-fallback" role="img" aria-label={label}>
        <ImageOff className="size-3.5 shrink-0" aria-hidden="true" />
        <span>图片加载失败：{cleanPath}</span>
      </span>
    );
  }

  if (!current?.url) {
    return (
      <span
        className="obsidian-image-loading"
        style={width ? { width: `min(100%, ${width}px)` } : undefined}
      >
        加载图片：{cleanPath}
      </span>
    );
  }

  const frameStyle = width ? { width: `min(100%, ${width}px)` } : undefined;
  const imgStyle = height ? { maxHeight: `${height}px` } : undefined;

  return (
    <>
      <button
        type="button"
        className="obsidian-embed-image"
        style={frameStyle}
        title={title || `${label}（点击查看大图）`}
        aria-label={`查看大图：${label}`}
        onClick={() => setPreviewOpen(true)}
      >
        <img
          src={current.url}
          alt={label}
          style={imgStyle}
          draggable={false}
          loading="lazy"
        />
      </button>
      {previewOpen && (
        <ImagePreview
          title={label}
          alt={label}
          src={current.url}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </>
  );
}

function SafeMathFormula({
  value,
  display,
}: {
  value: string;
  display: boolean;
}) {
  return (
    <ErrorBoundary
      resetKey={`${display ? "d" : "i"}:${value}`}
      fallback={
        <code className="obsidian-math-fallback">
          {display ? `$$${value}$$` : `$${value}$`}
        </code>
      }
    >
      <Suspense fallback={<code>{value}</code>}>
        <MathFormula value={value} display={display} />
      </Suspense>
    </ErrorBoundary>
  );
}

const MarkdownSegment = memo(function MarkdownSegment({
  content,
  documentId,
  assetVersion,
}: {
  content: string;
  documentId?: string;
  assetVersion: number;
}) {
  const normalized = useMemo(() => normalizeMarkdownTables(content), [content]);

  const components = useMemo<Components>(
    () => ({
      blockquote: ({ children, ...props }) => {
        const attrs = props as Record<string, string | undefined>;
        const callout = attrs["data-callout"];
        if (callout) {
          const category = normalizeCalloutCategory(callout);
          const title =
            attrs["data-callout-title"] ||
            defaultCalloutTitle(attrs["data-callout-type"] || callout);
          return (
            <ObsidianCallout
              category={category}
              title={title}
              fold={attrs["data-callout-fold"]}
            >
              {children}
            </ObsidianCallout>
          );
        }
        return <blockquote>{children}</blockquote>;
      },
      table: ({ children }) => (
        <div className="obsidian-table-wrap">
          <table>{children}</table>
        </div>
      ),
      img: ({ src, alt, title }: ComponentProps<"img">) => {
        if (typeof src !== "string" || !src) {
          return (
            <span className="obsidian-image-fallback">
              <ImageOff className="size-3.5 shrink-0" aria-hidden="true" />
              <span>图片不可用：{alt || "未加载"}</span>
            </span>
          );
        }
        return (
          <ObsidianNoteImage
            documentId={documentId}
            rawPath={src}
            alt={alt}
            title={title}
            assetVersion={assetVersion}
          />
        );
      },
      span: ({ children, ...props }) => {
        const attrs = props as Record<string, string | undefined>;
        const imageTarget = attrs["data-obsidian-image"];
        if (imageTarget !== undefined) {
          const parsedWidth = attrs["data-obsidian-width"]
            ? Number(attrs["data-obsidian-width"])
            : undefined;
          const parsedHeight = attrs["data-obsidian-height"]
            ? Number(attrs["data-obsidian-height"])
            : undefined;
          return (
            <ObsidianNoteImage
              documentId={documentId}
              rawPath={imageTarget}
              alt={attrs["data-obsidian-alt"] || ""}
              width={
                parsedWidth && Number.isFinite(parsedWidth)
                  ? parsedWidth
                  : undefined
              }
              height={
                parsedHeight && Number.isFinite(parsedHeight)
                  ? parsedHeight
                  : undefined
              }
              assetVersion={assetVersion}
            />
          );
        }
        const wikilink = attrs["data-obsidian-wikilink"];
        if (wikilink !== undefined) {
          return (
            <span
              className="obsidian-wikilink"
              title={wikilink}
              data-obsidian-wikilink={wikilink}
            >
              <Link2 className="size-3 shrink-0" aria-hidden="true" />
              <span>{children}</span>
            </span>
          );
        }
        return <span {...props}>{children}</span>;
      },
      a: ({ href, children }) => {
        if (!href) return <span>{children}</span>;
        if (href.startsWith("#")) {
          return <a href={href}>{children}</a>;
        }
        return (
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
        );
      },
      pre: ({ children }) => <div className="markdown-pre">{children}</div>,
      code: ({ className, children, node }) => {
        const value = textContent(children);
        if (
          className?.includes("math-inline") ||
          className?.includes("math-display")
        ) {
          return (
            <SafeMathFormula
              value={value}
              display={className.includes("math-display")}
            />
          );
        }
        const language = className?.replace(/^language-/, "") || "";
        if (language.toLowerCase() === "mermaid") {
          return <ObsidianMermaidBlock code={value} />;
        }
        const isBlock = Boolean(
          className?.startsWith("language-") ||
          value.endsWith("\n") ||
          (node?.position &&
            node.position.start.line !== node.position.end.line),
        );
        if (isBlock) {
          return (
            <Suspense
              fallback={
                <pre>
                  <code>{value}</code>
                </pre>
              }
            >
              <CodeBlock content={value} language={language || "text"} />
            </Suspense>
          );
        }
        return <code>{children}</code>;
      },
    }),
    [documentId, assetVersion],
  );

  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      components={components}
      skipHtml
      urlTransform={safePreviewUrl}
    >
      {normalized}
    </ReactMarkdown>
  );
});

function ObsidianBlocks({
  blocks,
  documentId,
  assetVersion,
}: {
  blocks: ObsidianBlock[];
  documentId?: string;
  assetVersion: number;
}) {
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === "markdown") {
          return (
            <MarkdownSegment
              key={`md-${index}`}
              content={block.content}
              documentId={documentId}
              assetVersion={assetVersion}
            />
          );
        }
        return (
          <details
            key={`details-${index}`}
            className="obsidian-details"
            open={block.open}
          >
            <summary className="obsidian-details-summary">
              <ChevronRight
                className="obsidian-details-chevron size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span>{block.summary}</span>
            </summary>
            <div className="obsidian-details-body">
              <ObsidianBlocks
                blocks={block.children}
                documentId={documentId}
                assetVersion={assetVersion}
              />
            </div>
          </details>
        );
      })}
    </>
  );
}

export const ObsidianNotePreview = memo(function ObsidianNotePreview({
  documentId,
  body,
  className = "",
  assetVersion = 0,
}: {
  documentId?: string;
  body: string;
  className?: string;
  assetVersion?: number;
}) {
  const { frontmatter, body: markdownBody } = useMemo(
    () => parseObsidianFrontmatter(body),
    [body],
  );
  const blocks = useMemo(
    () => splitDetailsBlocks(markdownBody),
    [markdownBody],
  );

  if (!body.trim()) {
    return (
      <div className={`obsidian-note-preview obsidian-note-empty ${className}`}>
        暂无笔记内容，可切换到「编辑」或「源码」开始记录。
      </div>
    );
  }

  return (
    <div
      className={`obsidian-note-preview message-markdown paper-note-markdown ${className}`}
    >
      <ErrorBoundary
        resetKey={body}
        fallback={<pre className="obsidian-note-raw-fallback">{body}</pre>}
      >
        {frontmatter && <ObsidianFrontmatterCard entries={frontmatter} />}
        <ObsidianBlocks
          blocks={blocks}
          documentId={documentId}
          assetVersion={assetVersion}
        />
      </ErrorBoundary>
    </div>
  );
});
