import { useState } from "react";
import { Check, Folder, FolderPlus } from "lucide-react";
import { api } from "@neoread/api";
import type { DocumentChatSession } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { toast } from "sonner";

type Workspace = Awaited<ReturnType<typeof api.chatWorkspaces>>[number];
type ModePatch = Parameters<typeof api.updateChatSession>[2];

export function SessionModePicker({
  session,
  disabled,
  onRefresh,
}: {
  session: DocumentChatSession;
  disabled: boolean;
  onRefresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [busy, setBusy] = useState(false);
  const mode = session.mode ?? "chat";
  const chooseDirectory =
    window.neoreadDesktop?.chooseChatWorkDirectory ??
    (async () => (await api.chooseChatWorkDirectory()).directory);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = async (patch: ModePatch) => {
    await api.updateChatSession(session.documentId, session.id, patch);
    setOpen(false);
    await onRefresh();
  };
  const openWork = () =>
    perform(async () => {
      const entries = await api.chatWorkspaces();
      setWorkspaces(entries);
      if (mode === "chat" && entries.length === 0) {
        try {
          await save({ mode: "work" });
        } catch (error) {
          setOpen(true);
          throw error;
        }
      } else {
        setOpen(true);
      }
    });

  return (
    <>
      <div
        className="pointer-events-auto inline-flex shrink-0 rounded-md border bg-background p-0.5"
        role="group"
        aria-label="会话模式"
      >
        <Button
          type="button"
          size="xs"
          variant={mode === "chat" ? "secondary" : "ghost"}
          aria-pressed={mode === "chat"}
          disabled={disabled || busy}
          onClick={() => {
            if (mode !== "chat") void perform(() => save({ mode: "chat" }));
          }}
        >
          Chat
        </Button>
        <Button
          type="button"
          size="xs"
          variant={mode === "work" ? "secondary" : "ghost"}
          aria-pressed={mode === "work"}
          aria-haspopup="dialog"
          title={session.workDirectory}
          disabled={disabled || busy}
          onClick={() => void openWork()}
        >
          Work
        </Button>
      </div>
      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>选择工作区</DialogTitle>
            <DialogDescription>
              Work 可执行命令、读写文件并加载所选目录的 Pi 配置。
            </DialogDescription>
          </DialogHeader>
          {workspaces.length > 0 && (
            <div className="grid max-h-64 gap-0.5 overflow-y-auto">
              {workspaces.map((workspace) => {
                const selected = workspace.directory === session.workDirectory;
                const sameName = workspaces.some(
                  (other) =>
                    other.id !== workspace.id && other.name === workspace.name,
                );
                return (
                  <Button
                    key={workspace.id}
                    variant="ghost"
                    className="h-auto min-w-0 justify-start px-2 py-1.5 text-left"
                    disabled={disabled || busy}
                    title={workspace.directory}
                    aria-pressed={selected}
                    onClick={() =>
                      void perform(() =>
                        save({ mode: "work", workspaceId: workspace.id }),
                      )
                    }
                  >
                    <Folder />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{workspace.name}</span>
                      {sameName && (
                        <span className="truncate text-xs text-muted-foreground">
                          {workspace.directory}
                        </span>
                      )}
                    </span>
                    {selected && <Check />}
                  </Button>
                );
              })}
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={disabled || busy}
              onClick={() =>
                void perform(async () => {
                  const directory = await chooseDirectory();
                  if (directory)
                    await save({ mode: "work", workDirectory: directory });
                })
              }
            >
              <FolderPlus />
              添加工作区
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
