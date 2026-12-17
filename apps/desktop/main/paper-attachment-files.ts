import {
  mkdir,
  open as openFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
} from "node:fs/promises";
import { extname, join } from "node:path";
import { ChatFileError, chatOpenableTypes, openLocalFile } from "./chat-files";

// Documents, data, images and media a paper usually carries. Executables,
// scripts, installers, shortcuts, macro-enabled Office files and web pages
// are not on the list, so they are never handed to the operating system.
const paperOpenableTypes: ReadonlySet<string> = new Set([
  ...chatOpenableTypes,
  ".bmp",
  ".tif",
  ".tiff",
  ".heic",
  ".doc",
  ".docx",
  ".odt",
  ".rtf",
  ".xls",
  ".xlsx",
  ".ods",
  ".ppt",
  ".pptx",
  ".odp",
  ".pages",
  ".numbers",
  ".key",
  ".epub",
  ".tex",
  ".bib",
  ".ris",
  ".mp3",
  ".wav",
  ".m4a",
  ".mp4",
  ".mov",
  ".webm",
  ".zip",
]);
const id = /^[A-Za-z0-9_-]{1,128}$/;
const maxAge = 30 * 24 * 60 * 60 * 1000;

/** A file name that is safe as one path segment on Windows and macOS. */
function cacheFileName(filename: string) {
  const ext = extname(filename).toLowerCase();
  let stem = filename
    .slice(0, filename.length - ext.length)
    // eslint-disable-next-line no-control-regex -- control characters are invalid in file names
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/, "")
    .slice(0, 120);
  if (!stem || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) stem = `_${stem}`;
  return stem + ext;
}

type Attachment = { id: string; kind: string; filename: string };

/**
 * Opens a paper's file attachment with the system's default app. The server
 * stores blobs under their hash without an extension, so the file is copied
 * once into a cache folder under its own name and opened from there. Later
 * opens reuse that copy, keeping changes made in the other app.
 */
export function paperAttachmentFiles(
  cacheDir: string,
  request: (path: string) => Promise<Response>,
  openPath: (path: string) => Promise<string>,
  now = () => Date.now(),
) {
  let pruned: Promise<void> | undefined;
  // Copies neither opened nor edited for a month are removed once per run.
  const prune = async () => {
    const papers = await readdir(cacheDir).catch(() => []);
    for (const paper of papers)
      for (const item of await readdir(join(cacheDir, paper)).catch(() => [])) {
        const dir = join(cacheDir, paper, item);
        const names = await readdir(dir).catch(() => undefined);
        if (!names) continue;
        const times = await Promise.all(
          [dir, ...names.map((name) => join(dir, name))].map((path) =>
            stat(path).then(
              (info) => info.mtimeMs,
              () => now(),
            ),
          ),
        );
        if (now() - Math.max(...times) > maxAge)
          await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
  };
  return {
    /** "unsupported" asks the caller to download the file instead. */
    async open(documentId: unknown, attachmentId: unknown) {
      if (
        typeof documentId !== "string" ||
        typeof attachmentId !== "string" ||
        !id.test(documentId) ||
        !id.test(attachmentId)
      )
        throw new ChatFileError("附件不存在", "unknown");
      await (pruned ??= prune());
      const base = `/api/documents/${documentId}/attachments`;
      const list = await request(base);
      if (!list.ok)
        throw new ChatFileError(await failure(list, "无法读取附件"), "unknown");
      const items: unknown = await list.json();
      const item = (Array.isArray(items) ? (items as unknown[]) : []).find(
        (a): a is Attachment =>
          typeof a === "object" &&
          a !== null &&
          "id" in a &&
          a.id === attachmentId &&
          "kind" in a &&
          a.kind === "file" &&
          "filename" in a &&
          typeof a.filename === "string",
      );
      if (!item) throw new ChatFileError("附件不存在", "unknown");
      const name = cacheFileName(item.filename);
      if (!paperOpenableTypes.has(extname(name))) return "unsupported";
      const dir = join(cacheDir, documentId, attachmentId);
      const path = join(dir, name);
      if (!(await stat(path).catch(() => undefined))?.isFile()) {
        const file = await request(`${base}/${attachmentId}/file`);
        if (file.status === 404)
          throw new ChatFileError(
            `找不到附件文件，可能已被删除或移动：${item.filename}`,
            "missing",
          );
        if (!file.ok || !file.body)
          throw new ChatFileError(
            `无法打开附件：${item.filename}（${await failure(file, String(file.status))}）`,
            "open_failed",
          );
        await mkdir(dir, { recursive: true });
        const part = path + ".part";
        try {
          const reader = file.body.getReader();
          const out = await openFile(part, "w");
          try {
            for (;;) {
              const chunk = await reader.read();
              if (chunk.done) break;
              await out.write(chunk.value);
            }
          } finally {
            await out.close();
          }
          await rename(part, path);
        } catch (error) {
          await rm(part, { force: true }).catch(() => {});
          throw new ChatFileError(
            `无法打开附件：${item.filename}（${error instanceof Error ? error.message : String(error)}）`,
            "open_failed",
          );
        }
      }
      await openLocalFile(path, openPath, paperOpenableTypes);
      const time = new Date(now());
      await utimes(dir, time, time).catch(() => {});
      return "opened";
    },
  };
}

async function failure(response: Response, fallback: string) {
  const data: unknown = await response.json().catch(() => undefined);
  return typeof data === "object" &&
    data !== null &&
    "error" in data &&
    typeof data.error === "string"
    ? data.error
    : fallback;
}
