import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

const SOURCE_MAP_PATTERN = /\.(?:[cm]?js|css|d\.[cm]?ts|tsx?|jsx|wasm)\.map$/i;

// Remove JavaScript/TypeScript/CSS/WASM source maps from packaged staging trees
// so desktop installers do not ship redundant debug maps.
export async function pruneSourceMaps(directory) {
  let removedFiles = 0;
  let savedBytes = 0;
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (
        (entry.isFile() || entry.isSymbolicLink()) &&
        SOURCE_MAP_PATTERN.test(entry.name)
      ) {
        if (entry.isFile()) {
          const info = await lstat(fullPath);
          savedBytes += info.size;
        }
        await unlink(fullPath);
        removedFiles += 1;
      }
    }
  }
  await walk(directory);
  return { removedFiles, savedBytes };
}
