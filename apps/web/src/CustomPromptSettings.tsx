import { useId, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@neoread/ui/components/button";
import { Input } from "@neoread/ui/components/input";
import { Textarea } from "@neoread/ui/components/textarea";
import { toast } from "sonner";
import {
  Dialog,
  DialogFooter,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@neoread/ui/components/dialog";
import {
  maxPromptBytes,
  loadPrompts,
  promptBytes,
  savePrompts,
  useCustomPrompts,
} from "./chat/custom-prompts";
import { t } from "./i18n";
import { randomUUID } from "@neoread/core";

export function CustomPromptSettings() {
  const id = useId();
  const { prompts, loaded, loading, saving, error } = useCustomPrompts();
  const busy = !loaded || loading || saving;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const tooLong = promptBytes(prompt.trim()) > maxPromptBytes;
  function reset() {
    setEditing(undefined);
    setDescription("");
    setPrompt("");
  }
  const failed = () =>
    toast.error(t("无法保存常用提示词，请稍后重试（最多 50 条）。"));
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{t("常用提示词")}</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || prompts.length >= 50}
          onClick={() => {
            reset();
            setOpen(true);
          }}
        >
          {t("添加")}
        </Button>
      </div>
      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 text-sm text-destructive"
        >
          <span className="min-w-0 flex-1">{error}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading || saving}
            onClick={() => void loadPrompts()}
          >
            {t("重试")}
          </Button>
        </div>
      )}
      <div className="space-y-2">
        {prompts.map((p) => (
          <div key={p.id} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate" title={p.description}>
              {p.description}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("编辑 {{name}}", { name: p.description })}
              title={t("编辑")}
              disabled={busy}
              onClick={() => {
                setEditing(p.id);
                setDescription(p.description);
                setPrompt(p.prompt);
                setOpen(true);
              }}
            >
              <Pencil />
            </Button>
            <Button
              variant="destructive-ghost"
              size="icon-sm"
              aria-label={t("删除 {{name}}", { name: p.description })}
              title={t("删除")}
              disabled={busy}
              onClick={async () => {
                if (await savePrompts(prompts.filter((x) => x.id !== p.id))) {
                  if (editing === p.id) reset();
                } else failed();
              }}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editing ? t("编辑常用提示词") : t("添加常用提示词")}
            </DialogTitle>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy || !description.trim() || !prompt.trim() || tooLong)
                return;
              const next = {
                id: editing ?? randomUUID(),
                description: description.trim(),
                prompt: prompt.trim(),
              };
              if (
                await savePrompts(
                  editing
                    ? prompts.map((p) => (p.id === editing ? next : p))
                    : [...prompts, next],
                )
              ) {
                reset();
                setOpen(false);
              } else failed();
            }}
          >
            <div className="space-y-2">
              <label htmlFor={`${id}-description`} className="block text-sm">
                {t("名称")}
              </label>
              <Input
                id={`${id}-description`}
                maxLength={80}
                disabled={saving}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <label htmlFor={`${id}-prompt`} className="block text-sm">
                {t("提示词内容")}
              </label>
              <Textarea
                id={`${id}-prompt`}
                className="max-h-[min(20rem,40dvh)] overflow-y-auto"
                rows={6}
                disabled={saving}
                maxLength={maxPromptBytes}
                aria-invalid={tooLong}
                aria-describedby={tooLong ? `${id}-prompt-error` : undefined}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
              {tooLong && (
                <p
                  id={`${id}-prompt-error`}
                  role="alert"
                  className="text-sm text-destructive"
                >
                  {t("提示词太长了，请精简后再保存。")}
                </p>
              )}
            </div>
            <DialogFooter variant="action">
              <Button
                type="submit"
                disabled={
                  busy || !description.trim() || !prompt.trim() || tooLong
                }
              >
                {t("保存")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
