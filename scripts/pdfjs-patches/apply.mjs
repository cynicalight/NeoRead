// Rebuilds patches/pdfjs-dist@<version>.patch from the feature diffs in
// ./features, applied in file-name order to a pristine pdfjs-dist from npm.
//
//   node scripts/pdfjs-patches/apply.mjs                # check the committed patch
//   node scripts/pdfjs-patches/apply.mjs --write        # rewrite it
//   node scripts/pdfjs-patches/apply.mjs --version 6.5.438 --write
//
// Hunks are located by their content, not their line numbers, so a feature
// still applies after upstream moves code around. A hunk whose lines changed
// upstream fails on its own, naming the feature, file and hunk to port.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const args = process.argv.slice(2);
const write = args.includes("--write");
const versionArg = args[args.indexOf("--version") + 1];
const version = args.includes("--version")
  ? versionArg
  : readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").match(
      /pdfjs-dist@([\w.-]+):/,
    )?.[1];
if (!version) throw new Error("pdfjs-dist version not found; pass --version");

const work = mkdtempSync(join(tmpdir(), "pdfjs-patches-"));
try {
  execFileSync("npm", ["pack", `pdfjs-dist@${version}`, "--silent"], {
    cwd: work,
    stdio: ["ignore", "ignore", "inherit"],
  });
  execFileSync("tar", ["xzf", `pdfjs-dist-${version}.tgz`], { cwd: work });
  const pristine = join(work, "package");

  const features = readdirSync(join(here, "features"))
    .filter((name) => name.endsWith(".diff"))
    .sort();
  const files = new Map();
  const failures = [];
  for (const feature of features) {
    const diff = readFileSync(join(here, "features", feature), "utf8");
    for (const { path, hunks } of parseDiff(diff)) {
      if (!files.has(path))
        files.set(path, readFileSync(join(pristine, path), "utf8").split("\n"));
      let lines = files.get(path);
      for (const hunk of hunks) {
        const result = applyHunk(lines, hunk);
        if (result) lines = result;
        else failures.push(`${feature} ${path} ${hunk.header}`);
      }
      files.set(path, lines);
    }
  }
  if (failures.length) {
    console.error(
      `These hunks no longer match pdfjs-dist@${version}; port them:\n` +
        failures.map((f) => `  ${f}`).join("\n"),
    );
    process.exit(1);
  }

  // Lay the original and patched files side by side and let git write the
  // diff, the same format pnpm patch-commit produces.
  for (const side of ["a", "b"])
    for (const path of files.keys()) {
      const target = join(work, side, path);
      mkdirSync(dirname(target), { recursive: true });
      if (side === "a") cpSync(join(pristine, path), target);
      else writeFileSync(target, files.get(path).join("\n"));
    }
  let patch = "";
  try {
    execFileSync(
      "git",
      [
        "diff",
        "--no-index",
        "--full-index",
        "--no-color",
        "--src-prefix=",
        "--dst-prefix=",
        "a",
        "b",
      ],
      { cwd: work, encoding: "utf8" },
    );
  } catch (error) {
    // git diff --no-index exits 1 when the trees differ.
    if (error.status !== 1) throw error;
    patch = error.stdout;
  }

  const target = join(root, "patches", `pdfjs-dist@${version}.patch`);
  if (write) {
    writeFileSync(target, patch);
    console.log(`wrote ${target}`);
  } else if (!existsSync(target) || readFileSync(target, "utf8") !== patch) {
    console.error(
      `${target} differs from the feature diffs; run with --write after reviewing them`,
    );
    process.exit(1);
  } else {
    console.log(`${target} matches ${features.length} feature diffs`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

function parseDiff(text) {
  const result = [];
  let file, hunk;
  for (const line of text.split("\n")) {
    if (line.startsWith("+++ b/")) {
      file = { path: line.slice(6), hunks: [] };
      result.push(file);
    } else if (line.startsWith("@@ ")) {
      const start = Number(line.match(/^@@ -(\d+)/)[1]);
      hunk = { header: line, start, old: [], next: [] };
      file.hunks.push(hunk);
    } else if (hunk && /^[ +-]/.test(line) && !line.startsWith("--- ")) {
      if (line[0] !== "+") hunk.old.push(line.slice(1));
      if (line[0] !== "-") hunk.next.push(line.slice(1));
    } else if (line.startsWith("diff --git")) hunk = null;
  }
  return result;
}

// Replaces the hunk's old lines where they occur nearest its recorded line.
function applyHunk(lines, { old, next, start }) {
  let best = -1;
  for (let i = 0; i + old.length <= lines.length; i++) {
    if (lines[i] !== old[0]) continue;
    let match = true;
    for (let j = 1; j < old.length && match; j++)
      match = lines[i + j] === old[j];
    if (match && (best < 0 || Math.abs(i - start) < Math.abs(best - start)))
      best = i;
  }
  if (best < 0) return null;
  return [...lines.slice(0, best), ...next, ...lines.slice(best + old.length)];
}
