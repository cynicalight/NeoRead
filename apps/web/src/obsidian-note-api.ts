import { paperAttachmentSource } from "@neoread/api";
import { buildNoteAssetUrl, sanitizeNoteAssetPath } from "./obsidian-note";

export interface ObsidianNoteLink {
  linked: boolean;
  vaultPath?: string;
  filePath?: string;
  relativePath?: string;
  workspaceId?: string;
}

/**
 * Reuses the live session token configured via `@neoread/api` (and falls back
 * to sessionStorage in isolated tests/environments where the helper is mocked).
 */
export function noteRequestAuthHeaders(): Record<string, string> {
  if (typeof paperAttachmentSource === "function") {
    try {
      const auth = paperAttachmentSource("_", "_").httpHeaders?.Authorization;
      if (auth) return { Authorization: auth };
    } catch {
      // Fall back to sessionStorage when mocked in tests.
    }
  }
  try {
    const token =
      typeof sessionStorage !== "undefined"
        ? sessionStorage.getItem("neoread-session")
        : null;
    if (token) return { Authorization: `Bearer ${token}` };
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return {};
}

/** Extracts a short display filename from an Obsidian note link. */
export function noteLinkFileName(link: ObsidianNoteLink): string {
  const source = link.relativePath || link.filePath || "";
  const segments = source.split(/[/\\]/).filter(Boolean);
  return segments.at(-1) || "Obsidian 笔记";
}

/**
 * Queries `GET /api/documents/{id}/note-link`.
 * Returns `null` on 404, network error, invalid payload, or `linked: false`.
 */
export async function fetchDocumentNoteLink(
  documentId: string,
  signal?: AbortSignal,
): Promise<ObsidianNoteLink | null> {
  if (!documentId || typeof fetch !== "function") return null;
  try {
    const response = await fetch(
      `/api/documents/${encodeURIComponent(documentId)}/note-link`,
      {
        headers: noteRequestAuthHeaders(),
        signal,
      },
    );
    if (!response.ok) return null;
    const data = (await response.json()) as Partial<ObsidianNoteLink> | null;
    if (!data || data.linked !== true) return null;
    return {
      linked: true,
      vaultPath:
        typeof data.vaultPath === "string" ? data.vaultPath : undefined,
      filePath: typeof data.filePath === "string" ? data.filePath : undefined,
      relativePath:
        typeof data.relativePath === "string" ? data.relativePath : undefined,
      workspaceId:
        typeof data.workspaceId === "string" ? data.workspaceId : undefined,
    };
  } catch {
    return null;
  }
}

type CachedAsset = {
  count: number;
  url: Promise<string>;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
};

const assets = new Map<string, CachedAsset>();
const RELEASE_DELAY = 10_000;

function cacheKey(documentId: string, cleanPath: string) {
  return `${documentId}\0${cleanPath}`;
}

/**
 * Fetches an Obsidian relative note asset through the authenticated
 * `/api/documents/{id}/note-assets?path=...` endpoint, caching blob object URLs
 * by refcount using the same lifecycle pattern as `acquireNoteImage`.
 */
export function acquireNoteAsset(documentId: string, relativePath: string) {
  const cleanPath = sanitizeNoteAssetPath(relativePath);
  const requestUrl = cleanPath
    ? buildNoteAssetUrl(documentId, cleanPath)
    : null;
  if (!cleanPath || !requestUrl) {
    return {
      url: Promise.reject(new Error("无效的笔记资源路径")),
      release() {},
    };
  }

  const key = cacheKey(documentId, cleanPath);
  let entry = assets.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: CachedAsset = {
      count: 0,
      controller,
      url: fetch(requestUrl, {
        headers: noteRequestAuthHeaders(),
        signal: controller.signal,
      }).then(async (response) => {
        if (!response.ok) {
          throw new Error(`读取笔记图片失败 (${response.status})`);
        }
        const blob = await response.blob();
        return URL.createObjectURL(blob);
      }),
    };
    created.url.catch(() => {
      if (assets.get(key) === created) assets.delete(key);
    });
    assets.set(key, created);
    entry = created;
  }

  const held = entry;
  clearTimeout(held.timer);
  held.count++;
  let released = false;

  return {
    url: held.url,
    release() {
      if (released) return;
      released = true;
      if (--held.count > 0) return;
      held.timer = setTimeout(() => {
        if (held.count > 0) return;
        if (assets.get(key) === held) assets.delete(key);
        held.controller.abort();
        held.url.then(URL.revokeObjectURL, () => {});
      }, RELEASE_DELAY);
    },
  };
}

/** Evicts cached note asset URLs (for manual refresh or test teardown). */
export function clearNoteAssetCache(documentId?: string) {
  for (const [key, entry] of assets.entries()) {
    if (documentId && !key.startsWith(`${documentId}\0`)) continue;
    clearTimeout(entry.timer);
    assets.delete(key);
    if (entry.count <= 0) {
      entry.controller.abort();
      entry.url.then(URL.revokeObjectURL, () => {});
    }
  }
}
