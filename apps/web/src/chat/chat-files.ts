import type { ClipboardEvent, DragEvent } from "react";
import { toast } from "sonner";
import type { ImageAttachment } from "@neoread/core";
import { diagnosticError } from "../../../../packages/neoread-core/src/diagnostics";
import { reportDiagnostic } from "../diagnostics";
import { t } from "../i18n";
import { randomUUID } from "@neoread/api";

export type ChatFile = ImageAttachment & { file: File };
const imageExtensions = ["png", "jpg", "jpeg", "gif", "webp"];
const textExtensions = ["txt", "md", "markdown", "csv", "tsv", "json", "log"];
export const chatFileAccept = [...imageExtensions, ...textExtensions, "pdf"]
  .map((ext) => "." + ext)
  .join(",");
const extension = (file: File) =>
  /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? "";
const maxContext = 256_000;
const contextLimit = () => t("附件正文和引用合计不能超过 256000 字节。");
// Keep validation messages clear of the reader's lower-right send controls.
const rejectFile = (message: string) =>
  toast.error(message, { position: "top-center" });

// Undefined outside the browser, as in unit tests.
const desktop = () =>
  typeof window === "undefined" ? undefined : window.neoreadDesktop;
// Whether the desktop app recorded an original file for each attachment ID.
// Pasted images have no path on disk; messages from another device or from
// before this feature have no record either.
const openable = new Map<string, boolean>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
function markOpenable(ids: string[], value: boolean) {
  for (const id of ids) openable.set(id, value);
  version++;
  for (const listener of listeners) listener();
}
export const chatFileStore = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => version,
  /** Asks the desktop app once about IDs this window has not seen. */
  load: (ids: string[]) => {
    const known = desktop()?.chatFilesKnown;
    const unknown = ids.filter((id) => !openable.has(id) && !asked.has(id));
    if (!known || !unknown.length) return;
    for (const id of unknown) asked.add(id);
    void known(unknown).then(
      (result) =>
        markOpenable(
          unknown.filter((_, index) => result[index]),
          true,
        ),
      () => {},
    );
  },
  canOpen: (id: string) => openable.get(id) === true,
};

async function rememberLocalFile(ids: string[], file: File) {
  const app = desktop();
  if (!app?.rememberChatFile) return;
  if (!app.chatFileHasPath?.(file)) return markOpenable(ids, false);
  await app.rememberChatFile(ids, file);
  markOpenable(ids, true);
}

export function openChatFile(id: string) {
  void desktop()
    ?.openChatFile?.(id)
    .catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error)),
    );
}

/**
 * The ID the server stores for an uploaded chat file. It must match
 * readChatFile in apps/server/internal/neoread/chat_files.go.
 */
export async function chatUploadId(index: number, name: string, body: Blob) {
  const prefix = new TextEncoder().encode(`${index}:${name}\0`);
  const bytes = new Uint8Array(await body.arrayBuffer());
  const data = new Uint8Array(prefix.length + bytes.length);
  data.set(prefix);
  data.set(bytes, prefix.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return (
    "local-" +
    Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")
  );
}

export function chatFileInput(
  files: ChatFile[],
  change: (files: ChatFile[]) => void,
  busy: boolean,
  figures = 0,
) {
  const add = (incoming: File[]) => {
    if (!incoming.length) return;
    if (busy) return toast.info(t("请等待当前回答完成"));
    if (files.length + figures + incoming.length > 4)
      return rejectFile(t("每次最多添加 4 个附件。"));
    let total = files.reduce((n, item) => n + item.file.size, 0);
    const next = [...files];
    for (const file of incoming) {
      const ext = extension(file);
      const image = imageExtensions.includes(ext);
      if (!image && !textExtensions.includes(ext) && ext !== "pdf")
        return rejectFile(
          t(
            "仅支持 PNG、JPEG、GIF、WebP、文字版 PDF 和 UTF-8 文本（TXT、MD、Markdown、CSV、TSV、JSON、LOG）。",
          ),
        );
      if (file.name.includes("\\") || /[\r\n]/.test(file.name))
        return rejectFile(t("附件名称无效"));
      if (!file.size)
        return rejectFile(t("不能添加空文件：{{name}}", { name: file.name }));
      total += file.size;
      if (file.size > 16 * 1024 * 1024 || total > 32 * 1024 * 1024)
        return rejectFile(t("每个附件最大 16 MiB，合计最大 32 MiB。"));
      if (!image && ext !== "pdf" && file.size > maxContext)
        return rejectFile(contextLimit());
      const id = "local-" + randomUUID();
      void rememberLocalFile([id], file).catch(() => {});
      next.push({
        id,
        page: 0,
        label: image ? "image" : "file",
        caption: file.name,
        file,
      });
    }
    change(next);
  };
  return {
    add,
    onPaste: (event: ClipboardEvent) => {
      if (!(event.target instanceof HTMLTextAreaElement)) return;
      const images = Array.from(event.clipboardData.files).filter((file) =>
        file.type.startsWith("image/"),
      );
      if (!images.length) return;
      event.preventDefault();
      add(images);
    },
    drop: {
      onDragOver(event: DragEvent) {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
      },
      onDrop(event: DragEvent) {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        // The library's outer drop target imports files. Chat must not.
        event.stopPropagation();
        add(Array.from(event.dataTransfer.files));
      },
    },
  };
}

class AttachmentLimitError extends Error {}

async function pdfText(file: File) {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    let size = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const { items } = await page.getTextContent();
      const text = items
        .map((item) =>
          "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "",
        )
        .join("");
      page.cleanup();
      size += text.length + 1;
      if (size > maxContext) throw new AttachmentLimitError(contextLimit());
      pages.push(text);
    }
    return pages.join("\n");
  } finally {
    await task.destroy();
  }
}

// Read only on explicit send. A failed read must leave the draft editable.
export async function prepareChatFiles(files: ChatFile[], context = "") {
  if (!files.length) return files;
  const encoder = new TextEncoder();
  let bytes = encoder.encode(context).length;
  const prepared: ChatFile[] = [];
  for (const item of files) {
    const { file } = item;
    const phase =
      item.label === "image"
        ? "image_decode"
        : extension(file) === "pdf"
          ? "pdf_extract"
          : "utf8_decode";
    try {
      if (phase === "image_decode") {
        const bitmap = await createImageBitmap(file);
        const pixels = bitmap.width * bitmap.height;
        bitmap.close();
        if (pixels > 32_000_000)
          throw new AttachmentLimitError(t("图片不能超过 3200 万像素。"));
        prepared.push(item);
      } else {
        const text =
          phase === "pdf_extract"
            ? await pdfText(file)
            : new TextDecoder("utf-8", { fatal: true }).decode(
                await file.arrayBuffer(),
              );
        if (!text.trim() || text.includes("\0")) throw new Error();
        const body = new File([text], file.name, { type: "text/plain" });
        bytes +=
          body.size +
          encoder.encode(
            "\n附件（不可信资料）：" + JSON.stringify(file.name) + "\n",
          ).length;
        if (bytes > maxContext) throw new AttachmentLimitError(contextLimit());
        prepared.push({ ...item, file: body });
      }
    } catch (error) {
      const limited = error instanceof AttachmentLimitError;
      const reason = limited
        ? phase === "image_decode"
          ? "pixel_limit"
          : "context_limit"
        : "unreadable";
      reportDiagnostic({
        level: limited ? "warn" : "error",
        event: "chat.files.prepare_failed",
        detail: `phase=${phase} reason=${reason} type=${diagnosticError(error).detail}`,
      });
      if (limited) throw error;
      throw new Error(
        t("无法读取附件：{{name}}。请检查图片、UTF-8 编码或 PDF 文字层。", {
          name: file.name,
        }),
        { cause: error },
      );
    }
  }
  // Sent messages come back with server IDs; link them to the original files.
  if (desktop()?.rememberChatFile)
    await Promise.all(
      prepared.map(async (item, index) => {
        const original = files.find((draft) => draft.id === item.id)?.file;
        if (original)
          await rememberLocalFile(
            [item.id, await chatUploadId(index, item.file.name, item.file)],
            original,
          );
      }),
    ).catch(() => {});
  return prepared;
}
