import type { Message } from "@neoread/core";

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

/** Last measured model request. Older turns may only have cumulative usage. */
export function contextWindowSummary(
  messages: readonly Message[],
): ContextWindowMeter | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "assistant") continue;
    const usage = messages[i].usage;
    const usedTokens = usage?.lastInputTokens;
    const limitTokens = usage?.contextWindow;
    if (!usedTokens || !limitTokens) return undefined;
    const percent = Math.min(100, Math.round((usedTokens / limitTokens) * 100));
    return { usedTokens, limitTokens, percent, high: percent >= 80 };
  }
  return undefined;
}
