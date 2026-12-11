import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  lastImportDirectory,
  rememberImportDirectory,
} from "./import-directory";

it("remembers the last import folder per library", async () => {
  const directory = await mkdtemp(join(tmpdir(), "neoread-import-dir-"));
  try {
    const papers = join(directory, "Papers");
    const books = join(directory, "Books");
    await mkdir(papers);
    await mkdir(books);
    expect(await lastImportDirectory(directory, "papers")).toBeUndefined();

    await Promise.all([
      rememberImportDirectory(directory, "papers", join(books, "a.pdf")),
      rememberImportDirectory(directory, "papers", join(papers, "b.pdf")),
      rememberImportDirectory(directory, "books", join(books, "c.epub")),
    ]);
    expect(await lastImportDirectory(directory, "papers")).toBe(papers);
    expect(await lastImportDirectory(directory, "books")).toBe(books);
    expect(
      JSON.parse(
        await readFile(join(directory, "import-directories.json"), "utf8"),
      ),
    ).toEqual({ papers, books });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("falls back to the system default for missing folders or a corrupt file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "neoread-import-dir-"));
  try {
    await rememberImportDirectory(
      directory,
      "papers",
      join(directory, "Removed", "a.pdf"),
    );
    expect(await lastImportDirectory(directory, "papers")).toBeUndefined();

    await writeFile(
      join(directory, "import-directories.json"),
      JSON.stringify({ papers: "relative/path" }),
    );
    expect(await lastImportDirectory(directory, "papers")).toBeUndefined();

    await writeFile(join(directory, "import-directories.json"), "broken");
    expect(await lastImportDirectory(directory, "papers")).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
