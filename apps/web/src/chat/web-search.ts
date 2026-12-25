import type { WebSearchConfig } from "@neoread/core";

/** Public search needs no credentials. Only a new, explicit opt-out disables it. */
export function webSearchEnabled(provider: string, config?: WebSearchConfig) {
  return !!provider && config?.provider !== "off";
}
