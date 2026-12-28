import type { DocumentChatSession, ImageAttachment, WebSearchConfig } from "@neoread/core";
import { toast } from "sonner";
import { t } from "../i18n";
import type { ChatDraft } from "./chat-draft";
import { formatPromptWithAnswerQuote } from "./answer-selection";
import { prepareChatFiles } from "./chat-files";
import type { ChatInput, ChatSession } from "./chat-session";
import { getChatSession } from "./session-registry";
import { webSearchEnabled } from "./web-search";

type ReadingSnapshot = Pick<ChatInput, "context" | "references" | "readingLocation"> & {
  documentId: string;
  images: ImageAttachment[];
};

// Preparation ends when the session takes ownership of the run. The reader
// may await its saved answer; the workbench must remain free to start other tasks.
export async function startChatTurn({
  draft, provider, webSearch, reading, prepareSession, signal,
}: {
  draft: ChatDraft;
  provider: string;
  webSearch?: WebSearchConfig;
  reading?: ReadingSnapshot;
  prepareSession: () => Promise<DocumentChatSession>;
  signal?: AbortSignal;
}) {
  const { files, skill, answerQuote } = draft;
  const images = reading?.images;
  const trimmed = draft.prompt.trim();
  let prompt = reading ? draft.prompt : trimmed;
  if (!trimmed) {
    if (files?.length) prompt = t("请分析这些附件。");
    else if (images?.length) prompt = t("解释一下这张图或公式。");
    else return;
  }
  prompt = formatPromptWithAnswerQuote(prompt, answerQuote);

  // Invalid files must not create a session or consume the draft.
  signal?.throwIfAborted();
  let attachments: ChatInput["attachments"] = images ?? [];
  if (files?.length) {
    const uploads = await prepareChatFiles(files, reading?.context);
    signal?.throwIfAborted();
    attachments = images?.length ? [...images, ...uploads] : uploads;
  }
  const { id } = await prepareSession();
  signal?.throwIfAborted();
  const session = getChatSession(id);
  session.activate();
  if (!session.getSnapshot().loaded) await session.load();
  signal?.throwIfAborted();
  const state = session.getSnapshot();
  if (state.busy) return;
  if (!state.loaded) throw new Error(reading ? t("对话还没加载好，请重试。") : t("无法读取任务会话，请重试。"));

  const done = session.send({
    provider, prompt, skill,
    webSearch: webSearchEnabled(provider, webSearch),
    focusedDocumentId: reading?.documentId,
    context: reading?.context ?? "",
    references: reading?.references ?? [],
    readingLocation: reading?.readingLocation,
    attachments,
  });
  return { id, session, done };
}

// A draft may have been edited while files were being prepared.
export function clearSentText<T extends ChatDraft>(current: T, sent: ChatDraft): T {
  return {
    ...current,
    prompt: current.prompt === sent.prompt ? "" : current.prompt,
    skill: current.skill === sent.skill ? undefined : current.skill,
    answerQuote: current.answerQuote === sent.answerQuote ? undefined : current.answerQuote,
  };
}

// Steering instructions send prompt + answerQuote without touching skill/files;
// clear each field independently in case the user edited the text while in flight.
export function clearSentInstruction<T extends ChatDraft>(
  current: T,
  sent: Pick<ChatDraft, "prompt" | "answerQuote">,
): T {
  const clearPrompt = current.prompt === sent.prompt;
  const clearAnswerQuote = current.answerQuote === sent.answerQuote;
  if (!clearPrompt && !clearAnswerQuote) return current;
  return {
    ...current,
    prompt: clearPrompt ? "" : current.prompt,
    answerQuote: clearAnswerQuote ? undefined : current.answerQuote,
  };
}

export async function sendChatInstruction(
  session: ChatSession,
  prompt: string,
  setPending: (pending: boolean) => void,
) {
  const text = prompt.trim();
  if (!text) return false;
  setPending(true);
  try {
    await session.sendInstruction(text);
    return true;
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    setPending(false);
  }
}
