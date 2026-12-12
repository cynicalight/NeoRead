import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

/** Ordered wire values for one visible model. Omit the list if unknown; an empty list means fixed. */
export type CatalogRow = {
  id: string;
  name?: string;
  contextWindow?: number;
  supportedEfforts?: string[];
  thinkingMode?: "adaptive" | "budget";
};
export interface CatalogContext {
  models: ReturnType<ModelRuntime["getModels"]>;
  request: () => Promise<unknown>;
}
/** Read the registered endpoint or SDK catalog. Propagate authentication, network and format errors. */
export type AccountEffortSource = (
  context: CatalogContext,
) => Promise<CatalogRow[]>;
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
