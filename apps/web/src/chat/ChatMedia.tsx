import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Message, WorkbenchArtifact } from "@neoread/core";
import { api } from "@neoread/api";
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

function Picture({ blob, title }: { blob: Blob; title: string }) {
  const [zoom, setZoom] = useState<string>();
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    if (img.current) img.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  if (failed) return <p role="status">{t("无法预览图片，可以导出文件。")}</p>;
  return (
    <>
      <Button
        variant="ghost"
        className="block h-auto max-w-full overflow-hidden p-0"
        aria-label={t("查看附件：{{name}}", { name: title })}
        onClick={() => setZoom(img.current?.src)}
      >
        <img
          ref={img}
          alt={title}
          decoding="async"
          className="max-h-80 max-w-full object-contain"
          onError={() => {
            previewFailed();
            setFailed(true);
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
}: {
  session: string;
  message: string;
  media: string;
  title: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState<Blob | null>();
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
  return (
    <div
      ref={host}
      className="my-2 min-w-0 max-w-full text-sm text-muted-foreground"
    >
      {value === undefined ? (
        <div className="aspect-video max-h-80 rounded-md bg-muted/40" />
      ) : value === null ? (
        <p role="status">
          {media.startsWith("artifact-")
            ? t("无法预览，请从产出查看或导出原文件。")
            : t("图片暂时无法加载，请稍后重试。")}
        </p>
      ) : value.type === "image/png" ? (
        <Picture blob={value} title={title} />
      ) : (
        <Slides blob={value} title={title} />
      )}
    </div>
  );
}

export function ChatMedia({
  message,
  artifacts,
}: {
  message: Message;
  artifacts: WorkbenchArtifact[];
}) {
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
      (/^image\/(png|jpeg|gif|webp)$/.test(item.mediaType ?? "") ||
        /\.pptx$/i.test(item.filename ?? ""))
    ) {
      items.push({ media: `artifact-${item.id}`, title: item.title });
    }
  }
  return items.map((item) => (
    <MediaItem
      key={`${session}:${message.id}:${item.media}`}
      session={session}
      message={message.id}
      {...item}
    />
  ));
}
