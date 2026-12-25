import { AsyncLocalStorage } from "node:async_hooks";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type * as PiSdk from "@earendil-works/pi-coding-agent";
import type {
  FindOperations,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { z } from "zod";

const entriesSchema = z.array(
  z.object({
    name: z.string(),
    directory: z.boolean().optional(),
    link: z.boolean().optional(),
  }),
);
const fileSchema = z.object({ data: z.string(), mime: z.string().optional() });
const operationReply = z.union([
  z.object({ code: z.string(), message: z.string() }),
  z.object({ value: z.unknown() }),
]);
type Entry = z.infer<typeof entriesSchema>[number];
const mutationInput = z.looseObject({ path: z.string() });
type FileData = z.infer<typeof fileSchema>;
type Call = (args: unknown, signal?: AbortSignal) => Promise<string>;

// Operations have no signal parameter. Keep cancellation and the file used
// for both MIME detection and reading local to one (possibly parallel) call.
const invocation = new AsyncLocalStorage<{
  signal?: AbortSignal;
  file?: FileData;
  directories?: Map<string, boolean>;
}>();

function activeOperation() {
  const state = invocation.getStore();
  if (!state) throw new Error("文件操作已结束");
  return state;
}

function localPath(root: string, path: string) {
  const name = relative(root, path);
  if (
    name === ".." ||
    name.startsWith(`..${sep}`) ||
    isAbsolute(name) ||
    path.includes("\0")
  )
    throw Object.assign(new Error("请使用工作区内的路径"), { code: "EACCES" });
  return name || ".";
}

// Pi 1.11 uses realpath for mutation queue keys even with custom operations.
// A path below the executable (a regular file) can never resolve through a
// workspace link. Give Pi the relative spelling so its edit lookup and queue
// still agree on all candidate names; only Go opens the actual workspace.
const mutationRoot = join(process.execPath, "neoread-workspace");

function mutationPath(cwd: string, path: string) {
  if (path.startsWith("file://")) path = fileURLToPath(path);
  else if (path === "~" || path.startsWith("~/") || path.startsWith(`~${sep}`))
    path = join(homedir(), path.slice(2));
  const name = localPath(cwd, resolve(cwd, path));
  if (name === ".") throw new Error("请指定工作区内的文件");
  return name.startsWith("~") ? `.${sep}${name}` : name;
}

export function scopedTools(
  sdk: typeof PiSdk,
  cwd: string,
  writable: boolean,
  call: Call,
): ToolDefinition[] {
  async function request(
    op: string,
    path: string,
    content?: string,
  ): Promise<unknown> {
    const { signal } = activeOperation();
    signal?.throwIfAborted();
    const result = operationReply.parse(
      JSON.parse(await call({ op, path, content }, signal)),
    );
    if ("code" in result)
      throw Object.assign(new Error(result.message), { code: result.code });
    return result.value;
  }
  const readFile = async (path: string) =>
    fileSchema.parse(await request("read", path));
  const list = async (path: string) =>
    entriesSchema.parse(await request("list", path));

  async function stat(path: string) {
    const state = activeOperation();
    const cache = (state.directories ??= new Map<string, boolean>());
    let directory = cache.get(path);
    if (directory === undefined) {
      directory = z
        .boolean()
        .parse(await request("stat", localPath(cwd, path)));
      cache.set(path, directory);
    }
    return { isDirectory: () => directory };
  }

  async function exists(path: string) {
    try {
      await stat(path);
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return false;
      throw error;
    }
  }

  async function readdir(path: string) {
    const entries = await list(localPath(cwd, path));
    // Pi stats each displayed entry. Use the listing for ordinary names;
    // symlinks get a separate, root-confined stat of their target.
    const cache = (activeOperation().directories ??= new Map<
      string,
      boolean
    >());
    return entries.map((entry) => {
      if (!entry.link) cache.set(join(path, entry.name), !!entry.directory);
      return entry.name;
    });
  }

  const reading = {
    async access(path: string) {
      activeOperation().file = await readFile(localPath(cwd, path));
    },
    async detectImageMimeType() {
      return activeOperation().file?.mime;
    },
    readFile: async () => {
      const state = activeOperation();
      if (!state.file) throw new Error("未打开文件");
      const data = Buffer.from(state.file.data, "base64");
      state.file = undefined;
      return data;
    },
  };
  const writing = {
    mkdir: async (path: string) => {
      await request("mkdir", localPath(mutationRoot, path));
    },
    writeFile: async (path: string, content: string) => {
      await request(
        "write",
        localPath(mutationRoot, path),
        Buffer.from(content).toString("base64"),
      );
    },
  };
  const editing = {
    ...writing,
    async access(path: string) {
      const file = await readFile(localPath(mutationRoot, path));
      if (file.mime) throw new Error("只支持编辑 UTF-8 文本文件");
      activeOperation().file = file;
    },
    readFile: reading.readFile,
  };
  const finding: FindOperations = {
    exists,
    glob: (pattern, path, options) =>
      findMatches(
        cwd,
        path,
        pattern,
        options,
        list,
        readFile,
        sdk.DEFAULT_MAX_BYTES,
      ),
  };

  const {
    createReadToolDefinition,
    createLsToolDefinition,
    createFindToolDefinition,
    createWriteToolDefinition,
    createEditToolDefinition,
  } = sdk;
  const definitions = [
    createReadToolDefinition(cwd, { operations: reading }),
    createLsToolDefinition(cwd, { operations: { exists, stat, readdir } }),
    createFindToolDefinition(cwd, { operations: finding }),
  ];
  const tools = writable
    ? [
        ...definitions,
        createWriteToolDefinition(mutationRoot, { operations: writing }),
        createEditToolDefinition(mutationRoot, { operations: editing }),
      ]
    : definitions;
  return tools.map((definition): ToolDefinition => {
    // The interactive edit preview has its own local filesystem reader.
    const tool: ToolDefinition = {
      ...definition,
      renderCall: undefined,
      renderResult: undefined,
    };
    const mutate = tool.name === "write" || tool.name === "edit";
    return {
      ...tool,
      execute(id, args, signal, update, ctx) {
        return invocation.run({ signal }, async () => {
          let input = args;
          if (mutate) {
            const file = mutationInput.parse(args);
            file.path = mutationPath(cwd, file.path);
            input = file;
          }
          return tool.execute(id, input, signal, update, {
            ...ctx,
            cwd: mutate ? mutationRoot : cwd,
          });
        });
      },
    };
  });
}

// Pi delegates globbing entirely to FindOperations. Walk only directories
// returned by the host, never fd, local glob APIs, or directory symlinks.
async function findMatches(
  cwd: string,
  path: string,
  pattern: string,
  options: Parameters<FindOperations["glob"]>[2],
  list: (dir: string) => Promise<Entry[]>,
  read: (file: string) => Promise<FileData>,
  maxBytes: number,
) {
  const [{ default: ignore }, { Minimatch }] = await Promise.all([
    import("ignore"),
    import("minimatch"),
  ]);
  if (sep === "\\") pattern = pattern.replaceAll("\\", "/");
  pattern = pattern.replace(/^(?:\.\/)+/, "");
  const match = new Minimatch(pattern.replace(/\/\*\*$/, "/**/*"), {
    dot: true,
    noext: true,
    nocomment: true,
    nonegate: true,
    matchBase: true,
    nocase: pattern.toLowerCase() === pattern,
  });
  const excluded = options.ignore.map(
    (glob) => new Minimatch(glob, { dot: true }),
  );
  const results: string[] = [];
  let bytes = 0;
  type Rule = { root: string; matcher: ReturnType<typeof ignore> };
  async function directory(dir: string, rules: Rule[]) {
    const entries = await list(localPath(cwd, dir));
    if (entries.some((entry) => entry.name === ".git")) rules = [];
    if (
      entries.some((e) => e.name === ".gitignore" && !e.link && !e.directory)
    ) {
      const file = await read(localPath(cwd, join(dir, ".gitignore")));
      const matcher = ignore().add(Buffer.from(file.data, "base64").toString());
      rules = [...rules, { root: dir, matcher }];
    }
    return { entries, rules };
  }

  async function walk(dir: string, inherited: Rule[]) {
    const { entries, rules } = await directory(dir, inherited);
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const name = relative(path, full).split(sep).join("/");
      const suffix = entry.directory ? "/" : "";
      if (excluded.some((glob) => glob.match(name + suffix))) continue;
      let ignored = false;
      for (const rule of rules) {
        const result = rule.matcher.test(
          relative(rule.root, full).split(sep).join("/") + suffix,
        );
        if (result.ignored || result.unignored) ignored = result.ignored;
      }
      if (ignored) continue;
      if (match.match(isAbsolute(pattern) ? full.split(sep).join("/") : name)) {
        results.push(name + suffix);
        bytes += Buffer.byteLength(name) + 1 + suffix.length;
        if (results.length >= options.limit || bytes > maxBytes) break;
      }
      if (entry.directory && !entry.link) {
        await walk(full, rules);
        if (results.length >= options.limit || bytes > maxBytes) break;
      }
    }
  }
  // Inherit .gitignore rules from the workspace, never from above it.
  let inherited: Rule[] = [];
  let parent = cwd;
  for (const part of relative(cwd, path).split(sep)) {
    if (!part) break;
    inherited = (await directory(parent, inherited)).rules;
    parent = join(parent, part);
  }
  await walk(path, inherited);
  return results;
}
