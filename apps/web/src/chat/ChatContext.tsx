import { useMemo } from "react";
import { CalendarClock } from "lucide-react";
import type { LibraryResourceRef, ToolActivity, WorkbenchArtifact, WorkbenchAutomationRun } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import { t } from "../i18n";
import { ArtifactLink, DeliveryError } from "../workbench/WorkbenchArtifacts";
import { automationRunStatus, deliveryTime } from "../workbench/workbench-delivery";
import { GroupedLibraryResourceLinks } from "./LibraryResourceLinks";
import { LibraryResourceSession } from "./citations";
import type { ChatSnapshot } from "./chat-session";

export function ChatContext({ sessionId, compact, chat, artifacts, artifactError, retryArtifacts, runs, runsError, retryRuns, onOpenArtifact, onOpenRun }: {
  sessionId: string;
  compact?: boolean;
  chat: ChatSnapshot;
  artifacts?: WorkbenchArtifact[];
  artifactError?: string;
  retryArtifacts: () => void;
  runs?: WorkbenchAutomationRun[];
  runsError?: string;
  retryRuns: () => void;
  onOpenArtifact: (id: string) => void;
  onOpenRun: (run: WorkbenchAutomationRun) => void;
}) {
  const messages = chat.messages;
  const pendingTools = chat.pending?.tools;
  const resources = useMemo(() => {
    const items = new Map<string, LibraryResourceRef>();
    const collect = (tools?: ToolActivity[]) => {
      for (const tool of tools ?? [])
        for (const resource of tool.resources ?? [])
          items.set(resource.id, resource);
    };
    for (const message of messages) collect(message.tools);
    collect(pendingTools);
    return [...items.values()];
  }, [messages, pendingTools]);
  return (
    <aside className={compact ? "grid min-w-0 gap-3 text-xs" : "workbench-context"} aria-label={t("任务上下文")}>
      <section>
        <h3 className="workbench-context-heading">{t("产出")}</h3>
        {artifactError && <DeliveryError error={artifactError} retry={retryArtifacts} />}
        {artifacts?.length ? artifacts.map((item) => <ArtifactLink key={item.id} item={item} onOpen={onOpenArtifact} />) :
          !artifactError && <p className="text-muted-foreground">{artifacts ? t("暂无产出") : t("正在加载产出…")}</p>}
      </section>
      {(runsError || !!runs?.length) && (
        <section>
          <h3 className="workbench-context-heading">{t("自动化运行")}</h3>
          {runsError && <DeliveryError error={runsError} retry={retryRuns} />}
          {runs?.map((run) => <Button key={run.id} size="sm" variant="ghost" className="w-full justify-start" onClick={() => onOpenRun(run)}><CalendarClock />{automationRunStatus()[run.status]} · {deliveryTime(run.startedAt ?? run.scheduledAt)}</Button>)}
        </section>
      )}
      <hr className="workbench-context-divider" />
      <section>
        <h3 className="workbench-context-heading">{t("参考资料")}</h3>
        {resources.length ? (
          <LibraryResourceSession value={sessionId}>
            <GroupedLibraryResourceLinks resources={resources} />
          </LibraryResourceSession>
        ) : (
          <p className="text-muted-foreground">{t("暂无参考资料")}</p>
        )}
      </section>
    </aside>
  );
}
