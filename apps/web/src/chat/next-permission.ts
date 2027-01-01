import { create } from "zustand";
import { api, type ChatSessionPatch } from "@neoread/api";
import type { DocumentChatSession } from "@neoread/core";
import { reportDiagnostic } from "../diagnostics";
import { t } from "../i18n";

type Choice = Pick<DocumentChatSession, "workDirectory" | "workPermission" | "workExtensions"> & {
  expectedWorkDirectory?: string;
  previousPermission: DocumentChatSession["workPermission"];
  previousExtensions: boolean;
};

// Shared by both viewers, never persisted or applied to a continuation.
export const useNextPermission = create<Record<string, Choice>>(() => ({}));

export function clearNextPermission(id: string) {
  const choices = useNextPermission.getState();
  if (!choices[id]) return;
  const { [id]: _removed, ...remaining } = choices;
  useNextPermission.setState(remaining, true);
}

export function reconcileNextPermissions(items: DocumentChatSession[], complete: boolean) {
  for (const [id, choice] of Object.entries(useNextPermission.getState())) {
    const item = items.find((entry) => entry.id === id);
    if (item ? item.workDirectory !== choice.expectedWorkDirectory || item.automation : complete)
      clearNextPermission(id);
  }
}

export function selectNextPermission(session: DocumentChatSession, patch: ChatSessionPatch) {
  const previous = useNextPermission.getState()[session.id];
  const workPermission = patch.workPermission ?? previous?.workPermission ?? session.workPermission;
  const workExtensions = workPermission === "full-access" && !!patch.workExtensions;
  if (workPermission === session.workPermission && workExtensions === !!session.workExtensions) {
    clearNextPermission(session.id);
    return;
  }
  useNextPermission.setState({
    [session.id]: {
      expectedWorkDirectory: session.workDirectory,
      workDirectory: workPermission === "full-access"
        ? patch.trustedDirectory ?? previous?.workDirectory ?? session.workDirectory
        : session.workDirectory,
      workPermission, workExtensions,
      previousPermission: session.workPermission, previousExtensions: !!session.workExtensions,
    },
  });
}

export async function applyNextPermission(id: string, choice: Choice, signal: AbortSignal) {
  const session = await api.chatSession(id, signal);
  signal.throwIfAborted();
  if (session.workDirectory !== choice.expectedWorkDirectory || session.automation ||
      session.workPermission !== choice.previousPermission || !!session.workExtensions !== choice.previousExtensions ||
      useNextPermission.getState()[id] !== choice) {
    if (useNextPermission.getState()[id] === choice) clearNextPermission(id);
    reportDiagnostic({ level: "warn", event: "chat.permission.workspace_changed" });
    throw new Error(t("工作区或权限已变化，请重新确认。"));
  }
  await api.updateChatSession("", id, {
    workPermission: choice.workPermission,
    workExtensions: choice.workExtensions,
    ...(!choice.expectedWorkDirectory && choice.workDirectory && { workDirectory: choice.workDirectory }),
    trustedDirectory: choice.workDirectory,
  });
  if (useNextPermission.getState()[id] === choice) clearNextPermission(id);
}
