import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Message, WorkbenchArtifact } from "@neoread/core";
import { api, type ChatMediaResponse } from "@neoread/api";
import { Button } from "@neoread/ui/components/button";
import { ImagePreview } from "../ImagePreview";
import { reportDiagnostic } from "../diagnostics";
import { t } from "../i18n";

function previewFailed() {
  reportDiagnostic({
    level: "warn",
    event: "chat.media.preview_failed",
    detail: "phase=decode",
  });
}

function Picture({
  blob,
  title,
  inlineKey,
}: {
  blob: Blob;
  title: string;
  inlineKey?: string;
}) {
  const [zoom, setZoom] = useState<string>();
  const [status, setStatus] = useState<"loaded" | "failed">();
  usePlacement(status === "loaded" ? inlineKey : undefined);
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    if (img.current) img.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  if (status === "failed")
    return <span role="status">{t("无法预览图片，可以导出文件。")}</span>;
  return (
    <>
      <Button
        variant="ghost"
        className="block h-auto max-w-full overflow-hidden p-0"
        aria-label={t("查看附件：{{name}}", { name: title })}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setZoom(img.current?.src);
        }}
      >
        <img
          ref={img}
          alt={title}
          decoding="async"
          className="max-h-80 max-w-full object-contain"
          onLoad={inlineKey ? () => setStatus("loaded") : undefined}
          onError={() => {
            previewFailed();
            setStatus("failed");
          }}
        />
      </Button>
      {zoom && (
        <ImagePreview
          title={title}
          alt={title}
          src={zoom}
          onClose={() => setZoom(undefined)}
        />
      )}
    </>
  );
}

function Slides({ blob, title }: { blob: Blob; title: string }) {
  const [index, setIndex] = useState(0);
  const [slide, setSlide] = useState<{ image: Blob; count: number } | null>();
  useEffect(() => {
    let active = true;
    let worker: Worker | undefined;
    function stop() {
      active = false;
      clearTimeout(timer);
      worker?.terminate();
    }
    function fail() {
      if (!active) return;
      stop();
      previewFailed();
      setSlide(null);
    }
    const timer = setTimeout(fail, 15_000);
    try {
      worker = new Worker(new URL("./compile-slides.ts", import.meta.url), {
        type: "module",
      });
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = ({
        data,
      }: MessageEvent<{ image: Blob; count: number } | null>) => {
        if (!active) return;
        if (!data) return fail();
        stop();
        setSlide(data);
      };
      worker.postMessage({ blob, index });
    } catch {
      fail();
    }
    return stop;
  }, [blob, index]);
  function navigate(page: number) {
    setSlide(undefined);
    setIndex(page);
  }
  if (slide === null)
    return <p role="status">{t("无法预览此页，请导出原文件。")}</p>;
  if (!slide)
    return (
      <div
        role="status"
        className="aspect-video max-h-80 rounded-md bg-muted/40"
      >
        {t("正在读取文件…")}
      </div>
    );
  return (
    <>
      <Picture blob={slide.image} title={`${title} · ${index + 1}`} />
      <div className="flex items-center justify-center gap-2 text-xs tabular-nums">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("上一页")}
          disabled={!index}
          onClick={() => navigate(index - 1)}
        >
          <ChevronLeft />
        </Button>
        <span aria-live="polite">
          {index + 1} / {slide.count}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("下一页")}
          disabled={index + 1 >= slide.count}
          onClick={() => navigate(index + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </>
  );
}

function MediaItem({
  session,
  message,
  media,
  title,
  placement,
}: {
  session: string;
  message: string;
  media: string;
  title: string;
  placement?: "inline" | "tool";
}) {
  const host = useRef<HTMLSpanElement>(null);
  const [value, setValue] = useState<ChatMediaResponse | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void api.chatMedia(session, message, media, signal).then(
          (result) => {
            if (!signal.aborted) setValue(result);
          },
          () => {
            if (!signal.aborted) {
              previewFailed();
              setValue(null);
            }
          },
        );
      },
      { rootMargin: "240px" },
    );
    if (host.current) observer.observe(host.current);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [session, message, media]);
  // Keep the fetched tool Blob available if the matching inline picture disappears.
  const key =
    placement && value?.digest
      ? `${session}:${message}:${value.digest}`
      : undefined;
  if (placement === "tool" && key && use(PlacedContext).includes(key))
    return null;
  return (
    <span
      ref={host}
      className="my-2 block min-w-0 max-w-full text-sm text-muted-foreground"
    >
      {value === undefined ? (
        <span className="block aspect-video max-h-80 rounded-md bg-muted/40" />
      ) : value === null ? (
        <span role="status">
          {media.startsWith("artifact-")
            ? t("无法预览，请从产出查看或导出原文件。")
            : t("图片暂时无法加载，请稍后重试。")}
        </span>
      ) : value.blob.type === "image/png" ? (
        <Picture
          blob={value.blob}
          title={title}
          inlineKey={placement === "inline" ? key : undefined}
        />
      ) : (
        <Slides blob={value.blob} title={title} />
      )}
    </span>
  );
}

const raster = /^image\/(png|jpeg|gif|webp)$/;
const AnswerScopeContext = createContext<WorkbenchArtifact[]>([]);
const PlacedContext = createContext<readonly string[]>([]);
const RegisterContext = createContext<React.Dispatch<
  React.SetStateAction<string[]>
> | null>(null);

// Only mounted Markdown image nodes suppress the matching tail preview.
// Count repeated uses separately so removing one does not reveal a duplicate.
export function ImagePlacements({ children }: { children: ReactNode }) {
  const [ids, setIds] = useState<string[]>([]);
  return (
    <RegisterContext.Provider value={setIds}>
      <PlacedContext.Provider value={ids}>{children}</PlacedContext.Provider>
    </RegisterContext.Provider>
  );
}

export function AnswerImages({
  message,
  artifacts,
  children,
}: {
  message: Message;
  artifacts?: WorkbenchArtifact[];
  children: ReactNode;
}) {
  const images =
    message.role === "assistant" &&
    message.sessionId &&
    artifacts?.filter(
      (a) =>
        a.sessionId === message.sessionId &&
        a.messageId === message.id &&
        a.kind === "file" &&
        raster.test(a.mediaType ?? ""),
    );
  return images && images.length ? (
    <AnswerScopeContext.Provider value={images}>
      {children}
    </AnswerScopeContext.Provider>
  ) : (
    children
  );
}

function usePlacement(id?: string) {
  const register = use(RegisterContext);
  useLayoutEffect(() => {
    if (!id || !register) return;
    register((ids) => [...ids, id]);
    return () =>
      register((ids) => {
        const next = ids.slice();
        next.splice(next.indexOf(id), 1);
        return next;
      });
  }, [register, id]);
  return !!register;
}

export function AnswerImage({
  filename,
  alt,
}: {
  filename: string;
  alt?: string;
}) {
  const images = use(AnswerScopeContext);
  const matches = filename ? images.filter((a) => a.filename === filename) : [];
  const image = matches.length === 1 ? matches[0] : undefined;
  const active = usePlacement(image?.id);
  return image?.messageId && active ? (
    <MediaItem
      key={image.id}
      placement="inline"
      session={image.sessionId}
      message={image.messageId}
      media={`artifact-${image.id}`}
      title={alt || image.title}
    />
  ) : (
    <span className="markdown-image">
      {t("[图片：{{alt}}]", { alt: alt || t("未加载") })}
    </span>
  );
}

export function ChatMedia({
  message,
  artifacts,
}: {
  message: Message;
  artifacts: WorkbenchArtifact[];
}) {
  const placed = use(PlacedContext);
  const session = message.sessionId;
  if (!session) return null;
  const count = Math.min(message.imageCount ?? 0, 4);
  const uploads = count
    ? message.attachments?.filter(
        (item) => item.id.startsWith("local-") && item.label === "image",
      )
    : undefined;
  const items = Array.from({ length: count }, (_, i) => ({
    media: String(i),
    title: uploads?.[i]?.caption || t("图片 {{index}}", { index: i + 1 }),
  }));
  for (const item of artifacts) {
    if (
      item.sessionId === session &&
      item.messageId === message.id &&
      item.kind === "file" &&
      !placed.includes(item.id) &&
      (raster.test(item.mediaType ?? "") ||
        /\.pptx$/i.test(item.filename ?? ""))
    ) {
      items.push({ media: `artifact-${item.id}`, title: item.title });
    }
  }
  return items.map((item) => (
    <MediaItem
      key={`${session}:${message.id}:${item.media}`}
      placement={
        message.role === "assistant" && !item.media.startsWith("artifact-")
          ? "tool"
          : undefined
      }
      session={session}
      message={message.id}
      {...item}
    />
  ));
}
