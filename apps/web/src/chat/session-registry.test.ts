import { afterEach, expect, it, vi } from "vitest";
import type { ChatRun, ChatRunInstruction, Message } from "@neoread/core";
import { api, watchChatRun } from "@neoread/api";
import { startChatTurn } from "./send-turn";
import { clearNextPermission, selectNextPermission, useNextPermission } from "./next-permission";
import {
  getChatSession,
  notifyChatSessionsChanged,
  subscribeChatSessions,
} from "./session-registry";
vi.mock("../diagnostics", () => ({ reportDiagnostic: vi.fn() }));
vi.mock("../store", () => ({
  refreshAIConfig: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@neoread/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@neoread/api")>();
  return {
    ...original,
    api: {
      ...original.api,
      startChatRun: vi.fn(),
      updateChatSession: vi.fn(),
      continueChatRun: vi.fn(),
      chatSession: vi.fn(),
      sessionMessages: vi.fn(),
      cancelChatRun: vi.fn(),
      resolveChatApproval: vi.fn(),
      steerChatRun: vi.fn(),
    },
    watchChatRun: vi.fn(),
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("does not send a prepared question after the reader has cancelled session creation", async () => {
  const controller = new AbortController();
  const starting = startChatTurn({
    draft: { prompt: "cancel before sending" },
    provider: "api",
    reading: { documentId: "first", context: "text", references: [], images: [] },
    signal: controller.signal,
    prepareSession: async () => {
      controller.abort();
      return { id: "cancelled-create", documentId: "first", provider: "api", title: "t", createdAt: "", updatedAt: "" };
    },
  });
  await expect(starting).rejects.toMatchObject({ name: "AbortError" });
  expect(api.startChatRun).not.toHaveBeenCalled();
});

it("shares one in-flight turn across viewers and preserves mixed-focus history on every send", async () => {
  const id = "mixed-focus";
  let history: Message[] = [];
  let run: ChatRun | undefined;
  vi.mocked(api.chatSession).mockImplementation(async () => ({
    id, documentId: "a", title: "mixed", provider: "api", createdAt: "", updatedAt: "", latestRun: run,
  }));
  vi.mocked(api.sessionMessages).mockImplementation(async () => history);
  vi.mocked(api.startChatRun).mockImplementation(async (documentId, sessionId, input) => {
    run = {
      id: `turn-${history.length}`,
      documentId, sessionId, userMessageId: input.userMessageId!,
      provider: input.provider, status: "running", startedAt: "now",
    };
    history = [...history, {
      id: run.userMessageId, documentId, sessionId, role: "user", content: input.prompt, createdAt: "now",
    }];
    return run;
  });
  // The project's ES2022 target predates Promise.withResolvers.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  vi.mocked(watchChatRun).mockImplementation(async (_doc, sessionId, runId, signal, emit) => {
    if (run!.documentId === "b") {
      emit({
        event: "approval",
        data: {
          id: "request", threadId: sessionId, turnId: runId, attemptId: "attempt",
          itemId: "item", name: "bash", args: {}, deadline: new Date(Date.now() + 60_000).toISOString(),
        },
      });
      await gate;
      signal.throwIfAborted();
    }
    history = [...history, {
      id: `answer-${runId}`, documentId: run!.documentId, sessionId,
      role: "assistant", content: runId, createdAt: "now",
    }];
    run = { ...run!, status: "completed" };
    emit({ event: "done", data: { ok: true } });
  });
  const reader = getChatSession(id);
  const workbench = getChatSession(id);
  const listener = vi.fn();
  const unsubscribe = subscribeChatSessions(listener);
  const closeReader = reader.subscribe(() => {});
  const closeWorkbench = workbench.subscribe(() => {});
  try {
    await Promise.all([reader.load(), workbench.load()]);
    expect(api.sessionMessages).toHaveBeenCalledExactlyOnceWith("", id, expect.any(AbortSignal));
    const input = {
      provider: "api", prompt: "repeat", context: "old selection",
      references: [{ text: "quoted", location: { type: "pdf" as const, page: 2 } }],
      readingLocation: { type: "pdf" as const, page: 2 },
      attachments: [], libraries: ["papers" as const], documentIds: ["a", "b"],
    };
    const turn = await startChatTurn({
      draft: {
        prompt: input.prompt, skill: "review",
        files: [{ id: "upload", label: "file", page: 0, file: new File(["memo"], "note.txt") }],
      },
      provider: input.provider,
      webSearch: { provider: "off", url: "", hasKey: false },
      reading: {
        documentId: "a", context: input.context, references: input.references,
        readingLocation: input.readingLocation, images: [{ id: "p2-b1", page: 2, label: "figure" }],
      },
      prepareSession: () => api.chatSession(id),
    });
    await turn?.done;
    const upload = vi.mocked(api.startChatRun).mock.calls[0]?.[2].files?.[0];
    expect(await upload?.text()).toBe("memo");
    expect(api.startChatRun).toHaveBeenNthCalledWith(1, "a", id, expect.objectContaining({
      skill: "review", webSearch: false, context: input.context, readingLocation: input.readingLocation,
      references: input.references, attachments: ["p2-b1"],
    }));
    await workbench.send(input);
    expect(api.startChatRun).toHaveBeenNthCalledWith(2, "", id, expect.objectContaining({
      context: "", references: [], readingLocation: undefined, libraries: ["papers"], documentIds: ["a", "b"],
    }));
    expect(reader.getSnapshot().pending?.phase).toBe("saved");
    const sending = reader.send({ ...input, context: "new selection", focusedDocumentId: "b" });
    closeReader();
    await workbench.load();
    await workbench.send(input);
    await vi.waitFor(() => expect(workbench.getSnapshot().pending?.approvals).toHaveLength(1));
    const request = workbench.getSnapshot().pending!.approvals![0]!.request;
    await Promise.all([
      reader.resolveApproval(request, "approve"),
      workbench.resolveApproval(request, "approve"),
    ]);
    expect(api.resolveChatApproval).toHaveBeenCalledExactlyOnceWith(
      "", id, run!.id, request.id, "approve", expect.any(AbortSignal),
    );
    expect(listener).toHaveBeenCalled();
    expect(workbench.getSnapshot().messages.map((m) => m.documentId)).toEqual(["a", "a", "", ""]);
    history = history.filter((m) => m.documentId !== "a");
    notifyChatSessionsChanged(["a", "a"]);
    expect(reader.getSnapshot().messages.map((m) => m.documentId)).toEqual(["", ""]);
    expect(workbench.getSnapshot().pending?.controller.signal.aborted).toBe(false);
    release();
    await sending;
    expect(api.startChatRun).toHaveBeenCalledTimes(3);
    expect(watchChatRun).toHaveBeenCalledTimes(3);
    expect(workbench.getSnapshot().pending?.phase).toBe("saved");
    expect(reader.getSnapshot().messages.map((m) => m.documentId)).toEqual(["", "", "b", "b"]);
    expect(reader.getSnapshot().pending?.input.focusedDocumentId).toBe("b");
    notifyChatSessionsChanged("b");
    expect(reader.getSnapshot().pending).toBeUndefined();
    expect(workbench.getSnapshot().messages.map((m) => m.documentId)).toEqual(["", ""]);
  } finally {
    release();
    closeReader();
    closeWorkbench();
    unsubscribe();
    reader.dispose();
  }
});

it("keeps an observed controller alive while idle conversations leave the cache", async () => {
  const id = "visible-session";
  const current = getChatSession(id);
  const close = current.subscribe(() => {});
  try {
    const idle = getChatSession("background-0");
    for (let i = 1; i < 26; i++) getChatSession(`background-${i}`);
    expect(getChatSession("background-0")).not.toBe(idle);
    expect(getChatSession(id)).toBe(current);
  } finally {
    close();
  }
});

it("reconnects one run automatically, then continues its checkpoint through the resume endpoint", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  let run: ChatRun | undefined;
  let history: Message[] = [];
  vi.mocked(api.sessionMessages).mockImplementation(async () => history);
  vi.mocked(api.chatSession).mockImplementation(async () => ({
    id: "session",
    documentId: "registry-doc",
    title: "",
    provider: "api",
    createdAt: "",
    updatedAt: "",
    latestRun: run,
  }));
  vi.mocked(api.startChatRun).mockImplementation(
    async (_doc, _session, input) => {
      run = {
        id: "run",
        documentId: "registry-doc",
        sessionId: "session",
        userMessageId: input.userMessageId!,
        provider: "api",
        status: "running",
        startedAt: "now",
      };
      history = [
        {
          id: run.userMessageId,
          documentId: "registry-doc",
          sessionId: "session",
          role: "user",
          content: input.prompt,
          skill: input.skill,
          createdAt: "",
        },
      ];
      return run;
    },
  );
  vi.mocked(watchChatRun)
    .mockImplementationOnce(async (_doc, _session, _run, _signal, emit) => {
      emit({ event: "delta", data: { text: "partial" } });
      throw new Error("disconnected");
    })
    .mockImplementationOnce(async (_doc, _session, _run, _signal, emit) => {
      emit({ event: "delta", data: { text: "partial" } });
      run = { ...run!, status: "failed", resumable: true };
      emit({ event: "error", data: { error: "502" } });
      throw new Error("502");
    })
    .mockImplementationOnce(async (_doc, _session, _run, _signal, emit) => {
      emit({ event: "delta", data: { text: "continued" } });
      history.push({
        id: "answer",
        documentId: "registry-doc",
        sessionId: "session",
        role: "assistant",
        content: "continued",
        createdAt: "",
      });
      run = { ...run!, status: "completed", resumable: false };
      emit({ event: "done", data: { ok: true } });
    });
  vi.mocked(api.continueChatRun).mockImplementation(async () => {
    run = { ...run!, status: "running", resumable: false };
    return run;
  });
  const session = getChatSession("session");
  await session.load();
  const sending = session.send({
    focusedDocumentId: "registry-doc",
    provider: "api",
    prompt: "question",
    skill: "review",
    context: "",
    references: [],
    attachments: [],
  });
  await vi.advanceTimersByTimeAsync(1000);
  await sending;
  expect(api.startChatRun).toHaveBeenCalledOnce();
  expect(api.startChatRun).toHaveBeenCalledWith(
    "registry-doc",
    "session",
    expect.objectContaining({ prompt: "question", skill: "review" }),
  );
  expect(watchChatRun).toHaveBeenCalledTimes(2);
  expect(session.getSnapshot().pending?.content).toBe("partial");
  expect(session.getSnapshot().pending?.resumable).toBe(true);
  selectNextPermission(await api.chatSession("session"), {
    workPermission: "full-access", workDirectory: "/books", trustedDirectory: "/books",
  });
  await session.continueRun();
  expect(api.updateChatSession).not.toHaveBeenCalled();
  expect(useNextPermission.getState().session?.workPermission).toBe("full-access");
  clearNextPermission("session");
  expect(api.startChatRun).toHaveBeenCalledOnce();
  expect(api.continueChatRun).toHaveBeenCalledWith(
    "",
    "session",
    "run",
  );
  expect(history.filter((m) => m.role === "user")).toHaveLength(1);
  expect(history[0]?.skill).toBe("review");
  expect(session.getSnapshot().pending?.content).toBe("continued");
  session.dispose();
});

it.each(["unassigned", "changed", "reverted", "save-failed"])(
  "checks deferred workspace consent before an independent send: %s",
  async (scenario) => {
    const id = `consent-${scenario}`;
    const record = {
      id, documentId: "", title: "", provider: "api", createdAt: "", updatedAt: "",
      workPermission: "default" as const,
    };
    vi.mocked(api.sessionMessages).mockResolvedValue([]);
    vi.mocked(api.chatSession).mockResolvedValue(record);
    const session = getChatSession(id);
    await session.load();
    selectNextPermission(record, {
      workPermission: "full-access", workDirectory: "/books", trustedDirectory: "/books",
    });
    if (scenario === "changed") vi.mocked(api.chatSession).mockResolvedValue({ ...record, workDirectory: "/other" });
    if (scenario === "reverted") selectNextPermission(record, { workPermission: "default" });
    if (scenario === "save-failed") vi.mocked(api.updateChatSession).mockRejectedValueOnce(new Error("permission denied"));
    else vi.mocked(api.updateChatSession).mockResolvedValue(record);
    vi.mocked(api.startChatRun).mockRejectedValue(new Error("offline"));
    await session.send({ provider: "api", prompt: "next", context: "", references: [], attachments: [] });
    if (scenario === "changed" || scenario === "save-failed") expect(api.startChatRun).not.toHaveBeenCalled();
    else expect(api.startChatRun).toHaveBeenCalledOnce();
    if (scenario === "unassigned" || scenario === "save-failed") {
      expect(api.updateChatSession).toHaveBeenCalledExactlyOnceWith("", id, {
        workPermission: "full-access", workExtensions: false,
        workDirectory: "/books", trustedDirectory: "/books",
      });
    } else expect(api.updateChatSession).not.toHaveBeenCalled();
    expect(!!useNextPermission.getState()[id]).toBe(scenario === "save-failed");
    clearNextPermission(id);
    session.dispose();
  },
);

it.each(["steer-document", ""])(
  "keeps a supplement in the active turn with one run and stream (%j)",
  async (documentId) => {
    const sessionId = `steer-session-${documentId}`;
    const startedAt = "2026-12-07T15:29:58Z";
    const finishedAt = "2026-12-07T15:37:57Z";
    let run: ChatRun | undefined;
    let history: Message[] = [];
    // The first instruction flush publishes the buffered draft without a paint.
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.mocked(api.sessionMessages).mockImplementation(async () => history);
    vi.mocked(api.chatSession).mockImplementation(async () => ({
      id: sessionId,
      documentId,
      title: "",
      provider: "api",
      createdAt: startedAt,
      updatedAt: startedAt,
      latestRun: run,
    }));
    vi.mocked(api.startChatRun).mockImplementation(async (_doc, _session, input) => {
      run = {
        id: "active-run",
        documentId,
        sessionId,
        userMessageId: input.userMessageId!,
        provider: "api",
        status: "running",
        startedAt,
      };
      history = [{
        id: run.userMessageId,
        documentId,
        sessionId,
        role: "user",
        content: input.prompt,
        createdAt: startedAt,
      }];
      return run;
    });
    let emit!: Parameters<typeof watchChatRun>[4];
    let disconnect!: () => void;
    const stream = new Promise<void>((resolve) => {
      disconnect = resolve;
    });
    let attached!: () => void;
    const watching = new Promise<void>((resolve) => {
      attached = resolve;
    });
    vi.mocked(watchChatRun).mockImplementation(
      async (_doc, _session, _run, _signal, receive) => {
        emit = receive;
        emit({ event: "draft", data: { text: "partial draft", reset: false } });
        attached();
        await stream;
      },
    );
    let acknowledge!: () => void;
    const post = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    let applied!: ChatRunInstruction;
    vi.mocked(api.steerChatRun).mockImplementation(
      async (_doc, _session, _run, instruction) => {
        applied = { ...instruction, status: "applied" };
        if (!documentId) {
          emit({ event: "run_instruction", data: applied });
          emit({ event: "run_instruction", data: applied });
        }
        await post;
        return { ...instruction, status: "queued" };
      },
    );
    const session = getChatSession(sessionId);
    await session.load();
    await expect(session.sendInstruction("too early")).rejects.toThrow();
    const sending = session.send({
      focusedDocumentId: documentId,
      provider: "api",
      prompt: "original",
      context: "",
      references: [],
      attachments: [],
    });
    await watching;
    const otherViewer = getChatSession(sessionId);
    const supplement = otherViewer.sendInstruction("  include citations  ");
    const duplicate = session.sendInstruction("include citations");
    expect(api.steerChatRun).toHaveBeenCalledWith(
      "",
      sessionId,
      "active-run",
      { id: expect.stringMatching(/^[0-9a-f]{32}$/), text: "include citations" },
      expect.any(AbortSignal),
    );
    if (!documentId) {
      expect(session.getSnapshot().pending).toMatchObject({
        draft: "partial draft",
        run: { instructions: [applied] },
      });
    }
    acknowledge();
    await Promise.all([supplement, duplicate]);
    if (documentId) {
      expect(session.getSnapshot().pending).toMatchObject({
        draft: "partial draft",
        run: { instructions: [{ ...applied, status: "queued" }] },
      });
      emit({ event: "run_instruction", data: applied });
    }
    expect(session.getSnapshot().pending?.run?.instructions).toEqual([applied]);

    run = { ...run!, status: "completed", finishedAt, instructions: [applied] };
    history.push({
      id: "final-answer",
      documentId,
      sessionId,
      role: "assistant",
      content: "answer",
      createdAt: finishedAt,
    });
    emit({ event: "done", data: { ok: true } });
    disconnect();
    await expect(session.sendInstruction("too late")).rejects.toThrow();
    await sending;
    expect(api.startChatRun).toHaveBeenCalledOnce();
    expect(api.steerChatRun).toHaveBeenCalledOnce();
    expect(watchChatRun).toHaveBeenCalledOnce();
    expect(session.getSnapshot().messages).toMatchObject([
      { content: "original", chatRun: { finishedAt, instructions: [applied] } },
      { content: "answer", role: "assistant" },
    ]);
    session.dispose();
  },
);

it("cancels a continuation accepted after the viewer was stopped", async () => {
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  let run: ChatRun = {
    id: "pending-run",
    documentId: "cancel-doc",
    sessionId: "cancel-session",
    userMessageId: "question",
    provider: "api",
    status: "failed",
    resumable: true,
    startedAt: "now",
  };
  vi.mocked(api.sessionMessages).mockResolvedValue([
    {
      id: "question",
      documentId: "cancel-doc",
      sessionId: "cancel-session",
      role: "user",
      content: "question",
      createdAt: "now",
    },
  ]);
  vi.mocked(api.chatSession).mockImplementation(async () => ({
    id: "cancel-session",
    documentId: "cancel-doc",
    title: "",
    provider: "api",
    createdAt: "",
    updatedAt: "",
    latestRun: run,
  }));
  vi.mocked(watchChatRun).mockImplementation(
    async (_doc, _session, _run, _signal, emit) => {
      emit({ event: "error", data: { error: "502" } });
    },
  );
  let accepted!: (run: ChatRun) => void;
  vi.mocked(api.continueChatRun).mockImplementation(
    () =>
      new Promise((resolve) => {
        accepted = resolve;
      }),
  );
  vi.mocked(api.cancelChatRun).mockImplementation(async () => {
    run = { ...run, status: "cancelled", resumable: true };
    return { ok: true };
  });
  const session = getChatSession("cancel-session");
  await session.load();
  await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(false));
  const continuing = session.continueRun();
  await vi.waitFor(() => expect(api.continueChatRun).toHaveBeenCalledOnce());
  session.cancel();
  expect(session.getSnapshot().pending?.controller.signal.aborted).toBe(true);
  expect(api.cancelChatRun).not.toHaveBeenCalled();
  accepted({ ...run, status: "running", resumable: false });
  await continuing;
  await vi.waitFor(() =>
    expect(api.cancelChatRun).toHaveBeenCalledWith(
      "",
      "cancel-session",
      "pending-run",
    ),
  );
  expect(watchChatRun).toHaveBeenCalledOnce();
  expect(api.startChatRun).not.toHaveBeenCalled();
  session.dispose();
});

it("preserves a continuation 409 instead of replacing it with a failed status lookup", async () => {
  const { RequestError } = await import("@neoread/api");
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const run: ChatRun = {
    id: "binding-run",
    documentId: "binding-doc",
    sessionId: "binding-session",
    userMessageId: "question",
    provider: "api",
    status: "failed",
    resumable: true,
    startedAt: "now",
  };
  let rejected = false;
  vi.mocked(api.sessionMessages).mockResolvedValue([
    {
      id: "question",
      documentId: "binding-doc",
      sessionId: "binding-session",
      role: "user",
      content: "question",
      createdAt: "now",
    },
  ]);
  vi.mocked(api.chatSession).mockImplementation(async () => {
    if (rejected) throw new Error("status temporarily offline");
    return {
      id: "binding-session",
      documentId: "binding-doc",
      title: "",
      provider: "api",
      createdAt: "",
      updatedAt: "",
      latestRun: run,
    };
  });
  vi.mocked(watchChatRun).mockImplementation(
    async (_doc, _session, _run, _signal, emit) => {
      emit({ event: "error", data: { error: "502" } });
    },
  );
  vi.mocked(api.continueChatRun).mockImplementation(async () => {
    rejected = true;
    throw new RequestError(
      "模型配置已改变，请重新生成。",
      undefined,
      undefined,
      409,
    );
  });
  const session = getChatSession("binding-session");
  await session.load();
  await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(false));
  await session.continueRun();
  expect(session.getSnapshot().pending).toMatchObject({
    continuationRejected: true,
    resumable: false,
    error: "模型配置已改变，请重新生成。",
  });
  expect(session.getSnapshot().pending?.notice).toContain("模型配置已改变");
  expect(api.continueChatRun).toHaveBeenCalledOnce();
  session.dispose();
});
