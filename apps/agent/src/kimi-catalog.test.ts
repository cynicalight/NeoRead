import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { connectionModels } from "./connections";
import { kimiCatalog } from "./kimi-catalog";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("missing OAuth never uses an ambient Kimi key or the bundled catalog", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kimi-catalog-"));
  try {
    const authPath = join(dir, "auth.json");
    vi.stubEnv("KIMI_API_KEY", "ambient");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const credentials of [
      {},
      { "kimi-coding": { type: "api_key", key: "wrong" } },
    ]) {
      await writeFile(authPath, JSON.stringify(credentials));
      await expect(
        connectionModels(
          { provider: "kimi-coding", authPath },
          new AbortController().signal,
        ),
      ).rejects.toThrow("重新连接");
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.each([
  {},
  { data: null },
  { data: [{ id: 12 }] },
  { data: [{ id: "valid", supports_image_in: "false" }] },
])(
  "rejects malformed catalog %# rather than treating it as empty",
  async (body) => {
    vi.stubGlobal("fetch", async () => Response.json(body));
    await expect(
      kimiCatalog("Bearer fixture", [], new AbortController().signal),
    ).rejects.toThrow("格式无效");
  },
);

test("only transport failures allow fallback; explicit cancellation propagates", async () => {
  const controller = new AbortController();
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("disconnected");
  });
  await expect(
    kimiCatalog("Bearer fixture", [], controller.signal),
  ).resolves.toMatchObject({ catalogFallback: true });
  controller.abort();
  await expect(
    kimiCatalog("Bearer fixture", [], controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
});
