import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const {
  values,
  positionals: [mode],
} = parseArgs({
  allowPositionals: true,
  options: {
    scenario: { type: "string", default: "all" },
    samples: { type: "string" },
    warm: { type: "string" },
  },
});
const cases = [
  "selection",
  "single",
  "chapter",
  "parallel",
  "chat",
  "mixed",
];
const scenarios = values.scenario === "all" ? cases : [values.scenario];
const samples = Number(values.samples ?? (mode === "bench" ? 3 : 1));
const warm = Number(values.warm ?? (mode === "bench" ? 5 : 1));
if (
  !cases.includes(scenarios[0]) ||
  ![samples, warm].every((n) => Number.isInteger(n) && n >= 1 && n <= 30)
)
  throw Error(`scenario: ${cases.join(", ")}; samples and warm: 1–30`);
const dir = mkdtempSync(join(tmpdir(), "translation-lab-"));
const bin = join(dir, "lab");
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: dir,
  GOMAXPROCS: "2",
  GOFLAGS: "-p=1",
  GOMEMLIMIT: "768MiB",
  NODE_OPTIONS: "--max-old-space-size=768",
  NEOREAD_AGENT: resolve("apps/agent/dist/main.mjs"),
  NEOREAD_NODE: process.execPath,
};
const runs = [];
const machine = {
  os: [platform(), release(), arch()],
  cpu: cpus()[0].model,
  memory: totalmem(),
  node: process.version,
  go: execFileSync("go", ["version"], {
    cwd: "apps/server",
    env,
    encoding: "utf8",
  }).trim(),
  sdk: JSON.parse(readFileSync("apps/agent/package.json")).dependencies[
    "@earendil-works/pi-ai"
  ],
};
try {
  execFileSync(process.execPath, ["build.mjs"], {
    cwd: "apps/agent",
    env,
    stdio: "inherit",
  });
  execFileSync("go", ["test", "-c", "-o", bin, "./internal/neoread"], {
    cwd: "apps/server",
    env,
    stdio: "inherit",
  });
  for (let i = 0; i < samples; i++)
    for (const scenario of scenarios) {
      const result = spawnSync(
        bin,
        ["-test.run=^TestTranslationLab$", "-test.timeout=90s", "-test.v"],
        {
          cwd: "apps/server/internal/neoread",
          env: {
            ...env,
            HOME: dir,
            USERPROFILE: dir,
            NEOREAD_TRANSLATION_LAB: scenario,
            NEOREAD_TRANSLATION_WARM: String(warm),
          },
          encoding: "utf8",
          maxBuffer: 8 << 20,
        },
      );
      const output = result.stdout
        ?.split("\n")
        .find((l) => l.startsWith("TRANSLATION_LAB "));
      if (result.status !== 0 || !output) {
        console.error(result.error ?? result.stderr, result.stdout);
        throw Error(`Failed: ${scenario}`);
      }
      const sample = JSON.parse(output.slice("TRANSLATION_LAB ".length));
      if (sample.readyModules.includes("pi-coding-agent"))
        throw Error("Worker loaded the coding agent before receiving a chat");
      runs.push(sample);
    }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
function stats(values) {
  const a = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!a.length) return;
  return {
    n: a.length,
    p50: a[Math.ceil(a.length * 0.5) - 1],
    p95: a[Math.ceil(a.length * 0.95) - 1],
  };
}
const summary = {};
for (const scenario of scenarios) {
  const group = runs.filter((r) => r.scenario === scenario);
  const result = (summary[scenario] = {});
  for (const k of [
    "readyMs",
    "peakKiB",
    "idleKiB",
    "peakWorkers",
    "idleWorkers",
  ])
    result[k] = stats(group.map((r) => r[k]));
  for (const phase of ["cold", "warm"]) {
    const rows = group
      .flatMap((r) => r.rounds)
      .filter((r) => r.phase === phase);
    const round = (result[phase] = {});
    for (const k of [
      "firstTextMs",
      "firstUsableMs",
      "totalMs",
      "chatFirstMs",
      "toPi",
      "fromPi",
      "requests",
      "retries",
      "errors",
      "paragraphsPerMinute",
    ])
      round[k] = stats(rows.map((r) => r[k]));
  }
}
console.log(JSON.stringify({ machine, samples, warm, summary, runs }, null, 2));
