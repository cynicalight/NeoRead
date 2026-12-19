import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const file = process.argv[3];
const scenario = file
  ? JSON.parse(readFileSync(file === "-" ? 0 : file, "utf8"))
  : {};
const home = mkdtempSync(join(tmpdir(), "agent-protocol-"));

const worker =
  process.argv[2] || fileURLToPath(new URL("./dist/main.mjs", import.meta.url));
let calls = 0;
const upstream = createServer(async (req, res) => {
  let raw = "";
  for await (const part of req) raw += part;
  const request = JSON.parse(raw);
  calls++;
  const read = request.messages.some(
    (m) => m.role === "tool" && m.content.includes("neoread-smoke"),
  );
  assert.deepEqual(
    request.tools.map((t) => t.function.name),
    ["read_passage"],
  );
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const delta =
    read || (scenario.decision === "deny" && calls === 2)
      ? { content: "neoread-smoke complete" }
      : {
          tool_calls: [
            {
              index: 0,
              id: "read",
              type: "function",
              function: { name: "read_passage", arguments: "{}" },
            },
          ],
        };
  res.end(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: delta.content ? "stop" : "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const child = spawn(process.execPath, [worker], {
  cwd: home,
  env: {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    ELECTRON_RUN_AS_NODE: "1",
  },
  stdio: ["pipe", "pipe", "inherit"],
});
const timeout = setTimeout(() => child.kill(), 20_000);
const events = [];
const route = { threadId: "smoke", turnId: "turn", attemptId: "attempt" };
const send = (frame) => child.stdin.write(JSON.stringify(frame) + "\n");
createInterface({ input: child.stdout }).on("line", (line) => {
  const event = JSON.parse(line);
  events.push(event);
  if (file) console.log(line);
  if (event.id === "init") {
    assert.equal(event.result?.version, 2);
    send({
      id: route.attemptId,
      method: "turn/start",
      params: { threadId: route.threadId, turnId: route.turnId, input },
    });
  }
  if (event.method === "item/approval")
    send({ id: event.id, result: { ...route, decision: scenario.decision } });
  if (event.method === "item/tool")
    send({
      id: event.id,
      result: { ...route, content: [{ type: "text", text: "neoread-smoke" }] },
    });
});
const input = {
  ...(scenario.decision && { approvalPolicy: "each" }),
  runId: "smoke",
  prompt: scenario.prompt ?? "Read once",
  system: "Use only read_passage",
  key: "",
  effort: "off",
  tools: [
    {
      name: "read_passage",
      description: "Read smoke fixture",
      schema: { type: "object", properties: {} },
    },
  ],
  model: {
    id: "smoke",
    name: "smoke",
    provider: "neoread",
    api: "openai-completions",
    baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`,
    input: ["text"],
    reasoning: false,
    contextWindow: 32000,
    maxTokens: 2048,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
};
if (scenario.decision)
  assert.ok(["approve", "deny"].includes(scenario.decision));
send({
  id: "init",
  method: "initialize",
  params: {
    versions: [2],
    capabilities: ["multiplex", "history", "checkpoints", "items", "approval"],
  },
});
try {
  const code = await new Promise((resolve, reject) => {
    child.on("exit", resolve);
    child.on("error", reject);
  });
  assert.equal(code, 0, JSON.stringify(events.filter((e) => e.error)));
  assert.equal(calls, 2);
  assert.equal(
    events.filter((e) => e.method === "item/tool").length,
    scenario.decision === "deny" ? 0 : 1,
  );
  if (scenario.decision)
    assert.equal(events.filter((e) => e.method === "item/approval").length, 1);
  assert.equal(events.at(-1)?.result?.text, "neoread-smoke complete");
  assert.ok(events.at(-1)?.result?.entries?.length);
  if (!file) console.log("pi worker smoke passed");
} finally {
  clearTimeout(timeout);
  upstream.close();
  upstream.closeAllConnections();
  child.kill();
  rmSync(home, { recursive: true, force: true });
}
