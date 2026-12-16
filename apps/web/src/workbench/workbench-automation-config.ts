import { t } from "../i18n";
import type {
  AIConfig,
  WorkbenchAutomationInput,
  WorkbenchAutomationRule,
} from "@neoread/core";

export type AutomationWorkspace = {
  id: string;
  name: string;
  isDefault: boolean;
};

export const ruleKinds = () =>
  ({
    once: t("仅一次"),
    daily: t("每天"),
    weekly: t("每周"),
    monthly: t("每月"),
    "paper-import": t("导入论文时"),
  }) satisfies Record<WorkbenchAutomationRule["kind"], string>;

export const weekdays = () => [
  t("周一"),
  t("周二"),
  t("周三"),
  t("周四"),
  t("周五"),
  t("周六"),
  t("周日"),
];

const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

function localDateTime(date: Date) {
  const two = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function ruleFor(
  kind: WorkbenchAutomationRule["kind"],
  timeZone: string,
): WorkbenchAutomationRule {
  switch (kind) {
    case "once":
      return {
        kind,
        timeZone,
        at: localDateTime(new Date(Date.now() + 3_600_000)),
      };
    case "daily":
      return { kind, timeZone, time: "09:00" };
    case "weekly":
      return { kind, timeZone, time: "09:00", weekdays: [1] };
    case "monthly":
      return { kind, timeZone, time: "09:00", dayOfMonth: 1 };
    case "paper-import":
      return { kind, timeZone };
  }
}

export function automationDefaults(
  config: AIConfig | undefined,
): WorkbenchAutomationInput {
  const provider = config?.primary ?? "";
  return {
    name: "",
    prompt: "",
    provider,
    model: config?.models[provider] ?? "",
    libraries: ["books", "papers"],
    documentIds: [],
    target: "reuse",
    rule: ruleFor("daily", localTimeZone),
  };
}
