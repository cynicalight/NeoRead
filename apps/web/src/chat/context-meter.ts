import type { Message } from "@neoread/core";

const DEFAULT_CONTEXT_TOKENS = 128_000;

const compactNum = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatCompactTokens(tokens: number) {
  return compactNum.format(Math.max(0, tokens)).toLowerCase();
}

export interface ContextWindowMeter {
  usedTokens: number;
  limitTokens: number;
  percent: number;
  high: boolean;
}

/**
 * Derive current session context-window utilization from the latest assistant
 * turn that reported input token usage.
 */
export function contextWindowSummary(
  messages: readonly Message[],
  configuredLimit?: number,
): ContextWindowMeter | undefined {
  const limitTokens =
    configuredLimit && configuredLimit > 0
      ? configuredLimit
      : DEFAULT_CONTEXT_TOKENS;
  for (let i = messages.length - 1; i >= 0; i--) {
    const usage = messages[i]?.usage;
    if (usage && usage.inputTokens > 0) {
      const percent = Math.min(
        100,
        Math.max(1, Math.round((usage.inputTokens / limitTokens) * 100)),
      );
      return {
        usedTokens: usage.inputTokens,
        limitTokens,
        percent,
        high: percent >= 80,
      };
    }
  }
  return undefined;
}
