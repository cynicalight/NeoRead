import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, RequestError } from "@neoread/api";
import type {
  ChatRun,
  LibraryChatScope,
  LibraryChatSession,
  Message,
} from "@neoread/core";
import { LibraryChats } from "../chat/useLibraryChat";
import { sameLibraryScope } from "../chat/library-chat-drafts";

const folder: LibraryChatScope = { mode: "filtered", folder: "Methods" };
const all: LibraryChatScope = { mode: "all" };
function saved(id: string, scope = all): LibraryChatSession {
  return {
    id,
    title: id,
    scope,
    provider: "api",
    createdAt: "",
    updatedAt: "",
  };
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.spyOn(api, "libraryChatSessions").mockResolvedValue([]);
  vi.spyOn(api, "libraryChatMessages").mockResolvedValue({
    messages: [],
    latestRun: null,
  });
  vi.spyOn(api, "createLibraryChatSession").mockImplementation(
    async (input) => ({
      ...saved(input!.id!, input?.scope),
      title: input?.title || "新会话",
    }),
  );
  vi.spyOn(api, "deleteLibraryChatSession").mockResolvedValue({ ok: true });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("sends a checkpoint follow-up separately and keeps provider switching unavailable in the library", async () => {
  const chats = new LibraryChats();
  vi.mocked(api.libraryChatSessions).mockResolvedValue([saved("s")]);
  vi.mocked(api.libraryChatMessages).mockResolvedValue({
    messages: [
      {
        id: "q",
        documentId: "",
        sessionId: "s",
        role: "user",
        content: "Original question",
        createdAt: "",
      },
    ],
    latestRun: {
      id: "run",
      documentId: "",
      sessionId: "s",
      userMessageId: "q",
      provider: "api",
      status: "failed",
      startedAt: "",
      resumable: true,
    },
  });
  vi.spyOn(api, "streamLibraryChatRun").mockImplementation(
    async (_id, _signal, emit) => {
      emit({ event: "error", data: { error: "Interrupted" } });
    },
  );
  const post = vi
    .spyOn(api, "streamLibraryChat")
    .mockRejectedValue(
      new RequestError("API 配置或模型已改变", undefined, undefined, 409),
    );
  await chats.refresh();
  chats.select("s");
  const session = chats.store.getState().session;
  await vi.waitFor(() =>
    expect(session.getSnapshot().pending?.resumable).toBe(true),
  );
  await session.continueRun({ prompt: "Use the saved evidence" });
  expect(post.mock.calls[0][1]).toEqual({
    continueRunId: "run",
    continuationPrompt: "Use the saved evidence",
  });
  expect(session.getSnapshot().pending?.configSwitchAvailable).toBeFalsy();
  await session.continueRun({ allowProviderSwitch: true });
  expect(post).toHaveBeenCalledOnce();
});

it("keeps one local composer as sidebar filters change, and lists all persisted sessions", async () => {
  const chats = new LibraryChats();
  vi.mocked(api.libraryChatSessions).mockResolvedValue([
    saved("a"),
    saved("b", folder),
  ]);
  await chats.refresh();
  const { composerKey, current } = chats.store.getState();
  chats.setSidebarScope(folder);
  expect(chats.store.getState()).toMatchObject({
    current: { id: current.id, scope: folder },
    composerKey,
    isDraft: true,
  });
  expect(chats.store.getState().sessions.map((s) => s.id)).toEqual([
    current.id,
    "a",
    "b",
  ]);
  expect(api.createLibraryChatSession).not.toHaveBeenCalled();
  chats.select("a");
  chats.setSidebarScope(all);
  expect(chats.store.getState().sessions.map((s) => s.id)).toEqual([
    current.id,
    "a",
    "b",
  ]);
  chats.newDraft();
  expect(chats.store.getState()).toMatchObject({
    composerKey,
    current: { scope: all },
  });
  await chats.updateScope(folder);
  await chats.rename(current.id, "Methods review");
  expect(api.createLibraryChatSession).toHaveBeenCalledOnce();
  expect(chats.store.getState()).toMatchObject({
    isDraft: false,
    composerKey,
    current: { title: "Methods review", scope: folder },
  });
});

it("PATCHes a persisted scope before allowing another turn and keeps it across category changes", async () => {
  const chats = new LibraryChats();
  vi.mocked(api.libraryChatSessions).mockResolvedValue([saved("a", folder)]);
  await chats.refresh();
  chats.select("a");
  const changed = deferred<LibraryChatSession>();
  const update = vi
    .spyOn(api, "updateLibraryChatSession")
    .mockReturnValue(changed.promise);
  const stream = vi.spyOn(api, "streamLibraryChat");
  const patch = chats.updateScope(all);
  await chats.send({ question: "Which papers?", provider: "api" });
  expect(stream).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledWith("a", { scope: all });
  expect(chats.store.getState().updatingScope).toBe(true);
  changed.resolve(saved("a", all));
  await patch;
  chats.setSidebarScope(folder);
  expect(chats.store.getState()).toMatchObject({
    updatingScope: false,
    current: { scope: all },
  });
  expect(
    sameLibraryScope(
      { mode: "custom", documentIds: ["b", "a"], label: "Papers" },
      { documentIds: ["a", "b"], mode: "custom" },
    ),
  ).toBe(true);
});

it.each(["select", "close", "timeout"] as const)(
  "releases a stalled create on %s and cleans a late server response",
  async (action) => {
    vi.useFakeTimers();
    const chats = new LibraryChats();
    const close = chats.mount();
    vi.mocked(api.libraryChatSessions).mockResolvedValue([saved("other")]);
    await chats.refresh();
    const late = deferred<LibraryChatSession>();
    vi.mocked(api.createLibraryChatSession).mockReturnValue(late.promise);
    const accepted = vi.fn();
    const sending = chats.send(
      { question: "Keep draft", provider: "api" },
      accepted,
    );
    const [request, signal] = vi.mocked(api.createLibraryChatSession).mock
      .calls[0];
    const key = chats.store.getState().composerKey;
    if (action === "select") chats.select("other");
    if (action === "close") close();
    if (action === "timeout") {
      const rejected = expect(sending).rejects.toThrow("创建会话超时");
      await vi.advanceTimersByTimeAsync(15_000);
      await rejected;
    } else await sending;
    expect(signal?.aborted).toBe(true);
    expect(chats.store.getState().creating).toBe(false);
    expect(api.deleteLibraryChatSession).toHaveBeenCalledWith(
      request!.id,
      request!.creationToken,
    );
    late.resolve(saved(request!.id!));
    await vi.advanceTimersByTimeAsync(0);
    expect(accepted).not.toHaveBeenCalled();
    if (action === "select")
      expect(chats.store.getState().current.id).toBe("other");
    else expect(chats.store.getState().composerKey).toBe(key);
    close();
  },
);

it("reconciles an aborted POST that became visible after the first cleanup attempt", async () => {
  const chats = new LibraryChats();
  vi.mocked(api.createLibraryChatSession).mockReturnValue(
    new Promise(() => {}),
  );
  vi.mocked(api.deleteLibraryChatSession).mockRejectedValueOnce(
    new RequestError("missing", undefined, undefined, 404),
  );
  const sending = chats.send({ question: "q", provider: "api" });
  const [request] = vi.mocked(api.createLibraryChatSession).mock.calls[0];
  chats.stop();
  await sending;
  vi.mocked(api.libraryChatSessions)
    .mockResolvedValueOnce([saved(request!.id!), saved("other")])
    .mockResolvedValue([saved("other")]);
  await chats.refresh();
  expect(api.deleteLibraryChatSession).toHaveBeenCalledTimes(2);
  expect(chats.store.getState().sessions.map((s) => s.id)).not.toContain(
    request!.id,
  );
  expect(chats.store.getState().sessions.map((s) => s.id)).toContain("other");
});

it("sends the structured turn exactly once and matches its canonical history even for repeated questions", async () => {
  const chats = new LibraryChats();
  const history: Message[] = [];
  const sessions: LibraryChatSession[] = [];
  vi.mocked(api.libraryChatSessions).mockResolvedValue(sessions);
  vi.mocked(api.createLibraryChatSession).mockImplementation(async (input) => {
    sessions.push(saved(input!.id!, input?.scope));
    return sessions[0];
  });
  let latestRun: ChatRun | null = null;
  vi.mocked(api.libraryChatMessages).mockImplementation(async () => ({
    messages: [...history],
    latestRun,
  }));
  const stream = vi
    .spyOn(api, "streamLibraryChat")
    .mockImplementation(async (id, request, _, emit) => {
      history.push(
        {
          sessionId: id,
          id: request.userMessageId!,
          documentId: "",
          role: "user",
          content: request.question!,
          skill: request.skill,
          mentions: request.mentions,
          createdAt: "",
        },
        {
          sessionId: id,
          id: "answer-" + request.userMessageId,
          documentId: "",
          role: "assistant",
          content: "Answer " + String(history.length),
          createdAt: "",
        },
      );
      latestRun = {
        id: "run",
        documentId: "",
        sessionId: id,
        userMessageId: request.userMessageId!,
        provider: "api",
        status: "completed",
        startedAt: "",
      };
      emit({ event: "done", data: { ok: true } });
    });
  const turn = {
    question: "Compare",
    provider: "api",
    mentions: [{ kind: "tag" as const, value: "ml", label: "ML" }],
    skill: "review",
    webSearch: true,
    effort: "high" as const,
  };
  const accepted = vi.fn();
  const key = chats.store.getState().composerKey;
  await chats.send(turn, accepted);
  await chats.send(turn, accepted);
  expect(accepted).toHaveBeenCalledTimes(2);
  expect(api.createLibraryChatSession).toHaveBeenCalledOnce();
  expect(stream).toHaveBeenCalledTimes(2);
  expect(stream.mock.calls[0][1]).toMatchObject({
    question: "Compare",
    mentions: turn.mentions,
    skill: "review",
    effort: "high",
    webSearch: true,
    userMessageId: history[0].id,
  });
  expect(history[0].id).not.toBe(history[2].id);
  expect(chats.store.getState().composerKey).toBe(key);
  const chat = chats.store.getState().session.getSnapshot();
  expect(chat.pending).toMatchObject({
    phase: "saved",
    savedId: history[3].id,
  });
  expect(chat.messages).toHaveLength(4);
});

it("reattaches the current run on selection and stops it via the library endpoint", async () => {
  const chats = new LibraryChats();
  vi.mocked(api.libraryChatSessions).mockResolvedValue([saved("s")]);
  const latestRun: ChatRun = {
    id: "run",
    sessionId: "s",
    documentId: "",
    userMessageId: "q",
    provider: "api",
    status: "running",
    startedAt: "",
  };
  vi.mocked(api.libraryChatMessages).mockResolvedValue({
    messages: [
      {
        id: "q",
        sessionId: "s",
        documentId: "",
        role: "user",
        content: "Q",
        createdAt: "",
      },
    ],
    latestRun,
  });
  const replay = vi
    .spyOn(api, "streamLibraryChatRun")
    .mockImplementation(
      async (_, signal) =>
        new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        ),
    );
  const stop = vi.spyOn(api, "stopLibraryChat").mockResolvedValue({ ok: true });
  await chats.refresh();
  chats.select("s");
  await vi.waitFor(() => expect(replay).toHaveBeenCalledOnce());
  chats.stop();
  expect(stop).toHaveBeenCalledWith("s", expect.any(AbortSignal));
  expect(replay.mock.calls[0][1].aborted).toBe(true);
});

it("keeps explicitly mentioned papers in the scope of subsequent questions after escalation", async () => {
  const chats = new LibraryChats();
  await chats.launchDraft({
    scope: { mode: "custom", documentIds: ["a"] },
    mentions: ["a", "b"].map((id) => ({ kind: "document", id, label: id })),
  });
  const draft = chats.store.getState().current;
  await chats.rename(draft.id, "Comparison");
  expect(chats.store.getState().current.scope.documentIds).toEqual(["a", "b"]);
  expect(api.createLibraryChatSession).toHaveBeenCalledWith(
    expect.objectContaining({ scope: { mode: "custom", documentIds: ["a", "b"] } }),
    expect.anything(),
  );
});
