import {
  ModelRuntime,
  readStoredCredential,
} from "@earendil-works/pi-coding-agent";
import {
  InMemoryModelsStore,
  type AuthInteraction,
  type Provider,
} from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { kimiCodingProvider } from "@earendil-works/pi-ai/providers/kimi-coding";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";

import { chatGPTEfforts } from "./effort-sources/chatgpt";
import { claudeEfforts } from "./effort-sources/claude";
import { kimiEfforts } from "./effort-sources/kimi";
import type { AccountEffortSource } from "./effort-sources/types";

/** Register the SDK provider, auth origin and catalog source together. A new
 * account source owns its service URL and response schema; connectionModels
 * only supplies the authenticated request and enriches non-effort metadata. */
const providers = {
  openai: {
    factory: openaiProvider,
    name: "ChatGPT",
    origin: "https://auth.openai.com",
    catalogUrl: "https://api.openai.com/v1/models",
    source: chatGPTEfforts,
  },
  anthropic: {
    factory: anthropicProvider,
    name: "Claude",
    origin: "https://platform.claude.com",
    catalogUrl: null,
    source: claudeEfforts,
  },
  "kimi-coding": {
    factory: kimiCodingProvider,
    name: "Kimi",
    origin: "https://auth.kimi.com",
    catalogUrl: "https://api.kimi.com/coding/v1/models",
    source: kimiEfforts,
  },
} satisfies Record<
  string,
  {
    factory: () => Provider;
    name: string;
    origin: string;
    catalogUrl: string | null;
    source: AccountEffortSource;
  }
>;
export interface PiConnection {
  provider: keyof typeof providers;
  authPath: string;
}
export function connectionProvider(connection: PiConnection): Provider {
  const factory = providers[connection.provider]?.factory;
  if (!factory) throw new Error("不支持的 Pi 连接");
  const provider: Provider = factory();
  if (!provider.auth.oauth) throw new Error("不支持的认证方式");
  return { ...provider, auth: { oauth: provider.auth.oauth } };
}

export function authOrigin(connection?: PiConnection) {
  return connection && providers[connection.provider]?.origin;
}

export async function connectionRuntime(
  connection: PiConnection,
  signal: AbortSignal,
) {
  if (!connection.authPath) throw new Error("缺少 Pi 凭据存储位置");
  const runtime = await ModelRuntime.create({
    authPath: connection.authPath,
    modelsPath: null,
    modelsStore: new InMemoryModelsStore(),
    refreshOnCreate: false,
    allowModelNetwork: false,
    signal,
  });
  const provider = connectionProvider(connection);
  runtime.registerNativeProvider(provider);
  return { runtime, provider };
}

export async function loginConnection(
  connection: PiConnection,
  deviceId: string,
  interaction: AuthInteraction & { signal: AbortSignal },
) {
  const { runtime, provider } = await connectionRuntime(
    connection,
    interaction.signal,
  );
  await runtime.login(provider.id, "oauth", interaction, {
    agentName: "NeoRead",
    getDeviceId: () => deviceId,
  });
  if (readStoredCredential(provider.id, connection.authPath)?.type !== "oauth")
    throw new Error("无法保存本地凭据");
}

export async function connectionModels(
  connection: PiConnection,
  signal: AbortSignal,
) {
  const { runtime, provider } = await connectionRuntime(connection, signal);
  const registration = providers[connection.provider];
  const models = runtime.getModels(provider.id);
  const known = new Map(models.map((model) => [model.id, model]));
  const rows = await registration.source({
    models,
    request: async () => {
      const url = registration.catalogUrl;
      if (!url) throw new Error("该来源使用离线模型目录");
      const auth = await runtime.getAuth(provider.id, { signal });
      const authorization =
        auth?.auth.headers?.Authorization ??
        auth?.auth.headers?.authorization ??
        (auth?.auth.apiKey ? `Bearer ${auth.auth.apiKey}` : undefined);
      if (!authorization) throw new Error(`请重新连接 ${registration.name}`);
      const response = await fetch(url, {
        headers: { Authorization: authorization, Accept: "application/json" },
        redirect: "error",
        signal,
      });
      if (!response.ok)
        throw new Error(
          `无法获取 ${registration.name} 套餐模型（HTTP ${response.status}）`,
        );
      return response.json();
    },
  });
  return [...new Map(rows.map((row) => [row.id, row])).values()].map((row) => {
    const model = known.get(row.id);
    return {
      ...row,
      name: row.name || model?.name || row.id,
      contextWindow: row.contextWindow ?? model?.contextWindow,
      maxOutputTokens: model?.maxTokens,
    };
  });
}
