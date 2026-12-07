import type { AIConfig, AgentModel, APIModelSettings } from "@neoread/core";
const modelEffortNames: Record<string, string> = {
  off: "关闭",
  none: "关闭",
  ultra: "Ultra",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

export const effortLabel = (id: string) =>
  Object.hasOwn(modelEffortNames, id) ? modelEffortNames[id]! : id;

// Disabled API choices resolve to the automatic model and its saved effort.
export function effectiveModel(
  config: AIConfig | null | undefined,
  provider: string,
  model = "",
) {
  return provider === "api" && config?.apiDisabledModels?.includes(model)
    ? ""
    : model;
}

export function modelEffortSelection(
  model: AgentModel | null | undefined,
  saved?: string,
) {
  const info = model?.effortInfo;
  const levels = info?.available ?? [];
  const defaultLevel =
    info?.default ?? levels[Math.floor((levels.length - 1) / 2)] ?? "";
  const active = saved && levels.includes(saved) ? saved : defaultLevel;
  return { levels, defaultLevel, active, fixed: !levels.length };
}

// Keep custom API settings inside their existing profile. Account-only manual
// rows belong to the active login. Both editors use this check on the latest
// server configuration so a dialog opened before a switch cannot change it.
export function updateModelSettings(
  config: AIConfig,
  provider: string,
  connectionId: string,
  modelId: string,
  settings: APIModelSettings,
): AIConfig {
  if (provider === "api") {
    if (config.activeAPIProfile !== connectionId)
      throw new Error("API 连接已改变，请重新打开模型设置");
    const apiProfiles = config.apiProfiles?.map((profile) => {
      if (profile.id !== connectionId) return profile;
      const modelSettings = { ...profile.modelSettings };
      if (
        settings.contextWindow ||
        settings.maxOutput ||
        settings.thinkingLevelMap ||
        settings.manualEfforts?.length
      )
        modelSettings[modelId] = settings;
      else delete modelSettings[modelId];
      return { ...profile, modelSettings };
    });
    return { ...config, apiProfiles };
  }
  const account = config.accountEfforts?.[provider];
  if (account?.connectionId !== connectionId)
    throw new Error("账号连接已改变，请重新打开设置");
  const models = { ...account.models };
  if (settings.manualEfforts?.length) models[modelId] = settings.manualEfforts;
  else delete models[modelId];
  return {
    ...config,
    accountEfforts: {
      ...config.accountEfforts,
      [provider]: { ...account, models },
    },
  };
}
