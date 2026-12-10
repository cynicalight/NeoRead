import type { WebSearchConfig } from "@neoread/core";

/** Whether the configured search connection can be used for a chat turn. */
export function webSearchEnabled(provider: string, config?: WebSearchConfig) {
  if (!config) return false;
  if (!provider || !config.url) return false;
  // Keenable answers without a key; the optional key only lifts rate limits.
  if (config.provider === "keenable") return true;
  return config.provider === "deepseek" && config.hasKey;
}
