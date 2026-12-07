import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { connectionModels, type PiConnection } from "./connections";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "neoread-account-catalog-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});
async function fixture(
  provider: PiConnection["provider"],
): Promise<PiConnection> {
  const authPath = join(dir, "auth.json");
  await writeFile(
    authPath,
    JSON.stringify({
      [provider]: {
        type: "oauth",
        access: "fixture-token",
        refresh: "fixture-refresh",
        expires: Date.now() + 3600000,
      },
    }),
  );
  return { provider, authPath };
}

test("reads Kimi subscription models and effort stops from the authenticated catalog", async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      data: [
        {
          id: "account-only",
          display_name: "Kimi account model",
          limit: { context: 131072 },
          reasoning: {
            type: "both",
            effort: { valid: ["low", "high", "max"] },
          },
        },
        { id: "kimi-for-coding", reasoning: { type: "only" } },
        {
          id: "fixed",
          reasoning: { type: "none", effort: { valid: ["high"] } },
        },
        { id: "different-route", protocol: "response" },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  const rows = await connectionModels(await fixture("kimi-coding"), signal);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "https://api.kimi.com/coding/v1/models",
    {
      headers: {
        Authorization: "Bearer fixture-token",
        Accept: "application/json",
      },
      signal,
      redirect: "error",
    },
  );
  expect(rows.map((row) => row.id)).toEqual([
    "account-only",
    "kimi-for-coding",
    "fixed",
  ]);
  expect(rows[0]).toMatchObject({
    name: "Kimi account model",
    contextWindow: 131072,
    supportedEfforts: ["low", "high", "max"],
  });
  expect(rows[1]?.supportedEfforts).toBeUndefined();
  expect(rows[2]?.supportedEfforts).toEqual([]);
});
test("distinguishes an empty Kimi subscription catalog from failed discovery", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ models: [] }))
    .mockResolvedValueOnce(new Response("", { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  const c = await fixture("kimi-coding"),
    signal = new AbortController().signal;
  await expect(connectionModels(c, signal)).resolves.toEqual([]);
  await expect(connectionModels(c, signal)).rejects.toThrow("格式无效");
  await expect(connectionModels(c, signal)).rejects.toThrow("403");
});
test("keeps ChatGPT visibility and transport effort filtering", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        models: [
          {
            slug: "visible",
            visibility: "list",
            supported_reasoning_levels: [
              { effort: "high" },
              { effort: "ultra" },
            ],
          },
          { slug: "hidden", visibility: "hide" },
        ],
      }),
    ),
  );
  const rows = await connectionModels(
    await fixture("openai"),
    new AbortController().signal,
  );
  expect(rows.map((m) => [m.id, m.supportedEfforts])).toEqual([
    ["visible", ["high"]],
  ]);
});
test("reads the Claude subscription catalog from the SDK", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const rows = await connectionModels(
    await fixture("anthropic"),
    new AbortController().signal,
  );
  expect(
    rows.find((m) => m.id === "claude-opus-4-6")?.supportedEfforts,
  ).toEqual(["low", "medium", "high", "max"]);
  expect(rows.find((m) => m.id === "claude-sonnet-4-5")?.thinkingMode).toBe(
    "budget",
  );
  expect(fetch).not.toHaveBeenCalled();
});
