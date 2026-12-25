import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, test } from "vitest";
import { Frame } from "./protocol";

// Mirrors newPiRequest in apps/server/internal/neoread/pi_agent.go.
const goStart = () => ({
  method: "turn/start",
  id: "a",
  params: {
    threadId: "t",
    turnId: "r",
    workDir: "/tmp/run-1",
    input: {
      runId: "run-1",
      prompt: "读原文",
      system: "只读当前论文",
      model: {
        id: "gpt",
        name: "gpt",
        api: "openai-completions",
        provider: "neoread-api",
        baseUrl: "http://127.0.0.1:4000/v1",
        reasoning: false,
        input: ["text", "image"],
        contextWindow: 32000,
        maxTokens: 8000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat: { supportsStore: false, maxTokensField: "max_tokens" },
      },
      key: "sk-secret-value",
      effort: "off",
      payload: null,
      endpoint: "http://127.0.0.1:4000/v1/chat/completions",
      images: [{ type: "image", mimeType: "image/png", data: "AAAA" }],
      tools: [
        { name: "read", description: "read", schema: { type: "object" } },
      ],
    },
  },
});

test("translation cannot inherit a session, native directory or tools", () => {
  const { input } = goStart().params;
  const request = (extra: object) =>
    Frame.safeParse({
      method: "translation/start",
      id: "first",
      params: {
        threadId: "batch",
        turnId: "first",
        input: { ...input, tools: [], ...extra },
      },
    }).success;
  expect(request({})).toBe(true);
  for (const extra of [
    { tools: input.tools },
    { entries: [{ type: "session" }] },
    { mode: "continue" },
    {
      workspace: {
        directory: "/tmp",
        agentDir: "/tmp/config",
        permission: "default",
      },
    },
    { approvalPolicy: "each" },
    { durableCheckpoints: true },
    { connection: { provider: "openai", authPath: "/unused" } },
  ])
    expect(request(extra)).toBe(false);
});
test("negotiates strict routed requests and results", () => {
  const frame = goStart();
  expect(Frame.safeParse(frame).success).toBe(true);
  for (const field of [
    { temperature: 1 },
    { prompt: "" },
    { model: undefined },
    { approvalPolicy: "always" },
  ]) {
    expect(
      Frame.safeParse({
        ...frame,
        params: { ...frame.params, input: { ...frame.params.input, ...field } },
      }).success,
    ).toBe(false);
  }
  const result = {
    attemptId: "a",
    threadId: "t",
    turnId: "r",
    content: [{ type: "text", text: "ok" }],
  };
  expect(Frame.safeParse({ id: "call", result }).success).toBe(true);
  expect(
    Frame.safeParse({
      id: "call",
      result: { ...result, content: [{ type: "file", path: "/etc/passwd" }] },
    }).success,
  ).toBe(false);
  expect(
    Frame.safeParse({ id: "call", result: { ...result, threadId: "" } })
      .success,
  ).toBe(false);
});
test("rejects incompatible versions and missing negotiation without leaking values", async () => {
  const child = spawn(process.execPath, ["dist/main.mjs"], {
    cwd: new URL("..", import.meta.url),
  });
  let output = "",
    stderr = "";
  child.stdout.on("data", (c) => (output += c));
  child.stderr.on("data", (c) => (stderr += c));
  child.stdin.end(
    [
      JSON.stringify({
        id: "bad",
        method: "initialize",
        params: { versions: [1], capabilities: [] },
      }),
      JSON.stringify(goStart()),
    ].join("\n") + "\n",
  );
  const [code] = await once(child, "exit");
  expect(code).toBe(1);
  expect(
    output
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).error.code),
  ).toEqual(["incompatible_protocol", "initialize_required"]);
  expect(output + stderr).not.toMatch(/sk-secret-value|读原文/);
});
