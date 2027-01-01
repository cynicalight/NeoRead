import { t } from "./i18n";
import { api } from "@neoread/api";
import { toast } from "sonner";
import { registerTabCloseGuard } from "./document-tab-guards";
import { reportDiagnostic } from "./diagnostics";
import { diagnosticError } from "../../../packages/neoread-core/src/diagnostics";

type NoteStatus =
  "loading" | "load-error" | "dirty" | "saving" | "saved" | "conflict";
type NoteSnapshot = {
  body: string;
  status: NoteStatus;
  error: string;
  canCreate?: boolean;
  remote?: { body: string; updatedAt?: string };
};
// One renderer session / library. Conflicting drafts stay here even without a mounted editor.
let saveWarning = false;
export function takePaperNoteSaveWarning() {
  const warning = saveWarning;
  saveWarning = false;
  return warning;
}
const autosaveInterval = 5000;
const notes = new Map<string, PaperNoteState>();
const message = (error: unknown) =>
  error instanceof Error ? error.message : t("笔记保存失败");

class PaperNoteState {
  private snapshot: NoteSnapshot = { body: "", status: "loading", error: "" };
  private listeners = new Set<() => void>();
  private saved: string | undefined;
  private updatedAt?: string;
  private onlyDefault = false;
  private removeConflictGuard?: () => void;
  private pending = false;
  private uncertain = false;
  private timer?: ReturnType<typeof setTimeout>;
  private loading?: Promise<void>;
  private saving?: Promise<string>;
  private merging?: Promise<void>;
  private needsRefresh = false;
  private discarded = false;
  constructor(readonly id: string) {}
  getSnapshot = () => this.snapshot;
  private update(patch: Partial<NoteSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      // Strict Mode's immediate remount keeps the same entry and request.
      queueMicrotask(() => {
        if (this.listeners.size) return;
        if (this.pending) void this.flush().catch(() => {});
        else this.release();
      });
    };
  };
  private release() {
    if (
      !this.listeners.size &&
      !this.pending &&
      !this.loading &&
      !this.saving &&
      !this.merging &&
      !this.needsRefresh &&
      notes.get(this.id) === this
    )
      notes.delete(this.id);
  }
  load = (): Promise<void> => {
    if (this.discarded) return Promise.resolve();
    if (this.merging) return this.merging.then(() => this.load());
    if (this.needsRefresh) return this.refresh();
    if (this.saved !== undefined) return Promise.resolve();
    if (this.loading) return this.loading;
    this.update({ status: "loading", error: "" });
    this.loading = api
      .documentNote(this.id)
      .then((note) => {
        if (this.discarded) return;
        this.saved = note.body;
        this.updatedAt = note.updatedAt;
        this.update({
          body: note.body,
          status: "saved",
          canCreate: note.body === "" && note.updatedAt === undefined,
        });
      })
      .catch((error) => {
        if (this.discarded) return;
        this.update({ status: "load-error", error: message(error) });
        throw error;
      })
      .finally(() => {
        this.loading = undefined;
        this.release();
      });
    return this.loading;
  };
  async refreshSaved() {
    if (this.loading) await this.loading;
    if (this.discarded || this.hasPending() || !this.listeners.size) return;
    const snapshot = this.snapshot;
    const remote = await api.documentNote(this.id);
    // An edit or merge started while we were reading. Never replace its draft.
    if (this.discarded || this.snapshot !== snapshot || this.hasPending()) return;
    if (remote.body === this.saved && remote.updatedAt === this.updatedAt) return;
    this.updatedAt = remote.updatedAt;
    this.saved = remote.body;
    this.update({ body: remote.body, status: "saved", error: "", canCreate: false });
  }
  edit = (body: string) => {
    if (this.discarded || this.saved === undefined) return;
    this.onlyDefault = false;
    if (this.snapshot.status === "conflict") {
      this.update({ body });
      return;
    }
    // An in-flight PUT may replace the saved text; a concurrent revert must
    // still be written after that request finishes.
    this.pending = body !== this.saved || this.uncertain;
    this.update({
      body,
      canCreate: false,
      status: this.saving ? "saving" : this.pending ? "dirty" : "saved",
      error: "",
    });
    if (this.pending) this.scheduleSave();
    else this.clearTimer();
  };
  flush = (): Promise<string> => {
    if (this.discarded) return Promise.resolve(this.snapshot.body);
    this.clearTimer();
    if (this.snapshot.status === "conflict")
      return Promise.reject(new Error(t("请先处理论文笔记冲突。")));
    if (this.merging) return this.merging.then(() => this.flush());
    if (this.needsRefresh) return this.refresh().then(() => this.flush());
    if (this.saving) return this.saving;
    if (this.saved === undefined)
      return this.load().then(() => this.snapshot.body);
    if (!this.pending) return Promise.resolve(this.snapshot.body);
    this.saving = this.write().finally(() => {
      this.saving = undefined;
      this.scheduleSave();
      this.release();
    });
    return this.saving;
  };
  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  private scheduleSave() {
    // A fixed deadline from the first edit: continuous typing must not postpone it.
    if (
      this.discarded ||
      this.snapshot.status === "conflict" ||
      this.timer !== undefined ||
      this.saving ||
      this.merging ||
      !this.hasPending()
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush()
        .catch(() => {})
        .finally(() => this.scheduleSave());
    }, autosaveInterval);
  }
  private refresh = (): Promise<void> => {
    if (this.loading) return this.loading;
    this.clearTimer();
    this.update({ status: "loading", error: "" });
    this.loading = api
      .documentNote(this.id)
      .then((remote) => {
        if (this.discarded) return;
        // Count Unicode characters, matching the server's note selection rule.
        const body =
          [...this.snapshot.body].length > [...remote.body].length
            ? this.snapshot.body
            : remote.body;
        this.saved = remote.body;
        this.updatedAt = remote.updatedAt;
        this.needsRefresh = false;
        this.uncertain = false;
        this.pending = body !== remote.body;
        this.update({
          body,
          canCreate:
            this.snapshot.canCreate === true &&
            remote.body === "" &&
            remote.updatedAt === undefined,
          status: this.pending ? "dirty" : "saved",
          error: "",
        });
        this.scheduleSave();
      })
      .catch((error) => {
        if (this.discarded) return;
        // A failed refresh must block stale writes until a successful retry.
        this.update({ status: "load-error", error: message(error) });
        throw error;
      })
      .finally(() => {
        this.loading = undefined;
        this.release();
      });
    return this.loading;
  };
  merge = (from: string[]): Promise<void> =>
    this.synchronize(() => api.mergeDocuments(this.id, from));
  synchronize = (change: () => Promise<unknown>): Promise<void> => {
    if (this.snapshot.status === "conflict")
      return Promise.reject(new Error(t("请先处理论文笔记冲突。")));
    if (this.merging) return this.merging;
    this.clearTimer();
    this.merging = Promise.resolve()
      .then(async () => {
        if (this.saving) await this.saving;
        if (this.pending) await this.write();
        // Even a lost merge response may mean the server already changed the note.
        this.needsRefresh = true;
        await change();
        if (this.discarded) return;
        await this.refresh().catch(() => {
          toast.error(t("笔记刷新失败，请在笔记页重试"));
        });
      })
      .finally(() => {
        this.merging = undefined;
        this.scheduleSave();
        this.release();
      });
    return this.merging;
  };
  // Only a pristine default creation can be discarded on conflict.
  // Any subsequent edit or successful PUT clears this exception.
  insertTemplate(insert: () => boolean, create: boolean) {
    if (
      this.discarded ||
      this.merging ||
      this.needsRefresh ||
      this.saving ||
      (this.snapshot.status !== "saved" && this.snapshot.status !== "dirty") ||
      (create && !this.snapshot.canCreate) ||
      !insert()
    )
      return false;
    this.onlyDefault = create;
    void this.flush().catch(() => {});
    return true;
  }
  // Never apply the merge/import length rule to a revision conflict.
  readConflict = async () => {
    if (this.discarded || this.snapshot.status !== "conflict") return;
    if (this.loading) return this.loading;
    this.update({ remote: undefined, error: "" });
    this.loading = api
      .documentNote(this.id)
      .then((remote) => {
        if (!this.discarded) this.update({ remote });
      })
      .catch(() => {
        if (this.discarded) return;
        this.update({ error: t("读取书库版本失败，草稿已保留。") });
        reportDiagnostic({
          level: "error",
          event: "paper_note.conflict_read_failed",
        });
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  };
  resolveConflict = async (choice: "remote" | "local") => {
    const { remote, status, body } = this.snapshot;
    if (this.discarded || status !== "conflict" || !remote) return;
    this.saved = remote.body;
    this.updatedAt = remote.updatedAt;
    this.pending = choice === "local" && body !== remote.body;
    if (!this.pending) {
      this.clearConflictGuard();
      this.update({
        status: "saved",
        body: remote.body,
        remote: undefined,
        error: "",
      });
      return;
    }
    // Keep the guard until the conditional replacement succeeds.
    this.update({ status: "dirty", remote: undefined, error: "" });
    await this.flush();
  };
  private clearConflictGuard() {
    this.removeConflictGuard?.();
    this.removeConflictGuard = undefined;
  }
  private async write() {
    try {
      while (this.pending) {
        const body = this.snapshot.body;
        this.update({ status: "saving", error: "" });
        this.uncertain = true;
        const result = await api.saveDocumentNote(
          this.id,
          body,
          this.updatedAt ?? "",
        );
        this.onlyDefault = false;
        if (this.discarded) return this.snapshot.body;
        this.uncertain = false;
        this.updatedAt = result.updatedAt;
        this.saved = body;
        this.pending = this.snapshot.body !== body;
      }
      this.clearConflictGuard();
      this.update({ status: "saved", error: "" });
      return this.snapshot.body;
    } catch (error) {
      if (this.discarded) return this.snapshot.body;
      this.clearTimer();
      this.pending = false;
      this.uncertain = false;
      this.needsRefresh = false;
      const conflict = (error as { status?: number })?.status === 409;
      if (conflict && this.onlyDefault) {
        this.saved = undefined;
        void this.load().catch(() => {});
        reportDiagnostic({
          level: "warn",
          event: "paper_note.template_conflict",
        });
        toast.error(t("论文笔记已更新，未插入模板。"));
        throw error;
      }
      if (conflict || this.removeConflictGuard) {
        this.pending = true;
        this.removeConflictGuard ??= registerTabCloseGuard(this.id, () => ({
          blocked: true,
          message: t("请先处理论文笔记冲突。"),
        }));
        this.update({ status: "conflict", remote: undefined, error: "" });
        conflictListeners.forEach((listener) => listener());
        void this.readConflict();
        reportDiagnostic({
          level: conflict ? "warn" : "error",
          event: conflict
            ? "paper_note.save_conflict"
            : "paper_note.resolve_failed",
        });
        toast.error(
          conflict
            ? t("论文笔记已更新，草稿已保留。")
            : t("保存失败，草稿已保留。"),
        );
        throw error;
      }
      this.update({ body: this.saved ?? "", status: "saved", error: "" });
      saveWarning = true;
      try {
        reportDiagnostic({
          level: "error",
          event: "paper_note.save_failed_discarded",
          detail: diagnosticError(error).detail,
        });
      } catch {
        /* Diagnostic transport cannot prevent discarding the failed write. */
      }
      toast.error(t("论文笔记保存失败，本次未保存的修改已丢弃"));
      throw error;
    } finally {
      this.onlyDefault = false;
    }
  }
  discard = () => {
    this.discarded = true;
    this.clearConflictGuard();
    this.clearTimer();
    this.pending = false;
    this.needsRefresh = false;
    this.update({ status: "saved", error: "" });
  };
  hasPending = () =>
    !this.discarded &&
    (this.pending || !!this.saving || !!this.merging || this.needsRefresh);
}

export function getPaperNote(id: string) {
  let note = notes.get(id);
  if (!note) {
    note = new PaperNoteState(id);
    notes.set(id, note);
  }
  return note;
}
/** Read the shared draft without triggering a write when opening export. */
export async function readPaperNote(id: string): Promise<string> {
  const note = notes.get(id);
  if (!note) return (await api.documentNote(id)).body;
  await note.load();
  return note.getSnapshot().body;
}
/** A fresh, saved snapshot for export, including edits made after opening it. */
export async function flushPaperNote(id: string): Promise<string> {
  const note = notes.get(id);
  return note ? note.flush() : (await api.documentNote(id)).body;
}
export async function refreshSavedPaperNotes() {
  await Promise.all(Array.from(notes.values(), (note) => note.refreshSaved()));
}
export async function flushPaperNotes() {
  // Another document may become dirty while the current batch is saving.
  while (hasPendingPaperNotes()) {
    const results = await Promise.allSettled(
      [...notes.values()]
        .filter((note) => note.hasPending())
        .map((note) => note.flush()),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }
}
// A desktop close must hear about a conflict even if another PUT never settles.
const conflictListeners = new Set<() => void>();
export function onPaperNoteConflict(listener: () => void) {
  conflictListeners.add(listener);
  return () => conflictListeners.delete(listener);
}
export const hasPaperNoteConflicts = () =>
  [...notes.values()].some((note) => note.getSnapshot().status === "conflict");
export const hasPendingPaperNotes = () =>
  [...notes.values()].some((note) => note.hasPending());

/** Persist participating drafts before merging, then reconcile the open editor. */
export async function mergePaperNotes(master: string, from: string[]) {
  const entry = getPaperNote(master);
  const release = entry.subscribe(() => {});
  try {
    await entry.load();
    await Promise.all([master, ...from].map((id) => notes.get(id)?.flush()));
    await entry.merge(from);
  } finally {
    release();
  }
}

/** Only call after permanent deletion succeeds; trash/restore keeps pending work. */
export function discardPaperNotes(ids: string[]) {
  for (const id of ids) {
    notes.get(id)?.discard();
    notes.delete(id);
  }
}

/** Imports identify duplicate PDFs on the server, so hold cached editors during import. */
export async function importWithPaperNotes<T>(
  run: () => Promise<T>,
): Promise<T> {
  const entries = [...notes.values()];
  const releases = entries.map((entry) => entry.subscribe(() => {}));
  try {
    await Promise.all(entries.map((entry) => entry.load()));
    await Promise.all(entries.map((entry) => entry.flush()));
    let result!: T;
    let change = async (): Promise<void> => {
      result = await run();
    };
    for (const entry of entries) {
      const next = change;
      change = () => entry.synchronize(next);
    }
    await change();
    return result;
  } finally {
    releases.forEach((release) => release());
  }
}
