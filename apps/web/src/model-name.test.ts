import { expect, it } from "vitest";
import { compactModelName } from "./model-name";

it("drops the vendor prefix from hyphenated model IDs", () => {
  expect(compactModelName("gpt-6.2-astra")).toBe("6.2 astra");
  expect(compactModelName("gpt-4o-mini")).toBe("4o mini");
  expect(compactModelName("claude-sonnet-4-5")).toBe("sonnet 4.5");
  expect(compactModelName("claude-opus-4-1-20250805")).toBe(
    "opus 4.1 20250805",
  );
  expect(compactModelName("gemini-2.5-pro")).toBe("2.5 pro");
  expect(compactModelName("deepseek-v4-pro")).toBe("v4 pro");
  expect(compactModelName("glm-4.6")).toBe("4.6");
  expect(compactModelName("qwen-max")).toBe("max");
  expect(compactModelName("kimi_k2")).toBe("k2");
});

it("drops the vendor prefix from display names", () => {
  expect(compactModelName("Claude Sonnet 5.5")).toBe("Sonnet 5.5");
  expect(compactModelName("GPT-6.2-Astra")).toBe("6.2 Astra");
  expect(compactModelName("Gemini 2.5 Pro")).toBe("2.5 Pro");
  expect(compactModelName("DeepSeek-V4.1-Flash")).toBe("V4.1 Flash");
  expect(compactModelName("Kimi K2")).toBe("K2");
  expect(compactModelName("OpenAI o3")).toBe("o3");
});

it("keeps names that have no separate vendor prefix", () => {
  for (const name of [
    "Sonnet",
    "Model A",
    "o3",
    "Qwen3-Max",
    "gpt5",
    "Claude",
    "gpt-",
    "my-claude-model",
    "Mistral-Large-2",
    "",
  ])
    expect(compactModelName(name)).toBe(name);
});
