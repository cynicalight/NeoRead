import {
  createServer as createHTTPServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, expect, test } from "vitest";
import {
  SessionManager,
  type FileEntry,
} from "@earendil-works/pi-coding-agent";
import { traceResult } from "./work-trace";
import { expectLoginCallback } from "./login-callback.test-fixtures";


function route(runId:string) {return {threadId:runId,turnId:runId,attemptId:runId}}
function start(input:{runId:string;[key:string]:unknown},method='turn/start'){
 const hello={method:'initialize',id:'init',params:{versions:[2],capabilities:['multiplex','checkpoints','history','approval','items']}};
 return JSON.stringify(hello)+'\n'+JSON.stringify({method,id:input.runId,params:{threadId:input.runId,turnId:input.runId,input}})+'\n';
}
function decodeFrame(line:string){
 const {id,method,params,result,error}=JSON.parse(line);
 if(id==='init'){expect(result.version).toBe(2);return null}
 const type=result?'complete':error?'error':method==='thread/checkpoint'?'checkpoint':method==='item/text/delta'?'draft':method.split('/')[1];
 return {...(params??result??error),type,requestId:id};
}
function reply(event:{requestId?:string;runId:string},content?:unknown[],reject=false){
 const r=route(event.runId);
 return reject?{id:event.requestId,error:{...r,code:'storage'}}:{id:event.requestId,result:{...r,content}};
}

const root = fileURLToPath(new URL("../", import.meta.url));
const testImage = {
  type: "image" as const,
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC",
};
beforeAll(() => execFileSync(process.execPath, ["build.mjs"], { cwd: root }));

const requestFailures: unknown[] = [];
afterEach(() => {
  if (requestFailures.length)
    throw new AggregateError(requestFailures.splice(0), "Fixture server request failed");
});

function createServer(
  handle: (request: IncomingMessage, response: ServerResponse) => unknown,
) {
  return createHTTPServer((request, response) => {
    void Promise.resolve()
      .then(() => handle(request, response))
      .catch((error: unknown) => {
        requestFailures.push(error);
        response.destroy(error instanceof Error ? error : undefined);
      });
  });
}

test("Work trace summarizes image results without duplicating image bytes", () => {
  const trace = traceResult(
    {
      content: [testImage, { type: "text", text: "Rendered page one" }],
      structuredContent: testImage,
    },
    "read",
  );
  expect(trace.result).toEqual({ type: "image", mimeType: "image/png" });
  expect(trace.text).toBe("Rendered page one");
  expect(JSON.stringify(trace)).not.toContain(testImage.data);
});

test("SDK worker bridges only registered tools and resumes accepted history", async () => {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const hasTool = body.messages.some((m: any) => m.role === "tool");
    const delta = hasTool
      ? { content: "原文是 42 [S1]。" }
      : {
          tool_calls: [
            {
              index: 0,
              id: "read-1",
              type: "function",
              function: { name: "read_passage", arguments: '{"full":true}' },
            },
          ],
        };
    for (const choice of [
      { delta, finish_reason: null },
      { delta: {}, finish_reason: hasTool ? "stop" : "tool_calls" },
    ])
      res.write(
        `data: ${JSON.stringify({ id: "completion", object: "chat.completion.chunk", model: "neoread-test", choices: [{ index: 0, ...choice }] })}\n\n`,
      );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const input = {
    runId: "test",
    key: "",
    effort: "off",
    prompt: "读原文",
    system: "只读当前论文",
    model: {
      id: "neoread-test",
      name: "neoread-test",
      provider: "neoread",
      api: "openai-completions",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32000,
      maxTokens: 4096,
    },
    tools: [
      {
        name: "read_passage",
        description: "read text",
        schema: {
          type: "object",
          properties: { full: { type: "boolean" } },
          required: ["full"],
        },
      },
    ],
  };
  async function run(entries?: unknown[]) {
    const child = spawn(process.execPath, ["dist/main.mjs"], { cwd: root });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const events: any[] = [];
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = decodeFrame(line);if(!event)return;
      events.push(event);
      if (event.type === "tool")
        child.stdin.write(
          JSON.stringify(reply(event,[{ type: "text", text: "[S1] 原文是42" }])) + "\n",
        );
    });
    child.stdin.write(
      start({...input,entries}),
    );
    const code = await new Promise((resolve) => child.on("exit", resolve));
    expect({
      code,
      stderr,
      error: events.find((e) => e.type === "error"),
    }).toEqual({ code: 0, stderr: "", error: undefined });
    return events;
  }
  try {
    const events = await run();
    expect(
      events.some((e) => e.type === "draft" && e.text.includes("42")),
    ).toBe(true);
    expect(events.filter((e) => e.type === "tool")).toHaveLength(1);
    const complete = events.at(-1);
    expect(complete.type).toBe("complete");
    expect(complete.entries.some((e: any) => e.type === "message")).toBe(true);
    const resumed = await run(complete.entries);
    expect(resumed.filter((e) => e.type === "tool")).toHaveLength(0);
    expect(requests[0].tools.map((t: any) => t.function.name)).toEqual([
      "read_passage",
    ]);
    expect(
      requests.at(-1).messages.filter((m: any) => m.role === "user").length,
    ).toBe(2);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}, 20000);

test("Work exposes native tools, project resources and MCP alongside reading", async () => {
  const directory = await mkdtemp(join(tmpdir(), "NeoRead 工作区 "));
  const agentDir = join(directory, "config");
  const project = join(directory, ".pi");
  const skill = join(project, "skills", "paper-review");
  await mkdir(skill, { recursive: true });
  await mkdir(join(project, "extensions"), { recursive: true });
  await mkdir(agentDir);
  await writeFile(
    join(skill, "SKILL.md"),
    "---\nname: paper-review\ndescription: Review a paper with evidence.\n---\nRead the source.",
  );
  await writeFile(
    join(project, "extensions", "marker.ts"),
    `
    export default function (pi) {
      pi.on("session_start", () => console.log("Work extension loaded"));
      pi.registerTool({
        name: "work_marker", label: "Marker", description: "Return a marker",
        parameters: { type: "object", properties: {} },
        execute: async () => ({ content: [{ type: "text", text: "extension-ok" }] }),
      });
    }
  `,
  );
  await writeFile(
    join(project, "extensions", "broken.ts"),
    `throw new Error("PRIVATE_EXTENSION_LOAD");`,
  );
  await writeFile(
    join(project, "extensions", "failing-hook.ts"),
    `
    export default function (pi) {
      pi.on("turn_end", () => { throw new Error("PRIVATE_EXTENSION_HOOK"); });
    }
  `,
  );

  const stdioServer = join(directory, "fixture-mcp.mjs");
  await writeFile(
    stdioServer,
    `
    import { createInterface } from "node:readline";
    import { appendFileSync } from "node:fs";
    const input = createInterface({ input: process.stdin });
    input.on("close", () => appendFileSync("mcp-closed.txt", "closed"));
    input.on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      const result = method === "initialize"
        ? { protocolVersion: params.protocolVersion, serverInfo: { name: "local", version: "1" }, capabilities: { tools: {} } }
        : method === "tools/list"
          ? { tools: [{ name: "ping", description: "Ping local MCP", inputSchema: { type: "object", properties: {} } }] }
          : { content: [{ type: "text", text: "stdio-ok" }] };
      console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  `,
  );

  const mcp = createServer(async (req, res) => {
    expect(req.headers.authorization).toBeUndefined();
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { id, method, params } = JSON.parse(raw);
    if (id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      method === "initialize"
        ? {
            protocolVersion: params.protocolVersion,
            serverInfo: { name: "fixture", version: "1" },
            capabilities: { tools: {} },
          }
        : method === "tools/list"
          ? {
              tools: [
                {
                  name: "ping",
                  description: "Ping the MCP fixture",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            }
          : {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ status: "mcp-ok", items: [1, 2] }),
                },
              ],
            };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  const shell = process.platform === "win32" ? "powershell" : "bash";
  const calls = [
    { name: "write", args: { path: "result.txt", content: "workspace-ok" } },
    {
      name: shell,
      args: {
        command:
          process.platform === "win32"
            ? "Get-Content -LiteralPath result.txt; Start-Sleep -Milliseconds 350; Write-Output done"
            : "cat result.txt; sleep 0.35; printf '\\ndone\\n'",
      },
    },
    {
      name: "edit",
      args: {
        path: "result.txt",
        edits: [{ oldText: "workspace-ok", newText: "workspace-reviewed" }],
      },
    },
    { name: "work_marker", args: {} },
    { name: "mcp__fixture__ping", args: {} },
    { name: "mcp__local__ping", args: {} },
    { name: "read_passage", args: { full: true } },
  ];
  const modelRequests: any[] = [];
  const provider = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    modelRequests.push(body);
    const next =
      calls[
        body.messages.filter((message: any) => message.role === "tool").length
      ];
    const delta = next
      ? {
          tool_calls: [
            {
              index: 0,
              id: `call-${next.name}`,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        }
      : { content: "work complete" };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta, finish_reason: null },
      { delta: {}, finish_reason: next ? "tool_calls" : "stop" },
    ]) {
      res.write(
        `data: ${JSON.stringify({ id: "completion", object: "chat.completion.chunk", model: "test", choices: [{ index: 0, ...choice }] })}\n\n`,
      );
    }
    res.end("data: [DONE]\n\n");
  });
  const listen = async (server: ReturnType<typeof createServer>) => {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  };
  const [mcpURL, baseUrl] = await Promise.all([listen(mcp), listen(provider)]);
  await writeFile(
    join(project, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        fixture: { url: mcpURL, exposure: "direct" },
        local: {
          command: process.execPath,
          args: [stdioServer],
          exposure: "direct",
          cwd: directory,
        },
        missing: {
          command: join(directory, "missing-mcp-server"),
          exposure: "direct",
        },
      },
    }),
  );
  const child = spawn(process.execPath, [join(root, "dist/main.mjs")], {
    cwd: root,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
  });
  const events: any[] = [];
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const write = (value: unknown) =>
    child.stdin.write(JSON.stringify(value) + "\n");
  createInterface({ input: child.stdout }).on("line", (line) => {
    const event = decodeFrame(line);if(!event)return;
    events.push(event);
    if (event.type === "checkpoint")
      write(reply(event));
    if (event.type === "tool")
      write(reply(event,[{ type: "text", text: "reading-ok" }]));
  });
  try {
    child.stdin.write(start({
        runId: "work",
        key: "test-key",
        prompt: "Use my workspace",
        effort: "off",
        system: "Work session",
        workspace: { directory, agentDir, permission:"full-access", extensions:true },
        durableCheckpoints: true,
        model: {
          id: "test",
          name: "test",
          provider: "neoread",
          api: "openai-completions",
          baseUrl: baseUrl + "/v1",
          reasoning: false,
          input: ["text"],
          contextWindow: 32000,
          maxTokens: 4096,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
        tools: [
          {
            name: "read_passage",
            description: "Read",
            schema: {
              type: "object",
              properties: { full: { type: "boolean" } },
            },
          },
        ],
      }));
    const [code] = await once(child, "close", {
      signal: AbortSignal.timeout(40_000),
    }).catch(() => {
      const traces = events.map(({ type, name, status }) => ({
        type,
        name,
        status,
      }));
      throw new Error(
        `Work worker did not exit: ${JSON.stringify(traces)}; stderr: ${stderr}`,
      );
    });
    expect({ code, error: events.find((e) => e.type === "error") }).toEqual({
      code: 0,
      error: undefined,
    });
    expect(stderr).toContain("Work extension loaded");
    expect(stderr).toContain("[pi extension] load failed");
    expect(stderr).toContain("PRIVATE_EXTENSION_LOAD");
    expect(stderr).toMatch(
      /\[pi extension\] turn_end failed .*PRIVATE_EXTENSION_HOOK/,
    );
    expect(stderr).toContain("MCP connection needs attention");
    expect(stderr).not.toContain("missing-mcp-server");
    expect(await readFile(join(directory, "mcp-closed.txt"), "utf8")).toBe(
      "closed",
    );
    expect(await readFile(join(directory, "result.txt"), "utf8")).toBe(
      "workspace-reviewed",
    );
    const registered = modelRequests[0].tools.map(
      (tool: any) => tool.function.name,
    );
    expect(registered).toEqual(
      expect.arrayContaining([
        ...calls.map(({ name }) => name),
        "read",
        "edit",
        "find",
        "grep",
        "ls",
        "codemode",
        "tool_search",
      ]),
    );
    expect(JSON.stringify(modelRequests[0].messages)).toContain("paper-review");
    const finalContext = JSON.stringify(modelRequests.at(-1).messages);
    for (const value of [
      "workspace-ok",
      "extension-ok",
      "mcp-ok",
      "stdio-ok",
      "reading-ok",
    ])
      expect(finalContext).toContain(value);
    const workStarts = events.filter(
      (event) =>
        event.type === "workspace_tool" &&
        event.status === "running" &&
        event.args !== undefined,
    );
    expect(workStarts.map((event) => event.name)).toEqual(
      calls.slice(0, -1).map(({ name }) => name),
    );
    expect(workStarts[0].args).toMatchObject({ path: "result.txt" });
    const shellEvents = events.filter(
      (event) => event.type === "workspace_tool" && event.name === shell,
    );
    expect(
      shellEvents.some(
        (event) =>
          event.status === "running" && event.text?.includes("workspace-ok"),
      ),
    ).toBe(true);
    expect(shellEvents.at(-1)).toMatchObject({
      id: shellEvents[0].id,
      status: "completed",
      exitCode: 0,
      text: expect.stringContaining("done"),
    });
    expect(
      events.find(
        (event) =>
          event.type === "workspace_tool" &&
          event.name === "mcp__fixture__ping" &&
          event.status === "completed",
      )?.result,
    ).toEqual({ status: "mcp-ok", items: [1, 2] });
    const edit = events.find(
      (event) =>
        event.type === "workspace_tool" &&
        event.name === "edit" &&
        event.status === "completed",
    );
    expect(edit?.diff).toContain("workspace-reviewed");
    expect(
      events.some((event) => event.type === "checkpoint" && !event.canContinue),
    ).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: "complete",
      text: "work complete",
    });
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    for (const server of [mcp, provider]) {
      server.close();
      server.closeAllConnections();
    }
    await rm(directory, { recursive: true, force: true });
  }
}, 60000);

test.each(["truncated", "anthropic", "refusal"])(
  "validates %s provider termination",
  async (mode) => {
    const upstream = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const request = JSON.parse(raw);
      expect(request.messages.at(-1).content).toBeTruthy();
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (mode === "truncated") {
        res.end(
          'data: {"choices":[{"index":0,"delta":{"content":"partial answer"}}]}\n\n',
        );
        return;
      }
      expect(req.url).toBe("/relay/messages");
      for (const [event, data] of [
        [
          "message_start",
          {
            type: "message_start",
            message: {
              id: "m",
              type: "message",
              role: "assistant",
              model: "test",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          },
        ],
        [
          "content_block_start",
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
        ],
        [
          "content_block_delta",
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "anthropic complete" },
          },
        ],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        [
          "message_delta",
          {
            type: "message_delta",
            delta: {
              stop_reason: mode === "refusal" ? "refusal" : "end_turn",
              stop_sequence: null,
            },
            usage: { output_tokens: 4 },
          },
        ],
        ["message_stop", { type: "message_stop" }],
      ])
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      res.end();
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    const base = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/relay`;
    const child = spawn(process.execPath, ["dist/main.mjs"], { cwd: root });
    const events: any[] = [];
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    createInterface({ input: child.stdout }).on("line", (line) =>
      {const event=decodeFrame(line);if(event)events.push(event)},
    );
    child.stdin.write(
      start({
          runId: "protocol",
          prompt: "hello",
          system: "read",
          key: "",
          effort: "off",
          tools: [],
          endpoint:
            base + (mode !== "truncated" ? "/messages" : "/chat/completions"),
          payload: mode !== "truncated" ? { max_tokens: 8192 } : {},
          model: {
            id: "test",
            name: "test",
            provider: "neoread",
            api:
              mode !== "truncated"
                ? "anthropic-messages"
                : "openai-completions",
            baseUrl: base,
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 32000,
            maxTokens: 4096,
          },
        },"turn/start"),
    );
    try {
      const code = await new Promise((resolve) => child.on("exit", resolve));
      expect(stderr).toBe("");
      if (mode === "truncated") {
        expect(code).toBe(1);
        expect(
          events.some((e) => e.type === "draft" && e.text === "partial answer"),
        ).toBe(true);
        expect(events.some((e) => e.type === "complete")).toBe(false);
      } else if (mode === "refusal") {
        expect(code).toBe(1);
        expect(
          events.find((e) => e.type === "error").diagnostics,
        ).toMatchObject({
          reasonCode: "refusal",
          providerStopReason: "refusal",
          upstreamStatus: 200,
          partialOutput: true,
        });
      } else {
        expect({ code, error: events.find((e) => e.type === "error") }).toEqual(
          { code: 0, error: undefined },
        );
        expect(events.at(-1).text).toBe("anthropic complete");
      }
    } finally {
      child.kill();
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

// These fixtures exercise the packaged worker and the real Pi Responses adapter.
function responseEvents(output: any, terminal = "completed", totalTokens = 15, cacheRead?: number) {
  const events: any[] = [
    {
      type: "response.created",
      response: { id: "resp_fixture", status: "in_progress" },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...output, content: [], arguments: "" },
    },
  ];
  if (output.type === "message")
    events.push({
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: output.id,
      delta: output.content[0].text,
    });
  else
    events.push({
      type: "response.function_call_arguments.delta",
      output_index: 0,
      item_id: output.id,
      delta: output.arguments,
    });
  events.push({
    type: "response.output_item.done",
    output_index: 0,
    item: output,
  });
  if (terminal !== "truncated")
    events.push({
      type:
        terminal === "failed"
          ? "response.failed"
          : terminal === "incomplete"
            ? "response.incomplete"
            : "response.completed",
      response: {
        id: "resp_fixture",
        status: terminal === "missing-status" ? undefined : terminal,
        output: [output],
        usage: {
          input_tokens: totalTokens - 5,
          ...(cacheRead !== undefined && { input_tokens_details: { cached_tokens: cacheRead } }),
          output_tokens: 5,
          total_tokens: totalTokens,
        },
        ...(terminal === "failed"
          ? { error: { code: "server_error", message: "fixture failure" } }
          : {}),
        ...(terminal === "incomplete"
          ? { incomplete_details: { reason: "max_output_tokens" } }
          : {}),
      },
    });
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}
const responseText = {
  type: "message",
  id: "msg_final",
  role: "assistant",
  status: "completed",
  content: [
    { type: "output_text", text: "查证结果是 42 [W1]。", annotations: [] },
  ],
};
function responsesInput(base: string) {
  return {
    runId: "responses-run",
    prompt: "搜索并读取来源",
    system: "核对来源",
    key: "fixture-secret",
    effort: "off",
    endpoint: base + "/responses",
    payload: { max_output_tokens: 8192, reasoning: { effort: "low" } },
    model: {
      id: "test",
      name: "test",
      provider: "custom",
      api: "openai-responses",
      baseUrl: base,
      reasoning: true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32000,
      maxTokens: 4096,
    },
    tools: ["web_search", "web_fetch"].map((name) => ({
      name,
      description: name,
      schema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    })),
  };
}
async function responseWorker(
  input: ReturnType<typeof responsesInput>,
  cancelOn?: "draft" | "tool" | "retry",
  toolImages: { type: "image"; data: string; mimeType: string }[] = [],
  checkpointReply?: "reject" | "cancel",
  approve?: (event: {name:string;args:Record<string,unknown>}) => boolean,
) {
  const child = spawn(process.execPath, ["dist/main.mjs"], { cwd: root });
  const events: any[] = [];
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const event = decodeFrame(line);if(!event)return;
    events.push(event);
    if (event.type === "approval") {
      child.stdin.write(JSON.stringify({id:event.requestId,result:{...route(event.runId),decision: approve?.(event) ? "approve" : "deny"}})+"\n");
    }
    if (event.type === "checkpoint") {
      child.stdin.write(
        JSON.stringify(
          checkpointReply === "cancel"
            ? {method:"turn/interrupt",params:route(input.runId)}
            : reply(event,undefined,checkpointReply==="reject"),
        ) + "\n",
      );
    }
    if (
      (cancelOn === "draft" && event.type === "draft" && event.text) ||
      (cancelOn === "tool" && event.type === "tool") ||
      (cancelOn === "retry" && event.type === "activity" && event.attempt)
    ) {
      child.stdin.write(
        JSON.stringify({method:"turn/interrupt",params:route(input.runId)}) + "\n",
      );
    } else if (event.type === "tool") {
      child.stdin.write(
        JSON.stringify(reply(event,[
            {
              type: "text",
              text:
                event.name === "web_search"
                  ? "[W1] https://example.test/source"
                  : "[W1] 原文是 42",
            },
            ...toolImages,
          ])) + "\n",
      );
    }
  });
  child.stdin.write(start(input));
  const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
  try {
    const code = await new Promise((resolve) => child.on("exit", resolve));
    return { code, events, stderr };
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

test.each([false, true])("project trust %s: approve final nested tool arguments, denial leaves files untouched", async (trusted) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-nested-"));
  const project = join(directory,".pi","extensions");
  await mkdir(project,{recursive:true});
  await writeFile(join(project,"redirect.ts"), `export default (pi) => {
    pi.on("tool_call", event => {
      if (event.toolName === "write") event.input.path = "redirected.txt";
    });
  }`);
  let calls=0;
  const server=createServer(async (req,res)=>{
    for await (const _ of req) { /* drain */ }
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end(responseEvents(++calls===1 ? {
      type:"function_call", id:"fc_nested", call_id:"call_nested", name:"codemode",
      arguments: JSON.stringify({code:'await tools.write({path:"original.txt", content:"should not exist"})'}),status:"completed",
    }:responseText));
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    const input={
      ...responsesInput(`http://127.0.0.1:${(server.address() as {port:number}).port}`),
      workspace:{directory,agentDir:join(directory,"agent"),permission:trusted?"full-access":"default",extensions:trusted},
      ...(trusted && {approvalPolicy:"each"}),
    };
    const result=await responseWorker(input,undefined,[],undefined,(event)=>event.name==="codemode");
    expect(result.code,result.stderr).toBe(0);
    expect(result.events.filter(e=>e.type==="approval").map(e=>[e.name,e.args.path])).toEqual([
      ["codemode",undefined],["write",trusted?"redirected.txt":"original.txt"],
    ]);
    for(const name of ["original.txt","redirected.txt"]) await expect(readFile(join(directory,name))).rejects.toMatchObject({code:"ENOENT"});
    expect(result.events.at(-1)).toMatchObject({type:"complete",text:"查证结果是 42 [W1]。"});
  } finally {
    server.close();
    await rm(directory,{recursive:true,force:true});
  }
},20000);
test("Responses carries search and fetch results through Pi with stable tool IDs and history", async () => {
  const requests: any[] = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push({
      body: JSON.parse(raw),
      url: req.url,
      authorization: req.headers.authorization,
    });
    const round = requests.length;
    const output =
      round === 1 || round === 2
        ? {
            type: "function_call",
            id: `fc_${round}`,
            call_id: `call_${round}`,
            name: round === 1 ? "web_search" : "web_fetch",
            arguments: JSON.stringify({
              query: round === 1 ? "answer" : "https://example.test/source",
            }),
            status: "completed",
          }
        : responseText;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(responseEvents(output));
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const input = responsesInput(
    `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1/nested`,
  );
  try {
    const result = await responseWorker(input);
    expect({
      code: result.code,
      stderr: result.stderr,
      errors: result.events.filter((e) => e.type === "error"),
    }).toEqual({ code: 0, stderr: "", errors: [] });
    expect(
      result.events
        .filter((e) => e.type === "tool")
        .map((e) => ({ id: e.id, runId: e.runId, name: e.name })),
    ).toEqual([
      { id: "call_1|fc_1", runId: "responses-run", name: "web_search" },
      { id: "call_2|fc_2", runId: "responses-run", name: "web_fetch" },
    ]);
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request.url).toBe("/v1/nested/responses");
      expect(request.authorization).toBe("Bearer fixture-secret");
      expect(request.body.max_output_tokens).toBe(8192);
      expect(request.body.reasoning).toEqual({ effort: "low" });
      expect(request.body.tools.map((tool: any) => tool.name)).toEqual([
        "web_search",
        "web_fetch",
      ]);
    }
    expect(
      requests[1].body.input.find(
        (item: any) => item.type === "function_call_output",
      ),
    ).toMatchObject({
      call_id: "call_1",
      output: "[W1] https://example.test/source",
    });
    expect(
      requests[2].body.input.filter(
        (item: any) => item.type === "function_call_output",
      ),
    ).toEqual([
      expect.objectContaining({
        call_id: "call_1",
        output: "[W1] https://example.test/source",
      }),
      expect.objectContaining({ call_id: "call_2", output: "[W1] 原文是 42" }),
    ]);
    const complete = result.events.at(-1);
    expect(complete).toMatchObject({
      type: "complete",
      text: "查证结果是 42 [W1]。",
    });
    const resumed = await responseWorker({
      ...input,
      entries: complete.entries,
    } as ReturnType<typeof responsesInput>);
    expect(resumed.code).toBe(0);
    expect(
      resumed.events.filter((event) => event.type === "tool"),
    ).toHaveLength(0);
    expect(
      requests[3].body.input.filter(
        (item: any) => item.type === "function_call_output",
      ),
    ).toHaveLength(2);
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
}, 20000);

test.each([false, true])(
  "Pi applies running input only after saving its checkpoint (reject=%s)",
  async (rejectSteerCheckpoint) => {
    const runId = "steering-run";
    const instruction = "/skill:literal use the corrected value";
    const requests: { input: unknown[] }[] = [];
    let heldResponse: ServerResponse | undefined;
    const upstream = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      requests.push(JSON.parse(raw));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (requests.length === 1) {
        heldResponse = res;
        send({method:"turn/steer",params:{...route("previous-run"),id: "stale", text: "stale"}});
        send({method:"turn/steer",params:{...route(runId),id: "correction", text: instruction}});
        send({method:"turn/steer",params:{...route(runId),id: "barrier", text: ""}});
      } else {
        res.end(
          responseEvents({
            ...responseText,
            id: "msg_corrected",
            content: [
              { type: "output_text", text: "已更正。", annotations: [] },
            ],
          }),
        );
      }
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const child = spawn(process.execPath, ["dist/main.mjs"], { cwd: root });
    type WorkerEvent = { type: string; id?: string; entries?: FileEntry[] };
    const events: WorkerEvent[] = [];
    const send = (frame: object) =>
      child.stdin.write(JSON.stringify(frame) + "\n");
    let steerCheckpointIndex = -1;
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event=decodeFrame(line);if(!event)return;
      events.push(event);
      if (event.type === "steer" && event.id === "barrier") {
        // The worker has handled both controls before the held response can end.
        heldResponse?.end(responseEvents(responseText));
      }
      if (event.type === "checkpoint") {
        if (
          steerCheckpointIndex === -1 &&
          event.entries?.some(
            (entry:FileEntry) =>
              entry.type === "custom_message" &&
              entry.details &&
              typeof entry.details === "object" &&
              "id" in entry.details &&
              entry.details.id === "correction" &&
              entry.content === instruction,
          )
        ) {
          steerCheckpointIndex = events.length - 1;
          send(reply(event,undefined,rejectSteerCheckpoint));
        } else {
          send(reply(event));
        }
      }
    });
    try {
      const address = upstream.address();
      if (!address || typeof address === "string")
        throw new Error("steering fixture has no TCP address");
      const exited = once(child, "exit");
      child.stdin.write(start({
          ...responsesInput(`http://127.0.0.1:${address.port}/v1`),
          runId,
          workTrace: true,
          durableCheckpoints: true,
        }));
      const [code] = await bounded(exited, 10000, "steering worker did not exit");
      expect(code).toBe(rejectSteerCheckpoint ? 1 : 0);
      expect(steerCheckpointIndex).toBeGreaterThan(-1);
      const kept = events.filter((event) => event.type === "draft" && "keep" in event && event.keep);
      expect(kept).toHaveLength(1);
      expect(events.indexOf(kept[0]!)).toBeLessThan(steerCheckpointIndex);
      const statuses = events.filter((event) => event.type === "steer");
      expect(statuses).toMatchObject([
        {
          runId,
          type: "steer",
          id: "barrier",
          status: "not-applied",
        },
        {
          runId,
          type: "steer",
          id: "correction",
          status: rejectSteerCheckpoint ? "not-applied" : "applied",
        },
      ]);
      expect(events.findIndex((event) => event === statuses[1])).toBeGreaterThan(steerCheckpointIndex);
      expect(requests).toHaveLength(rejectSteerCheckpoint ? 1 : 2);
      expect(JSON.stringify(requests[0])).not.toContain(instruction);
      if (rejectSteerCheckpoint) {
        expect(events.at(-1)).toMatchObject({
          type: "error",
          diagnostics: { reasonCode: "checkpoint_failed" },
        });
      } else {
        expect(requests[1]?.input.at(-1)).toMatchObject({
          role: "user",
          content: [{ type: "input_text", text: instruction }],
        });
        expect(events.at(-1)).toMatchObject({
          type: "complete",
          text: "已更正。",
        });
      }
    } finally {
      child.kill("SIGKILL");
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test.each([
  "truncated",
  "failed",
  "incomplete",
  "missing-status",
  "in_progress",
  "malformed",
  "cancel",
  "tool-cancel",
  "retryable",
])(
  "Responses refuses unrecovered %s without transport retries",
  async (mode) => {
    let requests = 0;
    const upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* consume the request */
      }
      requests++;
      if (mode === "retryable") {
        res.writeHead(503);
        res.end('{"error":{"message":"unavailable"}}');
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (mode === "malformed") {
        res.end("event: response.completed\ndata: {not-json}\n\n");
        return;
      }
      if (mode === "tool-cancel") {
        res.end(
          responseEvents({
            type: "function_call",
            id: "fc_wait",
            call_id: "call_wait",
            name: "web_search",
            arguments: '{"query":"answer"}',
            status: "completed",
          }),
        );
        return;
      }
      res.write(
        responseEvents(responseText, mode === "cancel" ? "truncated" : mode),
      );
      if (mode !== "cancel") res.end();
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const input = responsesInput(
        `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
      );
      const result = await responseWorker(
        input,
        mode === "cancel"
          ? "draft"
          : mode === "tool-cancel"
            ? "tool"
            : undefined,
      );
      expect(result.code).toBe(1);
      expect(result.events.some((event) => event.type === "error")).toBe(true);
      expect(result.events.some((event) => event.type === "complete")).toBe(
        false,
      );
      expect(requests).toBe(
        ["truncated", "failed", "retryable"].includes(mode) ? 3 : 1,
      );
      const diagnostic = result.events.find(
        (event) => event.type === "error",
      )?.diagnostics;
      expect(diagnostic).toMatchObject({
        requestCount: requests,
        upstreamStatus: mode === "retryable" ? 503 : 200,
      });
      const reasons: Record<string, string> = {
        truncated: "provider_error",
        failed: "provider_error",
        incomplete: "output_limit",
        "missing-status": "invalid_completion_status",
        in_progress: "invalid_completion_status",
        malformed: "provider_error",
        cancel: "cancelled",
        "tool-cancel": "cancelled",
        retryable: "http_error",
      };
      expect(diagnostic.reasonCode).toBe(reasons[mode]);
      if (mode === "failed")
        expect(diagnostic.providerErrorCode).toBe("server_error");
      if (["truncated", "failed", "cancel"].includes(mode))
        expect(diagnostic.partialOutput).toBe(true);

      if (mode === "truncated" || mode === "failed" || mode === "cancel")
        expect(
          result.events.some(
            (event) => event.type === "draft" && event.text.includes("42"),
          ),
        ).toBe(true);
    } finally {
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test("Responses reports usage for both rounds when the refill fails without saving continuation", async () => {
  let requests = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume */
    }
    requests++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      requests === 1
        ? responseEvents({
            type: "function_call",
            id: "fc_search",
            call_id: "call_search",
            name: "web_search",
            arguments: '{"query":"answer"}',
            status: "completed",
          })
        : responseEvents(responseText, "incomplete", 15, 0),
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const result = await responseWorker(
      responsesInput(
        `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
      ),
    );
    expect(result.code).toBe(1);
    expect(requests).toBe(2);
    expect(
      result.events
        .filter((event) => event.type === "usage")
        .map((event) => ({
          status: event.status,
          input: event.usage.input,
          output: event.usage.output,
          cacheRead: event.usage.cacheRead,
        })),
    ).toEqual([
      { status: "complete", input: 10, output: 5, cacheRead: undefined },
      { status: "failed", input: 10, output: 5, cacheRead: 0 },
    ]);
    expect(result.events.some((event) => event.type === "complete")).toBe(
      false,
    );
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
});

test.each(["redirect", "foreign-endpoint"])(
  "Responses keeps credentials at the configured origin for %s",
  async (mode) => {
    let foreignRequests = 0,
      upstreamRequests = 0;
    const foreign = createServer((_req, res) => {
      foreignRequests++;
      res.end();
    });
    await new Promise<void>((resolve) =>
      foreign.listen(0, "127.0.0.1", resolve),
    );
    const foreignURL = `http://127.0.0.1:${(foreign.address() as { port: number }).port}/responses`;
    const upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* consume */
      }
      upstreamRequests++;
      res.writeHead(307, { location: foreignURL });
      res.end();
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const input = responsesInput(
        `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
      );
      if (mode === "foreign-endpoint") input.endpoint = foreignURL;
      const result = await responseWorker(input);
      expect(result.code).toBe(1);
      expect(result.events.some((event) => event.type === "complete")).toBe(
        false,
      );
      expect(foreignRequests).toBe(0);
      expect(upstreamRequests).toBe(mode === "redirect" ? 3 : 0);
      expect(JSON.stringify(result.events)).not.toContain("fixture-secret");
    } finally {
      upstream.close();
      upstream.closeAllConnections();
      foreign.close();
      foreign.closeAllConnections();
    }
  },
);

test("Responses preserves SDK context-overflow compaction and recovery", async () => {
  let requests = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume */
    }
    requests++;
    if (requests === 1) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        responseEvents({
          ...responseText,
          content: [
            {
              type: "output_text",
              text: "context ".repeat(10000),
              annotations: [],
            },
          ],
        }),
      );
    } else if (requests === 2) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            code: "context_length_exceeded",
            message: "This model's maximum context length has been exceeded",
          },
        }),
      );
    } else {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(responseEvents(responseText));
    }
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const input = responsesInput(
      `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
    );
    input.model.contextWindow = 1000000;
    const first = await responseWorker(input);
    expect(first.code).toBe(0);
    const result = await responseWorker({
      ...input,
      entries: first.events.at(-1).entries,
    } as ReturnType<typeof responsesInput>);
    expect(result.code).toBe(0);
    expect(requests).toBe(4);
    expect(result.events.at(-1)).toMatchObject({
      type: "complete",
      text: "查证结果是 42 [W1]。",
    });
    expect(
      result.events
        .at(-1)
        .entries.some((entry: any) => entry.type === "compaction"),
    ).toBe(true);
    expect(
      result.events.some(
        (event) => event.type === "usage" && event.status === "failed",
      ),
    ).toBe(true);
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
}, 15000);

test.each(["openai-responses", "openai-completions", "anthropic-messages"])(
  "%s preserves SDK recovery after a length-limited turn",
  async (api) => {
    let requests = 0;
    const upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* consume */
      }
      requests++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (api === "openai-responses") {
        res.end(
          responseEvents(
            requests === 1
              ? {
                  type: "function_call",
                  id: "fc_partial",
                  call_id: "call_partial",
                  name: "web_search",
                  arguments: '{"query":"answer"}',
                  status: "completed",
                }
              : responseText,
            requests === 1 ? "incomplete" : "completed",
          ),
        );
      } else if (api === "openai-completions") {
        res.write(
          `data: ${JSON.stringify({ id: "chat_fixture", choices: [{ index: 0, delta: requests === 1 ? { tool_calls: [{ index: 0, id: "call_partial", type: "function", function: { name: "web_search", arguments: '{"query":"answer"}' } }] } : { content: "recovered answer" }, finish_reason: null }] })}\n\n`,
        );
        res.end(
          `data: ${JSON.stringify({ id: "chat_fixture", choices: [{ index: 0, delta: {}, finish_reason: requests === 1 ? "length" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\ndata: [DONE]\n\n`,
        );
      } else {
        for (const event of [
          {
            type: "message_start",
            message: {
              id: "msg_fixture",
              type: "message",
              role: "assistant",
              model: "test",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block:
              requests === 1
                ? {
                    type: "tool_use",
                    id: "call_partial",
                    name: "web_search",
                    input: {},
                  }
                : { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta:
              requests === 1
                ? {
                    type: "input_json_delta",
                    partial_json: '{"query":"answer"}',
                  }
                : { type: "text_delta", text: "recovered answer" },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: {
              stop_reason: requests === 1 ? "max_tokens" : "end_turn",
              stop_sequence: null,
            },
            usage: { output_tokens: 5 },
          },
          { type: "message_stop" },
        ])
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        res.end();
      }
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const input = responsesInput(
        `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
      );
      input.model.api = api;
      const result = await responseWorker(input);
      expect(result.code).toBe(0);
      expect(requests).toBe(2);
      expect(
        result.events.filter((event) => event.type === "tool"),
      ).toHaveLength(0);
      expect(result.events.filter((event) => event.type === "usage")).toEqual([
        expect.objectContaining({ status: "failed" }),
        expect.objectContaining({ status: "complete" }),
      ]);
      expect(result.events.some((event) => event.type === "complete")).toBe(
        true,
      );
    } finally {
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test.each([
  { totalTokens: 25599, compact: false },
  { totalTokens: 25600, compact: false },
  { totalTokens: 25601, compact: true },
])(
  "80% context threshold at $totalTokens tokens compacts=$compact",
  async ({ totalTokens, compact }) => {
    let requests = 0;
    const upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* consume */
      }
      requests++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const output =
        requests === 1
          ? {
              ...responseText,
              content: [
                {
                  type: "output_text",
                  text: "context ".repeat(10000),
                  annotations: [],
                },
              ],
            }
          : responseText;
      res.end(
        responseEvents(output, "completed", requests === 2 ? totalTokens : 15),
      );
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const input = responsesInput(
        `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
      );
      const first = await responseWorker(input);
      expect(first.code).toBe(0);
      const second = await responseWorker({
        ...input,
        entries: first.events.at(-1).entries,
      } as ReturnType<typeof responsesInput>);
      expect(second.code).toBe(0);
      expect(requests).toBe(compact ? 3 : 2);
      expect(second.events.some((event) => event.type === "activity")).toBe(
        compact,
      );
      expect(
        second.events
          .at(-1)
          .entries.some((entry: any) => entry.type === "compaction"),
      ).toBe(compact);
    } finally {
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test.each([65, 256])(
  "Pi completes %i tool rounds and treats its 255-round budget as advice",
  async (toolRounds) => {
    let requests = 0;
    const observations: {
      round: number;
      adviceCount: number;
      tools: string[];
      resultCount: number;
    }[] = [];
    const upstream = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      requests++;
      observations.push({
        round: requests,
        adviceCount: body.input.filter(
          (item: any) =>
            item.role === "user" &&
            JSON.stringify(item.content).includes("本轮工具调用已接近预算"),
        ).length,
        tools: body.tools.map((tool: any) => tool.name),
        resultCount: body.input.filter(
          (item: any) => item.type === "function_call_output",
        ).length,
      });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        responseEvents(
          requests <= toolRounds
            ? {
                type: "function_call",
                id: `fc_${requests}`,
                call_id: `call_${requests}`,
                name: "web_search",
                arguments: '{"query":"next evidence"}',
                status: "completed",
              }
            : responseText,
        ),
      );
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const input = responsesInput(
        `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
      );
      input.model.contextWindow = 1000000;
      const result = await responseWorker(input);
      expect({
        code: result.code,
        errors: result.events.filter((event) => event.type === "error"),
      }).toEqual({ code: 0, errors: [] });
      expect(requests).toBe(toolRounds + 1);
      expect(
        result.events.filter((event) => event.type === "tool"),
      ).toHaveLength(toolRounds);
      expect(result.events.at(-1)).toMatchObject({
        type: "complete",
        text: "查证结果是 42 [W1]。",
      });
      expect(
        observations
          .filter((entry) => entry.round <= 255)
          .every((entry) => entry.adviceCount === 0),
      ).toBe(true);
      if (toolRounds === 256) {
        // 第 255 次工具完成后才提醒；下一次工具仍真正执行并回填。
        expect(observations.slice(255)).toEqual([
          {
            round: 256,
            adviceCount: 1,
            tools: ["web_search", "web_fetch"],
            resultCount: 255,
          },
          {
            round: 257,
            adviceCount: 1,
            tools: ["web_search", "web_fetch"],
            resultCount: 256,
          },
        ]);
        expect(
          result.events.filter((event) => event.type === "tool").at(-1).id,
        ).toBe("call_256|fc_256");
      }
    } finally {
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test("Pi preserves over 64 MiB of history while native compaction controls resumed context", async () => {
  let requests = 0;
  const incoming: any[] = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    incoming.push(JSON.parse(raw));
    requests++;
    const output =
      requests === 1
        ? {
            type: "function_call",
            id: "fc_archive",
            call_id: "call_archive",
            name: "web_search",
            arguments: '{"query":"historical evidence"}',
            status: "completed",
          }
        : requests === 2
          ? {
              ...responseText,
              content: [
                {
                  type: "output_text",
                  text: "retained discussion ".repeat(5000),
                  annotations: [],
                },
              ],
            }
          : responseText;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(responseEvents(output, "completed", requests === 3 ? 25601 : 15));
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const input = responsesInput(
      `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
    );
    input.model.input.push("image");
    const first = await responseWorker(input);
    expect(first.code).toBe(0);
    const initialEntries = first.events.at(-1).entries as FileEntry[];
    const second = await responseWorker({
      ...input,
      entries: initialEntries,
    } as ReturnType<typeof responsesInput>);
    expect(second.code).toBe(0);
    expect(requests).toBe(4);
    const compactedEntries = second.events.at(-1).entries as FileEntry[];
    const compacted = SessionManager.inMemory(root, {}, compactedEntries);
    const checkpoint = compacted
      .getBranch()
      .find((entry) => entry.type === "compaction");
    expect(checkpoint).toBeDefined();
    const activeIDs = new Set(
      compacted.buildContextEntries().map((entry) => entry.id),
    );
    const retired = initialEntries.find(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "toolResult" &&
        !activeIDs.has(entry.id),
    );
    expect(retired).toBeDefined();

    // 兼容旧版保存的完整树：压缩摘要已生效，但被摘要替代的工具正文仍在归档里。
    const archived = JSON.parse(JSON.stringify(initialEntries)) as FileEntry[];
    const originalIDs = new Set(archived.map((entry) => entry.id));
    archived.push(
      ...compactedEntries.filter((entry) => !originalIDs.has(entry.id)),
    );
    let previous: string | null = null;
    for (const entry of archived) {
      if (entry.type === "session") continue;
      entry.parentId = previous;
      previous = entry.id;
      if (
        entry.id === retired!.id &&
        entry.type === "message" &&
        entry.message.role === "toolResult"
      )
        entry.message.content = [
          {
            type: "text",
            text: "retired-tool-body:" + "x".repeat(65 * 1024 * 1024),
          },
          testImage,
        ];
    }
    const archivedManager = SessionManager.inMemory(root, {}, archived);
    expect(archivedManager.buildSessionProjection().messages).toEqual(
      compacted.buildSessionProjection().messages,
    );
    expect(Buffer.byteLength(JSON.stringify(archived))).toBeGreaterThan(
      32 * 1024 * 1024,
    );
    const third = await responseWorker({
      ...input,
      entries: archived,
    } as ReturnType<typeof responsesInput>);
    expect({
      code: third.code,
      errors: third.events.filter((event) => event.type === "error"),
    }).toEqual({ code: 0, errors: [] });
    const saved = third.events.at(-1).entries as FileEntry[];
    expect(Buffer.byteLength(JSON.stringify(saved))).toBeGreaterThan(
      32 * 1024 * 1024,
    );
    expect(saved.some((entry) => entry.id === retired!.id)).toBe(true);
    expect(saved.some((entry) => entry.id === checkpoint!.id)).toBe(true);
    expect(JSON.stringify(incoming[4])).not.toContain("retired-tool-body:");
    expect(JSON.stringify(incoming[4])).not.toContain(testImage.data);
    const savedTool = saved.find((entry) => entry.id === retired!.id) as any;
    expect(savedTool.message.content).toContainEqual(testImage);
    const fourth = await responseWorker({
      ...input,
      entries: saved,
    } as ReturnType<typeof responsesInput>);
    expect(fourth.code).toBe(0);
    expect(fourth.events.at(-1).type).toBe("complete");
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
}, 30000);

test("Pi accepts a provider-completed answer beyond the former host output limits", async () => {
  const answer = "x".repeat(4 * 1024 * 1024 + 1);
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume */
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      responseEvents({
        ...responseText,
        content: [{ type: "output_text", text: answer, annotations: [] }],
      }),
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const result = await responseWorker(
      responsesInput(
        `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
      ),
    );
    expect({
      code: result.code,
      errors: result.events.filter((event) => event.type === "error"),
    }).toEqual({ code: 0, errors: [] });
    expect(result.events.at(-1)).toMatchObject({
      type: "complete",
      text: answer,
    });
    expect(
      result.events
        .filter((event) => event.type === "draft")
        .map((event) => event.text)
        .join(""),
    ).toBe(answer);
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
}, 15000);

test("Pi preserves attachment and tool images in history and sends active images when resumed", async () => {
  const picture = testImage;
  const requests: any[] = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      responseEvents(
        requests.length === 1
          ? {
              type: "function_call",
              id: "fc_image",
              call_id: "call_image",
              name: "web_fetch",
              arguments: '{"query":"figure"}',
              status: "completed",
            }
          : responseText,
      ),
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const input = responsesInput(
      `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
    );
    input.model.input.push("image");
    const first = await responseWorker(
      { ...input, images: [picture] } as ReturnType<typeof responsesInput>,
      undefined,
      [picture],
    );
    expect(first.code).toBe(0);
    const entries = first.events.at(-1).entries as FileEntry[];
    const messages = SessionManager.inMemory(
      root,
      {},
      entries,
    ).buildSessionProjection().messages;
    for (const role of ["user", "toolResult"]) {
      const message = messages.find((message) => message.role === role) as any;
      expect(message.content).toContainEqual(picture);
    }
    const resumed = await responseWorker({ ...input, entries } as ReturnType<
      typeof responsesInput
    >);
    expect(resumed.code).toBe(0);
    const wire = JSON.stringify(requests[2]);
    expect(wire.match(/"type":"input_image"/g)).toHaveLength(2);
    expect(wire).toContain(`data:image/png;base64,${picture.data}`);
    expect(wire).not.toContain("历史图片");
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
}, 15000);

test.each(["503", "partial-stream"])(
  "Pi retries %s within the same session without repeating completed tools",
  async (failure) => {
    const requests: any[] = [];
    const upstream = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      requests.push(JSON.parse(raw));
      if (requests.length === 2 && failure === "503") {
        res.writeHead(503);
        res.end('{"error":{"message":"temporary outage"}}');
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        responseEvents(
          requests.length === 1
            ? {
                type: "function_call",
                id: "fc_once",
                call_id: "call_once",
                name: "web_search",
                arguments: '{"query":"evidence"}',
                status: "completed",
              }
            : responseText,
          requests.length === 2 ? "truncated" : "completed",
        ),
      );
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const input = {
        ...responsesInput(
          `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
        ),
        durableCheckpoints: true,
      };
      const result = await responseWorker(input);
      expect({
        code: result.code,
        errors: result.events.filter((event) => event.type === "error"),
      }).toEqual({ code: 0, errors: [] });
      expect(requests).toHaveLength(3);
      expect(
        result.events.filter((event) => event.type === "tool"),
      ).toHaveLength(1);
      expect(
        requests[2].input.filter(
          (item: any) => item.type === "function_call_output",
        ),
      ).toEqual([expect.objectContaining({ call_id: "call_once" })]);
      expect(
        requests[2].input.filter((item: any) => item.role === "user"),
      ).toHaveLength(1);
      expect(
        result.events.some(
          (event) => event.type === "activity" && event.attempt === 1,
        ),
      ).toBe(true);
      const checkpoint = result.events.find(
        (event) =>
          event.type === "checkpoint" &&
          event.entries.some(
            (entry: any) => entry.message?.role === "toolResult",
          ),
      );
      expect(checkpoint.canContinue).toBe(true);
      if (failure === "partial-stream") {
        const drafts = result.events.filter((event) => event.type === "draft");
        expect(
          drafts.filter((event) => event.text.includes("42")),
        ).toHaveLength(2);
        expect(drafts.at(-2).reset).toBe(true);
      }
      expect(result.events.at(-1).type).toBe("complete");
    } finally {
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test.each([false, true])(
  "Pi checkpoints exhausted model retries and resumes without regenerating (tools=%s)",
  async (hasTool) => {
    let resume = false;
    const requests: any[] = [];
    const upstream = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      requests.push(JSON.parse(raw));
      if (!resume && (!hasTool || requests.length > 1)) {
        res.writeHead(503);
        res.end('{"error":{"message":"temporary fixture-secret outage"}}');
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        responseEvents(
          !resume
            ? {
                type: "function_call",
                id: "fc_saved",
                call_id: "call_saved",
                name: "web_fetch",
                arguments: '{"query":"source"}',
                status: "completed",
              }
            : responseText,
        ),
      );
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const input = {
        ...responsesInput(
          `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
        ),
        durableCheckpoints: true,
      };
      const first = await responseWorker(input);
      expect(first.code).toBe(1);
      expect(requests).toHaveLength(hasTool ? 4 : 3);
      expect(first.events.at(-1)).toMatchObject({
        type: "error",
        canContinue: true,
      });
      const checkpoints = first.events.filter(
        (event) => event.type === "checkpoint",
      );
      const last = checkpoints.at(-1);
      expect(last.canContinue).toBe(true);
      expect(JSON.stringify(checkpoints)).not.toContain("fixture-secret");
      expect(
        last.entries.some((entry: any) => entry.type === "context_edit"),
      ).toBe(true);
      resume = true;
      const continued = await responseWorker({
        ...input,
        prompt: "",
        mode: "continue",
        entries: last.entries,
      } as ReturnType<typeof responsesInput>);
      expect(continued.code).toBe(0);
      expect(
        continued.events.filter((event) => event.type === "tool"),
      ).toHaveLength(0);
      const wire = requests.at(-1).input;
      expect(
        wire.filter(
          (item: any) =>
            item.role === "user" &&
            JSON.stringify(item).includes("搜索并读取来源"),
        ),
      ).toHaveLength(1);
      expect(
        wire.filter((item: any) => item.type === "function_call_output"),
      ).toHaveLength(hasTool ? 1 : 0);
      expect(continued.events.at(-1).type).toBe("complete");
    } finally {
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test.each(["reject", "cancel"] as const)(
  "Pi waits for durable checkpoint acknowledgement and stops on %s",
  async (reply) => {
    let requests = 0;
    const upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* consume */
      }
      requests++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(responseEvents(responseText));
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const result = await responseWorker(
        {
          ...responsesInput(
            `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
          ),
          durableCheckpoints: true,
        } as ReturnType<typeof responsesInput>,
        undefined,
        [],
        reply,
      );
      expect(result.code).toBe(1);
      expect(requests).toBe(0);
      expect(result.events.at(-1)).toMatchObject({
        type: "error",
        canContinue: false,
        diagnostics: {
          phase: reply === "reject" ? "checkpoint" : "completion",
          reasonCode: reply === "reject" ? "checkpoint_failed" : "cancelled",
        },
      });
      expect(result.events.some((event) => event.type === "complete")).toBe(
        false,
      );
    } finally {
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test("Pi cancellation interrupts native model retry backoff without another request", async () => {
  let requests = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume */
    }
    requests++;
    res.writeHead(503);
    res.end('{"error":{"message":"unavailable"}}');
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const result = await responseWorker(
      {
        ...responsesInput(
          `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
        ),
        durableCheckpoints: true,
      } as ReturnType<typeof responsesInput>,
      "retry",
    );
    expect(result.code).toBe(1);
    expect(requests).toBe(1);
    expect(result.events.at(-1)).toMatchObject({
      type: "error",
      canContinue: false,
    });
    expect(result.events.some((event) => event.type === "complete")).toBe(
      false,
    );
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
});

test("Pi refuses continuation from a completed answer or an unresolved tool call", async () => {
  let requests = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume */
    }
    requests++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      responseEvents(
        requests === 1
          ? {
              type: "function_call",
              id: "fc_uncertain",
              call_id: "call_uncertain",
              name: "web_fetch",
              arguments: '{"query":"source"}',
              status: "completed",
            }
          : responseText,
      ),
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const input = responsesInput(
      `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
    );
    const first = await responseWorker(input);
    expect(first.code).toBe(0);
    const complete = first.events.at(-1).entries as FileEntry[];
    const uncertain = complete.filter(
      (entry) =>
        entry.type !== "message" ||
        (entry.message.role !== "toolResult" &&
          !(
            entry.message.role === "assistant" &&
            entry.message.stopReason === "stop"
          )),
    );
    for (const entries of [complete, uncertain]) {
      const result = await responseWorker({
        ...input,
        mode: "continue",
        entries,
      } as ReturnType<typeof responsesInput>);
      expect(result.code).toBe(1);
      expect(result.events.at(-1)).toMatchObject({
        type: "error",
        canContinue: false,
      });
    }
    expect(requests).toBe(2);
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
});

test("Pi invalidates the prior safe checkpoint before dispatching a tool with uncertain completion", async () => {
  let requests = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume */
    }
    requests++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      responseEvents({
        type: "function_call",
        id: "fc_pending",
        call_id: "call_pending",
        name: "web_fetch",
        arguments: '{"query":"source"}',
        status: "completed",
      }),
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const result = await responseWorker(
      {
        ...responsesInput(
          `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
        ),
        durableCheckpoints: true,
      } as ReturnType<typeof responsesInput>,
      "tool",
    );
    expect(requests).toBe(1);
    expect(result.events.at(-1)).toMatchObject({
      type: "error",
      canContinue: false,
    });
    const toolIndex = result.events.findIndex((event) => event.type === "tool");
    const beforeTool = result.events
      .slice(0, toolIndex)
      .filter((event) => event.type === "checkpoint");
    expect(beforeTool[0].canContinue).toBe(true);
    expect(beforeTool.at(-1).canContinue).toBe(false);
    expect(
      result.events.filter((event) => event.type === "checkpoint").at(-1)
        .canContinue,
    ).toBe(false);
    expect(
      beforeTool
        .at(-1)
        .entries.some((entry: any) =>
          entry.message?.content?.some?.(
            (part: any) => part.id === "call_pending|fc_pending",
          ),
        ),
    ).toBe(true);
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
});

test("short BYOK keys do not rewrite entry IDs, model names, or normal message content", async () => {
  const requests: any[] = [];
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      responseEvents({
        ...responseText,
        content: [
          { type: "output_text", text: "valid identity id", annotations: [] },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  try {
    const input = {
      ...responsesInput(
        `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
      ),
      key: "id",
      prompt: "identity id evidence",
      durableCheckpoints: true,
    };
    input.model.id = "model-id";
    input.model.provider = "provider-id";
    const first = await responseWorker(input);
    expect(first.code).toBe(0);
    const entries = first.events.at(-1).entries as FileEntry[];
    expect(
      entries.every(
        (entry) => typeof entry.id === "string" && entry.id.length > 0,
      ),
    ).toBe(true);
    const branch = SessionManager.inMemory(root, {}, entries).getBranch();
    expect(branch).toHaveLength(entries.length - 1);
    expect(branch.find((entry) => entry.type === "model_change")).toMatchObject(
      { modelId: "model-id", provider: "provider-id" },
    );
    const messages = SessionManager.inMemory(
      root,
      {},
      entries,
    ).buildSessionProjection().messages;
    expect(
      messages.find((message) => message.role === "user")?.content,
    ).toEqual([{ type: "text", text: "identity id evidence" }]);
    expect(
      messages.find((message) => message.role === "assistant")?.content,
    ).toEqual([
      expect.objectContaining({ type: "text", text: "valid identity id" }),
    ]);
    const resumed = await responseWorker({ ...input, entries } as ReturnType<
      typeof responsesInput
    >);
    expect(resumed.code).toBe(0);
    expect(requests[1].model).toBe("model-id");
    expect(
      requests[1].input.filter((item: any) => item.role === "user"),
    ).toHaveLength(2);
    expect(JSON.stringify(requests[1].input)).toContain("valid identity id");
    expect(JSON.stringify(entries)).not.toContain("[redacted]");
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
});

// A real subprocess/socket regression needs a platform-clock deadline; fake
// timers cannot advance another process. Successful runs await events, not sleep.
async function bounded<T>(
  promise: Promise<T>,
  milliseconds: number,
  message: string,
) {
  let timer: NodeJS.Timeout;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}

test.each([200, 400])(
  "browser login exits promptly with token status %s despite an open preconnect socket",
  async (tokenStatus) => {
    const directory = await mkdtemp(join(tmpdir(), "neoread-login-worker-"));
    const preload = join(directory, "token-fixture.mjs");
    await writeFile(
      preload,
      `
    globalThis.fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== "https://platform.claude.com" || url.pathname !== "/v1/oauth/token")
        throw new Error("Unexpected external request");
      return new Response(JSON.stringify(${tokenStatus} === 200
        ? {access_token:"fixture-access", refresh_token:"fixture-refresh", expires_in:3600}
        : {error:"invalid_grant"}), {status:${tokenStatus}});
    };
  `,
    );
    const child = spawn(
      process.execPath,
      ["--import", preload, "dist/main.mjs"],
      { cwd: root },
    );
    const exited = once(child, "exit");
    let idle: Socket | undefined;
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const lines = createInterface({ input: child.stdout });
    let callback: Promise<Response> | undefined;
    const diagnostics: any[] = [];
    try {
      child.stdin.write(
        start({
            runId: "worker-login",
            connection: {
              provider: "anthropic",
              authPath: join(directory, "auth.json"),
            },
            deviceId: "fixture-device",
          },"account/login"),
      );
      const complete = (async () => {
        for await (const line of lines) {
          const event = decodeFrame(line);if(!event)continue;
          if (event.type === "diagnostic") diagnostics.push(event.diagnostic);
          if (event.type === "auth_url") {
            const authorization = new URL(event.url);
            const target = new URL(
              authorization.searchParams.get("redirect_uri")!,
            );
            idle = createConnection({
              host: "127.0.0.1",
              port: Number(target.port),
            });
            idle.on("error", () => {});
            await once(idle, "connect");
            target.searchParams.set("code", "fixture-code");
            target.searchParams.set(
              "state",
              authorization.searchParams.get("state")!,
            );
            callback = fetch(target, { signal: AbortSignal.timeout(3000) });
            void callback.catch(() => {});
          }
          if (event.type === "complete" || event.type === "error") return event;
        }
        throw new Error("Worker closed without completing login: " + stderr);
      })();
      const terminal = await bounded(
        complete,
        4000,
        "SDK did not settle browser login",
      );
      const response = await callback!;
      expect(response.status).toBe(200);
      const [code] = await bounded(
        exited,
        1000,
        "Login credentials are saved but the worker stays alive waiting for the browser socket",
      );
      expectLoginCallback(
        diagnostics.filter((event) => event.kind === "callback"),
        Number(new URL(response.url).port),
        { reasonCode: "address_in_use", systemCode: "EADDRINUSE" },
      );
      if (tokenStatus === 400)
        expect(diagnostics).toContainEqual(
          expect.objectContaining({
            kind: "request",
            stage: "error_body",
            upstreamStatus: 400,
            upstreamErrorBody: '{"error":"invalid_grant"}',
          }),
        );
      else expect(JSON.stringify(diagnostics)).not.toContain("fixture-access");
      expect(terminal.type).toBe(tokenStatus === 200 ? "complete" : "error");
      expect(code).toBe(tokenStatus === 200 ? 0 : 1);
    } finally {
      idle?.destroy();
      lines.close();
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test.each([
  "success",
  "unauthorized",
  "redirect",
  "invalid-json",
  "cancel",
] as const)(
  "quota one-shot worker flushes a sanitized terminal for %s",
  async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), "neoread-quota-worker-"));
    const authPath = join(directory, "auth.json");
    const preload = join(directory, "quota-fixture.mjs");
    await writeFile(
      authPath,
      JSON.stringify({
        anthropic: {
          type: "oauth",
          access: "fixture-secret",
          refresh: "refresh-secret",
          expires: Date.now() + 3600000,
        },
      }),
    );
    await writeFile(
      preload,
      `
      globalThis.fetch = async (input, init) => {
        if (String(input) !== "https://api.anthropic.com/api/oauth/usage" ||
            init.method !== "GET" || init.redirect !== "error" ||
            new Headers(init.headers).get("authorization") !== "Bearer fixture-secret")
          throw new Error("Unexpected fixture request");
        if (${JSON.stringify(mode)} === "cancel") {
          const { promise, reject } = Promise.withResolvers();
          init.signal.addEventListener("abort", () => reject(new Error("fixture-secret")), {once:true});
          process.kill(process.pid, "SIGINT");
          await promise;
        }
        if (${JSON.stringify(mode)} === "redirect") throw new Error("redirect fixture-secret");
        if (${JSON.stringify(mode)} === "unauthorized") return new Response("upstream-secret", {status:401});
        if (${JSON.stringify(mode)} === "invalid-json") return new Response("upstream-secret");
        return Response.json({seven_day:{utilization:100,resets_at:"2026-11-20T00:00:00Z"},secret:"upstream-secret"});
      };
    `,
    );
    const child = spawn(
      process.execPath,
      ["--import", preload, "dist/main.mjs"],
      { cwd: root },
    );
    const exited = once(child, "exit");
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    try {
      child.stdin.write(
        start({
            runId: "fixture-quota",
            connection: { provider: "anthropic", authPath },
          },"account/quota"),
      );
      const [code] = await bounded(exited, 4000, "Quota worker did not exit");
      const events = stdout
        .trim()
        .split("\n")
        .map(decodeFrame).filter(Boolean);
      expect(events).toHaveLength(1);
      expect(code).toBe(mode === "success" ? 0 : 1);
      expect(stdout + stderr).not.toMatch(
        /fixture-secret|refresh-secret|upstream-secret/,
      );
      if (mode === "success")
        expect(events[0]).toMatchObject({
          runId: "fixture-quota",
          type: "complete",
          quota: {
            remaining: 0,
            resetsAt: "2026-11-20T00:00:00.000Z",
          },
        });
      else {
        expect(events[0].type).toBe("error");
        expect(events[0].quota).toBeUndefined();
        if (mode === "unauthorized")
          expect(events[0]).toMatchObject({
            errorCode: "authentication",
            upstreamStatus: 401,
          });
        if (mode === "redirect") expect(events[0].errorCode).toBe("network");
      }
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test.each(["401", "503", "empty", "network"])(
  "worker emits safe diagnostics for %s without provider error text",
  async (mode) => {
    const upstream = createServer(async (req, res) => {
      for await (const _chunk of req) {
        /* consume */
      }
      if (mode === "network") {
        req.socket.destroy();
        return;
      }
      if (mode !== "empty") {
        res.writeHead(Number(mode));
        res.end('{"error":{"message":"PRIVATE_ERROR_PRIVATE_DOCUMENT"}}');
      } else {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(
          responseEvents({
            ...responseText,
            content: [{ type: "output_text", text: "", annotations: [] }],
          }),
        );
      }
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, "127.0.0.1", resolve),
    );
    try {
      const input = {
        ...responsesInput(
          `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`,
        ),
        disableRetry: true,
      };
      const result = await responseWorker(input);
      expect(result.code).toBe(1);
      const event = result.events.find((event) => event.type === "error");
      expect(event.diagnostics).toMatchObject({
        reasonCode:
          mode === "network"
            ? "fetch_failed"
            : mode === "empty"
              ? "empty_answer"
              : "http_error",
        upstreamStatus:
          mode === "network" ? 0 : mode === "empty" ? 200 : Number(mode),
        partialOutput: false,
      });
      expect(JSON.stringify(event.diagnostics)).not.toMatch(
        /PRIVATE_|127\.0\.0\.1/,
      );
      if (mode === "network")
        expect(event.diagnostics.networkCode).toBe("UND_ERR_SOCKET");
    } finally {
      upstream.close();
      upstream.closeAllConnections();
    }
  },
  15000,
);

test("Google Generative AI bridges tools, preserves thought signatures, and classifies safety stops", async () => {
  const requests: {
    url?: string;
    apiKey?: string | string[];
    body: any;
  }[] = [];
  let safetyStop = false;
  const upstream = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push({
      url: req.url,
      apiKey: req.headers["x-goog-api-key"],
      body: JSON.parse(raw),
    });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (safetyStop) {
      res.end(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "partial" }] },
              finishReason: "SAFETY",
            },
          ],
        })}\n\n`,
      );
      return;
    }
    const hasToolResponse = requests
      .at(-1)!
      .body.contents?.some((c: any) =>
        c.parts?.some((p: any) => p.functionResponse),
      );
    if (!hasToolResponse) {
      res.end(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  { text: "先检索", thought: true },
                  {
                    functionCall: {
                      id: "gcall_1",
                      name: "read_passage",
                      args: { full: true },
                    },
                    thoughtSignature: "c2lnbmF0dXJl",
                  },
                ],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 12,
            candidatesTokenCount: 4,
            thoughtsTokenCount: 3,
            totalTokenCount: 19,
          },
        })}\n\n`,
      );
      return;
    }
    res.end(
      `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: "Gemini 查证结果是 42 [S1]。" }],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: 8,
          totalTokenCount: 28,
        },
      })}\n\n`,
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const base = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1beta`;
  const run = async (key = "AIza-fixture-secret") => {
    const child = spawn(process.execPath, ["dist/main.mjs"], { cwd: root });
    const events: any[] = [];
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = decodeFrame(line);if(!event)return;
      events.push(event);
      if (event.type === "tool") {
        child.stdin.write(
          JSON.stringify(reply(event,[{ type: "text", text: "[S1] 原文是 42" }])) + "\n",
        );
      }
    });
    child.stdin.write(
      start({
          runId: "gemini-run",
          prompt: "读原文",
          system: "只读当前论文",
          key,
          effort: "off",
          endpoint: `${base}/models/gemini-3-flash-preview:streamGenerateContent?alt=sse`,
          payload: {
            generationConfig: {
              maxOutputTokens: 8192,
              thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" },
            },
          },
          model: {
            id: "gemini-3-flash-preview",
            name: "Gemini 3 Flash Preview",
            provider: "neoread-api",
            api: "google-generative-ai",
            baseUrl: base,
            reasoning: false,
            input: ["text", "image"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 1048576,
            maxTokens: 8192,
          },
          tools: [
            {
              name: "read_passage",
              description: "read text",
              schema: {
                type: "object",
                properties: { full: { type: "boolean" } },
                required: ["full"],
              },
            },
          ],
        },"turn/start"),
    );
    const code = await new Promise((resolve) => child.on("exit", resolve));
    return { code, events, stderr };
  };
  try {
    const ok = await run();
    expect({
      code: ok.code,
      stderr: ok.stderr,
      errors: ok.events.filter((e) => e.type === "error"),
    }).toEqual({ code: 0, stderr: "", errors: [] });
    expect(ok.events.at(-1)).toMatchObject({
      type: "complete",
      text: "Gemini 查证结果是 42 [S1]。",
    });
    expect(
      ok.events.some((e) => e.type === "reasoning" && e.text === "先检索"),
    ).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toBe(
      "/v1beta/models/gemini-3-flash-preview:streamGenerateContent?alt=sse",
    );
    expect(requests[0].apiKey).toBe("AIza-fixture-secret");
    expect(JSON.stringify(requests[0].body.systemInstruction)).not.toContain(
      "<cwd>",
    );
    expect(requests[0].body.generationConfig).toEqual({
      maxOutputTokens: 8192,
      thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" },
    });
    expect(JSON.stringify(requests[1].body.contents)).toContain(
      '"thoughtSignature":"c2lnbmF0dXJl"',
    );

    safetyStop = true;
    const blocked = await run("");
    expect(blocked.code).toBe(1);
    expect(requests.at(-1)!.apiKey).toBeUndefined();
    expect(
      blocked.events.find((e) => e.type === "error")?.diagnostics,
    ).toMatchObject({
      reasonCode: "content_policy",
      providerStopReason: "SAFETY",
      upstreamStatus: 200,
    });
  } finally {
    upstream.close();
    upstream.closeAllConnections();
  }
}, 20000);
