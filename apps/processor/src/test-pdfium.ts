import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import specification from "../pdfium.json";

const platforms: Record<string, { member: string } | undefined> =
  specification.platforms;
const target = `${process.platform}-${process.arch}`;
const member = platforms[target]?.member;
const path =
  member &&
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../pdfium",
    target,
    basename(member),
  );

/**
 * The library prepare-pdfium.mjs caches for this machine. CI always fetches
 * it, so a missing library fails there; elsewhere rendering tests skip until
 * a build or that script has run.
 */
export const pdfiumLibrary =
  path && (process.env.CI || existsSync(path)) ? path : undefined;
