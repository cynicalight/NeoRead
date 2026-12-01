import { api, RequestError } from "@neoread/api";
import type { LibraryChatScope, LibraryChatSession } from "@neoread/core";

const cleanupKey = "neoread.library-chat.abandoned-creations";
const requestId = () => crypto.randomUUID().replaceAll("-", "");

export function sameLibraryScope(a: LibraryChatScope, b: LibraryChatScope) {
  const sameSet = (left: string[] = [], right: string[] = []) => {
    const l = new Set(left);
    const r = new Set(right);
    return l.size === r.size && [...l].every((value) => r.has(value));
  };
  return (
    a.mode === b.mode &&
    (a.folder ?? "") === (b.folder ?? "") &&
    (a.smartCategoryId ?? "") === (b.smartCategoryId ?? "") &&
    sameSet(a.tags, b.tags) &&
    sameSet(a.documentIds, b.documentIds)
  );
}

export function localLibraryDraft(scope: LibraryChatScope): LibraryChatSession {
  return {
    id: "draft-" + requestId(),
    title: "新会话",
    provider: "",
    scope,
    createdAt: "",
    updatedAt: "",
  };
}

/** A conditional DELETE may run after a lost create response, including on the next launch. */
export class LibraryChatDrafts {
  private creating?: AbortController;
  private abandoned = new Map<string, { token: string; since: number }>();
  constructor() {
    try {
      this.abandoned = new Map(
        JSON.parse(localStorage.getItem(cleanupKey) || "[]"),
      );
    } catch {
      /* Storage is optional. */
    }
  }

  private saveAbandoned() {
    try {
      if (this.abandoned.size)
        localStorage.setItem(cleanupKey, JSON.stringify([...this.abandoned]));
      else localStorage.removeItem(cleanupKey);
    } catch {
      /* The current window can still reconcile in memory. */
    }
  }

  private async discard(id: string, token: string) {
    try {
      await api.deleteLibraryChatSession(id, token);
    } catch (error) {
      // A 404 can race a still-uncommitted POST. Only retry when a later
      // catalogue actually includes this id. A 409 belongs to someone else
      // or a session that has since acquired history and must be retained.
      if (!(error instanceof RequestError && error.status === 409)) return;
    }
    this.abandoned.delete(id);
    this.saveAbandoned();
  }

  async reconcile(sessions: LibraryChatSession[]) {
    const live = new Set(sessions.map((s) => s.id));
    const abandoned: Promise<void>[] = [];
    let pruned = false;
    for (const [id, { token, since }] of this.abandoned) {
      if (live.has(id)) abandoned.push(this.discard(id, token));
      // Keep missing requests long enough to cover a DELETE racing an
      // uncommitted POST. Only a successful, later listing can retire them.
      else if (Date.now() - since > 24 * 60 * 60 * 1000) {
        this.abandoned.delete(id);
        pruned = true;
      }
    }
    if (pruned) this.saveAbandoned();
    if (!abandoned.length) return false;
    await Promise.all(abandoned);
    return true;
  }

  cancel() {
    this.creating?.abort();
    this.creating = undefined;
  }

  async create(scope: LibraryChatScope, title?: string) {
    const controller = new AbortController();
    this.cancel();
    this.creating = controller;
    const id = requestId();
    const token = requestId();
    const timer = setTimeout(() => {
      controller.abort(
        new DOMException("创建会话超时，请重试", "TimeoutError"),
      );
    }, 15_000);
    let rejectAbort: () => void;
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", rejectAbort, { once: true });
    });
    try {
      const post = api
        .createLibraryChatSession(
          { id, creationToken: token, scope, title },
          controller.signal,
        )
        .then((created) => {
          if (controller.signal.aborted) void this.discard(created.id, token);
          return created;
        });
      return await Promise.race([post, aborted]);
    } catch (error) {
      if (!(
        error instanceof RequestError &&
        error.status &&
        error.status < 500
      )) {
        this.abandoned.set(id, { token, since: Date.now() });
        this.saveAbandoned();
        void this.discard(id, token);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", rejectAbort!);
      if (this.creating === controller) this.creating = undefined;
    }
  }
}
