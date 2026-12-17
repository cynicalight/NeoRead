import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, totalmem, platform, arch, release } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
const {
  values,
  positionals: [mode],
} = parseArgs({
  allowPositionals: true,
  options: {
    scenario: { type: "string" },
    samples: { type: "string", default: "1" },
    model: { type: "string" },
    protocol: { type: "string" },
  },
});
const count = Number(values.samples);
if (!Number.isInteger(count) || count < 1 || count > 20)
  throw Error("samples: 1–20");
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  GOMAXPROCS: "2",
  GOFLAGS: "-p=1",
  GOMEMLIMIT: "768MiB",
  NODE_OPTIONS: "--max-old-space-size=768",
  NEOREAD_AGENT: resolve("apps/agent/dist/main.mjs"),
  NEOREAD_NODE: process.execPath,
  NEOREAD_AGENT_LAB: mode,
  NEOREAD_AGENT_CASE: values.scenario ?? "all",
};
execFileSync(process.execPath, ["build.mjs"], {
  cwd: "apps/agent",
  env,
  stdio: "inherit",
});
if (values.protocol) {
  const result = spawnSync(
    process.execPath,
    ["scripts/agent-smoke.mjs", env.NEOREAD_AGENT, values.protocol],
    { env, stdio: "inherit", timeout: 30000 },
  );
  process.exit(result.status ?? 1);
}
if (values.model) {
  if (mode !== "test" || values.scenario !== "custom")
    throw Error(
      "Explicit opt-in required: agent:test --scenario custom --model <file>",
    );
  env.NEOREAD_AGENT_MODEL = resolve(values.model);
}
const machine = {
  os: [platform(), release(), arch()],
  cpu: cpus()[0].model,
  memory: totalmem(),
  node: process.version,
  go: execFileSync("go", ["version"], { encoding: "utf8" }).trim(),
  sdk: JSON.parse(readFileSync("apps/agent/package.json")).dependencies[
    "@earendil-works/pi-coding-agent"
  ],
};
const runs = [];
for (let i = 0; i < count; i++) {
  const result = spawnSync(
    "go",
    [
      "test",
      "./internal/neoread",
      "-run",
      "^TestAgentLab$",
      "-timeout",
      "100s",
      "-count=1",
      "-v",
    ],
    { cwd: "apps/server", env, encoding: "utf8", maxBuffer: 16 << 20 },
  );
  const lines =
    result.stdout
      ?.split("\n")
      .filter((line) => line.startsWith("AGENT_LAB ")) ?? [];
  if (result.status !== 0 || !lines.length) {
    console.error(
      result.error ?? result.stderr,
      values.model ? "Custom check failed" : result.stdout,
    );
    process.exit(1);
  }
  runs.push(...lines.map((line) => JSON.parse(line.slice(10))));
}
function stats(data) {
  data.sort((a, b) => a - b);
  const p = (q) => data[Math.ceil(q * data.length) - 1];
  return { n: data.length, p50: p(0.5), p95: p(0.95) };
}
for (const run of runs) {
  const attempts = new Map();
  for (const f of run.frames) {
    if (!f.attempt) continue;
    let row = attempts.get(f.attempt);
    if (!row) {
      row = { attempt: f.attempt, pid: f.pid, toPi: 0, fromPi: 0 };
      attempts.set(f.attempt, row);
    }
    if (f.direction === "in") row.toPi += f.bytes;
    else row.fromPi += f.bytes;
    if (f.sync) row.sync = f.sync;
  }
  run.ipc = [...attempts.values()];
}
const summary = {};
for (const name of new Set(runs.flatMap((r) => r.turns.map((t) => t.name)))) {
  const turns = runs.flatMap((r) => r.turns).filter((t) => t.name === name);
  summary[name] = {
    firstTextMs: stats(turns.map((t) => t.firstTextMs)),
    elapsedMs: stats(turns.map((t) => t.elapsedMs)),
  };
}
console.log(JSON.stringify({ machine, summary, runs }, null, 2));
