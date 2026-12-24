import { tmpdir } from "node:os";
import * as sdk from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";
import { scopedTools } from "./scoped-tools";

const cwd = join(tmpdir(), "scoped-pi");
const file = (text: string) => ({ data: Buffer.from(text).toString("base64") });

type Operation = { op: string; path: string; content?: string };
function runner(writable: boolean, respond: (request: Operation) => unknown) {
  const tools = scopedTools(sdk, cwd, writable, async (args) => {
    const value = respond(args as Operation);
    return JSON.stringify(
      value === undefined
        ? { code: "ENOENT", message: "not found" }
        : { value },
    );
  });
  return (name: string, args: Record<string, unknown>) =>
    tools
      .find((tool) => tool.name === name)!
      .execute("call", args, undefined, undefined, {
        cwd: tmpdir(),
      } as ExtensionToolContext);
}

test("read uses only host bytes, Pi spelling alternatives and line selection", async () => {
  const run = runner(false, ({ path }) => {
    if (path === "shot 4.12\u202fPM.txt") return file("zero\none\ntwo");
    if (path === "other") return file("different");
    return undefined;
  });
  const [first, other] = await Promise.all([
    run("read", { path: "shot 4.12 PM.txt", offset: 2, limit: 1 }),
    run("read", { path: "other" }),
  ]);
  expect(first.content[0]).toMatchObject({
    text: expect.stringMatching(/^one\n.*offset=3/s),
  });
  expect(other.content[0]).toMatchObject({ text: "different" });
});

test("read returns a host-detected image but edit refuses it", async () => {
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const run = runner(true, () => ({ mime: "image/png", data }));
  const result = await run("read", { path: "figure" });
  expect(result.content).toContainEqual(
    expect.objectContaining({ type: "image", mimeType: "image/png", data }),
  );
  await expect(
    run("edit", {
      path: "figure",
      edits: [{ oldText: "PNG", newText: "bad" }],
    }),
  ).rejects.toThrow();
});

test("Pi applies multi-edits to the original text and preserves BOM and line endings", async () => {
  const saved: string[] = [];
  const run = runner(true, ({ op, path, content }) => {
    if (path !== "draft.txt") return undefined;
    if (op === "read") return file("\ufefffirst\r\nsecond\r\n");
    if (op === "write") saved.push(Buffer.from(content!, "base64").toString());
    return null;
  });
  const result = await run("edit", {
    path: pathToFileURL(join(cwd, "draft.txt")).href,
    edits: [
      { oldText: "first", newText: "second" },
      { oldText: "second", newText: "third" },
    ],
  });
  expect(saved).toEqual(["\ufeffsecond\r\nthird\r\n"]);
  expect(result.details).toMatchObject({
    patch: expect.stringContaining("+third"),
  });
  await expect(
    run("edit", {
      path: "draft.txt",
      edits: [{ oldText: "not present", newText: "bad" }],
    }),
  ).rejects.toThrow();
  expect(saved).toHaveLength(1);
});

test("directory tools respect ignore files, symlinks and Pi sorting and truncation", async () => {
  const run = runner(false, ({ op, path }) => {
    if (op === "stat") return path === "." || path === "src" ? true : undefined;
    if (op === "read" && path === ".gitignore")
      return file("**/generated.ts\n");
    if (op === "list" && path === ".")
      return [
        { name: "src", directory: true },
        { name: "outside", link: true },
        { name: "node_modules", directory: true },
        { name: ".gitignore" },
      ];
    if (op === "list" && path === "src")
      return [{ name: "generated.ts" }, { name: "B.ts" }, { name: "a.ts" }];
    throw new Error(`unexpected traversal: ${path}`);
  });
  const listing = await run("ls", {});
  expect(listing.content[0]).toMatchObject({
    text: ".gitignore\nnode_modules/\nsrc/",
  });
  const matches = await run("find", { pattern: "src/**/*.ts" });
  expect(matches.content[0]).toMatchObject({ text: "src/B.ts\nsrc/a.ts" });
  const limited = await run("find", { path: "src", pattern: "*.ts", limit: 1 });
  expect(limited.content[0]).toMatchObject({
    text: expect.stringMatching(/^B\.ts.*limit reached/s),
  });
});

test("outside paths are rejected before any host operation, including writes", async () => {
  const operations: Operation[] = [];
  const run = runner(true, (req) => {
    operations.push(req);
    return null;
  });
  for (const path of [
    "../outside",
    pathToFileURL(join(tmpdir(), "outside")).href,
  ]) {
    await expect(run("read", { path })).rejects.toThrow();
    await expect(run("write", { path, content: "bad" })).rejects.toThrow();
    await expect(
      run("edit", { path, edits: [{ oldText: "a", newText: "b" }] }),
    ).rejects.toThrow();
  }
  expect(operations).toEqual([]);
  await run("write", { path: join(cwd, "notes", "draft"), content: "内容" });
  expect(operations).toEqual([
    { op: "mkdir", path: "notes" },
    { op: "write", path: join("notes", "draft"), content: file("内容").data },
  ]);
});
