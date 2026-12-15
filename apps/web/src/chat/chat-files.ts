import type { ClipboardEvent, DragEvent } from "react";
import { toast } from "sonner";
import type { ImageAttachment } from "@neoread/core";
import { diagnosticError } from "../../../../packages/neoread-core/src/diagnostics";
import { reportDiagnostic } from "../diagnostics";
import { t } from "../i18n";
import { randomUUID } from "@neoread/core";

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
      next.push({
        id: "local-" + randomUUID(),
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
  return prepared;
}
