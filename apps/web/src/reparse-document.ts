import { t } from "./i18n";
import { api } from "@neoread/api";
import type { Document, Processing } from "@neoread/core";
import { toast } from "sonner";
import { refreshLibrary } from "./store";
import { refreshDocumentCover } from "./book-cover";

const submitting = new Set<string>();
const accepted = new Map<
  string,
  {
    doc: Document;
    layoutRevision?: string;
    acceptedAt: number;
    waiting: boolean;
  }
>();

export function trackReparsePublication(doc: Document, job: Processing) {
  accepted.set(doc.id, {
    doc,
    layoutRevision: job.layoutRevision,
    acceptedAt: Date.parse(job.updatedAt),
    waiting: false,
  });
}
export async function reparseDocument(doc: Document) {
  if (submitting.has(doc.id)) return;
  submitting.add(doc.id);
  const message = toast.loading(
    t("正在提交《{{title}}》的重新解析…", { title: doc.title }),
  );
  try {
    const job = await api.reparseDocument(doc.id);
    trackReparsePublication(doc, job);
    toast.success(
      t("已开始重新解析《{{title}}》，进度见处理状态。", { title: doc.title }),
      {
        id: message,
      },
    );
  } catch (error) {
    toast.error((error as Error).message, { id: message });
  } finally {
    submitting.delete(doc.id);
  }
}

/** Submits every document, reporting one summary instead of a toast each. */
export async function reparseDocuments(docs: Document[]) {
  const [only] = docs;
  if (only && docs.length === 1) return reparseDocument(only);
  const todo = docs.filter((doc) => !submitting.has(doc.id));
  todo.forEach((doc) => submitting.add(doc.id));
  const message = toast.loading(
    t("正在提交 {{count}} 份文档的重新解析…", { count: todo.length }),
  );
  let failed = "";
  let failures = 0;
  await Promise.all(
    todo.map(async (doc) => {
      try {
        trackReparsePublication(doc, await api.reparseDocument(doc.id));
      } catch (error) {
        failures++;
        failed ||= error instanceof Error ? error.message : String(error);
      } finally {
        submitting.delete(doc.id);
      }
    }),
  );
  if (failures) {
    toast.error(
      t("{{count}} 份文档提交重新解析失败：{{detail}}", {
        count: failures,
        detail: failed,
      }),
      {
        id: message,
      },
    );
  } else {
    toast.success(
      t("已开始重新解析 {{count}} 份文档，进度见处理状态。", {
        count: todo.length,
      }),
      {
        id: message,
      },
    );
  }
}

/** Fed each processing poll; refreshes the cover after the new source is published. */
export function observeReparsedLayouts(jobs: Processing[]) {
  for (const [id, entry] of accepted) {
    const job = jobs.find((j) => j.documentId === id);
    if (!job || Date.parse(job.updatedAt) < entry.acceptedAt) continue;
    if (job.layoutRevision && job.layoutRevision !== entry.layoutRevision) {
      accepted.delete(id);
      void publishCover(entry.doc);
    } else if (job.status === "failed") {
      accepted.delete(id);
      toast.error(
        t("《{{title}}》重新解析失败：{{detail}}", {
          title: entry.doc.title,
          detail: job.detail,
        }),
      );
    } else if (job.status === "waiting" && !entry.waiting) {
      entry.waiting = true;
      toast.warning(
        t("《{{title}}》重新解析正在等待：{{detail}}", {
          title: entry.doc.title,
          detail: job.detail,
        }),
      );
    } else if (job.status !== "waiting") entry.waiting = false;
  }
}

async function publishCover(doc: Document) {
  await refreshLibrary().catch(() => {});
  try {
    await refreshDocumentCover(doc);
  } catch (error) {
    toast.error(
      t("《{{title}}》已重新解析，但封面刷新失败：{{message}}", {
        title: doc.title,
        message: (error as Error).message,
      }),
    );
  }
}
