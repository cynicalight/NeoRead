import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

export type ImportLibrary = "books" | "papers";
type Directories = Partial<Record<ImportLibrary, string>>;
const filename = "import-directories.json";

async function readDirectories(directory: string): Promise<Directories> {
  try {
    const value: unknown = JSON.parse(
      await readFile(join(directory, filename), "utf8"),
    );
    const directories: Directories = {};
    for (const library of ["books", "papers"] as const) {
      const path = (value as Record<string, unknown> | null)?.[library];
      if (typeof path === "string" && isAbsolute(path))
        directories[library] = path;
    }
    return directories;
  } catch {
    return {};
  }
}

/**
 * The folder the user last imported from. Without an explicit defaultPath,
 * Electron forces the Downloads folder and overrides the folder Windows remembers.
 */
export async function lastImportDirectory(
  directory: string,
  library: ImportLibrary,
): Promise<string | undefined> {
  const path = (await readDirectories(directory))[library];
  if (!path) return undefined;
  try {
    // A missing folder would be treated as a file name by the dialog.
    return (await stat(path)).isDirectory() ? path : undefined;
  } catch {
    return undefined;
  }
}

let pending = Promise.resolve();
export function rememberImportDirectory(
  directory: string,
  library: ImportLibrary,
  file: string,
) {
  // Serialize changes so an older write cannot replace the latest folder.
  pending = pending
    .catch(() => {})
    .then(async () => {
      const directories = await readDirectories(directory);
      directories[library] = dirname(file);
      await mkdir(directory, { recursive: true });
      const target = join(directory, filename);
      const temporary = `${target}.tmp`;
      await writeFile(temporary, JSON.stringify(directories), { mode: 0o600 });
      await rename(temporary, target);
    });
  return pending;
}
