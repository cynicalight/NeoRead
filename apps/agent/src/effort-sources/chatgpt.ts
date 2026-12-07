import { record, type AccountEffortSource, type CatalogRow } from "./types";
const wireEfforts = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
/** The account determines visibility and effort. Picker-only orchestration
 * modes (such as Ultra) need an actual transport implementation to be offered. */
export const chatGPTEfforts: AccountEffortSource = async ({ request }) => {
  const catalog = await request();
  if (!record(catalog) || !Array.isArray(catalog.models))
    throw new Error("ChatGPT 套餐模型目录格式无效");
  const rows: CatalogRow[] = [];
  for (const m of catalog.models) {
    if (
      !record(m) ||
      m.visibility !== "list" ||
      typeof m.slug !== "string" ||
      !m.slug
    )
      continue;
    const native = record(m.effort) ? m.effort.supported_levels : undefined;
    const picker = m.supported_reasoning_levels;
    const supportedEfforts = Array.isArray(native)
      ? native.filter((v): v is string => typeof v === "string")
      : Array.isArray(picker)
        ? picker.flatMap((v) =>
            record(v) &&
            typeof v.effort === "string" &&
            wireEfforts.has(v.effort)
              ? [v.effort]
              : [],
          )
        : undefined;
    rows.push({
      id: m.slug,
      name: typeof m.display_name === "string" ? m.display_name : undefined,
      supportedEfforts,
    });
  }
  return rows;
};
