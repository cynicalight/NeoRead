import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useAgentWaitRequest } from "./agent-wait-request";
import type { Processing } from "@neoread/core";
import { providerLabel } from "./ProviderIdentity";
import { useReaderStore } from "./store";
import { t } from "./i18n";

const toastId = "agent-waiting";
/** A retry briefly leaves waiting before the provider rejects it again. */
const settleMs = 5000;

type Notice = { title: string; description: string };

export function agentWaitNotice(
  titles: string[],
  provider: string,
  reason: Processing["waitReason"],
): Notice {
  const subject =
    titles.length === 1
      ? t("《{{title}}》", { title: titles[0] })
      : t("《{{title}}》等 {{count}} 份文档", {
          title: titles[0],
          count: titles.length,
        });
  const name = providerLabel(provider);
  if (reason === "billing")
    return {
      title: t("{{name}} 额度不足", { name }),
      description: t(
        "{{subject}}的翻译已暂停，充值后在设置中重新测试即可继续",
        { subject },
      ),
    };
  if (reason === "authentication")
    return {
      title: t("{{name}} 登录已失效", { name }),
      description: t("{{subject}}的翻译已暂停，重新登录后自动继续", {
        subject,
      }),
    };
  if (reason === "permission")
    return {
      title: t("{{name}} 无权使用当前模型", { name }),
      description: t("{{subject}}的翻译已暂停，更换模型后自动继续", {
        subject,
      }),
    };
  return {
    title: t("主 Agent 不可用"),
    description: t("{{subject}}的翻译已暂停，选择并测试主 Agent 后自动继续", {
      subject,
    }),
  };
}

/**
 * One bottom-right notice for every document whose processing waits on a
 * usable agent: untested, or rejected for login, permission or quota.
 * Closing it stays quiet until another document starts waiting; it closes
 * itself once the waits have resumed for a few seconds.
 */
export function useAgentWaitNotice(
  jobs: Processing[],
  openSettings: () => void,
) {
  const documents = useReaderStore((s) => s.documents);
  const primary = useReaderStore((s) => s.aiConfig?.primary) ?? "";
  const announced = useRef(new Set<string>());
  const shown = useRef(false);
  const open = useRef(openSettings);
  open.current = openSettings;
  // Image conversions wait on their own stage while text may be finished.
  const waiting = jobs.filter(
    (job) =>
      job.status === "waiting" ||
      job.translating?.status === "waiting" ||
      job.converting?.status === "waiting",
  );
  const key = waiting.map((job) => job.documentId).join("\n");
  const reason = waiting.find((job) => job.waitReason)?.waitReason;
  useEffect(
    () =>
      useAgentWaitRequest.subscribe((state, previous) => {
        if (state.count === previous.count) return;
        toast.dismiss(toastId);
        shown.current = false;
        open.current();
      }),
    [],
  );
  useEffect(() => {
    const ids = key ? key.split("\n") : [];
    const fresh = ids.filter((id) => !announced.current.has(id));
    if (fresh.length || (ids.length && shown.current)) {
      fresh.forEach((id) => announced.current.add(id));
      const titles = ids.map(
        (id) => documents.find((d) => d.id === id)?.title || t("未命名文档"),
      );
      const notice = agentWaitNotice(titles, primary, reason);
      shown.current = true;
      toast.warning(notice.title, {
        id: toastId,
        description: notice.description,
        duration: Infinity,
        closeButton: true,
        action: {
          label: t("去设置"),
          onClick: () => {
            shown.current = false;
            open.current();
          },
        },
        onDismiss: () => {
          shown.current = false;
        },
      });
    }
    if ([...announced.current].every((id) => ids.includes(id))) return;
    // Settle departures later, so a retry that waits again neither flickers
    // nor reopens a notice the user closed.
    const timer = setTimeout(() => {
      for (const id of announced.current)
        if (!ids.includes(id)) announced.current.delete(id);
      if (!ids.length && shown.current) toast.dismiss(toastId);
      if (!ids.length) shown.current = false;
    }, settleMs);
    return () => clearTimeout(timer);
  }, [key, documents, primary, reason]);
  useEffect(
    () => () => {
      toast.dismiss(toastId);
    },
    [],
  );
}
