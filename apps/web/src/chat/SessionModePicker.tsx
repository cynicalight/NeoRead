import { useState } from "react";
import { api } from "@neoread/api";
import type { ChatSessionMode, DocumentChatSession } from "@neoread/core";
import { Button } from "@neoread/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import { Input } from "@neoread/ui/components/input";
import { toast } from "sonner";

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
  const [directory, setDirectory] = useState("");
  const [saving, setSaving] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const mode = session.mode ?? "chat";
  const chooseDirectory = window.neoreadDesktop?.chooseChatWorkDirectory;
  const changeMode = async (next: ChatSessionMode) => {
    setSaving(true);
    try {
      await api.updateChatSession(
        session.documentId,
        session.id,
        next === "work"
          ? { mode: next, workDirectory: directory }
          : { mode: next },
      );
      setOpen(false);
      await onRefresh();
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const browse = async () => {
    setChoosing(true);
    try {
      const selected = await chooseDirectory?.();
      if (selected) setDirectory(selected);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setChoosing(false);
    }
  };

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
          disabled={disabled || saving}
          onClick={() => {
            if (mode !== "chat") void changeMode("chat");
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
          title={mode === "work" ? session.workDirectory : undefined}
          disabled={disabled || saving}
          onClick={() => {
            setDirectory(session.workDirectory ?? "");
            setOpen(true);
          }}
        >
          Work
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!saving && !choosing) setOpen(next);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Pi 工作区</DialogTitle>
            <DialogDescription>
              Work 保留阅读工具，并允许本会话执行命令、读写文件和加载 Pi
              技能、扩展与
              MCP。目录用于启动命令和加载项目配置。命令仍拥有当前系统账号的权限。
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled && !saving && !choosing && directory.trim())
                void changeMode("work");
            }}
          >
            <div className="flex min-w-0 gap-2">
              <Input
                aria-label="工作区目录"
                placeholder="工作区绝对路径"
                value={directory}
                onChange={(event) => setDirectory(event.target.value)}
                disabled={saving || choosing}
              />
              {chooseDirectory && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void browse()}
                  disabled={saving || choosing}
                >
                  选择目录
                </Button>
              )}
            </div>
            <DialogFooter>
              <Button
                type="submit"
                disabled={disabled || saving || choosing || !directory.trim()}
              >
                {mode === "work" ? "保存工作区" : "开启 Work"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
