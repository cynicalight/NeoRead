import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { AccountEffortSource } from "./types";

/** Follow the pinned SDK's Messages encoder: forceAdaptiveThinking selects named
 * effort; other reasoning models use token budgets. Never infer either from ID. */
export const claudeEfforts: AccountEffortSource = async ({ models }) =>
  models.map((model) => {
    if (!model.reasoning) return { id: model.id, supportedEfforts: [] };
    if (model.api !== "anthropic-messages") return { id: model.id };
    const adaptive =
      model.compat &&
      "forceAdaptiveThinking" in model.compat &&
      model.compat.forceAdaptiveThinking;
    if (!adaptive) return { id: model.id, thinkingMode: "budget" as const };
    const supportedEfforts = [
      ...new Set(
        getSupportedThinkingLevels(model)
          .filter((level) => level !== "off")
          .map(
            (level) =>
              model.thinkingLevelMap?.[level] ??
              (level === "minimal" ? "low" : level),
          ),
      ),
    ];
    return {
      id: model.id,
      thinkingMode: "adaptive" as const,
      supportedEfforts,
    };
  });
