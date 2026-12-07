import { record, type AccountEffortSource, type CatalogRow } from "./types";
/** The managed Kimi catalog can include other protocols. Only expose models
 * reachable through this connection's Chat Completions route. */
export const kimiEfforts: AccountEffortSource = async ({ request }) => {
  const catalog = await request();
  if (!record(catalog) || !Array.isArray(catalog.data))
    throw new Error("Kimi 套餐模型目录格式无效");
  const rows: CatalogRow[] = [];
  for (const m of catalog.data) {
    if (
      !record(m) ||
      typeof m.id !== "string" ||
      !m.id ||
      m.protocol === "anthropic" ||
      m.protocol === "response"
    )
      continue;
    const reasoning = record(m.reasoning) ? m.reasoning : undefined;
    const valid = record(reasoning?.effort)
      ? reasoning.effort.valid
      : undefined;
    const context = record(m.limit) ? m.limit.context : undefined;
    rows.push({
      id: m.id,
      name: typeof m.display_name === "string" ? m.display_name : undefined,
      contextWindow:
        typeof context === "number" &&
        Number.isSafeInteger(context) &&
        context > 0
          ? context
          : undefined,
      supportedEfforts:
        reasoning?.type === "none"
          ? []
          : Array.isArray(valid)
            ? valid.filter((v): v is string => typeof v === "string")
            : undefined,
    });
  }
  return rows;
};
