import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { agentNetwork } from "./agent-network.mjs";
import { once } from "node:events";

// Tools run under a fresh home, not the invoking shell's credential environment.
const home = mkdtempSync(join(tmpdir(), "neoread-cli-"));
const bin = join(home, process.platform === "win32" ? "agent.exe" : "agent");
const build = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  SystemRoot: process.env.SystemRoot,
  GOMAXPROCS: "2",
  GOFLAGS: "-p=1",
  GOMEMLIMIT: "768MiB",
};
try {
  execFileSync(process.execPath, ["build.mjs"], {
    cwd: "apps/agent",
    env: build,
    stdio: ["ignore", "inherit", "inherit"],
  });
  execFileSync("go", ["build", "-o", bin, "./cmd/neoread-agent"], {
    cwd: "apps/server",
    env: build,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const node = process.env.NEOREAD_NODE || process.execPath;
  if (!isAbsolute(node)) throw Error("NEOREAD_NODE must be absolute");
  const env = {
    ...(await agentNetwork(home)),
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    NEOREAD_DOCUMENTS_DIRECTORY: home,
    NEOREAD_AGENT: resolve("apps/agent/dist/main.mjs"),
    NEOREAD_NODE: node,
    NEOREAD_AGENT_PDF: resolve("apps/processor/agent-pdf.mjs"),
    NEOREAD_PROCESSOR: resolve("apps/processor/dist/main.mjs"),
  };
  const proc = spawn(bin, process.argv.slice(2), { env, stdio: "inherit" });
  process.on("SIGINT", () => {
    // Windows delivers console Ctrl+C to both processes. kill() there would
    // forcibly terminate the child before it can restore the console mode.
    if (process.platform !== "win32") proc.kill("SIGINT");
  });
  process.on("SIGTERM", () => proc.kill("SIGTERM"));
  const [code] = await once(proc, "exit");
  process.exitCode = code ?? 1;
} catch {
  console.log(
    JSON.stringify({
      event: "error",
      error: "无法构建或启动本地 Agent，请检查 Go、Node、代理与 pnpm 依赖",
    }),
  );
  process.exitCode = 1;
} finally {
  rmSync(home, { force: true, recursive: true });
}
