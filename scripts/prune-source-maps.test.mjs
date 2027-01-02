import { afterEach, expect, test } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneSourceMaps } from "./prune-source-maps.mjs";

const directories = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "neoread-prune-maps-"));
  directories.push(directory);
  return directory;
}

test("removes nested source map files while preserving runtime and data files", async () => {
  const root = await fixture();
  const nested = join(root, "node_modules", "pkg", "dist");
  await mkdir(nested, { recursive: true });
  await writeFile(join(nested, "index.js"), "console.log(1);");
  await writeFile(join(nested, "index.js.map"), "1234567890");
  await writeFile(join(nested, "worker.mjs.map"), "12345");
  await writeFile(join(nested, "types.d.ts.map"), "1234");
  await writeFile(join(nested, "style.css.map"), "123");
  await writeFile(join(nested, "font.map"), "keep-data");
  await writeFile(join(nested, "cmap.bcmap"), "keep-bcmap");

  const result = await pruneSourceMaps(root);
  expect(result).toEqual({ removedFiles: 4, savedBytes: 22 });
  expect(existsSync(join(nested, "index.js.map"))).toBe(false);
  expect(existsSync(join(nested, "worker.mjs.map"))).toBe(false);
  expect(existsSync(join(nested, "types.d.ts.map"))).toBe(false);
  expect(existsSync(join(nested, "style.css.map"))).toBe(false);
  expect(await readFile(join(nested, "index.js"), "utf8")).toBe(
    "console.log(1);",
  );
  expect(await readFile(join(nested, "font.map"), "utf8")).toBe("keep-data");
  expect(await readFile(join(nested, "cmap.bcmap"), "utf8")).toBe("keep-bcmap");
});

test.skipIf(process.platform === "win32")(
  "removes source map symlinks without traversing symlinked directories",
  async () => {
    const root = await fixture();
    const external = await fixture();
    await writeFile(join(external, "keep.js.map"), "external-map");
    await writeFile(join(root, "real.js.map"), "123456");
    await symlink(join(root, "real.js.map"), join(root, "link.js.map"));
    await symlink(external, join(root, "linked-dir"));

    const result = await pruneSourceMaps(root);
    expect(result).toEqual({ removedFiles: 2, savedBytes: 6 });
    expect(existsSync(join(root, "real.js.map"))).toBe(false);
    expect(existsSync(join(root, "link.js.map"))).toBe(false);
    expect(await readFile(join(external, "keep.js.map"), "utf8")).toBe(
      "external-map",
    );
  },
);
