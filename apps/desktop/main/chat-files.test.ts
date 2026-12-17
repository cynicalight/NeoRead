import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatFileRegistry } from "./chat-files";

const directories: string[] = [];
const directory = async () => {
  const dir = await mkdtemp(join(tmpdir(), "neoread-chat-files-"));
  directories.push(dir);
  return dir;
};
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

it("opens remembered attachments, including paths with spaces and Chinese", async () => {
  const dir = await directory();
  const file = join(dir, "我的 笔记 1.pdf");
  await writeFile(file, "%PDF");
  const open = vi.fn(async () => "");
  const store = join(dir, "state", "paths.json");
  await chatFileRegistry(store, open).remember(
    ["local-abc", "local-def"],
    file,
  );
  // A new registry reads the saved paths, as after an app restart.
  const restarted = chatFileRegistry(store, open);
  await restarted.open("local-def");
  expect(open).toHaveBeenCalledWith(file);
  expect(await restarted.known(["local-abc", "local-zzz", "../x", 1])).toEqual([
    true,
    false,
    false,
    false,
  ]);
});

it("explains missing, unknown and failed attachments", async () => {
  const dir = await directory();
  const file = join(dir, "gone.txt");
  const open = vi.fn(async () => "No application");
  const files = chatFileRegistry(join(dir, "paths.json"), open);
  await files.remember(["local-1"], file);
  await expect(files.open("local-1")).rejects.toMatchObject({
    code: "missing",
  });
  await expect(files.open("local-2")).rejects.toMatchObject({
    code: "unknown",
  });
  await expect(files.open("../x")).rejects.toMatchObject({ code: "unknown" });
  await writeFile(file, "text");
  await expect(files.open("local-1")).rejects.toMatchObject({
    code: "open_failed",
  });
});

it("never records executables, scripts or relative paths", async () => {
  const dir = await directory();
  const open = vi.fn(async () => "");
  const files = chatFileRegistry(join(dir, "paths.json"), open);
  for (const name of ["setup.exe", "run.sh", "x.app", "a.bat", "macro.docm"]) {
    const file = join(dir, name);
    await writeFile(file, "x");
    await files.remember(["local-x"], file);
  }
  await files.remember(["local-y"], "notes.txt");
  await files.remember(["../../etc"], join(dir, "a.txt"));
  await expect(files.open("local-x")).rejects.toMatchObject({
    code: "unknown",
  });
  await expect(files.open("local-y")).rejects.toMatchObject({
    code: "unknown",
  });
  expect(open).not.toHaveBeenCalled();
});

it("keeps only the most recent attachments", async () => {
  const dir = await directory();
  const files = chatFileRegistry(
    join(dir, "paths.json"),
    async () => "",
    () => {},
    2,
  );
  for (const id of ["local-1", "local-2", "local-3"]) {
    const file = join(dir, id + ".txt");
    await writeFile(file, "x");
    await files.remember([id], file);
  }
  await expect(files.open("local-1")).rejects.toMatchObject({
    code: "unknown",
  });
  await files.open("local-3");
});

it("reports a registry that cannot be read or saved", async () => {
  const dir = await directory();
  const store = join(dir, "paths.json");
  await writeFile(store, "{broken");
  const onError = vi.fn();
  const files = chatFileRegistry(store, async () => "", onError);
  const file = join(dir, "a.txt");
  await writeFile(file, "x");
  await files.remember(["local-1"], file);
  expect(onError).toHaveBeenCalledWith(
    "chat.files.load_failed",
    expect.any(Error),
  );
  // A directory where the file should be makes the save fail.
  const blocked = chatFileRegistry(
    join(dir, "a.txt", "paths.json"),
    async () => "",
    onError,
  );
  await blocked.remember(["local-2"], file);
  expect(onError).toHaveBeenCalledWith(
    "chat.files.save_failed",
    expect.any(Error),
  );
  // A missing registry is the normal first run, not an error.
  onError.mockClear();
  await chatFileRegistry(join(dir, "new.json"), async () => "", onError).known([
    "local-1",
  ]);
  expect(onError).not.toHaveBeenCalled();
});
