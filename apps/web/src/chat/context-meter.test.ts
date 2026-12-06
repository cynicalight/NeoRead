import { describe, expect, it } from "vitest";
import type { Message } from "@neoread/core";
import { contextWindowSummary, formatCompactTokens } from "./context-meter";

describe("context-meter", () => {
  it("returns undefined when no assistant usage exists", () => {
    const messages: Message[] = [
      {
        id: "m1",
        documentId: "d1",
        role: "user",
        content: "hi",
        createdAt: "2026-12-01T00:00:00Z",
      },
    ];
    expect(contextWindowSummary(messages)).toBeUndefined();
  });

  it("uses one model request and its effective window even after several tool calls", () => {
    const messages: Message[] = [
      {
        id: "m1",
        documentId: "d1",
        role: "assistant",
        content: "older",
        createdAt: "2026-12-01T00:00:00Z",
        usage: { inputTokens: 10_000, outputTokens: 500, totalTokens: 10_500 },
      },
      {
        id: "m2",
        documentId: "d1",
        role: "assistant",
        content: "newer",
        createdAt: "2026-12-01T00:01:00Z",
        usage: { lastInputTokens: 85_000, contextWindow: 100_000, calls: 4, inputTokens: 300_000, outputTokens: 800, totalTokens: 300_800 },
      },
    ];
    expect(contextWindowSummary(messages.slice(0, 1))).toBeUndefined();
    const meter = contextWindowSummary(messages)!;
    expect(meter.usedTokens).toBe(85_000);
    expect(meter.limitTokens).toBe(100_000);
    expect(meter.percent).toBe(85);
    expect(meter.high).toBe(true);
    expect(formatCompactTokens(85_000)).toBe("85k");
  });
});
