import { use, useEffect, useState } from "react";
import { MessageSquare } from "lucide-react";
import { api } from "@neoread/api";
import type { DocumentChatSession } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { t } from "../i18n";
import { relativeTime } from "../papers/format";
import { useReaderStore } from "../store";
import { ActivityContext } from "./workbench-activity";
import { subscribeChatSessions } from "../chat/session-registry";

type Workspace = Awaited<ReturnType<typeof api.chatWorkspaces>>[number];
type Catalog = { sessions: DocumentChatSession[]; workspaces: Workspace[] };

const limit = 8;

function workspaceName(session: DocumentChatSession, workspaces: Workspace[]) {
  const fallback = workspaces.find((workspace) => workspace.isDefault);
  const directory = session.workDirectory;
  if (!directory || directory === fallback?.directory)
    return fallback?.name ?? t("默认工作区");
  return (
    workspaces.find((workspace) => workspace.directory === directory)?.name ??
    (directory.split(/[/\\]/).filter(Boolean).at(-1) || directory)
  );
}

/** Search the whole conversation pool, including sessions opened in a reader. */
export function WorkbenchSessionResults({
  open,
  query,
  onOpen,
}: {
  open: boolean;
  query: string;
  onOpen: () => void;
}) {
  const activity = use(ActivityContext);
  const openWorkbench = useReaderStore((state) => state.openWorkbench);
  const [catalog, setCatalog] = useState<Catalog>();
  useEffect(() => {
    if (!open) return;
    let request: AbortController | undefined;
    const refresh = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      Promise.all([api.chatSessions("", signal), api.chatWorkspaces(signal)])
        .then(([sessions, workspaces]) => {
          if (!signal.aborted) setCatalog({ sessions, workspaces });
        })
        // Quick find still searches documents and settings without them.
        .catch(() => {
          if (!signal.aborted) setCatalog(undefined);
        });
    };
    refresh();
    const unsubscribe = subscribeChatSessions(refresh);
    return () => {
      unsubscribe();
      request?.abort();
    };
  }, [open]);
  const needle = query.trim().toLocaleLowerCase();
  if (!needle || !catalog) return null;
  const matches = catalog.sessions
    .filter(
      (session) =>
        (session.latestRun || session.title !== "新会话") &&
        session.title.toLocaleLowerCase().includes(needle),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
  if (!matches.length) return null;
  return (
    <>
      <p className="pt-2 text-xs text-muted-foreground">{t("会话")}</p>
      {matches.map((session) => (
        <Button
          key={session.id}
          variant="ghost"
          className="min-w-0 w-full justify-start"
          title={session.title}
          onClick={() => {
            activity?.setTarget({ sessionId: session.id });
            openWorkbench();
            onOpen();
          }}
        >
          <MessageSquare />
          <span className="min-w-0 flex-1 truncate text-left">
            {session.title}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {[
              workspaceName(session, catalog.workspaces),
              relativeTime(session.updatedAt),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </Button>
      ))}
    </>
  );
}
