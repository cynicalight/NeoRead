import { api, RequestError, watchChatRun } from "@neoread/api";
import type { ChatRun } from "@neoread/core";
import { ChatSession, type ChatTransport } from "./chat-session";
import { refreshAIConfig } from "../store";
import { applyNextPermission, useNextPermission } from "./next-permission";
import { sameChatRun, watchRunWithReconnect } from "./run-stream";
import { t } from "../i18n";

const catalogListeners = new Set<() => void>();

export function subscribeChatSessions(listener: () => void) {
  catalogListeners.add(listener);
  return () => {
    catalogListeners.delete(listener);
  };
}

/** Pass document IDs only after an explicit, successful clearChat purge. */
export function notifyChatSessionsChanged(cleared?: string | readonly string[]) {
  if (cleared?.length) {
    const ids = new Set(typeof cleared === "string" ? [cleared] : cleared);
    for (const session of sessions.values()) session.clearDocumentTurns(ids);
  }
  for (const listener of catalogListeners) listener();
}

const sessions = new Map<string, ChatSession>();
/** Viewer lifetime is independent of run lifetime. Active stores are never evicted. */
export function getChatSession(sessionId: string): ChatSession {
  const existing = sessions.get(sessionId);
  if (existing) return existing;
  let starting: Promise<ChatRun> | undefined;
  const latestRun = async (signal?: AbortSignal) => {
    const record = await api.chatSession(
      sessionId,
      signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000),
    );
    if (record.id !== sessionId || (record.latestRun && record.latestRun.sessionId !== sessionId))
      throw new Error(t("回答状态已更新，请重新加载对话。"));
    return record.latestRun;
  };
  const watch: NonNullable<ChatTransport["resume"]> = (active, signal, emit) =>
    watchRunWithReconnect(
      active,
      signal,
      emit,
      (current, abort, receive) =>
        watchChatRun("", sessionId, current.id, abort, receive),
      () => latestRun(signal),
    );
  const io: ChatTransport = {
    messages: (signal) => api.sessionMessages("", sessionId, signal),
    latestRun,
    replay: (active, signal, emit) =>
      watchChatRun("", sessionId, active.id, signal, emit),
    resume: async (active, signal, emit) => {
      try {
        await watch(active, signal, emit);
      } finally {
        if (active.status === "running") notifyChatSessionsChanged();
      }
    },
    continueRun: async (active, signal, emit, accepted) => {
      // Let the POST acceptance resolve before server cancellation, just like a new run.
      // Aborting the viewer stream must not hide a successfully accepted continuation.
      starting = api
        .continueChatRun("", sessionId, active.id)
        .catch(async (error) => {
          // The accepted continuation can outlive a lost POST response; only attach,
          // never issue another continuation or create a new question automatically.
          if (
            signal.aborted ||
            (error instanceof RequestError && error.status === 409)
          )
            throw error;
          const accepted = await latestRun();
          if (
            accepted && sameChatRun(active, accepted) &&
            (accepted.status === "running" || accepted.status === "completed")
          )
            return accepted;
          throw error;
        })
        .then((result) => {
          if (!sameChatRun(active, result))
            throw new Error(t("回答状态已更新，请重新加载对话。"));
          return result;
        });
      try {
        const run = await starting;
        accepted(run);
        notifyChatSessionsChanged();
        await watch(run, signal, emit);
      } finally {
        starting = undefined;
        notifyChatSessionsChanged();
      }
    },
    stream: async (focusedDocumentId, input, signal, emit, accepted) => {
      const choice = useNextPermission.getState()[sessionId];
      if (choice) {
        await applyNextPermission(sessionId, choice, signal);
        notifyChatSessionsChanged();
        signal.throwIfAborted();
      }
      const files: File[] = [];
      const attachments: string[] = [];
      for (const item of input.attachments) {
        if (item.file) files.push(item.file);
        else attachments.push(item.id);
      }
      starting = api
        .startChatRun(focusedDocumentId, sessionId, {
          ...input,
          attachments,
          ...(files.length && { files }),
        })
        .catch(async (error) => {
          // POST may have been accepted before its response was lost. Query by
          // stable question ID; never retry the POST automatically.
          const accepted = await latestRun();
          if (accepted && accepted.userMessageId === input.userMessageId)
            return accepted;
          throw error;
        })
        .then((result) => {
          if (
            result.sessionId !== sessionId ||
            result.userMessageId !== input.userMessageId ||
            result.documentId !== focusedDocumentId
          ) throw new Error(t("回答状态已更新，请重新加载对话。"));
          return result;
        });
      try {
        const run = await starting;
        accepted(run);
        notifyChatSessionsChanged();
        await watch(run, signal, emit);
      } finally {
        starting = undefined;
        notifyChatSessionsChanged();
        if (!signal.aborted) void refreshAIConfig().catch(() => {});
      }
    },
    resolveApproval: (active, id, decision, signal) =>
      api.resolveChatApproval("", sessionId, active.id, id, decision, signal),
    steer: (active, instruction, signal) =>
      api.steerChatRun("", sessionId, active.id, instruction, signal),
    cancel: async (input, run) => {
      // A lost POST response can leave only the saved question identity.
      // Never stop a newer question submitted by another client.
      const active = starting ? await starting : (run ?? await latestRun());
      if (active && active.userMessageId === input.userMessageId &&
          active.documentId === (input.focusedDocumentId ?? ""))
        await api.cancelChatRun("", sessionId, active.id);
    },
  };
  const session = new ChatSession(io, sessionId);
  sessions.set(sessionId, session);
  if (sessions.size > 24) {
    for (const [oldKey, old] of sessions) {
      if (oldKey !== sessionId && old.idle) {
        old.dispose();
        sessions.delete(oldKey);
        break;
      }
    }
  }
  return session;
}
