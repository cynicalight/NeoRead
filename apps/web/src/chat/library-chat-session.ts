import { api } from "@neoread/api";
import { ChatSession, type ChatTransport } from "./chat-session";
import { watchRunWithReconnect } from "./run-stream";

export function libraryChatSession(
  id: string,
  empty = false,
  onAdmission?: () => void,
) {
  const history = (signal?: AbortSignal) =>
    api.libraryChatMessages(id, signal ?? AbortSignal.timeout(15_000));
  const latestRun = async (signal?: AbortSignal) =>
    (await history(signal)).latestRun ?? undefined;
  const post: typeof api.streamLibraryChat = (
    sessionId,
    request,
    signal,
    emit,
  ) => {
    let admitted = false;
    return api.streamLibraryChat(sessionId, request, signal, (event) => {
      if (!admitted) {
        admitted = true;
        onAdmission?.();
      }
      emit(event);
    });
  };
  const io: ChatTransport = {
    history,
    messages: async (_, signal) => (await history(signal)).messages,
    latestRun,
    stream: (_, input, signal, emit, regenerate) =>
      post(
        id,
        {
          question: input.prompt,
          userMessageId: input.userMessageId,
          mentions: input.mentions,
          skill: input.skill,
          effort: input.effort,
          webSearch: input.webSearch,
          regenerate: regenerate || undefined,
        },
        signal,
        emit,
      ),
    resume: (run, signal, emit) =>
      watchRunWithReconnect(
        run,
        signal,
        emit,
        (active, abort, receive) =>
          api.streamLibraryChatRun(active.id, abort, receive),
        () => latestRun(signal),
      ),
    continueRun: (run, signal, emit, options) =>
      post(
        id,
        {
          continueRunId: run.id,
          ...(options?.prompt ? { continuationPrompt: options.prompt } : {}),
        },
        signal,
        emit,
      ),
    steer: async (text) => {
      const active = await latestRun();
      if (!active || active.status !== "running")
        throw new Error("当前没有运行中的回答");
      await api.steerChatRun(active.id, text);
    },
    cancel: () => api.stopLibraryChat(id, AbortSignal.timeout(15_000)),
  };
  // Library messages and runs carry an empty documentId and their real sessionId.
  return new ChatSession("", io, id, empty);
}
