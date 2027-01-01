import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

// Keep external packages resolvable without racing another CLI's build.
export function buildIsolatedAgent(env) {
  const dir = mkdtempSync(resolve("apps/agent/node_modules/.cli-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "main.mjs");
  execFileSync(process.execPath, ["build.mjs", entry], {
    cwd: "apps/agent",
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  return entry;
}
