import { api } from "@neoread/api";
import type { AgentModel } from "@neoread/core";
import { t } from "./i18n";

type Listener = (provider: string, models: AgentModel[]) => void;
const listeners = new Set<Listener>();
let kimiRevision = 0;

export function resetKimiCatalog() {
  kimiRevision++;
  listeners.forEach((listener) => listener("kimi", []));
}

// Share completed snapshots with mounted pickers without another HTTP request.
export function subscribeModelCatalog(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function loadModelCatalog(
  ...args: Parameters<typeof api.agentModels>
) {
  const [provider, signal, , , force] = args;
  if (provider === "kimi" && force) kimiRevision++;
  const revision = kimiRevision;
  const current = () =>
    !signal?.aborted && (provider !== "kimi" || revision === kimiRevision);
  try {
    const models = await api.agentModels(...args);
    if (current()) {
      if (provider === "kimi" && force) kimiRevision++;
      listeners.forEach((listener) => listener(provider, models));
    }
    return models;
  } catch (error) {
    if (current() && provider === "kimi") {
      resetKimiCatalog();
      if (error instanceof Error && "code" in error) {
        if (error.code === "authentication" || error.code === "permission")
          throw new Error(t("Kimi Code 授权失效，请重新登录"), {
            cause: error,
          });
        if (error.code === "protocol")
          throw new Error(t("Kimi Code 模型目录格式无效"), { cause: error });
      }
    }
    throw error;
  }
}
