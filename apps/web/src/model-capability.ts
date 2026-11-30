import { api } from "@neoread/api";
import type { AIConfig } from "@neoread/core";
import { toast } from "sonner";
import { useReaderStore } from "./store";

export async function checkSavedAntigravityModel(
  previous: AIConfig,
  saved: AIConfig,
) {
  const provider = "antigravity";
  const model = saved.models[provider] ?? "";
  if (
    saved.primary !== provider ||
    model === (previous.models[provider] ?? "") ||
    saved.capabilities[provider]
  )
    return;

  const selection = (checkedAt?: string) => {
    const current = useReaderStore.getState().aiConfig;
    if (
      current?.primary === provider &&
      (current.models[provider] ?? "") === model &&
      current.capabilities[provider]?.checkedAt === checkedAt
    )
      return current;
  };

  const probe = async (stage: "text" | "vision", checkedAt?: string) => {
    try {
      const capability = await api.testAI(provider, stage);
      const current = selection(checkedAt);
      if (!current) return;
      useReaderStore.getState().setAIConfig({
        ...current,
        capabilities: { ...current.capabilities, [provider]: capability },
      });
      if (capability.error) toast.error(capability.error);
      // Text chat can start while the image check is still running.
      if (stage === "text" && capability.pendingVision)
        void probe("vision", capability.checkedAt);
    } catch (error) {
      if (selection(checkedAt)) toast.error((error as Error).message);
    }
  };

  await probe("text");
}
