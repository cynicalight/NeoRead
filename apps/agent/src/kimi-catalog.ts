import type { Api, Model } from "@earendil-works/pi-ai";
import { z } from "zod";

const row = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((id) => !/\s/.test(id) && id !== "__auto__"),
  display_name: z.string().trim().nullish(),
  context_length: z.int().nonnegative().nullish(),
  supports_reasoning: z.boolean().nullish(),
  supports_image_in: z.boolean().nullish(),
});
const catalog = z.object({ data: z.array(row) });

// A reasoning flag is not an effort list. Only use explicit wire values
// from Pi's compatibility table for an exact model match.
function describe(entry: z.infer<typeof row>, known?: Model<Api>) {
  const reasoning = entry.supports_reasoning ?? known?.reasoning ?? false;
  const supportedEfforts = reasoning
    ? Object.values(known?.thinkingLevelMap ?? {}).filter(
        (value): value is string => typeof value === "string",
      )
    : [];
  return {
    id: entry.id,
    name: entry.display_name || known?.name || entry.id,
    contextWindow: entry.context_length || known?.contextWindow,
    maxOutputTokens: known?.maxTokens,
    reasoning,
    imageInput: entry.supports_image_in ?? known?.input.includes("image"),
    supportedEfforts,
  };
}

export async function kimiCatalog(
  authorization: string,
  models: readonly Model<Api>[],
  signal: AbortSignal,
) {
  const fallback = () => ({
    catalogFallback: true,
    models: models.map((model) => describe(model, model)),
  });
  const timeout = AbortSignal.timeout(12_000);
  let body: unknown;
  try {
    const response = await fetch("https://api.kimi.com/coding/v1/models", {
      headers: { Authorization: authorization, Accept: "application/json" },
      // Distinguish a rejected redirect from a transport failure.
      redirect: "manual",
      signal: AbortSignal.any([signal, timeout]),
    });
    if (!response.ok) {
      void response.body?.cancel();
      if ([408, 429].includes(response.status) || response.status >= 500)
        return fallback();
      throw new Error("Kimi Code 模型请求被拒绝");
    }
    body = await response.json();
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted || error instanceof TypeError) return fallback();
    throw error;
  }
  signal.throwIfAborted();
  const parsed = catalog.safeParse(body);
  if (!parsed.success) throw new Error("Kimi Code 模型目录格式无效");
  const known = new Map(models.map((model) => [model.id, model]));
  const unique = new Map(parsed.data.data.map((entry) => [entry.id, entry]));
  return {
    models: Array.from(unique.values(), (entry) =>
      describe(entry, known.get(entry.id)),
    ),
  };
}
