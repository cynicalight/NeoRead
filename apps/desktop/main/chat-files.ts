import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute } from "node:path";

// The chat composer accepts only these types. Anything else, including
// executables and scripts, is never handed to the operating system.
export const chatOpenableTypes = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".pdf",
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".log",
]);
const attachmentId = /^local-[0-9a-f-]{1,80}$/;

export class ChatFileError extends Error {
  constructor(
    message: string,
    readonly code: "unknown" | "unsupported" | "missing" | "open_failed",
  ) {
    super(message);
  }
}

/**
 * Paths of files the user attached to a chat, by attachment ID. Paths only
 * enter through the preload, which reads them from File objects the user
 * picked or dropped, so the renderer cannot name arbitrary files to open.
 */
export function chatFileRegistry(
  file: string,
  openPath: (path: string) => Promise<string>,
  onError: (event: string, error: unknown) => void = () => {},
  limit = 1000,
) {
  let paths: Promise<Map<string, string>> | undefined;
  let saving = Promise.resolve();
  const load = () =>
    (paths ??= readFile(file, "utf8")
      .then((text) => {
        const entries = JSON.parse(text) as unknown;
        return new Map(
          Array.isArray(entries)
            ? entries.filter(
                (entry): entry is [string, string] =>
                  Array.isArray(entry) &&
                  typeof entry[0] === "string" &&
                  typeof entry[1] === "string",
              )
            : [],
        );
      })
      .catch((error: unknown) => {
        if (!(
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ))
          onError("chat.files.load_failed", error);
        return new Map<string, string>();
      }));
  return {
    async remember(input: unknown, path: unknown) {
      const ids: unknown[] = Array.isArray(input) ? input : [];
      if (
        !ids.length ||
        ids.length > 2 ||
        !ids.every((id) => typeof id === "string" && attachmentId.test(id)) ||
        typeof path !== "string" ||
        !isAbsolute(path) ||
        !chatOpenableTypes.has(extname(path).toLowerCase())
      )
        return;
      const map = await load();
      for (const id of ids.filter((id) => typeof id === "string")) {
        map.delete(id);
        map.set(id, path);
      }
      for (const id of map.keys()) {
        if (map.size <= limit) break;
        map.delete(id);
      }
      const text = JSON.stringify([...map]);
      saving = saving
        .then(async () => {
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file + ".tmp", text);
          await rename(file + ".tmp", file);
        })
        .catch((error: unknown) => onError("chat.files.save_failed", error));
      await saving;
    },
    /** Whether an original file was recorded for each ID; nothing is read. */
    async known(input: unknown) {
      const ids: unknown[] = Array.isArray(input) ? input.slice(0, 64) : [];
      const map = await load();
      return ids.map(
        (id) => typeof id === "string" && attachmentId.test(id) && map.has(id),
      );
    },
    async open(id: unknown) {
      const path =
        typeof id === "string" && attachmentId.test(id)
          ? (await load()).get(id)
          : undefined;
      if (!path)
        throw new ChatFileError(
          "这个附件没有记录本机文件位置，无法用系统软件打开。",
          "unknown",
        );
      await openLocalFile(path, openPath, chatOpenableTypes);
    },
  };
}

/**
 * Hands an absolute path to the operating system's default app, after the
 * same checks for every caller: an allowed type, and a file that still exists.
 */
export async function openLocalFile(
  path: string,
  openPath: (path: string) => Promise<string>,
  types: ReadonlySet<string>,
) {
  const name = basename(path);
  if (!isAbsolute(path) || !types.has(extname(path).toLowerCase()))
    throw new ChatFileError(
      `不支持用系统软件打开这类文件：${name}`,
      "unsupported",
    );
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile())
    throw new ChatFileError(
      `找不到附件文件，可能已被删除或移动：${name}`,
      "missing",
    );
  const error = await openPath(path);
  if (error)
    throw new ChatFileError(`无法打开附件：${name}（${error}）`, "open_failed");
}
