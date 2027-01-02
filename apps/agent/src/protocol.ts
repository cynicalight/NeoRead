// JSON-RPC lite over private stdio. See pi_rpc.go for the host.
import type { Model } from "@earendil-works/pi-ai";
import type { FileEntry } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

const PiConnection = z.strictObject({
  provider: z.enum(["openai", "anthropic", "kimi-coding"]),
  authPath: z.string().min(1),
});

const supportedApis = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;

const PiModel = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  api: z.enum(supportedApis, { error: "不支持的模型协议" }),
  provider: z.string().min(1),
  baseUrl: z.url(),
  reasoning: z.boolean(),
  input: z.array(z.enum(["text", "image"])),
  contextWindow: z.number().int().positive(),
  maxTokens: z.number().int().positive(),
  cost: z.strictObject({
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
  }),
  // Pi interprets the compatibility flags; the protocol only carries them.
  compat: z
    .custom<Model<(typeof supportedApis)[number]>["compat"]>(
      (value) =>
        typeof value === "object" && value !== null && !Array.isArray(value),
    )
    .optional(),
});

const ImageContent = z.strictObject({
  type: z.literal("image"),
  data: z.string(),
  mimeType: z.string(),
});

const skillFiles = z.array(z.strictObject({
  path: z.string().min(1),
  source: z.enum(["agents", "claude", "codex", "pi"]),
  content: z.string(),
  manualOnly: z.boolean().optional(),
}));

export const AgentRequest = z
  .strictObject({
    approvalPolicy: z.literal("each").optional(),
    runId: z.string().min(1),
    prompt: z.string(),
    skill: z.string().min(1).optional(),
    skillFiles: skillFiles.optional(),
    skillRevision: z.string().optional(),
    disabledSkills: z.array(z.string()).optional(),
    mode: z.enum(["prompt", "continue"]).optional(),
    durableCheckpoints: z.boolean().optional(),
    workspace: z
      .strictObject({
        directory: z.string().min(1),
        agentDir: z.string().min(1),
        permission: z.enum([
          "default",
          "full-access",
          "read-only",
          "workspace-write",
        ]),
        extensions: z.boolean().optional(),
      })
      .optional(),
    workTrace: z.boolean().optional(),
    disableRetry: z.boolean().optional(),
    system: z.string(),
    model: PiModel,
    key: z.string(),
    connection: PiConnection.optional(),
    // Go marshals an unset payload map as null.
    payload: z.record(z.string(), z.unknown()).nullish(),
    endpoint: z.string().optional(),
    effort: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
    // The host owns the session tree; Pi validates the entries it replays.
    entries: z
      .custom<FileEntry[]>(
        (value) =>
          Array.isArray(value) &&
          value.every(
            (entry: unknown) =>
              typeof entry === "object" &&
              entry !== null &&
              "type" in entry &&
              typeof entry.type === "string",
          ),
      )
      .optional(),
    images: z.array(ImageContent).optional(),
    tools: z.array(
      z.strictObject({
        name: z.string().min(1),
        description: z.string(),
        schema: z.record(z.string(), z.unknown()),
      }),
    ),
  })
  .refine((input) => input.prompt !== "" || input.mode === "continue", {
    path: ["prompt"],
    error: "新的运行需要提示词",
  });
export type AgentRequest = z.infer<typeof AgentRequest>;

const runId = z.string().min(1);

const ToolResultContent = z.array(
  z.union([
    z.strictObject({ type: z.literal("text"), text: z.string() }),
    ImageContent,
  ]),
);

const identity = { threadId: runId, turnId: runId };
const route = { ...identity, attemptId: runId };
export const Account = z.discriminatedUnion("method", [
  z.strictObject({
    method: z.literal("account/login"),
    id: runId,
    params: z.strictObject({
      ...identity,
      input: z.strictObject({
        runId,
        connection: PiConnection,
        deviceId: z.string(),
      }),
    }),
  }),
  z.strictObject({
    method: z.enum(["account/catalog", "account/quota"]),
    id: runId,
    params: z.strictObject({
      ...identity,
      input: z.strictObject({ runId, connection: PiConnection }),
    }),
  }),
]);
export type Account = z.infer<typeof Account>;
export const Frame = z.union([
  z.strictObject({
    method: z.literal("skills/list"),
    id: runId,
    params: z.strictObject({ ...identity, input: z.strictObject({ runId, skillFiles }) }),
  }),
  z.strictObject({
    method: z.literal("initialize"),
    id: runId,
    params: z.strictObject({
      versions: z.array(z.number().int()),
      capabilities: z.array(runId),
    }),
  }),
  z.strictObject({
    method: z.literal("turn/start"),
    id: runId,
    params: z.strictObject({
      ...identity,
      input: AgentRequest,
      workDir: runId.optional(),
      history: z
        .discriminatedUnion("mode", [
          z.strictObject({ mode: z.literal("full"), binding: runId }),
          z.strictObject({
            mode: z.literal("append"),
            binding: runId,
            revision: runId,
          }),
        ])
        .optional(),
    }),
  }),
  z.strictObject({
    method: z.literal("translation/start"),
    id: runId,
    params: z.strictObject({
      ...identity,
      input: AgentRequest.refine(
        (input) =>
          input.tools.length === 0 &&
          !input.skill && !input.skillFiles && !input.skillRevision && !input.disabledSkills &&
          !input.workspace &&
          !input.workTrace &&
          !input.mode &&
          !input.entries &&
          !input.durableCheckpoints &&
          !input.approvalPolicy &&
          (!input.connection ||
            input.connection.provider === input.model.provider),
        "翻译请求不允许会话、工具或工作区状态",
      ),
    }),
  }),
  Account,
  z.strictObject({
    method: z.literal("turn/interrupt"),
    params: z.strictObject(route),
  }),
  z.strictObject({
    method: z.literal("turn/steer"),
    params: z.strictObject({ ...route, id: runId, text: z.string() }),
  }),
  z.strictObject({
    id: runId,
    result: z.strictObject({
      ...route,
      content: ToolResultContent.optional(),
      decision: z.enum(["approve", "deny", "cancel", "timeout"]).optional(),
    }),
  }),
  z.strictObject({
    id: runId,
    error: z.strictObject({ ...route, code: runId }),
  }),
]);
export type Frame = z.infer<typeof Frame>;
