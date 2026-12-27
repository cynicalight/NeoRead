import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), "neoread-model-build-"));
try {
  const prepare = join(temporary, "prepare-model.mjs");
  await build({
    absWorkingDir: root,
    entryPoints: ["src/prepare-model-cli.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: prepare,
  });
  const result = spawnSync(
    process.execPath,
    [prepare, join(root, "models"), root],
    { stdio: "inherit", env: { ...process.env, NODE_USE_ENV_PROXY: "1" } },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Failed to prepare the layout model");
} finally {
  await rm(temporary, { recursive: true, force: true });
}
