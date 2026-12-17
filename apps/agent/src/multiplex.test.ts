import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("same provider call ID in two live threads: reversed, cross-thread and stale receipts", async () => {
  execFileSync(process.execPath, ["build.mjs"], {
    cwd: new URL("..", import.meta.url),
  });
  const home = await mkdtemp(join(tmpdir(), "pi-mux-"));
  const server = createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      raw += chunk;
    });
    req.on("end", () => {
      const side = req.headers.authorization === "Bearer key-A" ? "A" : "B";
      const supplied = raw.includes(`result-${side}`);
      const delta =
        supplied || raw.includes("poison")
          ? { content: supplied ? side : "wrong" }
          : {
              tool_calls: [
                {
                  index: 0,
                  id: "duplicate",
                  type: "function",
                  function: { name: "lookup", arguments: "{}" },
                },
              ],
            };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: "content" in delta ? "stop" : "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("no upstream");
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../dist/main.mjs", import.meta.url)), "--resident"],
    { cwd: home, env: { HOME: home, PATH: process.env.PATH } },
  );
  const timer = setTimeout(() => child.kill(), 10000);
  const send = (frame: object) =>
    child.stdin.write(JSON.stringify(frame) + "\n");
  const frames = createInterface({ input: child.stdout });
  const ids = new Map<string, string>();
  const answers = new Map<string, string>();
  const seq = new Map<string, number>();
  const reply = (who: string, key: string, text: string) =>
    send({
      id: ids.get(key),
      result: {
        threadId: who,
        turnId: `turn-${who}`,
        attemptId: who,
        content: [{ type: "text", text }],
      },
    });
  try {
    send({
      id: "hello",
      method: "initialize",
      params: {
        versions: [2],
        capabilities: [
          "checkpoints",
          "multiplex",
          "items",
          "approval",
          "history",
        ],
      },
    });
    for await (const line of frames) {
      const f = JSON.parse(line);
      if (f.id === "hello") {
        for (const side of ["A", "B"])
          send({
            method: "turn/start",
            id: side,
            params: {
              threadId: side,
              turnId: `turn-${side}`,
              workDir: home,
              input: {
                runId: side,
                prompt: side,
                system: "use lookup",
                key: `key-${side}`,
                effort: "off",
                tools: [
                  {
                    name: "lookup",
                    description: "read",
                    schema: { type: "object", properties: {} },
                  },
                ],
                model: {
                  id: "test",
                  name: "test",
                  provider: "test",
                  api: "openai-completions",
                  baseUrl: `http://127.0.0.1:${address.port}/v1`,
                  input: ["text"],
                  reasoning: false,
                  contextWindow: 32000,
                  maxTokens: 4096,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                },
              },
            },
          });
        continue;
      }
      expect(f.error).toBeUndefined();
      const body = f.params ?? f.result;
      const side = body.attemptId;
      expect(body.seq).toBe((seq.get(side) ?? 0) + 1);
      seq.set(side, body.seq);
      expect(body.threadId).toBe(side);
      if (f.method === "item/tool") {
        expect(body.id).toBe("duplicate");
        ids.set(side, f.id);
        if (ids.size === 2) {
          reply("A", "B", "poison");
          reply("B", "B", "result-B");
        }
      }
      if (f.result) {
        expect(answers.has(side)).toBe(false);
        answers.set(side, body.text);
        if (side === "B") {
          reply("B", "B", "poison");
          reply("A", "B", "poison");
          reply("A", "A", "result-A");
        }
        if (answers.size === 2) break;
      }
    }
    expect([...answers]).toEqual([
      ["B", "B"],
      ["A", "A"],
    ]);
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null)
      await once(child, "exit");
    server.close();
    server.closeAllConnections();
    await rm(home, { recursive: true, force: true });
  }
}, 15000);
