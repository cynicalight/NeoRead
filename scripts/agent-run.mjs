import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { agentNetwork } from "./agent-network.mjs";

// Tools run under a fresh home, not the invoking shell's credential environment.
const args = process.argv.slice(2);
const smoke = args[0] === "run" && args[1] === "--smoke";
const home = realpathSync(mkdtempSync(join(tmpdir(), "neoread-cli-")));
const bin = join(home, process.platform === "win32" ? "agent.exe" : "agent");
const build = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  SystemRoot: process.env.SystemRoot,
  GOMAXPROCS: "2",
  GOFLAGS: "-p=1",
  GOMEMLIMIT: "768MiB",
  ...(smoke && { GOPROXY: "off" }),
};
let proc;
let corpusDir;
try {
  if (smoke && args.length !== 2)
    throw Error("--smoke 使用固定参数，请单独运行 pnpm agent:run --smoke");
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
    ...(smoke || args[1] === "--help" ? {} : await agentNetwork(home)),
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
  // A turn without a focus can also open a PDF by ID, including a PDF
  // imported by a tool during the turn.
  if (args[0] === "run" && args[1] !== "--help") {
    // The same PDF.js indexer as Desktop, without downloading the layout
    // model or PDFium. Keep packages external and isolate concurrent runs.
    const { build } = createRequire(
      new URL("../apps/processor/package.json", import.meta.url),
    )("esbuild");
    corpusDir = mkdtempSync(
      resolve("apps/processor/node_modules/.agent-corpus-"),
    );
    env.NEOREAD_CORPUS_PROCESSOR = join(corpusDir, "corpus.mjs");
    await build({
      entryPoints: ["apps/processor/src/corpus.ts"],
      bundle: true,
      platform: "node",
      format: "esm",
      packages: "external",
      outfile: env.NEOREAD_CORPUS_PROCESSOR,
    });
  }
  process.on("SIGINT", () => {
    // Windows delivers console Ctrl+C to both processes. kill() there would
    // forcibly terminate the child before it can restore the console mode.
    if (process.platform !== "win32") proc?.kill("SIGINT");
  });
  process.on("SIGTERM", () => proc?.kill("SIGTERM"));
  if (smoke) {
    const { runSmoke } = await import("./agent-run-smoke.mjs");
    await runSmoke(home, env, async (flags) => {
      proc = spawn(bin, ["run", ...flags], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
        timeout: 60000,
      });
      const [[code], output] = await Promise.all([
        once(proc, "close"),
        text(proc.stdout),
      ]);
      return { code, output };
    });
  } else {
    proc = spawn(bin, args, { env, stdio: "inherit" });
    const [code] = await once(proc, "exit");
    process.exitCode = code ?? 1;
  }
} catch (err) {
  console.log(
    JSON.stringify({
      event: "error",
      error: smoke
        ? `离线自测失败：${err.message}`
        : "无法构建或启动本地 Agent，请检查 Go、Node、代理与 pnpm 依赖",
    }),
  );
  process.exitCode = 1;
} finally {
  if (corpusDir) rmSync(corpusDir, { force: true, recursive: true });
  rmSync(home, { force: true, recursive: true });
}
