import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Only pass network coordinates, never the calling shell's full environment.
// Reject credentials, path/query secrets and malformed proxy addresses rather
// than silently switching an explicitly proxied invocation to a direct route.
export function proxyEnvironment(source) {
  const env = {};
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]) {
    const lower = name.toLowerCase();
    const raw = source[name] || source[lower];
    if (!raw) continue;
    if (name === "NO_PROXY") {
      if (!/^[a-z0-9.,:*_\[\] /-]+$/i.test(raw))
        throw Error("Invalid proxy exceptions");
      env[name] = env[lower] = raw;
      continue;
    }
    const u = new URL(raw);
    if (
      !/^(https?|socks5h?):$/.test(u.protocol) ||
      !u.hostname ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      (u.pathname && u.pathname !== "/") ||
      /[\s@?#\\]/.test(raw)
    )
      throw Error("Invalid proxy address");
    env[name] = env[lower] = u.protocol + "//" + u.host;
  }
  return env;
}

export async function agentNetwork(home) {
  const mode = process.env.NEOREAD_CLI_PROXY ?? "system";
  if (mode === "direct") return {};
  if (mode === "env") return proxyEnvironment(process.env);
  if (mode !== "system") throw Error("Invalid CLI proxy mode");
  if (!["darwin", "win32"].includes(process.platform))
    return proxyEnvironment(process.env);
  // Use the same platform resolver as Desktop without opening a user profile.
  const { build } = createRequire(
    new URL("../apps/agent/package.json", import.meta.url),
  )("esbuild");
  const outfile = join(home, "network.mjs");
  await build({
    entryPoints: ["apps/desktop/main/proxy.ts"],
    platform: "node",
    bundle: true,
    format: "esm",
    outfile,
  });
  const { resolveSystemProxyEnvironment } = await import(
    pathToFileURL(outfile).href
  );
  const { env, warning } = await resolveSystemProxyEnvironment({
    SystemRoot: process.env.SystemRoot,
  });
  if (warning) throw Error("System proxy unavailable");
  return proxyEnvironment(env);
}
