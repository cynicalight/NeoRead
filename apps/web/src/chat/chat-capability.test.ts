import { afterEach, expect, it, vi } from "vitest";
import { api, watchChatRun } from "@neoread/api";
import type { AIConfig } from "@neoread/core";
import { useReaderStore, refreshAIConfig } from "../store";
import { getChatSession } from "./session-registry";

vi.mock("@neoread/api", () => ({
  randomUUID: () => crypto.randomUUID(),
  api: {
    sessionMessages: vi.fn().mockResolvedValue([]),
    chatSession: vi.fn(async (id: string) => ({ id })),
    startChatRun: vi.fn(),
    aiConfig: vi.fn(),
  },
  watchChatRun: vi.fn(),
}));
const config: AIConfig = {
  primary: "codex",
  models: {},
  capabilities: {},
  api: { url: "", model: "", hasKey: false },
  textAPI: { url: "", model: "", hasKey: false },
  imageAPI: { url: "", model: "", hasKey: false },
};
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it.each([false, true])(
  "refreshes persisted capabilities after chat, including thrown failures: %s",
  async (fails) => {
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) =>
      setTimeout(callback, 0),
    );
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    useReaderStore.setState({ aiConfig: config });
    const failed = {
      ...config,
      capabilities: {
        codex: {
          text: false,
          vision: false,
          checkedAt: "2026-10-05",
          error: "Agent 调用失败",
        },
      },
    };
    vi.mocked(api.aiConfig).mockResolvedValue(failed);
    vi.mocked(api.startChatRun).mockImplementation(async (documentId, sessionId, input) => ({
      id: "run",
      documentId,
      sessionId,
      userMessageId: input.userMessageId!,
      provider: input.provider,
      status: "running" as const,
      startedAt: "now",
    }));
    vi.mocked(watchChatRun).mockImplementationOnce(async (_doc, _session, _run, _signal, emit) => {
      if (fails) {
        emit({ event: "error", data: { error: "failed" } });
        throw new Error("failed");
      }
      emit({ event: "done", data: { ok: true } });
    });
    const session = getChatSession(`capability-${fails}`);
    await session.load();
    await session.send({
      focusedDocumentId: "doc",
      provider: "codex",
      prompt: "test",
      context: "",
      references: [],
      attachments: [],
    });
    expect(useReaderStore.getState().aiConfig).toEqual(failed);
    session.dispose();
  },
);
it("does not overwrite a concurrent settings change with an older refresh", async () => {
  useReaderStore.setState({ aiConfig: config });
  let finish!: (value: AIConfig) => void;
  vi.mocked(api.aiConfig).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const request = refreshAIConfig();
  const newer = { ...config, primary: "claude" };
  useReaderStore.getState().setAIConfig(newer);
  finish(config);
  await request;
  expect(useReaderStore.getState().aiConfig).toBe(newer);
});
