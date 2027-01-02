import { t } from "./i18n";
import { useCallback, useState, useSyncExternalStore } from "react";
import type { Document } from "@neoread/core";
import { api, coverURL, publicationURL } from "@neoread/api";
import workerURL from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { diagnosticError } from "../../../packages/neoread-core/src/diagnostics";
import { reportDiagnostic } from "./diagnostics";
import { pdfCanvasDocument } from "./pdf-canvas-options";

/** Width of a rendered PDF cover: twice the grid card for sharp screens. */
const coverWidth = 420;

// Moving a document changes its library, but a new revision replaces the
// same stored image and invalidates failures in both views.
type Cover = {
  revision?: number;
  missing?: Partial<Record<Document["library"], true>>;
};
const covers = new Map<string, Cover>();
const listeners = new Map<string, Set<() => void>>();

function publish(key: string, cover: Cover) {
  covers.set(key, cover);
  listeners.get(key)?.forEach((notify) => notify());
}

function useCover(key: string) {
  const subscribe = useCallback(
    (notify: () => void) => {
      const views = listeners.get(key) ?? new Set<() => void>();
      if (!views.size) listeners.set(key, views);
      views.add(notify);
      return () => {
        views.delete(notify);
        if (!views.size) listeners.delete(key);
      };
    },
    [key],
  );
  return useSyncExternalStore(subscribe, () => covers.get(key));
}

const attempted = new Set<string>();
const rendering = new Map<string, Promise<void>>();
let running = 0;
const waiting: (() => void)[] = [];

/** Renders at most two PDFs at once so a large library stays responsive. */
async function limited<T>(task: () => Promise<T>) {
  if (running >= 2) await new Promise<void>((go) => waiting.push(go));
  running++;
  try {
    return await task();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Draws the first page of a PDF as a JPEG. */
export async function renderPDFCover(
  doc: Pick<Document, "id">,
  revision?: number,
) {
  // Loaded on demand so the library does not carry the PDF engine.
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc ||= workerURL;
  const task = pdfjs.getDocument(
    pdfCanvasDocument({
      url: publicationURL(
        doc.id,
        `original.pdf${revision ? `?v=${revision}` : ""}`,
      ),
      // Fetch only the ranges the first page needs.
      disableStream: true,
      disableAutoFetch: true,
    }),
  );
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({
      scale: Math.min(coverWidth / base.width, 3000 / base.height),
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({
      canvas,
      canvasContext: canvas.getContext("2d", { alpha: false })!,
      viewport,
      annotationMode: pdfjs.AnnotationMode.DISABLE,
      // JPEG has no alpha; transparent pages would turn black.
      background: "white",
    }).promise;
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error(t("封面渲染失败")))),
        "image/jpeg",
        0.85,
      ),
    );
  } finally {
    void task.destroy();
  }
}

// Keep only recent, detached PDF thumbnails. Retaining a mounted image would
// also retain its React owner tree. Grid and detail use the same JPEG URL.
const thumbnails = new Map<
  string,
  { image: HTMLImageElement; ready: boolean }
>();
const thumbnailLimit = 16;

function preloadPaperCover(doc: Document) {
  const key = doc.id;
  const cover = covers.get(key);
  if (doc.type !== "pdf" || cover?.missing?.[doc.library] || rendering.has(key))
    return;
  const cached = thumbnails.get(key);
  if (cached) {
    thumbnails.delete(key);
    thumbnails.set(key, cached);
    return;
  }
  if (thumbnails.size >= thumbnailLimit) {
    const oldest = thumbnails.keys().next();
    if (!oldest.done) thumbnails.delete(oldest.value);
  }
  const revision = cover?.revision;
  const image = new Image();
  const entry = { image, ready: false };
  thumbnails.set(key, entry);
  image.onload = () => {
    image.onload = image.onerror = null;
    entry.ready = true;
    void image.decode().catch(() => {});
  };
  image.onerror = () => {
    if (thumbnails.get(key) !== entry) return;
    thumbnails.delete(key);
    coverFailed(doc, revision, true);
  };
  image.src = coverURL(doc.id, revision);
}

function coverFailed(doc: Document, revision?: number, warm = false) {
  const key = doc.id;
  const cover = covers.get(key);
  if (cover?.revision !== revision || cover?.missing?.[doc.library]) return;
  const missing = () =>
    publish(key, {
      revision,
      missing: { ...cover?.missing, [doc.library]: true },
    });
  // Another view of the same PDF is already rendering its cover.
  if (rendering.has(key)) return;
  if (doc.type !== "pdf" || attempted.has(key)) return missing();
  // A PDF has no stored cover until its first page is rendered once.
  attempted.add(key);
  const task = limited(async () =>
    api.saveCover(doc.id, await renderPDFCover(doc)),
  )
    .then(() => {
      thumbnails.delete(key);
      publish(key, { revision: Date.now() });
    })
    .catch((error) => {
      // The upload is logged by the API client; rendering is not.
      reportDiagnostic({
        level: "warn",
        event: "cover.render_failed",
        ...diagnosticError(error),
      });
      missing();
    })
    .finally(() => {
      rendering.delete(key);
      if (warm) preloadPaperCover(doc);
    });
  rendering.set(key, task);
}

/** Reparse already rebuilds EPUB resources; PDF covers are drawn here. */
export async function refreshDocumentCover(doc: Document) {
  // An earlier lazy render must finish before it can overwrite the new cover.
  const key = doc.id;
  await rendering.get(key);
  const revision = Math.max(Date.now(), (covers.get(key)?.revision ?? 0) + 1);
  if (doc.type === "pdf") {
    const task = limited(async () =>
      api.saveCover(doc.id, await renderPDFCover(doc, revision)),
    ).finally(() => rendering.delete(key));
    rendering.set(key, task);
    try {
      await task;
    } catch (error) {
      reportDiagnostic({
        level: "warn",
        event: "cover.render_failed",
        ...diagnosticError(error),
      });
      throw error;
    }
  }
  thumbnails.delete(key);
  attempted.delete(key);
  publish(key, { revision });
}

/** The document's cover image; renders nothing when it has none. */
export function BookCoverImage({ doc }: { doc: Document }) {
  const key = doc.id;
  const cover = useCover(key);
  const revision = cover?.revision;
  const src = coverURL(doc.id, revision);
  const [loaded, setLoaded] = useState(() =>
    thumbnails.get(key)?.ready ? src : undefined,
  );
  if (cover?.missing?.[doc.library]) return null;
  // A failed prefetch may already be drawing page one when the sheet mounts.
  const generating = !revision && attempted.has(key) && rendering.has(key);
  return (
    <img
      key={src}
      className="book-cover-image"
      src={generating ? undefined : src}
      data-pdf={doc.type === "pdf" || undefined}
      alt=""
      draggable={false}
      data-loaded={loaded === src}
      onLoad={() => setLoaded(src)}
      onError={() => coverFailed(doc, revision)}
    />
  );
}

BookCoverImage.preload = preloadPaperCover;
