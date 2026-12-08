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

export const ruleKinds = {
  once: "仅一次",
  daily: "每天",
  weekly: "每周",
  monthly: "每月",
  "paper-import": "导入论文时",
} satisfies Record<WorkbenchAutomationRule["kind"], string>;

export const weekdays = [
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六",
  "周日",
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
